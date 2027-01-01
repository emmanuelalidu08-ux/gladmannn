import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { createApiRouter } from './server/routes.ts';
import { getDbSnapshot, runAutomatedCheckoutSweep, startBackupScheduler } from './server/db.ts';
import { startEmailOutboxWorker } from './server/emailNotifications.ts';
import { bootstrapRuntimeConfig } from './server/runtimeConfig.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const isProd = process.env.NODE_ENV === 'production';
const currentDir = path.dirname(fileURLToPath(import.meta.url));

function resolveDistDir(): string {
  if (process.env.GLADMANN_DIST_DIR) {
    return path.resolve(process.env.GLADMANN_DIST_DIR);
  }
  const sameDirDist = path.resolve(currentDir, 'dist');
  if (fs.existsSync(path.join(sameDirDist, 'index.html'))) {
    return sameDirDist;
  }
  const parentDirDist = path.resolve(currentDir, '..', 'dist');
  if (fs.existsSync(path.join(parentDirDist, 'index.html'))) {
    return parentDirDist;
  }
  return path.resolve(process.cwd(), 'dist');
}

async function startServer() {
  // Initialize database on boot, hydrate DB-first runtime credentials vault,
  // and run initial 2:00 PM automated checkout check
  getDbSnapshot();
  const vault = bootstrapRuntimeConfig(getDbSnapshot);
  console.log(
    `Runtime config vault ready (${vault.summary.dbOverrides} DB override(s), ${vault.summary.envFallbacks} env fallback(s)).`
  );
  runAutomatedCheckoutSweep().catch((err) => {
    console.error('Initial auto-checkout sweep warning:', err);
  });

  const checkoutInterval = setInterval(() => {
    runAutomatedCheckoutSweep().catch((err) => {
      console.error('Scheduled auto-checkout sweep error:', err);
    });
  }, 60_000);
  checkoutInterval.unref?.();
  startEmailOutboxWorker();
  startBackupScheduler();

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  // Fintech-grade HTTP security headers (iframe-compatible via proxy CSP frame-ancestors)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.path.startsWith('/api') && req.path !== '/api/events') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    }
    next();
  });

  app.use(express.json({ limit: '5mb' }));

  app.use('/api', createApiRouter());

  if (!isProd && fs.existsSync(path.resolve(process.cwd(), 'index.html'))) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = resolveDistDir();
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Gladmann Hotel platform listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Gladmann Hotel server:', err);
  process.exit(1);
});
