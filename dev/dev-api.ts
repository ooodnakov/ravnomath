import path from 'node:path';
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Plugin, ViteDevServer } from 'vite';
import { getRequestListener } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { acquireDevDbLock } from './db-lock.ts';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { syncRepoNotes } from '../server/notes-sync.ts';
import { authorizeChatWsRequest, matchChatWsPath } from '../server/modules/chat.ts';
import { syncTextbooks } from '../server/modules/textbooks.ts';
import { authorizeWhiteboardWsRequest, matchWhiteboardWsPath } from '../server/modules/whiteboards.ts';
import {
  createBlockedFetch,
  isDevExternalDeliveryEnabled,
  startBackgroundServices,
  type BackgroundServicesHandle,
} from '../server/runtime.ts';
import {
  resolveInitialHomeworkPath,
  resolveNotesDir,
  resolveStarterBankPath,
  resolveTextbooksPath,
} from '../server/shared/content-paths.ts';
import { createLogger } from '../server/shared/logger.ts';
import { createStorage } from '../server/shared/storage.ts';
import type { AnyMathApp, AppLogger, ManagedSqlClient } from '../server/types.ts';

const DEV_ADMIN_SECRET = 'local-dev-admin-secret-0123456789abcdef';
const DEV_OCR_WORKER_SECRET = 'local-dev-ocr-worker-secret-0123456789ab';
const WATCHER_DEBOUNCE_MS = 200;
const DEFAULT_DEV_JOB_WORKER_INTERVAL_MS = 1_000;
const DEFAULT_DEV_REMINDER_INTERVAL_MS = 60_000;

type EnvMap = Record<string, string | undefined>;

export interface DevPaths {
  rootDir: string;
  dataDir: string;
  uploadDir: string;
}

export function resolveDevPaths(env: EnvMap = process.env, cwd = process.cwd()): DevPaths {
  const configuredRoot =
    typeof env.ANYMATH_DEV_DIR === 'string' ? env.ANYMATH_DEV_DIR.trim() : '';
  const rootDir = path.resolve(cwd, configuredRoot || '.dev');
  const configuredUpload = typeof env.UPLOAD_DIR === 'string' ? env.UPLOAD_DIR.trim() : '';
  const uploadDir = configuredUpload
    ? path.resolve(cwd, configuredUpload)
    : path.join(rootDir, 'uploads');
  return {
    rootDir,
    dataDir: path.join(rootDir, 'pgdata'),
    uploadDir,
  };
}

export interface DebouncedContentSyncOptions {
  debounceMs?: number;
  retryMs?: number;
  onSyncTextbooks: () => Promise<void>;
  onSyncNotes: () => Promise<void>;
  onError?: (error: unknown, kind: 'notes' | 'textbooks') => void;
}

export interface DebouncedContentSyncController {
  schedule(kind: 'notes' | 'textbooks'): void;
  flush(): Promise<void>;
  dispose(): void;
}

/**
 * Coalesces bursts of filesystem events into a single debounced, serialized sync pass.
 * Prevents concurrent `syncRepoNotes` storms when dozens of `.md` files are written at once.
 * A failing sync keeps its pending flag so the other syncer still runs and the failed
 * one is retried after `retryMs` (or on the next explicit `flush()`).
 */
