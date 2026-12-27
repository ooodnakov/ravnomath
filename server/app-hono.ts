import { randomUUID } from 'node:crypto';
import { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { runMigrations } from './migrate.ts';
import { createLogger } from './shared/logger.ts';
import { openApiDefaultHook, registerOpenApiDocs } from './shared/openapi.ts';
import { createStorage } from './shared/storage.ts';
import { createJobQueue } from './shared/jobs.ts';
import { createMailer } from './shared/mailer.ts';
import { checkAccess } from './shared/entitlements.ts';
import { rateLimit } from './shared/rate-limit.ts';
import { registerAnalyticsRoutes } from './modules/analytics.ts';
import { registerClientErrorRoutes } from './modules/client-errors.ts';
import { createAuthHelpers, registerAuthRoutes, seedDevPlatform } from './modules/auth.ts';
import { registerEmailVerificationRoutes } from './modules/email-verification.ts';
import { registerTelegramAuthRoutes } from './modules/telegram-auth.ts';
import { registerTelegramBotRoutes, resolveTelegramBotMode } from './modules/telegram-bot.ts';
import { registerCurriculumRoutes } from './modules/curriculum.ts';
import { registerGroupRoutes } from './modules/groups.ts';
import { registerLegacyRoutes } from './modules/legacy.ts';
import { seedInitialContent } from './modules/content-seed.ts';
import { registerPublicSubmit } from './modules/public-submit.ts';
import { registerPublicCatalog } from './modules/public-catalog.ts';
import { registerMediaRoutes } from './modules/media.ts';
import { registerReviewRoutes } from './modules/review.ts';
import { registerMasteryRoutes } from './modules/mastery.ts';
import { registerExamVariantRoutes } from './modules/exam-variants.ts';
import { registerNotificationRoutes } from './modules/notifications.ts';
import { createChatHub, MAX_CHAT_TOTAL_UPLOAD_BYTES, registerChatRoutes, setChatHubForSql } from './modules/chat.ts';
import { registerBankRoutes } from './modules/bank.ts';
import { registerLessonNotesRoutes } from './modules/lesson-notes.ts';
import { registerOAuthRoutes } from './modules/oauth.ts';
import { registerOcrRoutes } from './modules/ocr.ts';
import { registerPushRoutes } from './modules/push.ts';
import { registerTextbooksRoutes } from './modules/textbooks.ts';
import { MAX_WHITEBOARD_SCENE_BYTES, registerWhiteboardRoutes } from './modules/whiteboards.ts';
import { createWhiteboardHub } from './modules/whiteboards-ws.ts';
import { handleMcpWebRequest } from './mcp.ts';
import type {
  AnyMathApp,
  AppDeps,
  AppEnv,
  AppLogger,
  AppModuleRegisterFn,
  FetchLike,
  JobQueue,
  Mailer,
  SqlClient,
  StorageProvider,
} from './types.ts';

export interface CreateAppOptions {
  sql: SqlClient;
  adminSecret?: string;
  tutorSecret?: string;
  ocrWorkerSecret?: string;
  telegramBotToken?: string;
  telegramBotHandle?: string;
  telegramBotMode?: string;
  telegramWebhookSecret?: string;
  telegramAiBaseUrl?: string;
  telegramAiApiKey?: string;
  telegramAiModel?: string;
  telegramLoginClientId?: string;
  telegramLoginClientSecret?: string;
  appUrl?: string;
  fetchImpl?: FetchLike;
  telegramOidcTokenUrl?: string;
  telegramOidcJwksUrl?: string;
  publicSignupEnabled?: boolean;
  storage?: StorageProvider | null;
  uploadDir?: string;
  jobs?: JobQueue | null;
  mailer?: Mailer | null;
  smtpPass?: string;
  smtpHost?: string;
  smtpPort?: string | number;
  smtpUser?: string;
  smtpFrom?: string;
  logger?: AppLogger;
  isDev?: boolean;
  notesDir?: string;
  includeBundledNotes?: boolean;
  initialHomeworkPath?: string;
  starterBankPath?: string;
  textbooksPath?: string;
  modules?: AppModuleRegisterFn[];
}

export function redactRequestPath(rawPath: string): string {
  return rawPath.replace(
    /^(\/api(?:\/media)?\/qr\/)([^/]+)(\/.*)?$/i,
    (_match, prefix: string, _token: string, suffix: string | undefined) => `${prefix}[redacted]${suffix || ''}`,
  );
}

export function registerModule(
  app: AnyMathApp,
  registerFn: AppModuleRegisterFn,
  customDeps: AppDeps | null = null,
): AnyMathApp {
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
  ocrWorkerSecret = process.env.OCR_WORKER_SECRET,
  telegramBotToken = process.env.TELEGRAM_BOT_TOKEN,
  telegramBotHandle = process.env.TELEGRAM_BOT_HANDLE,
  telegramBotMode = process.env.TELEGRAM_BOT_MODE,
  telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET,
  telegramAiBaseUrl = process.env.TELEGRAM_AI_BASE_URL,
  telegramAiApiKey = process.env.TELEGRAM_AI_API_KEY,
  telegramAiModel = process.env.TELEGRAM_AI_MODEL,
  telegramLoginClientId = process.env.TELEGRAM_LOGIN_CLIENT_ID,
  telegramLoginClientSecret = process.env.TELEGRAM_LOGIN_CLIENT_SECRET,
  appUrl = process.env.APP_URL,
  fetchImpl = globalThis.fetch,
  telegramOidcTokenUrl = undefined,
  telegramOidcJwksUrl = undefined,
  publicSignupEnabled = undefined,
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
  includeBundledNotes = false,
  initialHomeworkPath = undefined,
  starterBankPath = undefined,
  textbooksPath = undefined,
  modules = [],
}: CreateAppOptions): AnyMathApp {
  if (!sql) throw new Error('createApp requires a sql instance');

  const app = new OpenAPIHono<AppEnv>({ defaultHook: openApiDefaultHook }) as AnyMathApp;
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
  const chatHub = createChatHub({ sql, logger });
  setChatHubForSql(sql, chatHub);
  const resolvedJobs =
    jobs || createJobQueue({ sql, logger, telegramBotToken, mailer: resolvedMailer, appUrl, fetchImpl, chatHub });
  const auth = createAuthHelpers({ sql, adminSecret, tutorSecret });
  const whiteboardHub = createWhiteboardHub({ sql, logger });

  type InitStatus = 'pending' | 'initializing' | 'ready' | 'failed';
  let initPromise: Promise<void> | null = null;
  let initialized = false;
  let migrationsReady = false;
  let initStatus: InitStatus = 'pending';

  async function ensureInitialized(): Promise<void> {
    if (initialized) return;
    if (!initPromise) {
      initStatus = 'initializing';
      initPromise = (async () => {
        await runMigrations(sql, { logger });
        migrationsReady = true;
        await seedInitialContent(sql, { notesDir, includeBundledNotes, initialHomeworkPath, textbooksPath });
        if (isDev) {
          await seedDevPlatform(sql, { logger, starterBankPath });
        }
        initialized = true;
        initStatus = 'ready';
      })().catch((error: unknown) => {
        initPromise = null;
        initStatus = 'failed';
        throw error;
      });
    }
    await initPromise;
  }

  const deps: AppDeps = {
    sql,
    storage: resolvedStorage,
    jobs: resolvedJobs,
    mailer: resolvedMailer,
    logger,
    adminSecret,
    tutorSecret,
    ocrWorkerSecret,
    telegramBotToken,
    telegramBotHandle,
    telegramBotMode: resolveTelegramBotMode(telegramBotMode),
    telegramWebhookSecret,
    ...(telegramAiBaseUrl !== undefined ? { telegramAiBaseUrl } : {}),
    ...(telegramAiApiKey !== undefined ? { telegramAiApiKey } : {}),
    ...(telegramAiModel !== undefined ? { telegramAiModel } : {}),
    telegramLoginClientId,
    telegramLoginClientSecret,
    appUrl,
    fetchImpl,
    ...(telegramOidcTokenUrl ? { telegramOidcTokenUrl } : {}),
    ...(telegramOidcJwksUrl ? { telegramOidcJwksUrl } : {}),
    ...(typeof publicSignupEnabled === 'boolean' ? { publicSignupEnabled } : {}),
    ...(starterBankPath !== undefined ? { starterBankPath } : {}),
    isDev,
    auth,
    whiteboardHub,
    chatHub,
    checkAccess,
    runMigrations,
    ensureInitialized,
  };

  app.deps = deps;
  app.whiteboardHub = whiteboardHub;
  app.chatHub = chatHub;
  app.ensureInitialized = ensureInitialized;
  app.registerModule = (registerFn: AppModuleRegisterFn) => registerModule(app, registerFn, deps);

  // Body size limits: 16 MB for media uploads, 22 MB for chat multipart uploads, 2 MB for OCR worker,
  // 1 KB for client error beacons (enforced in client-errors.ts), 512 KB for JSON API
  const jsonBodyLimit = bodyLimit({
    maxSize: 512 * 1024,
    onError: (c) => c.json({ error: 'Слишком большое тело запроса' }, 413),
  });
  const uploadBodyLimit = bodyLimit({
    maxSize: 16 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Размер файла не должен превышать 15 МБ' }, 413),
  });
  const chatUploadBodyLimit = bodyLimit({
    maxSize: MAX_CHAT_TOTAL_UPLOAD_BYTES + 2 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Общий размер вложений не должен превышать 20 МБ' }, 413),
  });
  const ocrWorkerBodyLimit = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Слишком большое тело OCR-ответа' }, 413),
  });
  const whiteboardSceneBodyLimit = bodyLimit({
    maxSize: MAX_WHITEBOARD_SCENE_BYTES,
    onError: (c) => c.json({ error: 'Сцена доски превышает допустимый размер (6 МБ)' }, 413),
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
      path: redactRequestPath(c.req.path),
      status: c.res.status,
      durationMs: Date.now() - start,
    });
  });

  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    const method = c.req.method;
    const contentType = (c.req.header('content-type') || '').trim().toLowerCase();
    if (method === 'POST' && (p === '/api/media/upload' || /^\/api\/media\/qr\/[^/]+\/upload$/.test(p))) {
      return uploadBodyLimit(c, next);
    }
    if (
      method === 'POST' &&
      (p === '/api/chat/messages' || /^\/api\/chat\/groups\/[^/]+\/broadcast$/.test(p)) &&
      /^multipart\/form-data(?:\s*;|$)/.test(contentType)
    ) {
      return chatUploadBodyLimit(c, next);
    }
    if (p.startsWith('/api/worker/ocr/')) {
      return ocrWorkerBodyLimit(c, next);
    }
    if (method === 'PUT' && /^\/api\/whiteboards\/[^/]+\/scene$/.test(p)) {
      return whiteboardSceneBodyLimit(c, next);
    }
    if (method === 'POST' && p === '/api/client-errors') return next();
    if (p === '/api/mcp') return next();
    return jsonBodyLimit(c, next);
  });

  // Health check (lightweight DB, migration readiness, and storage check; sanitized for public access)
  app.get('/api/health', async (c) => {
    let dbOk = false;
    try {
      await sql`SELECT 1 AS ok`;
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const storageHealth = await resolvedStorage.checkHealth();
    const startupReady = migrationsReady && initialized && initStatus === 'ready';
    const ok = dbOk && Boolean(storageHealth.ok) && startupReady;

    return c.json(
      {
        ok,
        runtime: typeof globalThis.Bun !== 'undefined' ? 'bun' : 'node',
        db: dbOk ? 'ok' : 'error',
        migrations: {
          ready: migrationsReady,
          status: initStatus,
        },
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

  // Ensure migrations & seeds are ready for all other /api/* routes, then resolve actor.
  // Health checks and client error beacons are public and must not touch the database.
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/health' || c.req.path === '/api/client-errors') return next();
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
      jobs: resolvedJobs,
      appUrl,
    });
  });

  // Register core domain modules
  registerAuthRoutes(app, deps);
  registerEmailVerificationRoutes(app, deps);
  registerTelegramAuthRoutes(app, deps);
  registerCurriculumRoutes(app, deps);
  registerPublicCatalog(app, deps);
  registerLegacyRoutes(app, deps, notesDir);
  registerPublicSubmit(app, deps);
  registerMediaRoutes(app, deps);
  registerReviewRoutes(app, deps);
  registerMasteryRoutes(app, deps);
  registerExamVariantRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerChatRoutes(app, deps);
  registerAnalyticsRoutes(app, deps);
  registerClientErrorRoutes(app, deps);
  registerBankRoutes(app, deps);
  registerLessonNotesRoutes(app, deps);
  const telegramBot = registerTelegramBotRoutes(app, deps);
  deps.telegramBot = telegramBot;
  app.telegramBot = telegramBot;
  registerGroupRoutes(app, deps);
  registerOAuthRoutes(app, deps);
  registerOcrRoutes(app, deps);
  registerPushRoutes(app, deps);
  registerTextbooksRoutes(app, deps);
  registerWhiteboardRoutes(app, deps);

  // Register any additional plugged-in feature modules
  for (const mod of modules) {
    registerModule(app, mod, deps);
  }

  // OpenAPI 3.1.0 schema (/api/openapi.json) & Scalar UI (/api/docs)
  registerOpenApiDocs(app, deps);

  app.notFound((c) => c.json({ error: 'Не найдено' }, 404));

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      if (error.res) return error.res;
      const message =
        error.status === 415
          ? 'Ожидается Content-Type: application/json'
          : error.status === 400
            ? 'Некорректные данные'
            : error.message || 'Ошибка запроса';
      return c.json({ error: message }, error.status);
    }
    const reqLogger = c.get('logger') || logger;
    reqLogger.error('api_error', {
      method: c.req.method,
      path: redactRequestPath(c.req.path),
      message: error?.message || String(error),
    });
    return c.json({ error: 'Ошибка сервера. Проверьте подключение базы и настройки.' }, 500);
  });

  return app;
}
