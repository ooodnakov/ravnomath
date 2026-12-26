import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ViteDevServer } from 'vite';
import {
  attachContentWatcher,
  createDebouncedContentSync,
  createDevApiRuntime,
  devApiPlugin,
  resolveDevPaths,
  type ContentWatcherLike,
  type DevApiRuntime,
} from '../dev/dev-api.ts';
import { MEDIA_STORAGE_CLEANUP_QUEUE } from '../server/modules/media.ts';
import {
  createBlockedFetch,
  isDevExternalDeliveryEnabled,
  startBackgroundServices,
} from '../server/runtime.ts';
import type { AnyMathApp, AppLogger, SqlClient } from '../server/types.ts';
import { createTestContentFixtures, type TestContentFixtures } from './helpers/fixtures.ts';

process.env.NODE_ENV = 'test';

const EXTERNAL_ENV_KEYS = [
  'UPLOAD_DIR',
  'DEV_EXTERNAL_DELIVERY',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_HANDLE',
  'TELEGRAM_BOT_MODE',
  'TELEGRAM_WEBHOOK_SECRET',
  'TELEGRAM_AI_BASE_URL',
  'TELEGRAM_AI_API_KEY',
  'TELEGRAM_AI_MODEL',
  'TELEGRAM_LOGIN_CLIENT_ID',
  'TELEGRAM_LOGIN_CLIENT_SECRET',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'MAIL_PASSWORD',
  'SMTP_FROM',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_REGION',
  'S3_PREFIX',
  'S3_VIRTUAL_HOSTED_STYLE',
] as const;

type EnvKey = (typeof EXTERNAL_ENV_KEYS)[number];