export function createDebouncedContentSync({
  debounceMs = WATCHER_DEBOUNCE_MS,
  retryMs = Math.max(debounceMs, 1_000),
  onSyncTextbooks,
  onSyncNotes,
  onError,
}: DebouncedContentSyncOptions): DebouncedContentSyncController {
  let pendingNotes = false;
  let pendingTextbooks = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeRun: Promise<void> | null = null;
  let useRetryDelay = false;
  const retryDelay = Math.max(0, retryMs);

  const scheduleTimer = (delay: number) => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void startFlush();
    }, Math.max(0, delay));
  };

  const runLoop = async (): Promise<void> => {
    useRetryDelay = false;
    while (!disposed && (pendingTextbooks || pendingNotes)) {
      const doTextbooks = pendingTextbooks;
      const doNotes = pendingNotes;
      pendingTextbooks = false;
      pendingNotes = false;

      if (doTextbooks) {
        try {
          await onSyncTextbooks();
        } catch (error) {
          useRetryDelay = true;
          if (!disposed) pendingTextbooks = true;
          onError?.(error, 'textbooks');
        }
      }
      if (doNotes) {
        try {
          await onSyncNotes();
        } catch (error) {
          useRetryDelay = true;
          if (!disposed) pendingNotes = true;
          onError?.(error, 'notes');
        }
      }
      if (useRetryDelay) break;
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
          scheduleTimer(useRetryDelay ? retryDelay : debounceMs);
        }
      });
    }
    return activeRun;
  };

  return {
    schedule(kind: 'notes' | 'textbooks') {
      if (disposed) return;
      if (kind === 'textbooks') pendingTextbooks = true;
      else pendingNotes = true;
      if (!activeRun) {
        scheduleTimer(debounceMs);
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

export interface DevApiContext {
  readonly sql: ManagedSqlClient;
  readonly app: AnyMathApp;
  readonly listener: DevRequestListener;
  readonly paths: DevPaths;
  readonly externalDeliveryEnabled: boolean;
  readonly background: BackgroundServicesHandle;
  close(): Promise<void>;
}

export type DevRequestListener = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>;

export interface DevApiRuntimeOptions {
  env?: EnvMap;
  cwd?: string;
  logger?: AppLogger;
  jobWorkerIntervalMs?: number;
  reminderIntervalMs?: number;
  runRemindersImmediately?: boolean;
}

export interface DevApiRuntime {
  readonly paths: DevPaths;
  readonly externalDeliveryEnabled: boolean;
  ensure(): Promise<DevApiContext>;
  close(): Promise<void>;
  isClosed(): boolean;
}

function envString(env: EnvMap, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value : '';
}

export function createDevApiRuntime({
  env = {},
  cwd = process.cwd(),
  logger = createLogger({ service: 'dev-api' }),
  jobWorkerIntervalMs = DEFAULT_DEV_JOB_WORKER_INTERVAL_MS,
  reminderIntervalMs = DEFAULT_DEV_REMINDER_INTERVAL_MS,
  runRemindersImmediately = true,
}: DevApiRuntimeOptions = {}): DevApiRuntime {
  const mergedEnv: EnvMap = { ...process.env, ...env };
  const paths = resolveDevPaths(env.ANYMATH_DEV_DIR ? env : mergedEnv, cwd);
  const externalDeliveryEnabled = isDevExternalDeliveryEnabled(mergedEnv);
  const externalValue = (key: string, fallback = ''): string =>
    externalDeliveryEnabled ? envString(mergedEnv, key) || fallback : fallback;

  const notesDir = resolveNotesDir(mergedEnv, cwd);
  const initialHomeworkPath = resolveInitialHomeworkPath(mergedEnv, cwd);
  const starterBankPath = resolveStarterBankPath(mergedEnv, cwd);
  const textbooksPath = resolveTextbooksPath(mergedEnv, cwd);
  const appUrl = envString(mergedEnv, 'APP_URL');

  let contextPromise: Promise<DevApiContext> | null = null;
  let attemptCounter = 0;
  let closing = false;
  let closePromise: Promise<void> | null = null;

  async function createContext(): Promise<DevApiContext> {
    mkdirSync(paths.dataDir, { recursive: true });
    mkdirSync(paths.uploadDir, { recursive: true });

    const releaseLock = acquireDevDbLock(paths.rootDir);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseLock();
    };

    let sql: ManagedSqlClient | null = null;
    let app: AnyMathApp | null = null;
    let background: BackgroundServicesHandle | null = null;

    try {
      // PGlite is dev-only and heavy: load it lazily so Vite config evaluation stays fast.
      const { PGlite } = await import('@electric-sql/pglite');
      const db = new PGlite(paths.dataDir);
      const dbSql = createPgliteSql(db);
      sql = dbSql;
      await db.waitReady;

      const adminSecret = envString(mergedEnv, 'ADMIN_SECRET') || DEV_ADMIN_SECRET;
      const tutorSecret = mergedEnv.TUTOR_SECRET;
      const signingSecret =
        envString(mergedEnv, 'MEDIA_SIGNING_SECRET') ||
        adminSecret ||
        (typeof tutorSecret === 'string' ? tutorSecret : '');
      const storage = createStorage({
        uploadDir: paths.uploadDir,
        isDev: true,
        signingSecret,
        s3Endpoint: externalDeliveryEnabled ? envString(mergedEnv, 'S3_ENDPOINT') : '',
        s3Bucket: externalDeliveryEnabled ? envString(mergedEnv, 'S3_BUCKET') : '',
        s3AccessKeyId: externalDeliveryEnabled ? envString(mergedEnv, 'S3_ACCESS_KEY_ID') : '',
        s3SecretAccessKey: externalDeliveryEnabled
          ? envString(mergedEnv, 'S3_SECRET_ACCESS_KEY')
          : '',
        s3Region: externalDeliveryEnabled
          ? envString(mergedEnv, 'S3_REGION') || 'us-east-1'
          : 'us-east-1',
        s3Prefix: externalDeliveryEnabled ? envString(mergedEnv, 'S3_PREFIX') : '',
        s3VirtualHostedStyle:
          externalDeliveryEnabled &&
          envString(mergedEnv, 'S3_VIRTUAL_HOSTED_STYLE').trim() === 'true',
      });

      const smtpPort = externalValue('SMTP_PORT');
      const createdApp = createApp({
        sql: dbSql,
        adminSecret,
        tutorSecret,
        ocrWorkerSecret: envString(mergedEnv, 'OCR_WORKER_SECRET') || DEV_OCR_WORKER_SECRET,
        telegramBotToken: externalValue('TELEGRAM_BOT_TOKEN'),
        telegramBotHandle: externalValue('TELEGRAM_BOT_HANDLE'),
        telegramBotMode: externalValue('TELEGRAM_BOT_MODE', 'polling'),
        telegramWebhookSecret: externalValue('TELEGRAM_WEBHOOK_SECRET'),
        telegramAiBaseUrl: externalValue('TELEGRAM_AI_BASE_URL'),
        telegramAiApiKey: externalValue('TELEGRAM_AI_API_KEY'),
        telegramAiModel: externalValue('TELEGRAM_AI_MODEL'),
        telegramLoginClientId: externalValue('TELEGRAM_LOGIN_CLIENT_ID'),
        telegramLoginClientSecret: externalValue('TELEGRAM_LOGIN_CLIENT_SECRET'),
        appUrl,
        fetchImpl: externalDeliveryEnabled ? globalThis.fetch : createBlockedFetch(),
        storage,
        uploadDir: paths.uploadDir,
        smtpHost: externalValue('SMTP_HOST'),
        smtpPort,
        smtpUser: externalValue('SMTP_USER'),
        smtpPass: externalDeliveryEnabled
          ? envString(mergedEnv, 'SMTP_PASS') || envString(mergedEnv, 'MAIL_PASSWORD')
          : '',
        smtpFrom: externalValue('SMTP_FROM'),
        notesDir,
        includeBundledNotes: true,
        initialHomeworkPath,
        starterBankPath,
        textbooksPath,
        isDev: true,
        logger,
      });
      app = createdApp;

      // Dev initialization already seeds the bank via seedDevPlatform.
      await createdApp.ensureInitialized();
      if (closing) {
        throw new Error('Dev API runtime closed during startup');
      }

      const activeBackground = startBackgroundServices({
        app: createdApp,
        sql: dbSql,
        logger,
        appUrl,
        jobWorkerIntervalMs,
        reminderIntervalMs,
        runRemindersImmediately,
        startTelegramPolling: externalDeliveryEnabled,
      });
      background = activeBackground;
      // Vite shares its process with other HTTP handlers that require native Responses.
      const listener = getRequestListener(createdApp.fetch, { overrideGlobalObjects: false });
      let contextClosePromise: Promise<void> | null = null;
      const context: DevApiContext = {
        sql: dbSql,
        app: createdApp,
        listener,
        paths,
        externalDeliveryEnabled,
        background: activeBackground,
        close() {
          if (contextClosePromise) return contextClosePromise;
          contextClosePromise = (async () => {
            try {
              await activeBackground.stop();
            } finally {
              try {
                await dbSql.end();
              } catch {
                // closing a broken/aborted PGlite instance must not keep the lock held
              } finally {
                release();
              }
            }
          })();
          return contextClosePromise;
        },
      };

      logger.info('dev_api_ready', {
        rootDir: paths.rootDir,
        dataDir: paths.dataDir,
        uploadDir: paths.uploadDir,
        externalDeliveryEnabled,
      });
      return context;
    } catch (error) {
      if (background) {
        await background.stop();
      } else if (app) {
        await app.telegramBot.stopPolling().catch(() => {});
        await app.whiteboardHub.closeAll().catch(() => {});
        await app.chatHub.closeAll().catch(() => {});
      }
      if (sql) {
        await sql.end().catch(() => {});
      }
      release();
      throw error;
    }
  }

  function ensure(): Promise<DevApiContext> {
    if (closing) {
      return Promise.reject(new Error('Dev API runtime is closed'));
    }
    if (contextPromise) return contextPromise;
    const attemptId = ++attemptCounter;
    const next = createContext()
      .then(async (context) => {
        if (!closing) return context;
        await context.close();
        throw new Error('Dev API runtime closed during startup');
      })
      .catch((error) => {
        if (attemptCounter === attemptId) contextPromise = null;
        throw error;
      });
    contextPromise = next;
    return next;
  }

  function close(): Promise<void> {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      const pending = contextPromise;
      if (!pending) return;
      try {
        const context = await pending;
        await context.close();
      } catch {
        // Failed creation already released its lock and closed its SQL instance.
      }
    })();
    return closePromise;
  }

  return {
    paths,
    externalDeliveryEnabled,
    ensure,
    close,
    isClosed: () => closing,
  };
}

