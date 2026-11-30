import { createApp } from '../apps/api/dist/app.js';

let cachedApp = null;

function resolveApp() {
  if (cachedApp) return cachedApp;
  cachedApp = createApp({
    uploadDirectory: process.env.UPLOAD_DIR ?? '/tmp/finsight-uploads',
    secureCookies: true,
  });
  return cachedApp;
}

export default function handler(req, res) {
  const hasDatabase = Boolean(process.env.DATABASE_URL ?? process.env.POSTGRES_URL);
  const hasSessionSecret = Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32);

  if (req.url === '/api/health') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: true,
      service: 'finsight-api-vercel',
      databaseConfigured: hasDatabase,
      sessionConfigured: hasSessionSecret,
      timestamp: new Date().toISOString(),
    }));
    return;
  }

  if (!hasDatabase || !hasSessionSecret) {
    const missing = [
      ...(!hasDatabase ? ['DATABASE_URL (Neon/PostgreSQL)'] : []),
      ...(!hasSessionSecret ? ['SESSION_SECRET (32+ chars)'] : []),
    ];
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: false,
      message: `Vercel API setup incomplete. Configure ${missing.join(' and ')} in Vercel Project Settings → Storage / Environment Variables, then redeploy.`,
    }));
    return;
  }

  const app = resolveApp();
  return app(req, res);
}
