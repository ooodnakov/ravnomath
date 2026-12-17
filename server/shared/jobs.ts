import { randomUUID } from 'node:crypto';
import { buildSafeUrlButton, escapeHtml } from '../modules/telegram/api.ts';
import { ensureVapidConfig, sendWebPushNotification } from './web-push.ts';
import type {
  AppLogger,
  DbRow,
  EnqueueJobInput,
  FailJobOptions,
  FetchLike,
  JobClaimMatchOptions,
  JobHandler,
  JobQueue,
  JobRecord,
  JobWorkerHandle,
  Mailer,
  SqlClient,
  StartWorkerOptions,
} from '../types.ts';

export interface CreateJobQueueOptions {
  sql: SqlClient;
  logger?: AppLogger | null;
  telegramBotToken?: string;
  mailer?: Mailer | null;
  appUrl?: string;
  fetchImpl?: FetchLike;
}

export function createJobQueue({
  sql,
  logger = null,
  telegramBotToken = process.env.TELEGRAM_BOT_TOKEN,
  mailer = null,
  appUrl = process.env.APP_URL || '',
  fetchImpl = globalThis.fetch,
}: CreateJobQueueOptions): JobQueue {
  async function enqueueJob({
    queue,
    payload = {},
    runAt = null,
    maxAttempts = 5,
    sql: sqlOverride,
  }: EnqueueJobInput): Promise<JobRecord> {
    const db = sqlOverride || sql;
    const id = randomUUID();
    const runAtIso = runAt ? new Date(runAt).toISOString() : new Date().toISOString();
    const rows = await db<JobRecord>`
      INSERT INTO jobs (id, queue, payload, status, attempts, max_attempts, run_at)
      VALUES (${id}, ${queue}, ${JSON.stringify(payload)}::jsonb, 'pending', 0, ${maxAttempts}, ${runAtIso}::timestamptz)
      RETURNING *
    `;
    return rows[0];
  }

  async function recoverStaleLocks(): Promise<void> {
    const recovered = await sql<{ id: string; queue: string; status: string; payload: DbRow }>`
      UPDATE jobs
      SET status = CASE WHEN attempts < max_attempts THEN 'pending' ELSE 'failed' END,
          locked_at = NULL,
          claim_token = NULL,
          last_error = COALESCE(last_error, 'Worker lock expired')
      WHERE status = 'running'
        AND locked_at IS NOT NULL
        AND locked_at < now() - interval '5 minutes'
      RETURNING id, queue, status, payload
    `;
    const failedOcrJobs = recovered.filter(
      (job) => job.queue === 'ocr_homework' && job.status === 'failed',
    );
    if (!failedOcrJobs.length) return;

    const jobIds = failedOcrJobs.map((job) => String(job.id));
    const submissionIds = [
      ...new Set(
        failedOcrJobs
          .map((job) =>
            job.payload && typeof job.payload === 'object' && typeof job.payload.submissionId === 'string'
              ? job.payload.submissionId.trim()
              : '',
          )
          .filter(Boolean),
      ),
    ];

    try {
      if (submissionIds.length) {
        await sql`
          UPDATE submission_ocr_runs
          SET status = 'failed',
              claim_token = NULL,
              error = COALESCE(NULLIF(error, ''), 'Превышено время ожидания OCR-воркера'),
              completed_at = COALESCE(completed_at, now()),
              updated_at = now()
          WHERE status = 'processing'
            AND (
              job_id = ANY(${jobIds}::text[])
              OR (job_id IS NULL AND submission_id = ANY(${submissionIds}::text[]))
            )
        `;
      } else {
        await sql`
          UPDATE submission_ocr_runs
          SET status = 'failed',
              claim_token = NULL,
              error = COALESCE(NULLIF(error, ''), 'Превышено время ожидания OCR-воркера'),
              completed_at = COALESCE(completed_at, now()),
              updated_at = now()
          WHERE status = 'processing'
            AND job_id = ANY(${jobIds}::text[])
        `;
      }
    } catch {
      // submission_ocr_runs table may not exist on legacy schemas
    }
  }

  async function claimNextJob(queue: string | string[] | null = null): Promise<JobRecord | null> {
    await recoverStaleLocks();
    const claimToken = randomUUID();
    let rows: JobRecord[];
    if (Array.isArray(queue)) {
      if (queue.length === 0) return null;
      rows = await sql<JobRecord>`
        UPDATE jobs
        SET status = 'running', locked_at = now(), attempts = attempts + 1, claim_token = ${claimToken}
        WHERE id = (
          SELECT id FROM jobs
          WHERE status = 'pending'
            AND queue = ANY(${queue}::text[])
            AND run_at <= now()
            AND attempts < max_attempts
          ORDER BY run_at ASC, created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING *
      `;
    } else if (queue) {
      rows = await sql<JobRecord>`
        UPDATE jobs
        SET status = 'running', locked_at = now(), attempts = attempts + 1, claim_token = ${claimToken}
        WHERE id = (
          SELECT id FROM jobs
          WHERE status = 'pending'
            AND queue = ${queue}
            AND run_at <= now()
            AND attempts < max_attempts
          ORDER BY run_at ASC, created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING *
      `;
    } else {
      rows = await sql<JobRecord>`
        UPDATE jobs
        SET status = 'running', locked_at = now(), attempts = attempts + 1, claim_token = ${claimToken}
        WHERE id = (
          SELECT id FROM jobs
          WHERE status = 'pending'
            AND run_at <= now()
            AND attempts < max_attempts
          ORDER BY run_at ASC, created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING *
      `;
    }
    return rows[0] || null;
  }

  async function extendJobLock(id: string, options: JobClaimMatchOptions = {}): Promise<boolean> {
    const db = options.sql || sql;
    const hasToken = options.claimToken !== undefined && options.claimToken !== null;
    const tokenVal = hasToken ? String(options.claimToken) : '';
    const hasAttempt = typeof options.attempt === 'number' && Number.isInteger(options.attempt);
    const attemptVal = hasAttempt ? Number(options.attempt) : 0;
    const rows = await db<{ id: string }>`
      UPDATE jobs
      SET locked_at = now()
      WHERE id = ${id}
        AND status = 'running'
        AND (${!hasToken} OR (claim_token IS NOT NULL AND claim_token = ${tokenVal}))
        AND (${!hasAttempt} OR attempts = ${attemptVal})
      RETURNING id
    `;
    return rows.length > 0;
  }

  async function completeJob(id: string, options: JobClaimMatchOptions = {}): Promise<JobRecord | null> {
    const db = options.sql || sql;
    const hasToken = options.claimToken !== undefined && options.claimToken !== null;
    const tokenVal = hasToken ? String(options.claimToken) : '';
    const hasAttempt = typeof options.attempt === 'number' && Number.isInteger(options.attempt);
    const attemptVal = hasAttempt ? Number(options.attempt) : 0;
    const rows = await db<JobRecord>`
      UPDATE jobs
      SET status = 'done', locked_at = NULL, claim_token = NULL, last_error = NULL
      WHERE id = ${id}
        AND status = 'running'
        AND (${!hasToken} OR (claim_token IS NOT NULL AND claim_token = ${tokenVal}))
        AND (${!hasAttempt} OR attempts = ${attemptVal})
      RETURNING *
    `;
    return rows[0] || null;
  }

  async function failJob(
    id: string,
    errorMessage: unknown,
    { retryDelaySec = null, claimToken, attempt, sql: sqlOverride }: FailJobOptions = {},
  ): Promise<JobRecord | null> {
    const db = sqlOverride || sql;
    const hasToken = claimToken !== undefined && claimToken !== null;
    const tokenVal = hasToken ? String(claimToken) : '';
    const hasAttempt = typeof attempt === 'number' && Number.isInteger(attempt);
    const attemptVal = hasAttempt ? Number(attempt) : 0;
    const existing = await db<{ attempts: number; max_attempts: number; status: string; claim_token: string | null }>`
      SELECT attempts, max_attempts, status, claim_token FROM jobs WHERE id = ${id}
    `;
    if (!existing.length || existing[0].status !== 'running') return null;
    if (hasToken && (!existing[0].claim_token || existing[0].claim_token !== tokenVal)) return null;
    if (hasAttempt && Number(existing[0].attempts) !== attemptVal) return null;

    const { attempts, max_attempts: maxAttempts } = existing[0];
    const message = String(errorMessage || 'Unknown error').slice(0, 2000);
    if (attempts < maxAttempts) {
      const delaySec = retryDelaySec ?? Math.min(3600, 15 * 2 ** Math.max(0, attempts - 1));
      const nextRunAt = new Date(Date.now() + delaySec * 1000).toISOString();
      const rows = await db<JobRecord>`
        UPDATE jobs
        SET status = 'pending', locked_at = NULL, claim_token = NULL, last_error = ${message}, run_at = ${nextRunAt}::timestamptz
        WHERE id = ${id}
          AND status = 'running'
          AND (${!hasToken} OR (claim_token IS NOT NULL AND claim_token = ${tokenVal}))
          AND (${!hasAttempt} OR attempts = ${attemptVal})
        RETURNING *
      `;
      return rows[0] || null;
    }
    const rows = await db<JobRecord>`
      UPDATE jobs
      SET status = 'failed', locked_at = NULL, claim_token = NULL, last_error = ${message}
      WHERE id = ${id}
        AND status = 'running'
        AND (${!hasToken} OR (claim_token IS NOT NULL AND claim_token = ${tokenVal}))
        AND (${!hasAttempt} OR attempts = ${attemptVal})
      RETURNING *
    `;
    return rows[0] || null;
  }

  async function handleTelegramNotify(payload: DbRow): Promise<void> {
    if (!telegramBotToken) return;
    let chatId: string | null = payload?.telegramId || null;
    if (!chatId && payload?.userId) {
      const rows = await sql<{ telegram_id: string | null; active: boolean }>`
        SELECT telegram_id, active
        FROM users
        WHERE id = ${payload.userId}
        LIMIT 1
      `;
      if (!rows.length || rows[0].active === false) return;
      chatId = rows[0]?.telegram_id || null;
    }
    if (!chatId) return;
    const titleRaw = typeof payload?.title === 'string' ? payload.title.trim() : '';
    const bodyRaw = typeof payload?.body === 'string' ? payload.body.trim() : '';
    const parts: string[] = [];
    if (titleRaw) parts.push(`<b>${escapeHtml(titleRaw)}</b>`);
    if (bodyRaw) parts.push(escapeHtml(bodyRaw));

    const rawUrl = typeof payload?.url === 'string' ? payload.url.trim() : '';
    const rawLink = typeof payload?.link === 'string' ? payload.link.trim() : '';
    const cleanBase = String(appUrl || '').trim().replace(/\/+$/, '');
    const url =
      rawUrl ||
      (/^https?:\/\//i.test(rawLink)
        ? rawLink
        : rawLink && cleanBase
          ? `${cleanBase}${rawLink.startsWith('/') ? rawLink : `/${rawLink}`}`
          : '');
    const ctaLabel =
      typeof payload?.ctaLabel === 'string' && payload.ctaLabel.trim()
        ? payload.ctaLabel.trim()
        : 'Открыть';
    const urlButton = url ? buildSafeUrlButton(ctaLabel, url) : null;

    if (url && !urlButton && !titleRaw.includes(url) && !bodyRaw.includes(url)) {
      parts.push(escapeHtml(url));
    }

    const text = parts.join('\n\n') || 'Уведомление от Математика';
    const response = await fetchImpl(`https://api.telegram.org/bot${telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(urlButton ? { reply_markup: { inline_keyboard: [[urlButton]] } } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 403) {
      logger?.warn?.('telegram_notify_blocked', { userId: payload?.userId || null });
      return;
    }
    if (!response.ok) {
      throw new Error(`Telegram API ${response.status}`);
    }
  }

  async function handleSendEmail(payload: DbRow): Promise<void> {
    if (!mailer?.enabled) return;
    if (!payload?.to || !payload?.subject || !payload?.text) return;
    await mailer.sendMail({
      to: String(payload.to),
      subject: String(payload.subject),
      text: String(payload.text),
      html: payload.html ? String(payload.html) : undefined,
    });
  }

  async function handleWebPush(payload: DbRow): Promise<void> {
    const userId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
    if (!userId) return;

    const subs = await sql<{
      id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
      failed_count: number;
    }>`
      SELECT ps.id, ps.endpoint, ps.p256dh, ps.auth, ps.failed_count
      FROM push_subscriptions ps
      JOIN users u ON u.id = ps.user_id
      WHERE ps.user_id = ${userId}
        AND u.active = true
      ORDER BY ps.created_at DESC
      LIMIT 10
    `;
    if (!subs.length) return;

    const vapid = await ensureVapidConfig({ sql });
    const pushPayload = {
      title: String(payload.title || 'Математика').slice(0, 140),
      body: String(payload.body || '').slice(0, 400),
      url: String(payload.url || payload.link || '/').slice(0, 500),
      kind: String(payload.kind || 'notification').slice(0, 80),
      tag: String(payload.tag || payload.kind || 'anymath').slice(0, 80),
      ...(payload.notificationId ? { notificationId: payload.notificationId } : {}),
    };

    let sent = 0;
    let gone = 0;
    const errors: string[] = [];

    for (const sub of subs) {
      const result = await sendWebPushNotification({
        subscription: sub,
        payload: pushPayload,
        vapid,
        fetchImpl,
      });

      if (result.ok) {
        sent += 1;
        await sql`
          UPDATE push_subscriptions
          SET last_used_at = now(), failed_count = 0
          WHERE id = ${sub.id}
        `;
      } else if (result.gone) {
        gone += 1;
        await sql`DELETE FROM push_subscriptions WHERE id = ${sub.id}`;
      } else {
        const nextFail = Number(sub.failed_count || 0) + 1;
        if (nextFail >= 5) {
          await sql`DELETE FROM push_subscriptions WHERE id = ${sub.id}`;
        } else {
          await sql`
            UPDATE push_subscriptions
            SET failed_count = ${nextFail}
            WHERE id = ${sub.id}
          `;
        }
        errors.push(result.error || `HTTP ${result.status}`);
        logger?.warn?.('web_push_delivery_failed', {
          userId,
          subscriptionId: sub.id,
          status: result.status,
          error: result.error,
        });
      }
    }

    if (sent === 0 && gone === 0 && errors.length > 0) {
      throw new Error(`Web Push delivery failed: ${errors[0]}`);
    }
  }

  const defaultHandlers: Record<string, JobHandler> = {
    telegram_notify: handleTelegramNotify,
    send_email: handleSendEmail,
    web_push: handleWebPush,
  };

  async function processNext(customHandlers: Record<string, JobHandler> = {}): Promise<JobRecord | null> {
    const handlers: Record<string, JobHandler> = { ...defaultHandlers, ...customHandlers };
    const handledQueues = Object.keys(handlers);
    const job = await claimNextJob(handledQueues);
    if (!job) return null;
    const handler = handlers[job.queue];
    const claimOpts = { claimToken: job.claim_token ?? null, attempt: job.attempts };
    if (!handler) {
      return failJob(job.id, `Unknown job queue: ${job.queue}`, claimOpts);
    }
    try {
      await handler(job.payload, job);
      return await completeJob(job.id, claimOpts);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger?.warn?.('job_failed', { jobId: job.id, queue: job.queue, error: msg });
      return failJob(job.id, msg, claimOpts);
    }
  }

  function startWorker({ intervalMs = 5000, handlers = {} }: StartWorkerOptions = {}): JobWorkerHandle {
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void (async () => {
        try {
          while (await processNext(handlers)) {
            // drain due jobs
          }
        } catch (error) {
          logger?.error?.('job_worker_error', {
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          busy = false;
        }
      })();
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    return {
      stop: () => clearInterval(timer),
    };
  }

  return {
    enqueueJob,
    claimNextJob,
    extendJobLock,
    completeJob,
    failJob,
    processNext,
    startWorker,
  };
}
