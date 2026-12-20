import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createApp } from './app-hono.ts';
import { createPool, createSql } from './db.ts';
import { seedStarterBankIfEmpty } from './modules/bank-seed.ts';
import { authorizeChatWsRequest, matchChatWsPath, type ChatConnectionMeta, type ChatWsUser } from './modules/chat.ts';
import { createMediaStorageCleanupHandler, MEDIA_STORAGE_CLEANUP_QUEUE } from './modules/media.ts';
import { enqueueDueReminders } from './modules/reminders.ts';
import { authorizeWhiteboardWsRequest, matchWhiteboardWsPath } from './modules/whiteboards.ts';
import type { WhiteboardConnectionMeta, WhiteboardPeerUser, WhiteboardSceneData } from './modules/whiteboards-ws.ts';
import { isStaticAssetPath, renderHtmlForMode, resolveHostAction } from './shared/host-routing.ts';
import { createLogger } from './shared/logger.ts';
import type { AnyMathApp, AppLogger, JobWorkerHandle, SqlClient } from './types.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

const defaultLogger = createLogger({ service: 'anymath-server' });

export interface ServerStartupDeps {
  app: Pick<AnyMathApp, 'ensureInitialized'>;
  sql: SqlClient;
  logger: AppLogger;
  seedBank?: (sql: SqlClient) => Promise<{ seeded: boolean; inserted: number; total: number }>;
  onSuccess: () => void | Promise<void>;
  onFailure: (error: unknown) => void | Promise<void>;
}

/**
 * Runs startup migrations/seeds and invokes `onSuccess` only after initialization
 * succeeds, or logs and invokes `onFailure` so callers fail fast with a non-zero exit.
 */
