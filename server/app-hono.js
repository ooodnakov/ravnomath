import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { runMigrations } from './migrate.js';
import { createLogger } from './shared/logger.js';
import { createStorage } from './shared/storage.js';
import { createJobQueue } from './shared/jobs.js';
import { createMailer } from './shared/mailer.js';
import { checkAccess } from './shared/entitlements.js';
import { rateLimit } from './shared/rate-limit.js';
import { createAuthHelpers, registerAuthRoutes, seedDevPlatform } from './modules/auth.js';
import { registerEmailVerificationRoutes } from './modules/email-verification.js';
import { registerTelegramAuthRoutes } from './modules/telegram-auth.js';
import { registerTelegramBotRoutes } from './modules/telegram-bot.js';
import { registerCurriculumRoutes } from './modules/curriculum.js';
import { registerGroupRoutes } from './modules/groups.js';
import { registerLegacyRoutes, seedInitialContent } from './modules/legacy.js';
import { registerMediaRoutes } from './modules/media.js';
import { registerReviewRoutes } from './modules/review.js';
import { registerMasteryRoutes } from './modules/mastery.js';
import { registerNotificationRoutes } from './modules/notifications.js';
import { registerBankRoutes } from './modules/bank.js';
import { registerLessonNotesRoutes } from './modules/lesson-notes.js';
import { registerOAuthRoutes } from './modules/oauth.js';
import { registerPushRoutes } from './modules/push.js';
import { handleMcpWebRequest } from './mcp.js';

export function registerModule(app, registerFn, customDeps = null) {
  const deps = customDeps || app.deps;
  if (typeof registerFn !== 'function') {
    throw new Error('registerModule expects a function (app, deps) => void');
  }
  registerFn(app, deps);
  return app;
}

