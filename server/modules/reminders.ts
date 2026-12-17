import { randomUUID } from 'node:crypto';
import type { AppLogger, DbRow, JobQueue, Mailer, SqlClient } from '../types.ts';
import { buildNotificationEmail } from '../shared/mailer.ts';
import { normalizeNotificationPrefs } from './push.ts';

const DEFAULT_APP_URL = 'http://localhost:8095';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface EnqueueDueRemindersInput {
  sql: SqlClient;
  jobs?: JobQueue | null;
  mailer?: Mailer | null;
  appUrl?: string;
  now?: Date | string | number;
  logger?: AppLogger | null;
}

export interface EnqueueDueRemindersResult {
  deadlineCount: number;
  fsrsCount: number;
  pushEnqueued: number;
  telegramEnqueued: number;
  emailEnqueued: number;
  weekRef: string;
}

interface DispatchReminderChannelsInput {
  sql: SqlClient;
  jobs: JobQueue | null;
  mailer: Mailer | null;
  logger: AppLogger | null;
  row: DbRow;
  kind: string;
  title: string;
  body: string;
  link: string;
  ctaLabel: string;
  ctaUrl: string;
  payload?: Record<string, unknown>;
}

interface DispatchReminderChannelsResult {
  notificationId: string;
  pushEnqueued: boolean;
  telegramEnqueued: boolean;
  emailEnqueued: boolean;
}

function normalizeAppUrl(appUrl: unknown): string {
  const clean = String(appUrl || process.env.APP_URL || DEFAULT_APP_URL)
    .trim()
    .replace(/\/+$/, '');
  return clean || DEFAULT_APP_URL;
}

function pluralRu(count: unknown, one: string, few: string, many: string): string {
  const n = Math.abs(Math.trunc(Number(count) || 0)) % 100;
  const mod10 = n % 10;
  if (n >= 11 && n <= 19) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function formatRuDateTime(value: string | number | Date | null | undefined, timeZone = 'Europe/Moscow'): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      ...opts,
      timeZone: timeZone || 'Europe/Moscow',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('ru-RU', {
      ...opts,
      timeZone: 'Europe/Moscow',
    }).format(date);
  }
}

function hasVerifiedRealEmail(row: DbRow | null | undefined): boolean {
  const email = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
  return Boolean(
    email && email.includes('@') && !email.endsWith('@telegram.local') && row?.email_verified_at,
  );
}

/**
 * Formats an ISO-8601 week reference key like `week-2026-W49` (UTC).
 */
