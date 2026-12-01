import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app';
import { connectDatabase } from './config/database';
import { env } from './config/env';
import { ensurePlatformEssentials } from './seeds/bootstrapEssentials';
import { syncMedicineCompanyLinks } from './seeds/linkCompanies';

const app = createApp();
let readyPromise: Promise<void> | null = null;
let lastInitError: string | null = null;

function isAllowedOrigin(origin?: string): boolean {
  if (!origin) return false;
  const normalized = origin.replace(/\/+$/, '');
  const allowed = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return (
    allowed.includes('*') ||
    allowed.includes(normalized) ||
    /^https:\/\/pharmacookies(-[a-z0-9-]+)?\.vercel\.app$/i.test(normalized) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)
  );
}

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type,Authorization,X-Branch-Id,X-Requested-With'
    );
  }
}

async function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      await connectDatabase();
      await ensurePlatformEssentials();
      await syncMedicineCompanyLinks();
      lastInitError = null;
    })().catch((err) => {
      readyPromise = null;
      const raw = err instanceof Error ? err.message : 'Database initialization failed';
      // Strip any accidental credentials before exposing diagnostics
      lastInitError = raw.replace(/mongodb(\+srv)?:\/\/[^@\s]+@/gi, 'mongodb$1://***@');
      throw err;
    });
  }
  return readyPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  applyCorsHeaders(req, res);

  // Instant CORS preflight response — never block OPTIONS on database cold-start
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const url = req.url || '/';
  const isHealthOrRoot =
    url === '/' || url.startsWith('/api/health') || url.startsWith('/api/docs');

  try {
    await ensureReady();
  } catch (err) {
    console.error('[Vercel] Database init error:', err);
    if (isHealthOrRoot) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          service: 'PharmaCookies SaaS API',
          status: 'degraded',
          database: 'disconnected',
          mongodbUriConfigured: Boolean(process.env.MONGODB_URI),
          databaseError: lastInitError,
          hint: !process.env.MONGODB_URI
            ? 'Set MONGODB_URI in Vercel Project Settings -> Environment Variables and redeploy.'
            : 'Verify MongoDB Atlas Network Access allows 0.0.0.0/0 and MONGODB_URI credentials are valid.',
          timestamp: new Date().toISOString(),
        })
      );
      return;
    }

    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: false,
        code: 'DATABASE_UNAVAILABLE',
        error: !process.env.MONGODB_URI
          ? 'Backend MONGODB_URI is not configured on Vercel. Add MONGODB_URI in Vercel Environment Variables and redeploy.'
          : 'Database connection failed on backend. Verify MONGODB_URI and allow 0.0.0.0/0 in MongoDB Atlas Network Access.',
        details: lastInitError,
      })
    );
    return;
  }

  return new Promise<void>((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    app(req as unknown as Parameters<typeof app>[0], res as unknown as Parameters<typeof app>[1]);
  });
}
