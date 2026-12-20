import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type {
  AppDeps,
  AppEnv,
  AppLogger,
  DbRow,
  JobQueue,
  Mailer,
  SqlClient,
} from '../types.ts';
import { readJsonBody } from '../shared/http.ts';
import { buildNotificationEmail } from '../shared/mailer.ts';
import { getChatHubForSql, type ChatHub } from './chat/ws.ts';
import { normalizeNotificationPrefs, notificationCategoryForKind } from './push.ts';

const DEFAULT_APP_URL = 'http://localhost:8095';
const EMAIL_NOTIFICATION_KINDS: ReadonlySet<string> = new Set([
  'submission_reviewed',
  'submission_needs_revision',
  'needs_revision',
  'assignment_assigned',
  'assignment_created',
  'plan_updated',
  'submission_created',
  'submission_submitted',
  'submission_resubmitted',
  'student_joined',
]);

interface NotificationDispatchContext {
  mailer: Mailer | null;
  appUrl: string;
  logger: AppLogger | null;
}

export interface FormattedNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  payload: Record<string, unknown>;
  readAt: string | Date | null;
  createdAt: string | Date;
}

export interface CreateNotificationInput {
  sql: SqlClient;
  jobs?: JobQueue | null;
  mailer?: Mailer | null;
  appUrl?: string;
  logger?: AppLogger | null;
  userId: string | null | undefined;
  kind: string;
  title: string;
  body?: string;
  link?: string;
  payload?: Record<string, unknown>;
  enqueueTelegram?: boolean;
  webPushTag?: string;
  telegramDelaySec?: number;
  skipPushAndTelegram?: boolean;
  chatHub?: ChatHub | null;
}

const notificationContextBySql = new WeakMap<SqlClient, NotificationDispatchContext>();
const notificationContextByJobs = new WeakMap<JobQueue, NotificationDispatchContext>();

function notificationCtaLabel(kind: string): string {
  if (kind === 'submission_reviewed') return 'Посмотреть проверку';
  if (kind === 'submission_needs_revision' || kind === 'needs_revision') return 'Открыть замечания';
  if (kind === 'assignment_assigned' || kind === 'assignment_created') return 'Открыть задание';
  if (kind === 'submission_created' || kind === 'submission_submitted' || kind === 'submission_resubmitted') {
    return 'Открыть на проверку';
  }
  if (kind === 'plan_updated') return 'Открыть учебный план';
  if (kind === 'student_joined') return 'Открыть учеников';
  if (kind === 'chat_message' || kind === 'group_chat_message' || kind === 'group_broadcast') {
    return 'Открыть диалог';
  }
  return 'Открыть в кабинете';
}

