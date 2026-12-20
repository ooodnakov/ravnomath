import path from 'node:path';
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Plugin, ViteDevServer } from 'vite';
import { getRequestListener } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { syncRepoNotes } from '../server/notes-sync.ts';
import { authorizeChatWsRequest, matchChatWsPath } from '../server/modules/chat.ts';
import { syncTextbooks } from '../server/modules/textbooks.ts';
import { authorizeWhiteboardWsRequest, matchWhiteboardWsPath } from '../server/modules/whiteboards.ts';
import {
  resolveInitialHomeworkPath,
  resolveNotesDir,
  resolveStarterBankPath,
  resolveTextbooksPath,
} from '../server/shared/content-paths.ts';
import type { AnyMathApp, ManagedSqlClient } from '../server/types.ts';

const DEV_ADMIN_SECRET = 'local-dev-admin-secret-0123456789abcdef';
const DEV_OCR_WORKER_SECRET = 'local-dev-ocr-worker-secret-0123456789ab';
const WATCHER_DEBOUNCE_MS = 200;

interface DevApiContext {
  sql: ManagedSqlClient;
  app: AnyMathApp;
  listener: ReturnType<typeof getRequestListener>;
}

export interface DebouncedContentSyncOptions {
  debounceMs?: number;
  onSyncTextbooks: () => Promise<void>;
  onSyncNotes: () => Promise<void>;
  onError?: (error: unknown) => void;
}

export interface DebouncedContentSyncController {
  schedule(kind: 'notes' | 'textbooks'): void;
  flush(): Promise<void>;
  dispose(): void;
}

/**
 * Coalesces bursts of filesystem events into a single debounced, serialized sync pass.
 * Prevents concurrent `syncRepoNotes` storms when dozens of `.md` files are written at once.
 */
