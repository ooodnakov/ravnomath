import { randomUUID } from 'node:crypto';
import { getChatHubForSql, type ChatHub } from '../modules/chat/ws.ts';
import { buildSafeUrlButton, escapeHtml, type InlineKeyboardButton } from '../modules/telegram/api.ts';
import { runInTx } from './http.ts';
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
  chatHub?: ChatHub | null;
}

export function createJobQueue({
  sql,
  logger = null,
  telegramBotToken = process.env.TELEGRAM_BOT_TOKEN,
  mailer = null,
  appUrl = process.env.APP_URL || '',
  fetchImpl = globalThis.fetch,
  chatHub = null,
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
    await runInTx(sql, async (txSql) => {
      const recovered = await txSql<{ id: string; queue: string; status: string; payload: DbRow }>`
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
      const failedOcrJobs = recovered.filter((job) => job.queue === 'ocr_homework' && job.status === 'failed');
      if (!failedOcrJobs.length) return;

      const ocrRunsTable = await txSql<{ relation: string | null }>`
        SELECT to_regclass('submission_ocr_runs')::text AS relation
      `;
      // submission_ocr_runs table may not exist on legacy schemas
      if (!ocrRunsTable[0]?.relation) return;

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

      if (submissionIds.length) {
        await txSql`
          UPDATE submission_ocr_runs
          SET status = 'failed',
              claim_token = NULL,
              error = COALESCE(NULLIF(error, ''), 'Превышено время ожидания OCR-воркера'),
              completed_at = COALESCE(completed_at, now()),
              updated_at = now()
          WHERE status IN ('queued', 'processing')
            AND (
              job_id = ANY(${jobIds}::text[])
              OR (job_id IS NULL AND submission_id = ANY(${submissionIds}::text[]))
            )
        `;
      } else {
        await txSql`
          UPDATE submission_ocr_runs
          SET status = 'failed',
              claim_token = NULL,
              error = COALESCE(NULLIF(error, ''), 'Превышено время ожидания OCR-воркера'),
              completed_at = COALESCE(completed_at, now()),
              updated_at = now()
          WHERE status IN ('queued', 'processing')
            AND job_id = ANY(${jobIds}::text[])
        `;
      }
    });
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
    const kind = typeof payload?.kind === 'string' ? payload.kind.trim() : '';
    const isChatNotify = kind === 'chat_message' || kind === 'group_chat_message' || kind === 'group_broadcast';
    const recipientUserId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
    const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : '';

    let resolvedGroupId: string | null =
      kind === 'group_chat_message' && typeof payload?.groupId === 'string' && payload.groupId.trim()
        ? payload.groupId.trim()
        : null;
    let resolvedPeerId: string | null =
      !resolvedGroupId && typeof payload?.peerId === 'string' && payload.peerId.trim() ? payload.peerId.trim() : null;

    if (isChatNotify && messageId) {
      const msgRows = await sql<{
        id: string;
        teacher_id: string | null;
        student_id: string | null;
        group_id: string | null;
        sender_id: string;
        read_at: string | Date | null;
        deleted_at: string | Date | null;
        created_at: string | Date;
      }>`
        SELECT id, teacher_id, student_id, group_id, sender_id, read_at, deleted_at, created_at
        FROM chat_messages
        WHERE id = ${messageId}
        LIMIT 1
      `;
      if (!msgRows.length || msgRows[0].deleted_at) {
        return;
      }
      const msg = msgRows[0];
      if (!msg.group_id && msg.read_at) {
        return;
      }
      if (msg.group_id) {
        resolvedGroupId = String(msg.group_id);
        resolvedPeerId = null;
        if (recipientUserId) {
          const readRows = await sql<{ last_read_at: string | Date }>`
            SELECT last_read_at
            FROM chat_group_reads
            WHERE group_id = ${resolvedGroupId} AND user_id = ${recipientUserId}
            LIMIT 1
          `;
          if (readRows.length > 0) {
            const lastReadMs = new Date(readRows[0].last_read_at).getTime();
            const createdMs = new Date(msg.created_at).getTime();
            if (Number.isFinite(lastReadMs) && Number.isFinite(createdMs) && lastReadMs >= createdMs) {
              return;
            }
          }
        }
      } else if (!resolvedPeerId) {
        resolvedPeerId = String(msg.sender_id);
      }

      const hub = chatHub ?? getChatHubForSql(sql);
      if (hub && recipientUserId) {
        const viewing = resolvedGroupId
          ? hub.isUserViewingConversation(recipientUserId, 'group', resolvedGroupId)
          : resolvedPeerId
            ? hub.isUserViewingConversation(recipientUserId, 'dm', resolvedPeerId)
            : false;
        if (viewing) {
          return;
        }
      }
    }

    let chatId: string | null = payload?.telegramId || null;
    if (!chatId && recipientUserId) {
      const rows = await sql<{ telegram_id: string | null; active: boolean }>`
        SELECT telegram_id, active
        FROM users
        WHERE id = ${recipientUserId}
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
    const cleanBase = String(appUrl || '')
      .trim()
      .replace(/\/+$/, '');
    const url =
      rawUrl ||
      (/^https?:\/\//i.test(rawLink)
        ? rawLink
        : rawLink && cleanBase
          ? `${cleanBase}${rawLink.startsWith('/') ? rawLink : `/${rawLink}`}`
          : '');
    const ctaLabel =
      typeof payload?.ctaLabel === 'string' && payload.ctaLabel.trim() ? payload.ctaLabel.trim() : 'Открыть';
    const urlButton = url ? buildSafeUrlButton(ctaLabel, url) : null;

    if (url && !urlButton && !titleRaw.includes(url) && !bodyRaw.includes(url)) {
      parts.push(escapeHtml(url));
    }

    const inlineRow: InlineKeyboardButton[] = [];
    if (isChatNotify) {
      const callbackData = resolvedGroupId
        ? `chat:replyg:${resolvedGroupId}`
        : resolvedPeerId
          ? `chat:reply:${resolvedPeerId}`
          : '';
      if (callbackData && Buffer.byteLength(callbackData, 'utf8') <= 64) {
        inlineRow.push({ text: 'Ответить', callback_data: callbackData });
      }
    }
    if (urlButton) {
      inlineRow.push(urlButton);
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
        ...(inlineRow.length > 0 ? { reply_markup: { inline_keyboard: [inlineRow] } } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 403) {
      logger?.warn?.('telegram_notify_blocked', { userId: recipientUserId || null });
      return;
    }
    if (!response.ok) {
      throw new Error(`Telegram API ${response.status}`);
    }

    if (isChatNotify && recipientUserId) {
      try {
        const resJson = (await response.json().catch(() => null)) as {
          ok?: unknown;
          result?: { message_id?: unknown };
        } | null;
        const tgMsgId =
          resJson?.ok && typeof resJson?.result?.message_id === 'number' && Number.isFinite(resJson.result.message_id)
            ? Math.trunc(resJson.result.message_id)
            : null;
        if (tgMsgId !== null) {
          await sql`
            INSERT INTO telegram_chat_message_links (
              telegram_chat_id,
              telegram_message_id,
              user_id,
              peer_id,
              group_id,
              chat_message_id
            )
            VALUES (
              ${String(chatId)},
              ${tgMsgId},
              ${recipientUserId},
              ${resolvedGroupId ? null : resolvedPeerId},
              ${resolvedGroupId},
              ${messageId || null}
            )
            ON CONFLICT (telegram_chat_id, telegram_message_id) DO NOTHING
          `;
        }
      } catch (err: unknown) {
        logger?.warn?.('telegram_chat_link_insert_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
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
    let running: Promise<void> | null = null;
    let stopped = false;
    const timer = setInterval(() => {
      if (running || stopped) return;
      running = (async () => {
        try {
          while (!stopped && (await processNext(handlers))) {
            // Drain due jobs, but don't claim another one during shutdown.
          }
        } catch (error) {
          logger?.error?.('job_worker_error', {
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          running = null;
        }
      })();
    }, intervalMs);
    timer.unref?.();
    return {
      stop() {
        stopped = true;
        clearInterval(timer);
        return running ?? undefined;
      },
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