function buildNotificationCtaUrl(appUrl: string, link: unknown): string {
  const base = String(appUrl || DEFAULT_APP_URL).trim().replace(/\/+$/, '') || DEFAULT_APP_URL;
  const cleanLink = typeof link === 'string' ? link.trim() : '';
  if (!cleanLink) return `${base}/`;
  if (/^https?:\/\//i.test(cleanLink)) return cleanLink;
  return `${base}${cleanLink.startsWith('/') ? cleanLink : `/${cleanLink}`}`;
}

function formatNotification(row: DbRow): FormattedNotification {
  return {
    id: String(row.id),
    kind: String(row.kind),
    title: String(row.title),
    body: row.body || '',
    link: row.link || '',
    payload: row.payload && typeof row.payload === 'object' ? (row.payload as Record<string, unknown>) : {},
    readAt: row.read_at || null,
    createdAt: row.created_at,
  };
}

export async function createNotification({
  sql,
  jobs = null,
  mailer = null,
  appUrl = '',
  logger = null,
  userId,
  kind,
  title,
  body = '',
  link = '',
  payload = {},
  enqueueTelegram = false,
  webPushTag = undefined,
  telegramDelaySec = undefined,
  skipPushAndTelegram = false,
  chatHub = null,
}: CreateNotificationInput): Promise<FormattedNotification | null> {
  if (!userId || !kind || !title) return null;
  const id = randomUUID();
  const rows = await sql`
    INSERT INTO notifications (id, user_id, kind, title, body, link, payload)
    VALUES (
      ${id},
      ${userId},
      ${kind},
      ${title},
      ${body},
      ${link},
      ${JSON.stringify(payload || {})}::jsonb
    )
    RETURNING *
  `;

  const ctx =
    (jobs && notificationContextByJobs.get(jobs)) ||
    (sql && notificationContextBySql.get(sql)) ||
    null;
  const resolvedMailer = mailer || ctx?.mailer || null;
  const resolvedAppUrl = appUrl || ctx?.appUrl || process.env.APP_URL || DEFAULT_APP_URL;
  const resolvedLogger = logger || ctx?.logger || null;

  if (jobs && typeof jobs.enqueueJob === 'function') {
    try {
      const userRows = await sql`
        SELECT
          u.email,
          u.full_name,
          u.email_verified_at,
          u.email_notifications,
          u.telegram_id,
          u.telegram_reminders,
          u.notification_prefs,
          u.active,
          EXISTS (
            SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = u.id
          ) AS has_push_subscriptions
        FROM users u
        WHERE u.id = ${userId}
        LIMIT 1
      `;
      const recipient = userRows[0];
      const category = notificationCategoryForKind(kind);
      const prefs = normalizeNotificationPrefs(recipient?.notification_prefs);
      const categoryEnabled = !category || prefs[category] !== false;

      if (recipient && recipient.active !== false && categoryEnabled) {
        let jobsEnqueued = 0;
        let shouldKick = false;

        const resolvedHub = chatHub ?? getChatHubForSql(sql);
        let suppressChatDelivery = Boolean(skipPushAndTelegram);
        if (
          !suppressChatDelivery &&
          resolvedHub &&
          (kind === 'chat_message' || kind === 'group_chat_message' || kind === 'group_broadcast')
        ) {
          const payloadGroupId =
            kind === 'group_chat_message' && typeof payload?.groupId === 'string'
              ? payload.groupId.trim()
              : '';
          const payloadPeerId = typeof payload?.peerId === 'string' ? payload.peerId.trim() : '';
          if (payloadGroupId) {
            suppressChatDelivery = resolvedHub.isUserViewingConversation(userId, 'group', payloadGroupId);
          } else if (payloadPeerId) {
            suppressChatDelivery = resolvedHub.isUserViewingConversation(userId, 'dm', payloadPeerId);
          }
        }

        const resolvedPushTag =
          typeof webPushTag === 'string' && webPushTag.trim() ? webPushTag.trim() : kind;

        if (!suppressChatDelivery && recipient.has_push_subscriptions) {
          await jobs
            .enqueueJob({
              queue: 'web_push',
              payload: {
                userId,
                notificationId: id,
                kind,
                title,
                body,
                link,
                url: link || '/',
                tag: resolvedPushTag,
              },
            })
            .then(() => {
              jobsEnqueued += 1;
              shouldKick = true;
            })
            .catch((err: unknown) => {
              resolvedLogger?.warn?.('notification_web_push_enqueue_failed', {
                error: err instanceof Error ? err.message : String(err),
              });
            });
        }

        const hasTelegramId =
          typeof recipient.telegram_id === 'string' && recipient.telegram_id.trim().length > 0;
        const allowTelegram =
          !suppressChatDelivery &&
          enqueueTelegram &&
          hasTelegramId &&
          !(category === 'reminders' && recipient.telegram_reminders === false);
        if (allowTelegram) {
          const resolvedDelaySec =
            typeof telegramDelaySec === 'number' && Number.isFinite(telegramDelaySec) && telegramDelaySec > 0
              ? telegramDelaySec
              : 0;
          const runAt = resolvedDelaySec > 0 ? new Date(Date.now() + resolvedDelaySec * 1000) : null;
          await jobs
            .enqueueJob({
              queue: 'telegram_notify',
              runAt,
              payload: {
                userId,
                notificationId: id,
                kind,
                title,
                body,
                link,
                ...(link ? { url: buildNotificationCtaUrl(resolvedAppUrl, link) } : {}),
                ctaLabel: notificationCtaLabel(kind),
                ...payload,
              },
            })
            .then(() => {
              if (resolvedDelaySec === 0) {
                jobsEnqueued += 1;
              }
            })
            .catch(() => {
              // Notification delivery via job queue must not break primary flow
            });
        }

        const recipientEmail =
          typeof recipient.email === 'string' ? recipient.email.trim().toLowerCase() : '';
        if (
          EMAIL_NOTIFICATION_KINDS.has(kind) &&
          resolvedMailer?.enabled &&
          recipientEmail &&
          !recipientEmail.endsWith('@telegram.local') &&
          recipient.email_verified_at &&
          recipient.email_notifications !== false
        ) {
          const buildEmail =
            typeof resolvedMailer.buildNotificationEmail === 'function'
              ? resolvedMailer.buildNotificationEmail
              : buildNotificationEmail;
          const emailContent = buildEmail({
            fullName: String(recipient.full_name || ''),
            title,
            body,
            ctaLabel: notificationCtaLabel(kind),
            ctaUrl: buildNotificationCtaUrl(resolvedAppUrl, link),
          });
          await jobs.enqueueJob({
            queue: 'send_email',
            payload: {
              to: recipientEmail,
              subject: emailContent.subject,
              text: emailContent.text,
              html: emailContent.html,
              userId,
              notificationId: id,
              kind,
            },
          });
          jobsEnqueued += 1;
          shouldKick = true;
        }

        if (shouldKick && jobsEnqueued > 0 && typeof jobs.processNext === 'function') {
          const maxKicks = jobsEnqueued;
          void (async () => {
            for (let i = 0; i < maxKicks; i += 1) {
              if (!(await jobs.processNext())) break;
            }
          })().catch((err: unknown) => {
            resolvedLogger?.warn?.('notification_dispatch_kick_failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      }
    } catch (err) {
      resolvedLogger?.warn?.('notification_fanout_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return rows.length ? formatNotification(rows[0]) : null;
}

export { createNotification as notifyUser };

export function registerNotificationRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, jobs, mailer, logger, appUrl = process.env.APP_URL || DEFAULT_APP_URL } = deps;
  const { requireUser } = auth;

  const ctx: NotificationDispatchContext = {
    mailer: mailer || null,
    appUrl: appUrl || DEFAULT_APP_URL,
    logger: logger || null,
  };
  if (sql && typeof sql === 'function') {
    notificationContextBySql.set(sql, ctx);
  }
  if (jobs && typeof jobs === 'object') {
    notificationContextByJobs.set(jobs, ctx);
  }

  // GET /api/notifications
  app.get('/api/notifications', requireUser, async (c) => {
    const user = c.get('user')!;
    const unreadOnlyParam = (c.req.query('unreadOnly') || '').trim().toLowerCase();
    const unreadOnly = unreadOnlyParam === '1' || unreadOnlyParam === 'true';

    const [rows, countRows] = await Promise.all([
      unreadOnly
        ? sql`
            SELECT * FROM notifications
            WHERE user_id = ${user.id} AND read_at IS NULL
            ORDER BY created_at DESC
            LIMIT 100
          `
        : sql`
            SELECT * FROM notifications
            WHERE user_id = ${user.id}
            ORDER BY created_at DESC
            LIMIT 100
          `,
      sql`
        SELECT COUNT(*)::int AS cnt
        FROM notifications
        WHERE user_id = ${user.id} AND read_at IS NULL
      `,
    ]);

    return c.json({
      notifications: rows.map(formatNotification),
      unreadCount: Number(countRows[0]?.cnt || 0),
    });
  });

  // POST /api/notifications/read
  app.post('/api/notifications/read', requireUser, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    if (body.all === true) {
      await sql`
        UPDATE notifications
        SET read_at = now()
        WHERE user_id = ${user.id} AND read_at IS NULL
      `;
    } else if (typeof body.id === 'string' && body.id.trim()) {
      const id = body.id.trim();
      await sql`
        UPDATE notifications
        SET read_at = now()
        WHERE id = ${id} AND user_id = ${user.id} AND read_at IS NULL
      `;
    } else {
      return c.json({ error: 'Укажите id уведомления или all: true' }, 400);
    }

    const countRows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM notifications
      WHERE user_id = ${user.id} AND read_at IS NULL
    `;

    return c.json({
      ok: true,
      unreadCount: Number(countRows[0]?.cnt || 0),
    });
  });
}