export function createApp({
  sql,
  adminSecret = process.env.ADMIN_SECRET,
  tutorSecret = process.env.TUTOR_SECRET,
  telegramBotToken = process.env.TELEGRAM_BOT_TOKEN,
  telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET,
  telegramLoginClientId = process.env.TELEGRAM_LOGIN_CLIENT_ID,
  telegramLoginClientSecret = process.env.TELEGRAM_LOGIN_CLIENT_SECRET,
  appUrl = process.env.APP_URL,
  fetchImpl = globalThis.fetch,
  telegramOidcTokenUrl = undefined,
  telegramOidcJwksUrl = undefined,
  storage = null,
  uploadDir = undefined,
  jobs = null,
  mailer = null,
  smtpPass = process.env.SMTP_PASS || process.env.MAIL_PASSWORD,
  smtpHost = process.env.SMTP_HOST,
  smtpPort = process.env.SMTP_PORT,
  smtpUser = process.env.SMTP_USER,
  smtpFrom = process.env.SMTP_FROM,
  logger = createLogger({ service: 'anymath' }),
  isDev = false,
  notesDir = undefined,
  modules = [],
} = {}) {
  if (!sql) throw new Error('createApp requires a sql instance');

  const app = new Hono();
  const startedAt = Date.now();
  const resolvedStorage =
    storage ||
    createStorage({
      uploadDir,
      isDev,
      signingSecret: process.env.MEDIA_SIGNING_SECRET || adminSecret || tutorSecret,
    });
  const resolvedMailer =
    mailer ||
    createMailer({
      host: smtpHost,
      port: smtpPort ? Number(smtpPort) : undefined,
      user: smtpUser,
      pass: smtpPass,
      from: smtpFrom,
      logger,
    });
  const resolvedJobs =
    jobs || createJobQueue({ sql, logger, telegramBotToken, mailer: resolvedMailer, fetchImpl });
  const auth = createAuthHelpers({ sql, adminSecret, tutorSecret });

  let initPromise = null;
  let initialized = false;

  async function ensureInitialized() {
    if (initialized) return;
    if (!initPromise) {
      initPromise = (async () => {
        await runMigrations(sql, { logger });
        await seedInitialContent(sql, { notesDir });
        if (isDev) {
          await seedDevPlatform(sql, { logger });
        }
        initialized = true;
      })().catch((error) => {
        initPromise = null;
        throw error;
      });
    }
    await initPromise;
  }

  const deps = {
    sql,
    storage: resolvedStorage,
    jobs: resolvedJobs,
    mailer: resolvedMailer,
    logger,
    adminSecret,
    tutorSecret,
    telegramBotToken,
    telegramWebhookSecret,
    telegramLoginClientId,
    telegramLoginClientSecret,
    appUrl,
    fetchImpl,
    ...(telegramOidcTokenUrl ? { telegramOidcTokenUrl } : {}),
    ...(telegramOidcJwksUrl ? { telegramOidcJwksUrl } : {}),
    isDev,
    auth,
    checkAccess,
    runMigrations,
    ensureInitialized,
  };

  app.deps = deps;
  app.ensureInitialized = ensureInitialized;
  app.registerModule = (registerFn) => registerModule(app, registerFn, deps);

  // Body size limits: 16 MB for media uploads, 200 KB for MCP, 512 KB for JSON API
  const jsonBodyLimit = bodyLimit({
    maxSize: 512 * 1024,
    onError: (c) => c.json({ error: 'Слишком большое тело запроса' }, 413),
  });
  const uploadBodyLimit = bodyLimit({
    maxSize: 16 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Размер файла не должен превышать 15 МБ' }, 413),
  });
  const mcpLimiter = rateLimit({ windowMs: 60_000, max: 180 });

  // Request ID, no-store on API, body size limits, and structured access logging
  app.use('/api/*', async (c, next) => {
    const requestId = c.req.header('x-request-id') || randomUUID();
    const start = Date.now();
    c.set('requestId', requestId);
    c.set('logger', logger.child({ requestId }));
    c.header('X-Request-Id', requestId);
    c.header('Cache-Control', 'no-store');
    await next();
    c.get('logger').info('http_request', {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - start,
    });
  });

  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/api/media/upload' || /^\/api\/media\/qr\/[^/]+\/upload$/.test(p)) {
      return uploadBodyLimit(c, next);
    }
    if (p === '/api/mcp') return next();
    return jsonBodyLimit(c, next);
  });

  // Health check (lightweight DB + storage check; sanitized for public access)
  app.get('/api/health', async (c) => {
    let dbOk = false;
    try {
      await sql`SELECT 1 AS ok`;
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const storageHealth = await resolvedStorage.checkHealth();
    const ok = dbOk && Boolean(storageHealth.ok);

    return c.json(
      {
        ok,
        runtime: typeof globalThis.Bun !== 'undefined' ? 'bun' : 'node',
        db: dbOk ? 'ok' : 'error',
        storage: {
          ok: Boolean(storageHealth.ok),
          driver: storageHealth.driver || 'unknown',
          ...(storageHealth.engine ? { engine: storageHealth.engine } : {}),
        },
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      },
      ok ? 200 : 503,
    );
  });

  // Ensure migrations & seeds are ready for all other /api/* routes, then resolve actor
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/health') return next();
    await ensureInitialized();
    return auth.resolveActor(c, next);
  });

  // MCP Streamable HTTP endpoint (Web Standard transport: works on Bun & Node)
  app.all('/api/mcp', mcpLimiter, async (c) => {
    return handleMcpWebRequest({
      request: c.req.raw,
      sql,
      key: tutorSecret,
      storage: resolvedStorage,
      appUrl,
    });
  });

  // Register core domain modules
  registerAuthRoutes(app, deps);
  registerEmailVerificationRoutes(app, deps);
  registerTelegramAuthRoutes(app, deps);
  registerCurriculumRoutes(app, deps);
  registerLegacyRoutes(app, deps);
  registerMediaRoutes(app, deps);
  registerReviewRoutes(app, deps);
  registerMasteryRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerBankRoutes(app, deps);
  registerLessonNotesRoutes(app, deps);
  registerTelegramBotRoutes(app, deps);
  registerGroupRoutes(app, deps);
  registerOAuthRoutes(app, deps);
  registerPushRoutes(app, deps);

  // Register any additional plugged-in feature modules
  for (const mod of modules) {
    registerModule(app, mod, deps);
  }

  app.notFound((c) => c.json({ error: 'Не найдено' }, 404));

  app.onError((error, c) => {
    const reqLogger = c.get('logger') || logger;
    reqLogger.error('api_error', {
      method: c.req.method,
      path: c.req.path,
      message: error?.message || String(error),
    });
    return c.json({ error: 'Ошибка сервера. Проверьте подключение базы и настройки.' }, 500);
  });

  return app;
}