export async function runServerStartup({
  app,
  sql,
  logger,
  seedBank = seedStarterBankIfEmpty,
  onSuccess,
  onFailure,
}: ServerStartupDeps): Promise<boolean> {
  try {
    await app.ensureInitialized();
    const bankSeed = await seedBank(sql);
    if (bankSeed.seeded && bankSeed.inserted > 0) {
      logger.info('starter_bank_seeded', { inserted: bankSeed.inserted, total: bankSeed.total });
    }
  } catch (error: unknown) {
    logger.error('startup_init_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    await onFailure(error);
    return false;
  }

  await onSuccess();
  return true;
}

function requireEnv(name: string, logger: AppLogger): string {
  const value = process.env[name];
  if (!value) {
    logger.error('startup_missing_env', { name });
    process.exit(1);
  }
  return value;
}

async function bootstrapMain(): Promise<void> {
  const logger = defaultLogger;
  const staticRoot = resolve(process.env.STATIC_DIR || 'dist');
  const indexHtmlPath = join(staticRoot, 'index.html');
  if (!existsSync(indexHtmlPath)) {
    logger.error('startup_missing_dist', { staticRoot });
    process.exit(1);
  }

  const landingHost = process.env.LANDING_HOST || '';
  const appUrl = process.env.APP_URL || '';
  const landingUrl = process.env.LANDING_URL || '';
  const supportEmail = process.env.SUPPORT_EMAIL || process.env.SMTP_USER || '';
  const telegramBotHandle = process.env.TELEGRAM_BOT_HANDLE || '';

  const indexHtmlRaw = readFileSync(indexHtmlPath, 'utf8');
  const htmlBuffers = {
    app: Buffer.from(
      renderHtmlForMode(indexHtmlRaw, {
        mode: 'app',
        appUrl,
        landingUrl,
        landingHost,
        supportEmail,
        telegramBotHandle,
      }),
      'utf8',
    ),
    landing: Buffer.from(
      renderHtmlForMode(indexHtmlRaw, {
        mode: 'landing',
        appUrl,
        landingUrl,
        landingHost,
        supportEmail,
        telegramBotHandle,
      }),
      'utf8',
    ),
  };

  const pool = createPool(requireEnv('DATABASE_URL', logger));
  const sql = createSql(pool);
  const app = createApp({
    sql,
    adminSecret: process.env.ADMIN_SECRET,
    tutorSecret: process.env.TUTOR_SECRET,
    telegramBotHandle,
    telegramBotMode: process.env.TELEGRAM_BOT_MODE,
    logger,
    isDev: false,
    includeBundledNotes: true,
  });

  function buildStaticResponse(method: string, filePath: string): Response {
    const type = MIME[extname(filePath)] || 'application/octet-stream';
    const stats = statSync(filePath);
    const isServiceWorker = basename(filePath) === 'sw.js';
    const immutable = !isServiceWorker && filePath.includes(`${sep}assets${sep}`);
    const headers: Record<string, string> = {
      'Content-Type': type,
      'Content-Length': String(stats.size),
      'Cache-Control': isServiceWorker
        ? 'no-cache'
        : immutable
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    };

    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }
    if (typeof globalThis.Bun !== 'undefined') {
      return new Response(globalThis.Bun.file(filePath), { status: 200, headers });
    }
    const webStream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream;
    return new Response(webStream, { status: 200, headers });
  }

  function buildHtmlResponse(method: string, mode: 'landing' | 'app'): Response {
    const buf = mode === 'landing' ? htmlBuffers.landing : htmlBuffers.app;
    const headers: Record<string, string> = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    };
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }
    return new Response(buf, { status: 200, headers });
  }

  function serveStatic(method: string, pathname: string, htmlMode: 'landing' | 'app' = 'app'): Response {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    const relative = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
    const filePath = join(staticRoot, relative);
    if (filePath !== staticRoot && !filePath.startsWith(`${staticRoot}${sep}`)) {
      return new Response('Forbidden', { status: 403 });
    }

    if (existsSync(filePath) && statSync(filePath).isFile()) {
      if (filePath === indexHtmlPath) {
        return buildHtmlResponse(method, htmlMode);
      }
      return buildStaticResponse(method, filePath);
    }

    // SPA routes: /admin, /notes, /assignments/* and non-asset paths (including dotted IDs)
    if (!isStaticAssetPath(decoded)) {
      return buildHtmlResponse(method, htmlMode);
    }

    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  async function handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const requestHost =
      request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
    const action = resolveHostAction({
      host: requestHost,
      pathname: url.pathname,
      search: url.search,
      landingHost,
      appUrl,
      landingUrl,
    });

    if (action.kind === 'api') {
      return app.fetch(request);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', {
        status: 405,
        headers: { Allow: 'GET, HEAD' },
      });
    }
    if (action.kind === 'redirect') {
      return new Response(null, {
        status: action.status,
        headers: {
          Location: action.location,
          'Cache-Control': 'no-cache',
        },
      });
    }
    if (action.kind === 'html') {
      return buildHtmlResponse(request.method, action.mode);
    }
    return serveStatic(request.method, url.pathname);
  }

  const port = Number(process.env.PORT || 8095);
  const host = process.env.HOST || '0.0.0.0';
  const REMINDER_INTERVAL_MS = 15 * 60 * 1000;
  let jobWorker: JobWorkerHandle | null = null;
  let reminderTimer: ReturnType<typeof setInterval> | null = null;
  let reminderBusy = false;
  let shuttingDown = false;
  let stopServer: () => Promise<void> = async () => {};

  async function runRemindersTick(): Promise<void> {
    if (shuttingDown || reminderBusy) return;
    reminderBusy = true;
    try {
      const summary = await enqueueDueReminders({
        sql,
        jobs: app.deps.jobs,
        mailer: app.deps.mailer,
        appUrl,
        logger,
      });
      if (summary.deadlineCount > 0 || summary.fsrsCount > 0) {
        logger.info('reminders_enqueued', { ...summary });
      }
    } catch (error) {
      logger.error('reminders_tick_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      reminderBusy = false;
    }
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      shuttingDown = true;
      logger.info('server_stopping', { signal });
      jobWorker?.stop();
      if (reminderTimer) {
        clearInterval(reminderTimer);
        reminderTimer = null;
      }
      await app.telegramBot.stopPolling().catch(() => {});
      await app.whiteboardHub.closeAll().catch(() => {});
      await app.chatHub.closeAll().catch(() => {});
      try {
        await stopServer();
      } finally {
        await pool.end().catch(() => {});
        process.exit(0);
      }
    });
  }

  await runServerStartup({
    app,
    sql,
    logger,
    onFailure: async () => {
      await stopServer().catch(() => {});
      await pool.end().catch(() => {});
      process.exit(1);
    },
    onSuccess: async () => {
      if (shuttingDown) return;

      if (typeof globalThis.Bun !== 'undefined') {
        type BunWsData =
          | {
              kind: 'whiteboard';
              boardId: string;
              user: WhiteboardPeerUser;
              scene: WhiteboardSceneData;
              version: number;
              meta?: WhiteboardConnectionMeta;
            }
          | {
              kind: 'chat';
              user: ChatWsUser;
              meta?: ChatConnectionMeta;
            };
        const server = globalThis.Bun.serve<BunWsData>({
          port,
          hostname: host,
          fetch: async (request, bunServer) => {
            const url = new URL(request.url);
            const isWsUpgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket';
            if (isWsUpgrade && matchChatWsPath(url.pathname)) {
              await app.ensureInitialized();
              const authResult = await authorizeChatWsRequest(sql, request.headers.get('cookie'));
              if (!authResult.ok) {
                return new Response(JSON.stringify({ error: authResult.error }), {
                  status: authResult.status,
                  headers: { 'Content-Type': 'application/json; charset=utf-8' },
                });
              }
              const upgraded = bunServer.upgrade(request, {
                data: {
                  kind: 'chat',
                  user: {
                    id: authResult.user.id,
                    fullName: authResult.user.full_name,
                    role: authResult.user.role,
                  },
                },
              });
              if (upgraded) {
                return undefined as unknown as Response;
              }
              return new Response('WebSocket upgrade failed', { status: 400 });
            }
            const wsBoardId = matchWhiteboardWsPath(url.pathname);
            if (wsBoardId && isWsUpgrade) {
              await app.ensureInitialized();
              const authResult = await authorizeWhiteboardWsRequest(
                sql,
                wsBoardId,
                request.headers.get('cookie'),
              );
              if (!authResult.ok) {
                return new Response(JSON.stringify({ error: authResult.error }), {
                  status: authResult.status,
                  headers: { 'Content-Type': 'application/json; charset=utf-8' },
                });
              }
              const upgraded = bunServer.upgrade(request, {
                data: {
                  kind: 'whiteboard',
                  boardId: wsBoardId,
                  user: {
                    id: authResult.user.id,
                    fullName: authResult.user.full_name,
                    role: authResult.user.role,
                  },
                  scene: authResult.scene,
                  version: authResult.version,
                },
              });
              if (upgraded) {
                return undefined as unknown as Response;
              }
              return new Response('WebSocket upgrade failed', { status: 400 });
            }
            return handleFetch(request);
          },
          websocket: {
            maxPayloadLength: 4 * 1024 * 1024,
            open(ws) {
              if (ws.data.kind === 'chat') {
                ws.data.meta = app.chatHub.join(ws.data.user, {
                  send: (data) => ws.send(data),
                  close: (code, reason) => ws.close(code, reason),
                });
                return;
              }
              ws.data.meta = app.whiteboardHub.join(
                ws.data.boardId,
                {
                  send: (data) => ws.send(data),
                  close: (code, reason) => ws.close(code, reason),
                },
                ws.data.user,
                { scene: ws.data.scene, version: ws.data.version },
              );
            },
            message(ws, message) {
              if (!ws.data.meta) return;
              const payload =
                typeof message === 'string'
                  ? message
                  : message instanceof Uint8Array
                    ? message
                    : new Uint8Array(message as ArrayBufferLike);
              if (ws.data.kind === 'chat') {
                app.chatHub.handleMessage(ws.data.meta, payload);
                return;
              }
              app.whiteboardHub.handleMessage(ws.data.meta, payload);
            },
            close(ws) {
              if (!ws.data.meta) return;
              if (ws.data.kind === 'chat') {
                app.chatHub.leave(ws.data.meta);
                ws.data.meta = undefined;
                return;
              }
              app.whiteboardHub.leave(ws.data.meta);
              ws.data.meta = undefined;
            },
          },
        });
        logger.info('server_started', { runtime: 'bun', host, port });
        stopServer = async () => {
          await server.stop(true);
        };
      } else {
        const { serve } = await import('@hono/node-server');
        const server = serve(
          {
            fetch: handleFetch,
            port,
            hostname: host,
          },
          () => {
            logger.info('server_started', { runtime: 'node', host, port });
          },
        );
        stopServer = () =>
          new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
          });
      }

      if (!shuttingDown) {
        jobWorker = app.deps.jobs.startWorker({
          intervalMs: 10_000,
          handlers: {
            [MEDIA_STORAGE_CLEANUP_QUEUE]: createMediaStorageCleanupHandler({
              sql: app.deps.sql,
              storage: app.deps.storage,
            }),
          },
        });
        reminderTimer = setInterval(() => {
          void runRemindersTick();
        }, REMINDER_INTERVAL_MS);
        if (typeof reminderTimer.unref === 'function') reminderTimer.unref();
        void app.telegramBot.startPolling().catch((error: unknown) => {
          logger.error('telegram_polling_start_failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    },
  });
}

const isMainModule =
  (import.meta as { main?: boolean }).main === true ||
  (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href);

if (isMainModule) {
  void bootstrapMain().catch((error: unknown) => {
    defaultLogger.error('startup_fatal', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });
}