export function formatIsoWeekRef(dateInput: Date | string | number = new Date()): string {
  const src = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const utc = new Date(Date.UTC(src.getUTCFullYear(), src.getUTCMonth(), src.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
  return `week-${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

async function dispatchReminderChannels({
  sql,
  jobs,
  mailer,
  logger,
  row,
  kind,
  title,
  body,
  link,
  ctaLabel,
  ctaUrl,
  payload = {},
}: DispatchReminderChannelsInput): Promise<DispatchReminderChannelsResult> {
  const notificationId = randomUUID();
  await sql`
    INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
    VALUES (
      ${notificationId},
      ${row.user_id},
      ${kind},
      ${title},
      ${body},
      ${link},
      ${JSON.stringify(payload)}::jsonb
    )
  `;

  let pushEnqueued = false;
  let telegramEnqueued = false;
  let emailEnqueued = false;

  const prefs = normalizeNotificationPrefs(row.notification_prefs);
  if (prefs.reminders === false) {
    return { notificationId, pushEnqueued, telegramEnqueued, emailEnqueued };
  }

  if (row.has_push_subscriptions && jobs && typeof jobs.enqueueJob === 'function') {
    try {
      await jobs.enqueueJob({
        queue: 'web_push',
        payload: {
          userId: row.user_id,
          notificationId,
          kind,
          title,
          body,
          link,
          url: link || '/',
          tag: kind,
        },
      });
      pushEnqueued = true;
    } catch (error) {
      logger?.warn?.('reminder_web_push_enqueue_failed', {
        userId: row.user_id,
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const telegramId = typeof row.telegram_id === 'string' ? row.telegram_id.trim() : '';
  if (
    telegramId &&
    row.telegram_reminders !== false &&
    jobs &&
    typeof jobs.enqueueJob === 'function'
  ) {
    try {
      await jobs.enqueueJob({
        queue: 'telegram_notify',
        payload: {
          userId: row.user_id,
          telegramId,
          notificationId,
          kind,
          title,
          body,
          link,
          url: ctaUrl,
          ctaLabel,
          ...payload,
        },
      });
      telegramEnqueued = true;
    } catch (error) {
      logger?.warn?.('reminder_telegram_enqueue_failed', {
        userId: row.user_id,
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (
    mailer?.enabled &&
    hasVerifiedRealEmail(row) &&
    row.email_notifications !== false &&
    jobs &&
    typeof jobs.enqueueJob === 'function'
  ) {
    try {
      const buildEmail =
        typeof mailer.buildNotificationEmail === 'function'
          ? mailer.buildNotificationEmail
          : buildNotificationEmail;
      const emailContent = buildEmail({
        fullName: String(row.full_name || ''),
        title,
        body,
        ctaLabel,
        ctaUrl,
      });
      await jobs.enqueueJob({
        queue: 'send_email',
        payload: {
          to: String(row.email).trim().toLowerCase(),
          subject: emailContent.subject,
          text: emailContent.text,
          html: emailContent.html,
          userId: row.user_id,
          notificationId,
          kind,
        },
      });
      emailEnqueued = true;
    } catch (error) {
      logger?.warn?.('reminder_email_enqueue_failed', {
        userId: row.user_id,
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { notificationId, pushEnqueued, telegramEnqueued, emailEnqueued };
}

/**
 * Finds due 24h assignment deadlines and weekly FSRS review reminders,
 * deduplicates atomically via `reminder_log`, creates in-app notifications,
 * and enqueues `telegram_notify` / `send_email` jobs.
 */
export async function enqueueDueReminders({
  sql,
  jobs = null,
  mailer = null,
  appUrl = process.env.APP_URL || DEFAULT_APP_URL,
  now = new Date(),
  logger = null,
}: EnqueueDueRemindersInput): Promise<EnqueueDueRemindersResult> {
  if (!sql) throw new Error('enqueueDueReminders requires a sql instance');

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const horizonIso = new Date(nowDate.getTime() + DAY_MS).toISOString();
  const weekRef = formatIsoWeekRef(nowDate);
  const baseUrl = normalizeAppUrl(appUrl);

  let deadlineCount = 0;
  let fsrsCount = 0;
  let pushEnqueued = 0;
  let telegramEnqueued = 0;
  let emailEnqueued = 0;

  // 1. 24h assignment deadline reminders
  const deadlineRows = await sql`
    SELECT
      a.id AS assignment_id,
      a.title_override,
      a.due_at,
      a.status AS assignment_status,
      h.title AS homework_title,
      u.id AS user_id,
      u.full_name,
      u.email,
      u.email_verified_at,
      u.email_notifications,
      u.notification_prefs,
      u.telegram_id,
      u.telegram_reminders,
      u.timezone,
      EXISTS (
        SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = u.id
      ) AS has_push_subscriptions
    FROM assignments a
    JOIN homework h ON h.id = a.homework_id
    JOIN users u ON u.id = a.student_id
    LEFT JOIN reminder_log rl
      ON rl.user_id = u.id
      AND rl.kind = 'deadline_24h'
      AND rl.ref_id = a.id
    WHERE u.active = true
      AND u.role = 'student'
      AND a.archived_at IS NULL
      AND a.status IN ('todo', 'in_progress', 'needs_revision')
      AND a.due_at IS NOT NULL
      AND a.due_at > ${nowIso}::timestamptz
      AND a.due_at <= ${horizonIso}::timestamptz
      AND rl.id IS NULL
    ORDER BY a.due_at ASC
    LIMIT 200
  `;

  for (const row of deadlineRows) {
    const claimed = await sql`
      INSERT INTO reminder_log (id, user_id, kind, ref_id)
      VALUES (${randomUUID()}, ${row.user_id}, 'deadline_24h', ${row.assignment_id})
      ON CONFLICT (user_id, kind, ref_id) DO NOTHING
      RETURNING id
    `;
    if (!claimed.length) continue;

    const assignmentTitle = row.title_override || row.homework_title || 'Задание';
    const dueFormatted = formatRuDateTime(row.due_at, row.timezone);
    const title =
      row.assignment_status === 'needs_revision'
        ? 'Скоро срок доработки задания'
        : 'Напоминание о сроке задания';
    const body = dueFormatted
      ? `Работа «${assignmentTitle}» ждёт сдачи до ${dueFormatted}.`
      : `По работе «${assignmentTitle}» скоро истекает срок сдачи.`;
    const link = `/assignment/${row.assignment_id}`;
    const ctaUrl = `${baseUrl}${link}`;

    const dispatched = await dispatchReminderChannels({
      sql,
      jobs,
      mailer,
      logger,
      row,
      kind: 'deadline_24h',
      title,
      body,
      link,
      ctaLabel: 'Открыть задание',
      ctaUrl,
      payload: {
        assignmentId: row.assignment_id,
        dueAt: row.due_at,
      },
    });

    deadlineCount += 1;
    if (dispatched.pushEnqueued) pushEnqueued += 1;
    if (dispatched.telegramEnqueued) telegramEnqueued += 1;
    if (dispatched.emailEnqueued) emailEnqueued += 1;
  }

  // 2. Weekly FSRS review reminders (>= 2 topics with next_review_at <= now)
  const fsrsRows = await sql`
    SELECT
      u.id AS user_id,
      u.full_name,
      u.email,
      u.email_verified_at,
      u.email_notifications,
      u.notification_prefs,
      u.telegram_id,
      u.telegram_reminders,
      u.timezone,
      (ps.user_id IS NOT NULL) AS has_push_subscriptions,
      COUNT(tm.topic)::int AS due_count,
      json_agg(tm.topic ORDER BY tm.mastery_score ASC, tm.topic ASC) AS due_topics
    FROM topic_mastery tm
    JOIN users u ON u.id = tm.user_id
    LEFT JOIN (
      SELECT DISTINCT user_id FROM push_subscriptions
    ) ps ON ps.user_id = u.id
    LEFT JOIN reminder_log rl
      ON rl.user_id = u.id
      AND rl.kind = 'fsrs_weekly'
      AND rl.ref_id = ${weekRef}
    WHERE u.active = true
      AND u.role = 'student'
      AND tm.next_review_at IS NOT NULL
      AND tm.next_review_at <= ${nowIso}::timestamptz
      AND rl.id IS NULL
    GROUP BY
      u.id,
      u.full_name,
      u.email,
      u.email_verified_at,
      u.email_notifications,
      u.notification_prefs,
      u.telegram_id,
      u.telegram_reminders,
      u.timezone,
      ps.user_id
    HAVING COUNT(tm.topic) >= 2
    ORDER BY COUNT(tm.topic) DESC, u.id ASC
    LIMIT 200
  `;

  for (const row of fsrsRows) {
    const claimed = await sql`
      INSERT INTO reminder_log (id, user_id, kind, ref_id)
      VALUES (${randomUUID()}, ${row.user_id}, 'fsrs_weekly', ${weekRef})
      ON CONFLICT (user_id, kind, ref_id) DO NOTHING
      RETURNING id
    `;
    if (!claimed.length) continue;

    const dueCount = Number(row.due_count || 0);
    const topics = Array.isArray(row.due_topics)
      ? row.due_topics.filter((t): t is string => typeof t === 'string' && Boolean(t))
      : [];
    const sampleTopics = topics.slice(0, 3).join(', ');
    const topicsLabel = pluralRu(dueCount, 'тема', 'темы', 'тем');
    const title = 'Пора повторить изученные темы';
    const body = sampleTopics
      ? `Накопилось ${dueCount} ${topicsLabel} для повторения, например: ${sampleTopics}. Короткая практика поможет закрепить материал.`
      : `Накопилось ${dueCount} ${topicsLabel} для повторения. Короткая практика поможет закрепить материал.`;
    const link = '/mastery';
    const ctaUrl = `${baseUrl}${link}`;

    const dispatched = await dispatchReminderChannels({
      sql,
      jobs,
      mailer,
      logger,
      row,
      kind: 'fsrs_weekly',
      title,
      body,
      link,
      ctaLabel: 'Повторить темы',
      ctaUrl,
      payload: {
        weekRef,
        dueCount,
        topics: topics.slice(0, 5),
      },
    });

    fsrsCount += 1;
    if (dispatched.pushEnqueued) pushEnqueued += 1;
    if (dispatched.telegramEnqueued) telegramEnqueued += 1;
    if (dispatched.emailEnqueued) emailEnqueued += 1;
  }

  return {
    deadlineCount,
    fsrsCount,
    pushEnqueued,
    telegramEnqueued,
    emailEnqueued,
    weekRef,
  };
}
