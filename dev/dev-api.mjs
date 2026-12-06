import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { getRequestListener } from '@hono/node-server';
import { createApp } from '../server/app-hono.js';
import { createPgliteSql } from '../server/db.js';
import { syncRepoNotes } from '../server/notes-sync.js';

const DEV_ADMIN_SECRET = 'local-dev-admin-secret-0123456789abcdef';

export function devApiPlugin(env) {
  return {
    name: 'anymath-dev-api',
    apply: 'serve',
    configureServer(server) {
      let ready;

      function ensure() {
        if (!ready) {
          ready = (async () => {
            const { PGlite } = await import('@electric-sql/pglite');
            const dataDir = path.resolve(process.cwd(), '.dev/pgdata');
            const uploadDir = path.resolve(process.cwd(), env.UPLOAD_DIR || '.dev/uploads');
            mkdirSync(dataDir, { recursive: true });
            mkdirSync(uploadDir, { recursive: true });

            const db = new PGlite(dataDir);
            await db.waitReady;
            const sql = createPgliteSql(db);
            const app = createApp({
              sql,
              adminSecret: env.ADMIN_SECRET || DEV_ADMIN_SECRET,
              tutorSecret: env.TUTOR_SECRET,
              telegramBotToken: env.TELEGRAM_BOT_TOKEN,
              telegramLoginClientId: env.TELEGRAM_LOGIN_CLIENT_ID,
              telegramLoginClientSecret: env.TELEGRAM_LOGIN_CLIENT_SECRET,
              smtpHost: env.SMTP_HOST,
              smtpPort: env.SMTP_PORT,
              smtpUser: env.SMTP_USER,
              smtpPass: env.SMTP_PASS || env.MAIL_PASSWORD,
              smtpFrom: env.SMTP_FROM,
              uploadDir,
              isDev: true,
            });
            const listener = getRequestListener(app.fetch);
            console.log('[dev-api] Hono + PGlite → .dev/pgdata');
            return { sql, app, listener };
          })();
        }
        return ready;
      }

      const notesDir = path.resolve(process.cwd(), 'content/notes');
      const resync = async (filePath) => {
        if (!filePath || !filePath.startsWith(notesDir) || !/\.md$/i.test(filePath)) return;
        if (!ready) return;
        try {
          const { sql, app } = await ready;
          await app.ensureInitialized();
          const result = await syncRepoNotes({ sql, notesDir });
          if (result.inserted || result.updated) {
            console.log(`[dev-api] content/notes synced (+${result.inserted}, ~${result.updated})`);
          }
        } catch (e) {
          console.error('[dev-api] notes sync error:', e.message);
        }
      };
      server.watcher.add(notesDir);
      server.watcher.on('add', (filePath) => { void resync(filePath); });
      server.watcher.on('change', (filePath) => { void resync(filePath); });

      server.middlewares.use(async (req, res, next) => {
        const pathname = new URL(req.url, 'http://local').pathname;
        if (pathname !== '/api' && !pathname.startsWith('/api/') && !pathname.startsWith('/.well-known/')) {
          return next();
        }
        try {
          const { listener } = await ensure();
          await listener(req, res);
        } catch (e) {
          console.error('[dev-api]', e);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Ошибка сервера. Проверьте подключение базы и настройки.' }));
          }
        }
      });
    },
  };
}
