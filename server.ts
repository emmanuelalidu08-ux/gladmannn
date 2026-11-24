import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { createApiRouter } from './server/routes.ts';
import { getDbSnapshot, runAutomatedCheckoutSweep } from './server/db.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  // Initialize database on boot and run initial 2:00 PM automated checkout check
  getDbSnapshot();
  runAutomatedCheckoutSweep().catch((err) => {
    console.error('Initial auto-checkout sweep warning:', err);
  });

  const checkoutInterval = setInterval(() => {
    runAutomatedCheckoutSweep().catch((err) => {
      console.error('Scheduled auto-checkout sweep error:', err);
    });
  }, 60_000);
  checkoutInterval.unref?.();

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  // Fintech-grade HTTP security headers (iframe-safe SAMEORIGIN)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.path.startsWith('/api') && req.path !== '/api/events') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));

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
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gladmann Hotel platform listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Gladmann Hotel server:', err);
  process.exit(1);
});
