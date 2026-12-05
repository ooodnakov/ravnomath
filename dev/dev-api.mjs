import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { createHandler } from '../server/handler.js';
import { handleMcpRequest } from '../server/mcp.js';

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
            mkdirSync(dataDir, { recursive: true });
            const db = new PGlite(dataDir);
            await db.waitReady;
            const sql = async (strings, ...values) => {
              const text = strings.reduce((acc, part, i) => acc + part + (i < values.length ? '$' + (i + 1) : ''), '');
              const result = await db.query(text, values);
              return result.rows;
            };
            const handler = createHandler({ sql, adminSecret: env.ADMIN_SECRET || DEV_ADMIN_SECRET, tutorSecret: env.TUTOR_SECRET });
            console.log('[dev-api] PGlite → .dev/pgdata');
            return { sql, handler };
          })();
        }
        return ready;
      }

      server.middlewares.use(async (req, res, next) => {
        const pathname = new URL(req.url, 'http://local').pathname;
        if (pathname !== '/api' && !pathname.startsWith('/api/')) return next();
        try {
          const { sql, handler } = await ensure();
          if (pathname === '/api/mcp') {
            await handleMcpRequest({ req, res, sql, key: env.TUTOR_SECRET });
            return;
          }
          await handler(req, res);
        } catch (e) {
          console.error('[dev-api]', e);
          res.statusCode = 500;
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'Ошибка сервера. Проверьте подключение базы и настройки.' }));
        }
      });
    },
  };
}
