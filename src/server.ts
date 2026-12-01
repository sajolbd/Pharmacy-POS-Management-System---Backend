import http from 'node:http';
import { connectDatabase, isUsingMemoryDb } from './config/database';
import { env } from './config/env';
import { createApp } from './app';
import { seedPlatformData } from './seeds/seedData';
import { syncMedicineCompanyLinks } from './seeds/linkCompanies';
import { ensureDefaultPlans } from './services/subscriptionService';

function listenWithFallback(app: ReturnType<typeof createApp>, startPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const maxPort = env.NODE_ENV === 'development' ? startPort + 15 : startPort;

    const tryBind = () => {
      const server = http.createServer(app);
      server.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && port < maxPort) {
          console.warn(`[API] Port ${port} is already in use, trying ${port + 1}...`);
          port += 1;
          tryBind();
          return;
        }
        reject(err);
      });
      server.once('listening', () => resolve(port));
      server.listen(port, '0.0.0.0');
    };

    tryBind();
  });
}

async function bootstrap() {
  await connectDatabase();
  await ensureDefaultPlans();

  if (env.USE_MEMORY_DB || isUsingMemoryDb() || env.NODE_ENV === 'development') {
    await seedPlatformData({ reset: false });
  }
  await syncMedicineCompanyLinks();

  const app = createApp();
  const boundPort = await listenWithFallback(app, env.PORT);
  console.log(`[API] PharmaCookies SaaS Server running on http://localhost:${boundPort}`);
  console.log(`[API] API Documentation: http://localhost:${boundPort}/api/docs`);
}

bootstrap().catch((err) => {
  console.error('[Fatal] Failed to start server:', err);
  process.exit(1);
});
