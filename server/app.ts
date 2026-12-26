import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createApp } from './app-hono.ts';
import { readConfig } from './shared/config.ts';
import { createPool, createSql } from './db.ts';
import { authorizeChatWsRequest, matchChatWsPath, type ChatConnectionMeta, type ChatWsUser } from './modules/chat.ts';
import { authorizeWhiteboardWsRequest, matchWhiteboardWsPath } from './modules/whiteboards.ts';
import type { WhiteboardConnectionMeta, WhiteboardPeerUser, WhiteboardSceneData } from './modules/whiteboards-ws.ts';
import { runServerStartup, startBackgroundServices, type BackgroundServicesHandle } from './runtime.ts';
import { isStaticAssetPath, renderHtmlForMode, resolveHostAction } from './shared/host-routing.ts';
import { createLogger } from './shared/logger.ts';
import type { AppLogger } from './types.ts';

export { runServerStartup };
export type { ServerStartupDeps } from './runtime.ts';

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

function requireEnv(name: string, logger: AppLogger): string {
  const value = process.env[name];
  if (!value) {
    logger.error('startup_missing_env', { name });
    process.exit(1);
  }
  return value;
}

async function bootstrapMain(): Promise<void> {
  const config = readConfig(process.env, 'production');
  // Existing adapters read these scalars from process.env. Keep the same canonical values.
  for (const key of ['PG_POOL_MAX', 'PUBLIC_SIGNUP_ENABLED', 'S3_VIRTUAL_HOSTED_STYLE', 'TELEGRAM_CHAT_NOTIFY_DELAY_SEC']) {
    process.env[key] = config[key];
  }
  const logger = defaultLogger;
  const staticRoot = resolve(config.STATIC_DIR);
  const indexHtmlPath = join(staticRoot, 'index.html');
  if (!existsSync(indexHtmlPath)) {
    logger.error('startup_missing_dist', { staticRoot });
    process.exit(1);
  }

  const landingHost = config.LANDING_HOST;
  const appUrl = config.APP_URL;
  const landingUrl = config.LANDING_URL;
  const supportEmail = config.SUPPORT_EMAIL || config.SMTP_USER;
  const telegramBotHandle = config.TELEGRAM_BOT_HANDLE;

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
    telegramBotMode: config.TELEGRAM_BOT_MODE,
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

  const port = Number(config.PORT);
  const host = config.HOST;
  let background: BackgroundServicesHandle | null = null;
  let shuttingDown = false;
  let stopServer: () => Promise<void> = async () => {};

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      shuttingDown = true;
      logger.info('server_stopping', { signal });
      const running = background;
      background = null;
      if (running) {
        await running.stop();
      } else {
        await app.telegramBot.stopPolling().catch(() => {});
        await app.whiteboardHub.closeAll().catch(() => {});
        await app.chatHub.closeAll().catch(() => {});
      }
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
        background = startBackgroundServices({
          app,
          sql,
          logger,
          appUrl,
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
