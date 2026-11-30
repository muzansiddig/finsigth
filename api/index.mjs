import { createHash } from 'node:crypto';
import { createApp } from '../apps/api/dist/app.js';
import { PreviewMemoryStore } from '../apps/api/dist/db/preview-store.js';

let cachedApp = null;
let cachedMode = 'postgresql';

function derivePreviewSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) {
    return process.env.SESSION_SECRET;
  }
  const seed = [
    process.env.VERCEL_PROJECT_ID ?? 'finsight-preview',
    process.env.VERCEL_ORG_ID ?? 'vercel',
    process.env.VERCEL_GIT_REPO_SLUG ?? 'finsigth',
    'finsight-ephemeral-preview-v1',
  ].join(':');
  return createHash('sha256').update(seed).digest('base64url');
}

function resolveApp() {
  if (cachedApp) return { app: cachedApp, mode: cachedMode };

  const hasDatabase = Boolean(process.env.DATABASE_URL ?? process.env.POSTGRES_URL);
  if (hasDatabase) {
    cachedMode = 'postgresql';
    cachedApp = createApp({
      uploadDirectory: process.env.UPLOAD_DIR ?? '/tmp/finsight-uploads',
      secureCookies: true,
    });
  } else {
    cachedMode = 'preview-memory';
    cachedApp = createApp({
      store: new PreviewMemoryStore(),
      sessionSecret: derivePreviewSessionSecret(),
      uploadDirectory: process.env.UPLOAD_DIR ?? '/tmp/finsight-uploads',
      secureCookies: Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production'),
    });
  }

  return { app: cachedApp, mode: cachedMode };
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
      mode: hasDatabase ? 'postgresql' : 'preview-memory',
      databaseConfigured: hasDatabase,
      sessionConfigured: hasDatabase ? hasSessionSecret : true,
      timestamp: new Date().toISOString(),
    }));
    return;
  }

  if (hasDatabase && !hasSessionSecret) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: false,
      message: 'Configure SESSION_SECRET (32+ chars) in Vercel Environment Variables and redeploy.',
    }));
    return;
  }

  const { app } = resolveApp();
  return app(req, res);
}
