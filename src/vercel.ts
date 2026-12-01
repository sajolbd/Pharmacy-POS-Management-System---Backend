import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app';
import { connectDatabase } from './config/database';
import { ensurePlatformEssentials } from './seeds/bootstrapEssentials';
import { syncMedicineCompanyLinks } from './seeds/linkCompanies';

const app = createApp();
let readyPromise: Promise<void> | null = null;
let lastInitError: string | null = null;

async function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      await connectDatabase();
      await ensurePlatformEssentials();
      await syncMedicineCompanyLinks();
      lastInitError = null;
    })().catch((err) => {
      readyPromise = null;
      lastInitError = err instanceof Error ? err.message : 'Database initialization failed';
      throw err;
    });
  }
  return readyPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url || '/';
  const isHealthOrRoot =
    url === '/' || url.startsWith('/api/health') || url.startsWith('/api/docs');

  try {
    await ensureReady();
  } catch (err) {
    console.error('[Vercel] Database init error:', err);
    if (!isHealthOrRoot) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          code: 'DATABASE_UNAVAILABLE',
          error:
            'Database connection failed. Verify MONGODB_URI in Vercel Environment Variables and allow 0.0.0.0/0 in MongoDB Atlas Network Access.',
          details: lastInitError,
        })
      );
      return;
    }
  }

  return new Promise<void>((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
    app(req as unknown as Parameters<typeof app>[0], res as unknown as Parameters<typeof app>[1]);
  });
}