export function devApiPlugin(env: Record<string, string | undefined>): Plugin {
  let closeRuntime: DevApiRuntime['close'] | undefined;
  return {
    name: 'anymath-dev-api',
    apply: 'serve',
    async closeServer() {
      // The HTTP close event cannot await async work. Hold Vite teardown until the DB unlocks.
      await closeRuntime?.();
    },
    async configureServer(server: ViteDevServer) {
      const mergedEnv: EnvMap = { ...process.env, ...env };
      const logger = createLogger({ service: 'dev-api' });
      const runtime = createDevApiRuntime({ env, logger });
      closeRuntime = runtime.close;
      const notesDir = resolveNotesDir(mergedEnv);
      const textbooksPath = resolveTextbooksPath(mergedEnv);

      const eagerInit = runtime.ensure();
      void eagerInit.catch((error: unknown) => {
        logger.error('dev_api_eager_init_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });

      const contentSync = createDebouncedContentSync({
        debounceMs: WATCHER_DEBOUNCE_MS,
        onSyncTextbooks: async () => {
          const { sql, app } = await runtime.ensure();
          await app.ensureInitialized();
          const tbResult = await syncTextbooks({ sql, textbooksPath });
          logger.info('dev_textbooks_synced', { upserted: tbResult.upserted });
        },
        onSyncNotes: async () => {
          const { sql, app } = await runtime.ensure();
          await app.ensureInitialized();
          const result = await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
          if (result.inserted || result.updated || result.deleted) {
            logger.info('dev_notes_synced', {
              inserted: result.inserted,
              updated: result.updated,
              deleted: result.deleted,
            });
          }
        },
        onError: (error, kind) => {
          logger.error('dev_content_sync_failed', {
            kind,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      });

      attachContentWatcher(server.watcher, {
        notesDir,
        textbooksPath,
        contentSync,
        isReady: () => !runtime.isClosed(),
      });
      const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

      server.httpServer?.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
        const pathname = new URL(req.url || '/', 'http://local').pathname;
        if (matchChatWsPath(pathname)) {
          void (async () => {
            try {
              const { sql, app } = await runtime.ensure();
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
              logger.error('dev_chat_ws_error', {
                error: error instanceof Error ? error.message : String(error),
              });
              socket.destroy();
            }
          })();
          return;
        }

        const wsBoardId = matchWhiteboardWsPath(pathname);
        if (!wsBoardId) return;

        void (async () => {
          try {
            const { sql, app } = await runtime.ensure();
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
            logger.error('dev_whiteboard_ws_error', {
              error: error instanceof Error ? error.message : String(error),
            });
            socket.destroy();
          }
        })();
      });

      server.httpServer?.once('close', () => {
        contentSync.dispose();
        wss.close();
        void runtime.close().catch((error: unknown) => {
          logger.error('dev_api_close_failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      });

      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const pathname = new URL(req.url || '/', 'http://local').pathname;
        if (pathname !== '/api' && !pathname.startsWith('/api/') && !pathname.startsWith('/.well-known/')) {
          return next();
        }
        try {
          const { listener } = await runtime.ensure();
          await listener(req, res);
        } catch (e) {
          logger.error('dev_api_request_failed', {
            error: e instanceof Error ? e.message : String(e),
          });
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Ошибка сервера. Проверьте подключение базы и настройки.' }));
          }
        }
      });

      // Wait for the initial attempt before Vite starts accepting requests so a healthy
      // dev server already reports /api/health ready without any API traffic. A failed
      // attempt is logged and retried on the next ensure() call/request.
      await eagerInit.catch(() => {});
    },
  };
}