export function createDebouncedContentSync({
  debounceMs = WATCHER_DEBOUNCE_MS,
  onSyncTextbooks,
  onSyncNotes,
  onError,
}: DebouncedContentSyncOptions): DebouncedContentSyncController {
  let pendingNotes = false;
  let pendingTextbooks = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeRun: Promise<void> | null = null;

  const runLoop = async (): Promise<void> => {
    while (!disposed && (pendingTextbooks || pendingNotes)) {
      const doTextbooks = pendingTextbooks;
      const doNotes = pendingNotes;
      pendingTextbooks = false;
      pendingNotes = false;

      try {
        if (doTextbooks) {
          await onSyncTextbooks();
        }
        if (doNotes) {
          await onSyncNotes();
        }
      } catch (error) {
        onError?.(error);
      }
    }
  };

  const startFlush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (disposed) return Promise.resolve();
    if (!activeRun) {
      activeRun = runLoop().finally(() => {
        activeRun = null;
        if (!disposed && (pendingTextbooks || pendingNotes)) {
          scheduleTimer();
        }
      });
    }
    return activeRun;
  };

  const scheduleTimer = () => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void startFlush();
    }, debounceMs);
  };

  return {
    schedule(kind: 'notes' | 'textbooks') {
      if (disposed) return;
      if (kind === 'textbooks') pendingTextbooks = true;
      else pendingNotes = true;
      if (!activeRun) {
        scheduleTimer();
      }
    },
    flush() {
      return startFlush();
    },
    dispose() {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

function isFileInsideDir(filePath: string, dirPath: string): boolean {
  const rel = path.relative(path.resolve(dirPath), path.resolve(filePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export interface ContentWatcherLike {
  add(paths: string | string[]): unknown;
  on(event: 'add' | 'change' | 'unlink' | 'unlinkDir', listener: (filePath: string) => void): unknown;
}

export function attachContentWatcher(
  watcher: ContentWatcherLike,
  {
    notesDir,
    textbooksPath,
    contentSync,
    isReady = () => true,
  }: {
    notesDir: string;
    textbooksPath: string;
    contentSync: Pick<DebouncedContentSyncController, 'schedule'>;
    isReady?: () => boolean;
  },
): void {
  const resolvedTextbooksPath = path.resolve(textbooksPath);

  const handleFileEvent = (filePath: string) => {
    if (!filePath || !isReady()) return;
    const resolvedFile = path.resolve(filePath);
    if (resolvedFile.toLowerCase() === resolvedTextbooksPath.toLowerCase()) {
      contentSync.schedule('textbooks');
      return;
    }
    if (isFileInsideDir(resolvedFile, notesDir) && /\.md$/i.test(resolvedFile)) {
      contentSync.schedule('notes');
    }
  };

  const handleDirUnlink = (dirPath: string) => {
    if (!dirPath || !isReady()) return;
    const resolvedDir = path.resolve(dirPath);
    if (isFileInsideDir(resolvedDir, notesDir)) {
      contentSync.schedule('notes');
    }
  };

  watcher.add(notesDir);
  watcher.add(textbooksPath);
  watcher.on('add', handleFileEvent);
  watcher.on('change', handleFileEvent);
  watcher.on('unlink', handleFileEvent);
  watcher.on('unlinkDir', handleDirUnlink);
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
              includeBundledNotes: true,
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

      const contentSync = createDebouncedContentSync({
        debounceMs: WATCHER_DEBOUNCE_MS,
        onSyncTextbooks: async () => {
          if (!ready) return;
          const { sql, app } = await ready;
          await app.ensureInitialized();
          const tbResult = await syncTextbooks({ sql, textbooksPath });
          console.log(`[dev-api] textbooks.json synced (${tbResult.upserted})`);
        },
        onSyncNotes: async () => {
          if (!ready) return;
          const { sql, app } = await ready;
          await app.ensureInitialized();
          const result = await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
          if (result.inserted || result.updated || result.deleted) {
            console.log(
              `[dev-api] content/notes synced (+${result.inserted}, ~${result.updated}, -${result.deleted})`,
            );
          }
        },
        onError: (e) => {
          console.error('[dev-api] content sync error:', e instanceof Error ? e.message : String(e));
        },
      });

      attachContentWatcher(server.watcher, {
        notesDir,
        textbooksPath,
        contentSync,
        isReady: () => Boolean(ready),
      });
      const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

      server.httpServer?.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
        const pathname = new URL(req.url || '/', 'http://local').pathname;
        if (matchChatWsPath(pathname)) {
          void (async () => {
            try {
              const { sql, app } = await ensure();
              await app.ensureInitialized();
              const authResult = await authorizeChatWsRequest(sql, req.headers.cookie);
              if (!authResult.ok) {
                socket.write(`HTTP/1.1 ${authResult.status} Unauthorized\r\nConnection: close\r\n\r\n`);
                socket.destroy();
                return;
              }
              wss.handleUpgrade(req, socket, head, (ws) => {
                const meta = app.chatHub.join(
                  {
                    id: authResult.user.id,
                    fullName: authResult.user.full_name,
                    role: authResult.user.role,
                  },
                  {
                    send: (data) => {
                      if (ws.readyState === ws.OPEN) ws.send(data);
                    },
                    close: (code, reason) => ws.close(code, reason),
                  },
                );
                ws.on('message', (data) => {
                  const payload =
                    typeof data === 'string'
                      ? data
                      : Buffer.isBuffer(data)
                        ? new Uint8Array(data)
                        : Array.isArray(data)
                          ? new Uint8Array(Buffer.concat(data))
                          : new Uint8Array(data);
                  app.chatHub.handleMessage(meta, payload);
                });
                ws.on('close', () => {
                  app.chatHub.leave(meta);
                });
                ws.on('error', () => {
                  app.chatHub.leave(meta);
                });
              });
            } catch (error) {
              console.error('[dev-api] chat ws error:', error);
              socket.destroy();
            }
          })();
          return;
        }

        const wsBoardId = matchWhiteboardWsPath(pathname);
        if (!wsBoardId) return;

        void (async () => {
          try {
            const { sql, app } = await ensure();
            await app.ensureInitialized();
            const authResult = await authorizeWhiteboardWsRequest(
              sql,
              wsBoardId,
              req.headers.cookie,
            );
            if (!authResult.ok) {
              socket.write(`HTTP/1.1 ${authResult.status} Forbidden\r\nConnection: close\r\n\r\n`);
              socket.destroy();
              return;
            }
            wss.handleUpgrade(req, socket, head, (ws) => {
              const meta = app.whiteboardHub.join(
                wsBoardId,
                {
                  send: (data) => {
                    if (ws.readyState === ws.OPEN) ws.send(data);
                  },
                  close: (code, reason) => ws.close(code, reason),
                },
                {
                  id: authResult.user.id,
                  fullName: authResult.user.full_name,
                  role: authResult.user.role,
                },
                { scene: authResult.scene, version: authResult.version },
              );
              ws.on('message', (data) => {
                const payload =
                  typeof data === 'string'
                    ? data
                    : Buffer.isBuffer(data)
                      ? new Uint8Array(data)
                      : Array.isArray(data)
                        ? new Uint8Array(Buffer.concat(data))
                        : new Uint8Array(data);
                app.whiteboardHub.handleMessage(meta, payload);
              });
              ws.on('close', () => {
                app.whiteboardHub.leave(meta);
              });
              ws.on('error', () => {
                app.whiteboardHub.leave(meta);
              });
            });
          } catch (error) {
            console.error('[dev-api] whiteboard ws error:', error);
            socket.destroy();
          }
        })();
      });

      server.httpServer?.once('close', () => {
        contentSync.dispose();
        wss.close();
        if (ready) {
          void ready
            .then(({ app }) => Promise.all([app.whiteboardHub.closeAll(), app.chatHub.closeAll()]))
            .catch(() => {});
        }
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