function snapshotEnv(keys: readonly EnvKey[]): () => void {
  const snapshot = new Map<string, string | undefined>();
  for (const key of keys) snapshot.set(key, process.env[key]);
  return () => {
    for (const [key, value] of snapshot) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function makeLogger(): {
  logger: AppLogger;
  events: Array<{ level: string; event: string; meta?: Record<string, unknown> }>;
} {
  const events: Array<{ level: string; event: string; meta?: Record<string, unknown> }> = [];
  const make = (extra: Record<string, unknown> = {}): AppLogger => ({
    info(event, meta) {
      events.push({ level: 'info', event, meta: { ...extra, ...meta } });
    },
    warn(event, meta) {
      events.push({ level: 'warn', event, meta: { ...extra, ...meta } });
    },
    error(event, meta) {
      events.push({ level: 'error', event, meta: { ...extra, ...meta } });
    },
    child(childMeta = {}) {
      return make({ ...extra, ...childMeta });
    },
  });
  return { logger: make(), events };
}

function fixtureEnv(fixtures: TestContentFixtures): Record<string, string> {
  return {
    CONTENT_DIR: fixtures.rootDir,
    NOTES_DIR: fixtures.notesDir,
    STARTER_BANK_PATH: fixtures.starterBankPath,
    INITIAL_HOMEWORK_PATH: fixtures.initialHomeworkPath,
    TEXTBOOKS_PATH: fixtures.textbooksPath,
  };
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitFor timed out');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('dev external delivery accepts raw and normalized explicit opt-in', () => {
  expect(isDevExternalDeliveryEnabled({})).toBe(false);
  expect(isDevExternalDeliveryEnabled({ DEV_EXTERNAL_DELIVERY: '' })).toBe(false);
  expect(isDevExternalDeliveryEnabled({ DEV_EXTERNAL_DELIVERY: 'true' })).toBe(true);
  expect(isDevExternalDeliveryEnabled({ DEV_EXTERNAL_DELIVERY: '0' })).toBe(false);
  expect(isDevExternalDeliveryEnabled({ DEV_EXTERNAL_DELIVERY: '1' })).toBe(true);
  expect(isDevExternalDeliveryEnabled({ DEV_EXTERNAL_DELIVERY: ' 1 ' })).toBe(true);
});

test('resolveDevPaths honors ANYMATH_DEV_DIR and isolates uploads by default', () => {
  const cwd = path.resolve('/tmp/anymath-path-test');
  const defaultPaths = resolveDevPaths({}, cwd);
  expect(defaultPaths.rootDir).toBe(path.join(cwd, '.dev'));
  expect(defaultPaths.dataDir).toBe(path.join(cwd, '.dev', 'pgdata'));
  expect(defaultPaths.uploadDir).toBe(path.join(cwd, '.dev', 'uploads'));

  const customPaths = resolveDevPaths(
    { ANYMATH_DEV_DIR: 'e2e-data', UPLOAD_DIR: 'e2e-uploads' },
    cwd,
  );
  expect(customPaths.rootDir).toBe(path.join(cwd, 'e2e-data'));
  expect(customPaths.dataDir).toBe(path.join(cwd, 'e2e-data', 'pgdata'));
  expect(customPaths.uploadDir).toBe(path.join(cwd, 'e2e-uploads'));

  const customDefaultUpload = resolveDevPaths({ ANYMATH_DEV_DIR: 'e2e-data' }, cwd);
  expect(customDefaultUpload.uploadDir).toBe(path.join(cwd, 'e2e-data', 'uploads'));
});

test('createDebouncedContentSync still syncs notes and retries a failed textbooks sync', async () => {
  const calls: string[] = [];
  const errors: string[] = [];
  let failTextbooks = true;
  const sync = createDebouncedContentSync({
    debounceMs: 50,
    retryMs: 25,
    onSyncTextbooks: async () => {
      calls.push('textbooks');
      if (failTextbooks) throw new Error('textbooks boom');
    },
    onSyncNotes: async () => {
      calls.push('notes');
    },
    onError: (error, kind) => {
      errors.push(`${kind}:${error instanceof Error ? error.message : String(error)}`);
    },
  });

  sync.schedule('textbooks');
  sync.schedule('notes');
  await sync.flush();

  expect(calls).toEqual(['textbooks', 'notes']);
  expect(errors).toEqual(['textbooks:textbooks boom']);

  // Real short timers exercise the actual debounce/retry scheduling path.
  failTextbooks = false;
  await waitFor(() => calls.filter((call) => call === 'textbooks').length >= 2, 1_000);
  await delay(60);
  expect(calls).toEqual(['textbooks', 'notes', 'textbooks']);
  expect(errors).toEqual(['textbooks:textbooks boom']);

  sync.dispose();
  sync.schedule('textbooks');
  await delay(60);
  expect(calls).toEqual(['textbooks', 'notes', 'textbooks']);
});

interface FakeWatcher extends ContentWatcherLike {
  added: string[];
  listeners: Map<string, Array<(filePath: string) => void>>;
  emit(event: string, filePath: string): void;
}

function createFakeWatcher(): FakeWatcher {
  const added: string[] = [];
  const listeners = new Map<string, Array<(filePath: string) => void>>();
  return {
    added,
    listeners,
    add(paths: string | string[]) {
      added.push(...(Array.isArray(paths) ? paths : [paths]));
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return this;
    },
    emit(event, filePath) {
      for (const listener of listeners.get(event) ?? []) listener(filePath);
    },
  };
}

test('attachContentWatcher schedules textbook and notes syncs only for relevant paths', () => {
  const watcher = createFakeWatcher();
  const scheduled: string[] = [];
  const notesDir = path.resolve('/tmp/anymath-watch/notes');
  const textbooksPath = path.resolve('/tmp/anymath-watch/textbooks.json');
  attachContentWatcher(watcher, {
    notesDir,
    textbooksPath,
    contentSync: {
      schedule(kind) {
        scheduled.push(kind);
      },
    },
  });

  expect(watcher.added).toEqual([notesDir, textbooksPath]);
  watcher.emit('change', textbooksPath);
  watcher.emit('add', path.join(notesDir, '01-intro', 'lesson.md'));
  watcher.emit('change', path.join(notesDir, '01-intro', 'lesson.txt'));
  watcher.emit('change', path.join(notesDir, '..', 'elsewhere.md'));
  expect(scheduled).toEqual(['textbooks', 'notes']);
});

test('startBackgroundServices runs media worker/reminders and stops cleanly', async () => {
  const { logger } = makeLogger();
  let workerOptions: { intervalMs?: number; handlers?: Record<string, unknown> } | undefined;
  let workerStopped = 0;
  let pollingStarted = 0;
  let pollingStopped = 0;
  let whiteboardClosed = 0;
  let chatClosed = 0;
  let sqlCalls = 0;
  const sql = (async () => {
    sqlCalls += 1;
    return [];
  }) as unknown as SqlClient;

  const fakeApp = {
    deps: {
      sql,
      jobs: {
        startWorker(options: { intervalMs?: number; handlers?: Record<string, unknown> }) {
          workerOptions = options;
          return {
            stop() {
              workerStopped += 1;
            },
          };
        },
      },
      storage: {
        async delete() {
          return false;
        },
      },
      mailer: { enabled: false },
      logger,
      appUrl: 'http://localhost:8095',
    },
    telegramBot: {
      async startPolling() {
        pollingStarted += 1;
      },
      async stopPolling() {
        pollingStopped += 1;
      },
    },
    whiteboardHub: {
      async closeAll() {
        whiteboardClosed += 1;
      },
    },
    chatHub: {
      async closeAll() {
        chatClosed += 1;
      },
    },
  } as unknown as AnyMathApp;

  const handle = startBackgroundServices({
    app: fakeApp,
    jobWorkerIntervalMs: 50,
    reminderIntervalMs: 1_000,
    startTelegramPolling: false,
  });

  expect(workerOptions?.intervalMs).toBe(50);
  expect(Object.keys(workerOptions?.handlers ?? {})).toEqual([MEDIA_STORAGE_CLEANUP_QUEUE]);
  expect(pollingStarted).toBe(0);

  await handle.runRemindersTick();
  expect(sqlCalls).toBeGreaterThanOrEqual(2);

  await handle.stop();
  await handle.stop();
  expect(workerStopped).toBe(1);
  expect(whiteboardClosed).toBe(1);
  expect(chatClosed).toBe(1);
  expect(pollingStopped).toBe(1);
  expect(handle.stopped).toBe(true);

  const pollingHandle = startBackgroundServices({
    app: fakeApp,
    startJobWorker: false,
    startReminders: false,
    startTelegramPolling: true,
  });
  await Promise.resolve();
  expect(pollingStarted).toBe(1);
  await pollingHandle.stop();
  expect(pollingStopped).toBe(2);
});

test('isolated dev runtime honors ANYMATH_DEV_DIR, health readiness, reminders, media worker and cleanup', async () => {
  const fixtures = createTestContentFixtures('anymath-dev-runtime-');
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'anymath-dev-e2e-'));
  const restoreEnv = snapshotEnv(EXTERNAL_ENV_KEYS);
  process.env.TELEGRAM_BOT_TOKEN = 'real-telegram-token-should-not-leak';
  process.env.TELEGRAM_BOT_HANDLE = '@real_bot';
  process.env.TELEGRAM_BOT_MODE = 'webhook';
  process.env.TELEGRAM_AI_BASE_URL = 'https://ai.example.org';
  process.env.TELEGRAM_AI_API_KEY = 'real-ai-key';
  process.env.TELEGRAM_LOGIN_CLIENT_ID = 'real-client';
  process.env.TELEGRAM_LOGIN_CLIENT_SECRET = 'real-client-secret';
  process.env.SMTP_HOST = 'smtp.example.org';
  process.env.SMTP_USER = 'mailer@example.org';
  process.env.SMTP_PASS = 'real-smtp-password';
  process.env.SMTP_FROM = 'Математика <noreply@example.org>';
  process.env.S3_ENDPOINT = 'https://s3.example.org';
  process.env.S3_BUCKET = 'real-bucket';
  process.env.S3_ACCESS_KEY_ID = 'real-access-key';
  process.env.S3_SECRET_ACCESS_KEY = 'real-secret-key';
  delete process.env.DEV_EXTERNAL_DELIVERY;

  const { logger } = makeLogger();
  let runtime: DevApiRuntime | null = null;
  try {
    const devDir = path.join(tempRoot, 'isolated-dev');
    runtime = createDevApiRuntime({
      env: {
        ...fixtureEnv(fixtures),
        ANYMATH_DEV_DIR: devDir,
        APP_URL: 'http://localhost:5173',
        DEV_EXTERNAL_DELIVERY: '0',
      },
      logger,
      jobWorkerIntervalMs: 20,
      reminderIntervalMs: 25,
      runRemindersImmediately: false,
    });
    expect(runtime.externalDeliveryEnabled).toBe(false);
    expect(runtime.paths.rootDir).toBe(devDir);
    expect(runtime.paths.dataDir).toBe(path.join(devDir, 'pgdata'));
    expect(runtime.paths.uploadDir).toBe(path.join(devDir, 'uploads'));

    // Eager setup completes directly; /api/health is already 200 without any API traffic.
    const context = await runtime.ensure();
    expect(existsSync(context.paths.dataDir)).toBe(true);
    expect(existsSync(context.paths.uploadDir)).toBe(true);

    const lockFile = path.join(devDir, 'db.lock');
    expect(readFileSync(lockFile, 'utf8')).toBe(String(process.pid));

    const health = await context.app.fetch(new Request('http://localhost/api/health'));
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as {
      ok: boolean;
      migrations: { ready: boolean; status: string };
      storage: { ok: boolean; driver: string };
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.migrations).toEqual({ ready: true, status: 'ready' });
    expect(healthJson.storage.driver).toBe('local');
    expect(context.app.deps.appUrl).toBe('http://localhost:5173');

    // Real integrations stay isolated even when process.env carries credentials.
    expect(context.app.deps.mailer.enabled).toBe(false);
    expect(context.app.deps.storage.driver).toBe('local');
    expect(context.app.deps.storage.rootDir).toBe(context.paths.uploadDir);
    expect(context.app.deps.telegramBotToken).toBe('');
    expect(context.app.telegramBot.isPolling()).toBe(false);
    const telegramConfig = await context.app.fetch(
      new Request('http://localhost/api/auth/telegram/config'),
    );
    expect(await telegramConfig.json()).toEqual({
      enabled: false,
      botNotificationsEnabled: false,
    });
    await expect(
      context.app.deps.fetchImpl('https://api.telegram.org/botsecret/sendMessage'),
    ).rejects.toThrow(/Blocked request/);

    // Reminder scheduler runs due-reminder scans and creates in-app notifications.
    const dueAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await context.sql`
      INSERT INTO assignments (
        id, student_id, homework_id, teacher_id, title_override, due_at,
        max_attempts, status, show_answers_after_review
      )
      VALUES (
        'dev-runtime-reminder', 'dev-student-1', 'initial-homework-01', 'dev-teacher', '',
        ${dueAt}::timestamptz, 3, 'todo', true
      )
    `;
    await waitFor(async () => {
      const rows = await context.sql`
        SELECT id FROM notifications
        WHERE user_id = 'dev-student-1' AND kind = 'deadline_24h'
        LIMIT 1
      `;
      return rows.length > 0;
    });

    // Queue worker includes the retryable media storage cleanup handler.
    const cleanupJob = await context.app.deps.jobs.enqueueJob({
      queue: MEDIA_STORAGE_CLEANUP_QUEUE,
      payload: { storageKey: 'missing/dev-runtime-file.bin' },
    });
    await waitFor(async () => {
      const rows = await context.sql`SELECT status FROM jobs WHERE id = ${cleanupJob.id}`;
      return rows[0]?.status === 'done';
    });

    let pollingStops = 0;
    let whiteboardCloses = 0;
    let chatCloses = 0;
    const originalStopPolling = context.app.telegramBot.stopPolling.bind(context.app.telegramBot);
    context.app.telegramBot.stopPolling = async () => {
      pollingStops += 1;
      await originalStopPolling();
    };
    const originalWhiteboardClose = context.app.whiteboardHub.closeAll.bind(
      context.app.whiteboardHub,
    );
    context.app.whiteboardHub.closeAll = async () => {
      whiteboardCloses += 1;
      await originalWhiteboardClose();
    };
    const originalChatClose = context.app.chatHub.closeAll.bind(context.app.chatHub);
    context.app.chatHub.closeAll = async () => {
      chatCloses += 1;
      await originalChatClose();
    };

    await runtime.close();
    await runtime.close();
    expect(runtime.isClosed()).toBe(true);
    expect(pollingStops).toBe(1);
    expect(whiteboardCloses).toBe(1);
    expect(chatCloses).toBe(1);
    expect(existsSync(lockFile)).toBe(false);

    await expect(context.sql`SELECT 1 AS ok`).rejects.toThrow();
  } finally {
    await runtime?.close().catch(() => {});
    restoreEnv();
    rmSync(tempRoot, { recursive: true, force: true });
    fixtures.cleanup();
  }
});

