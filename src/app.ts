import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import mongoose from 'mongoose';
import morgan from 'morgan';
import zlib from 'node:zlib';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import authRoutes from './routes/authRoutes';
import customerRoutes from './routes/customerRoutes';
import docsRoutes from './routes/docsRoutes';
import financeRoutes from './routes/financeRoutes';
import inventoryRoutes from './routes/inventoryRoutes';
import medicineRoutes from './routes/medicineRoutes';
import purchaseRoutes from './routes/purchaseRoutes';
import reportsRoutes from './routes/reportsRoutes';
import salesRoutes from './routes/salesRoutes';
import superAdminRoutes from './routes/superAdminRoutes';
import tenantRoutes from './routes/tenantRoutes';
import { runBillingRenewalReminders } from './services/billingReminderService';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, '');
        if (
          allowedOrigins.includes('*') ||
          allowedOrigins.includes(normalized) ||
          /^https:\/\/pharmacookies(-[a-z0-9-]+)?\.vercel\.app$/i.test(normalized) ||
          /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)
        ) {
          return callback(null, true);
        }
        return callback(new Error(`Origin ${origin} not allowed by CORS`));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));
  app.use(cookieParser());

  // Dependency-free gzip for JSON responses. Vercel compresses at the edge, but
  // self-hosted/local deployments otherwise ship multi-hundred-KB report payloads raw.
  app.use((req, res, next) => {
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(acceptEncoding)) return next();

    const originalSend = res.send.bind(res);
    res.send = function sendWithGzip(body: unknown) {
      const headerContentType = String(res.getHeader('Content-Type') || '');
      const alreadyEncoded = Boolean(res.getHeader('Content-Encoding'));
      const isCompressible =
        !alreadyEncoded &&
        (headerContentType.includes('application/json') || headerContentType.includes('text/'));
      const raw =
        typeof body === 'string'
          ? Buffer.from(body)
          : Buffer.isBuffer(body)
            ? body
            : body instanceof Uint8Array
              ? Buffer.from(body)
              : null;

      if (!isCompressible || !raw || raw.length < 1024 || res.statusCode >= 400) {
        return originalSend(body);
      }

      try {
        const gzipped = zlib.gzipSync(raw);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', gzipped.length);
        return originalSend(gzipped);
      } catch {
        return originalSend(body);
      }
    } as typeof res.send;
    return next();
  });

  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  // Rate limiting (relaxed in test environment so integration suites run unimpeded)
  if (env.NODE_ENV !== 'test') {
    const apiLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 1000,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, code: 'RATE_LIMITED', error: 'Too many requests, try again shortly.' },
    });
    const authLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 60,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, code: 'RATE_LIMITED', error: 'Too many login attempts.' },
    });
    app.use('/api/v1/auth/login', authLimiter);
    app.use('/api/v1/auth/forgot-password', authLimiter);
    app.use('/api/v1/auth/reset-password', authLimiter);
    app.use('/api/v1/', apiLimiter);
  }

  // Root & Health & Docs
  app.get('/', (_req, res) => {
    res.json({
      success: true,
      service: 'PharmaCookies SaaS API',
      status: 'ok',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      urls: {
        frontend: 'https://pharmacookies.vercel.app',
        backend: 'https://pharmacookies-backend.vercel.app',
      },
      endpoints: {
        health: '/api/health',
        docs: '/api/docs',
        api: '/api/v1',
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      success: true,
      service: 'PharmaCookies SaaS API',
      status: 'ok',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/docs', docsRoutes);

  // Automated Cron endpoint (invoked daily by Vercel Cron or external scheduler)
  app.get('/api/v1/cron/billing-reminders', async (req, res, next) => {
    try {
      const isVercelCron = req.headers['x-vercel-cron'] === '1';
      const authHeader = req.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const querySecret = typeof req.query.secret === 'string' ? req.query.secret : '';

      const hasValidSecret =
        Boolean(env.CRON_SECRET) &&
        (bearerToken === env.CRON_SECRET || querySecret === env.CRON_SECRET);

      if (env.CRON_SECRET) {
        if (!isVercelCron && !hasValidSecret) {
          return res.status(401).json({ success: false, error: 'Unauthorized cron invocation' });
        }
      } else if (env.NODE_ENV === 'production' && !isVercelCron) {
        return res
          .status(401)
          .json({ success: false, error: 'Cron endpoint restricted to Vercel Cron or CRON_SECRET' });
      }

      const result = await runBillingRenewalReminders({ reminderWindowDays: 7 });
      return res.json({
        success: true,
        data: result,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      return next(err);
    }
  });

  // Versioned API routes
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/admin', superAdminRoutes);
  app.use('/api/v1/tenant', tenantRoutes);
  app.use('/api/v1/medicines', medicineRoutes);
  app.use('/api/v1/inventory', inventoryRoutes);
  app.use('/api/v1/purchases', purchaseRoutes);
  app.use('/api/v1/sales', salesRoutes);
  app.use('/api/v1/customers', customerRoutes);
  app.use('/api/v1/finance', financeRoutes);
  app.use('/api/v1/reports', reportsRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
