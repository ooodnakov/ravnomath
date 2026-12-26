import { seedStarterBankIfEmpty } from './modules/bank-seed.ts';
import { createMediaStorageCleanupHandler, MEDIA_STORAGE_CLEANUP_QUEUE } from './modules/media.ts';
import { enqueueDueReminders } from './modules/reminders.ts';
import type {
  AnyMathApp,
  AppLogger,
  FetchLike,
  JobWorkerHandle,
  SqlClient,
} from './types.ts';

export const DEFAULT_JOB_WORKER_INTERVAL_MS = 10_000;
export const DEFAULT_REMINDER_INTERVAL_MS = 15 * 60 * 1000;
export const DEV_EXTERNAL_DELIVERY_ENV = 'DEV_EXTERNAL_DELIVERY';

export function isDevExternalDeliveryEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return /^(?:1|true)$/i.test(String(env[DEV_EXTERNAL_DELIVERY_ENV] ?? '').trim());
}

/**
 * Fetch implementation for isolated local dev. Internal helpers that default to
 * `globalThis.fetch` (or process.env credentials) can be passed this guard so an
 * accidental fallback fails loudly instead of contacting a real integration.
 */
export function createBlockedFetch(
  reason = 'External delivery is disabled in local development. Set DEV_EXTERNAL_DELIVERY=1 to enable it.',
): FetchLike {
  return async () => {
    throw new Error(`${reason} Blocked request`);
  };
}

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

export interface StartBackgroundServicesOptions {
  app: AnyMathApp;
  sql?: SqlClient;
  logger?: AppLogger;
  appUrl?: string;
  jobWorkerIntervalMs?: number;
  reminderIntervalMs?: number;
  startJobWorker?: boolean;
  startReminders?: boolean;
  runRemindersImmediately?: boolean;
  startTelegramPolling?: boolean;
}

export interface BackgroundServicesHandle {
  readonly stopped: boolean;
  runRemindersTick(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Shared production/dev background lifecycle: the media-retry job worker,
 * due-reminder scheduler, Telegram polling and WebSocket hub cleanup.
 */
export function startBackgroundServices({
  app,
  sql = app.deps.sql,
  logger = app.deps.logger,
  appUrl = app.deps.appUrl ?? '',
  jobWorkerIntervalMs = DEFAULT_JOB_WORKER_INTERVAL_MS,
  reminderIntervalMs = DEFAULT_REMINDER_INTERVAL_MS,
  startJobWorker = true,
  startReminders = true,
  runRemindersImmediately = false,
  startTelegramPolling = true,
}: StartBackgroundServicesOptions): BackgroundServicesHandle {
  let jobWorker: JobWorkerHandle | null = null;
  let reminderTimer: ReturnType<typeof setInterval> | null = null;
  let activeReminderTick: Promise<void> | null = null;
  let stopping = false;
  let stopped = false;
  let stopPromise: Promise<void> | null = null;

  async function executeRemindersTick(): Promise<void> {
    if (stopping) return;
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
    }
  }

  function runRemindersTick(): Promise<void> {
    if (stopping) return Promise.resolve();
    if (activeReminderTick) return activeReminderTick;
    activeReminderTick = executeRemindersTick().finally(() => {
      activeReminderTick = null;
    });
    return activeReminderTick;
  }

  if (startJobWorker) {
    jobWorker = app.deps.jobs.startWorker({
      intervalMs: jobWorkerIntervalMs,
      handlers: {
        [MEDIA_STORAGE_CLEANUP_QUEUE]: createMediaStorageCleanupHandler({
          sql,
          storage: app.deps.storage,
        }),
      },
    });
  }

  if (startReminders) {
    reminderTimer = setInterval(() => {
      void runRemindersTick();
    }, reminderIntervalMs);
    if (typeof reminderTimer.unref === 'function') reminderTimer.unref();
    if (runRemindersImmediately) {
      void runRemindersTick();
    }
  }

  if (startTelegramPolling) {
    void app.telegramBot.startPolling().catch((error: unknown) => {
      logger.error('telegram_polling_start_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  function stop(): Promise<void> {
    if (stopPromise) return stopPromise;
    stopped = true;
    stopping = true;
    stopPromise = (async () => {
      const draining = jobWorker?.stop();
      jobWorker = null;
      if (reminderTimer) {
        clearInterval(reminderTimer);
        reminderTimer = null;
      }
      await draining;
      if (activeReminderTick) {
        await activeReminderTick.catch(() => {});
      }
      await app.telegramBot.stopPolling().catch(() => {});
      await app.whiteboardHub.closeAll().catch(() => {});
      await app.chatHub.closeAll().catch(() => {});
    })();
    return stopPromise;
  }

  return {
    get stopped() {
      return stopped;
    },
    runRemindersTick,
    stop,
  };
}