test('DEV_EXTERNAL_DELIVERY=1 opts into real integrations and polling configuration', async () => {
  const fixtures = createTestContentFixtures('anymath-dev-external-');
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'anymath-dev-external-'));
  const restoreEnv = snapshotEnv(EXTERNAL_ENV_KEYS);
  const { logger } = makeLogger();
  let runtime: DevApiRuntime | null = null;
  try {
    runtime = createDevApiRuntime({
      env: {
        ...fixtureEnv(fixtures),
        ANYMATH_DEV_DIR: path.join(tempRoot, 'dev'),
        DEV_EXTERNAL_DELIVERY: '1',
        TELEGRAM_BOT_TOKEN: '',
        TELEGRAM_BOT_MODE: 'webhook',
        TELEGRAM_LOGIN_CLIENT_ID: 'oidc-client',
        TELEGRAM_LOGIN_CLIENT_SECRET: 'oidc-secret',
        SMTP_HOST: 'smtp.example.org',
        SMTP_USER: 'mailer@example.org',
        SMTP_PASS: 'smtp-pass',
        SMTP_FROM: 'Математика <noreply@example.org>',
      },
      logger,
      jobWorkerIntervalMs: 60_000,
      reminderIntervalMs: 60_000,
      runRemindersImmediately: false,
    });
    expect(runtime.externalDeliveryEnabled).toBe(true);
    const context = await runtime.ensure();
    expect(context.externalDeliveryEnabled).toBe(true);
    expect(context.app.deps.fetchImpl).toBe(globalThis.fetch);
    expect(context.app.deps.mailer.enabled).toBe(true);
    expect(context.app.deps.telegramBotMode).toBe('webhook');
    expect(context.app.telegramBot.mode).toBe('webhook');

    const telegramConfig = await context.app.fetch(
      new Request('http://localhost/api/auth/telegram/config'),
    );
    expect(await telegramConfig.json()).toEqual({
      enabled: true,
      botNotificationsEnabled: false,
    });
    await runtime.close();
  } finally {
    await runtime?.close().catch(() => {});
    restoreEnv();
    rmSync(tempRoot, { recursive: true, force: true });
    fixtures.cleanup();
  }
});

