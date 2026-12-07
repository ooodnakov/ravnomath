import path from 'node:path';
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, ViteDevServer } from 'vite';
import { getRequestListener } from '@hono/node-server';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { syncRepoNotes } from '../server/notes-sync.ts';
import { syncTextbooks } from '../server/modules/textbooks.ts';
import {
  resolveInitialHomeworkPath,
  resolveNotesDir,
  resolveStarterBankPath,
  resolveTextbooksPath,
} from '../server/shared/content-paths.ts';
import type { AnyMathApp, ManagedSqlClient } from '../server/types.ts';

const DEV_ADMIN_SECRET = 'local-dev-admin-secret-0123456789abcdef';
const DEV_OCR_WORKER_SECRET = 'local-dev-ocr-worker-secret-0123456789ab';

interface DevApiContext {
  sql: ManagedSqlClient;
  app: AnyMathApp;
  listener: ReturnType<typeof getRequestListener>;
}

export function devApiPlugin(env: Record<string, string | undefined>): Plugin {
  return {
    name: 'anymath-dev-api',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      let ready: Promise<DevApiContext> | undefined;

      const notesDir = resolveNotesDir(env);
      const initialHomeworkPath = resolveInitialHomeworkPath(env);
      const starterBankPath = resolveStarterBankPath(env);
      const textbooksPath = resolveTextbooksPath(env);

      function ensure(): Promise<DevApiContext> {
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
              ocrWorkerSecret: env.OCR_WORKER_SECRET || DEV_OCR_WORKER_SECRET,
              telegramBotToken: env.TELEGRAM_BOT_TOKEN,
              telegramBotHandle: env.TELEGRAM_BOT_HANDLE,
              telegramLoginClientId: env.TELEGRAM_LOGIN_CLIENT_ID,
              telegramLoginClientSecret: env.TELEGRAM_LOGIN_CLIENT_SECRET,
              smtpHost: env.SMTP_HOST,
              smtpPort: env.SMTP_PORT,
              smtpUser: env.SMTP_USER,
              smtpPass: env.SMTP_PASS || env.MAIL_PASSWORD,
              smtpFrom: env.SMTP_FROM,
              uploadDir,
              notesDir,
              initialHomeworkPath,
              starterBankPath,
              textbooksPath,
              isDev: true,
            });
            const listener = getRequestListener(app.fetch);
            console.log('[dev-api] Hono + PGlite → .dev/pgdata');
            return { sql, app, listener };
          })();
        }
        return ready;
      }

      const resync = async (filePath: string) => {
        if (!filePath || !ready) return;
        const resolvedFile = path.resolve(filePath);
        const isTextbooksFile = resolvedFile === path.resolve(textbooksPath);
        const isNoteFile = filePath.startsWith(notesDir) && /\.md$/i.test(filePath);
        if (!isTextbooksFile && !isNoteFile) return;
        try {
          const { sql, app } = await ready;
          await app.ensureInitialized();
          if (isTextbooksFile) {
            const tbResult = await syncTextbooks({ sql, textbooksPath });
            console.log(`[dev-api] textbooks.json synced (${tbResult.upserted})`);
          }
          if (isNoteFile) {
            const result = await syncRepoNotes({ sql, notesDir });
            if (result.inserted || result.updated) {
              console.log(`[dev-api] content/notes synced (+${result.inserted}, ~${result.updated})`);
            }
          }
        } catch (e) {
          console.error('[dev-api] content sync error:', e instanceof Error ? e.message : String(e));
        }
      };
      server.watcher.add(notesDir);
      server.watcher.add(textbooksPath);
      server.watcher.on('add', (filePath: string) => {
        void resync(filePath);
      });
      server.watcher.on('change', (filePath: string) => {
        void resync(filePath);
      });

      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const pathname = new URL(req.url || '/', 'http://local').pathname;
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