test('dev runtime retries failed creation, releases locks on failure, and reclaims after success', async () => {
  const fixtures = createTestContentFixtures('anymath-dev-retry-');
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'anymath-dev-retry-'));
  const restoreEnv = snapshotEnv(EXTERNAL_ENV_KEYS);
  delete process.env.DEV_EXTERNAL_DELIVERY;
  const { logger } = makeLogger();
  let runtime: DevApiRuntime | null = null;
  try {
    const devDir = path.join(tempRoot, 'dev');
    mkdirSync(devDir, { recursive: true });
    const lockFile = path.join(devDir, 'db.lock');
    writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
    const badBankPath = path.join(tempRoot, 'starter-bank.json');
    writeFileSync(badBankPath, '{ definitely not json', 'utf8');

    runtime = createDevApiRuntime({
      env: {
        ...fixtureEnv(fixtures),
        STARTER_BANK_PATH: badBankPath,
        ANYMATH_DEV_DIR: devDir,
      },
      logger,
      jobWorkerIntervalMs: 60_000,
      reminderIntervalMs: 60_000,
      runRemindersImmediately: false,
    });

    // A live CLI/dev lock makes creation fail; retrying must not reuse a rejected promise.
    await expect(runtime.ensure()).rejects.toThrow(/БД занята процессом/);
    expect(existsSync(lockFile)).toBe(true);
    expect(readFileSync(lockFile, 'utf8')).toBe(String(process.pid));
    await expect(runtime.ensure()).rejects.toThrow(/БД занята процессом/);

    unlinkSync(lockFile);

    // Startup failure after taking the lock releases the lock and closes the DB.
    await expect(runtime.ensure()).rejects.toThrow();
    expect(existsSync(lockFile)).toBe(false);

    // Fix the fixture and retry the same runtime: fresh creation succeeds.
    writeFileSync(badBankPath, readFileSync(fixtures.starterBankPath, 'utf8'), 'utf8');
    const context = await runtime.ensure();
    expect(readFileSync(lockFile, 'utf8')).toBe(String(process.pid));
    const health = await context.app.fetch(new Request('http://localhost/api/health'));
    expect(health.status).toBe(200);
    await runtime.close();
    expect(existsSync(lockFile)).toBe(false);
  } finally {
    await runtime?.close().catch(() => {});
    restoreEnv();
    rmSync(tempRoot, { recursive: true, force: true });
    fixtures.cleanup();
  }
});

test('devApiPlugin eagerly initializes under ANYMATH_DEV_DIR and cleans up on close', async () => {
  const fixtures = createTestContentFixtures('anymath-dev-plugin-');
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'anymath-dev-plugin-'));
  const restoreEnv = snapshotEnv(EXTERNAL_ENV_KEYS);
  delete process.env.DEV_EXTERNAL_DELIVERY;
  let httpServer: EventEmitter | null = null;
  const devDir = path.join(tempRoot, 'plugin-dev');
  const lockFile = path.join(devDir, 'db.lock');
  try {
    const env = {
      ...fixtureEnv(fixtures),
      ANYMATH_DEV_DIR: devDir,
    };
    const watcher = createFakeWatcher();
    httpServer = new EventEmitter();
    const middlewares: Array<(req: unknown, res: unknown, next: () => void) => unknown> = [];
    const fakeServer = {
      watcher,
      httpServer,
      middlewares: {
        use(fn: (req: unknown, res: unknown, next: () => void) => unknown) {
          middlewares.push(fn);
        },
      },
    } as unknown as ViteDevServer;

    const plugin = devApiPlugin(env);
    expect(plugin.name).toBe('anymath-dev-api');
    expect(plugin.apply).toBe('serve');
    const configureServer = plugin.configureServer as unknown as (
      server: ViteDevServer,
    ) => Promise<void>;
    const nativeResponse = globalThis.Response;
    await configureServer(fakeServer);
    expect(globalThis.Response).toBe(nativeResponse);

    // configureServer awaited the eager startup: DB, uploads and lock exist before any API request.
    expect(middlewares).toHaveLength(1);
    expect(watcher.added).toEqual([
      path.resolve(fixtures.notesDir),
      path.resolve(fixtures.textbooksPath),
    ]);
    expect(watcher.listeners.get('change')?.length).toBe(1);
    expect(existsSync(path.join(devDir, 'pgdata'))).toBe(true);
    expect(existsSync(path.join(devDir, 'uploads'))).toBe(true);
    expect(readFileSync(lockFile, 'utf8')).toBe(String(process.pid));

    httpServer.emit('close');
    const closeServer = plugin.closeServer as () => Promise<void>;
    await closeServer();
    expect(existsSync(lockFile)).toBe(false);
  } finally {
    if (httpServer && existsSync(lockFile)) {
      httpServer.emit('close');
      await waitFor(() => !existsSync(lockFile), 2_000).catch(() => {});
    }
    restoreEnv();
    rmSync(tempRoot, { recursive: true, force: true });
    fixtures.cleanup();
  }
});

test('createBlockedFetch rejects without touching global fetch', async () => {
  const blocked = createBlockedFetch('Disabled');
  await expect(blocked('https://api.telegram.org/botsecret/sendMessage')).rejects.toThrow(
    /^Disabled Blocked request$/,
  );
});
