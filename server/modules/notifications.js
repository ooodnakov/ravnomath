import { randomUUID } from 'node:crypto';
import { readJsonBody } from '../shared/http.js';
import { buildNotificationEmail } from '../shared/mailer.js';

const DEFAULT_APP_URL = 'https://app.example.com';
const EMAIL_NOTIFICATION_KINDS = new Set([
  'submission_reviewed',
  'submission_needs_revision',
  'needs_revision',
  'assignment_assigned',
  'assignment_created',
]);

const notificationContextBySql = new WeakMap();
const notificationContextByJobs = new WeakMap();

function notificationCtaLabel(kind) {
  if (kind === 'submission_reviewed') return 'Посмотреть проверку';
  if (kind === 'submission_needs_revision' || kind === 'needs_revision') return 'Открыть замечания';
  if (kind === 'assignment_assigned' || kind === 'assignment_created') return 'Открыть задание';
  return 'Открыть в кабинете';
}

function buildNotificationCtaUrl(appUrl, link) {
  const base = String(appUrl || DEFAULT_APP_URL).trim().replace(/\/+$/, '') || DEFAULT_APP_URL;
  const cleanLink = typeof link === 'string' ? link.trim() : '';
  if (!cleanLink) return `${base}/`;
  if (/^https?:\/\//i.test(cleanLink)) return cleanLink;
  return `${base}${cleanLink.startsWith('/') ? cleanLink : `/${cleanLink}`}`;
}

function formatNotification(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body || '',
    link: row.link || '',
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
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
}) {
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

  if (enqueueTelegram && jobs && typeof jobs.enqueueJob === 'function') {
    await jobs
      .enqueueJob({
        queue: 'telegram_notify',
        payload: {
          userId,
          notificationId: id,
          kind,
          title,
          body,
          link,
          ...payload,
        },
      })
      .catch(() => {
        // Notification delivery via job queue must not break primary flow
      });
  }

  const ctx =
    (jobs && notificationContextByJobs.get(jobs)) ||
    (sql && notificationContextBySql.get(sql)) ||
    null;
  const resolvedMailer = mailer || ctx?.mailer || null;
  const resolvedAppUrl = appUrl || ctx?.appUrl || process.env.APP_URL || DEFAULT_APP_URL;
  const resolvedLogger = logger || ctx?.logger || null;

  if (
    EMAIL_NOTIFICATION_KINDS.has(kind) &&
    resolvedMailer?.enabled &&
    jobs &&
    typeof jobs.enqueueJob === 'function'
  ) {
    try {
      const userRows = await sql`
        SELECT email, full_name, email_verified_at, email_notifications, active
        FROM users
        WHERE id = ${userId}
        LIMIT 1
      `;
      const recipient = userRows[0];
      const recipientEmail =
        typeof recipient?.email === 'string' ? recipient.email.trim().toLowerCase() : '';
      if (
        recipient &&
        recipient.active !== false &&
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
          fullName: recipient.full_name || '',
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
        if (typeof jobs.processNext === 'function') {
          const maxKicks = enqueueTelegram ? 2 : 1;
          void (async () => {
            for (let i = 0; i < maxKicks; i += 1) {
              if (!(await jobs.processNext())) break;
            }
          })().catch((err) => {
            resolvedLogger?.warn?.('notification_email_kick_failed', {
              error: err?.message || String(err),
            });
          });
        }
      }
    } catch (err) {
      resolvedLogger?.warn?.('notification_email_enqueue_failed', {
        error: err?.message || String(err),
      });
    }
  }

  return rows.length ? formatNotification(rows[0]) : null;
}

export { createNotification as notifyUser };

export function registerNotificationRoutes(app, deps) {
  const { sql, auth, jobs, mailer, logger, appUrl = process.env.APP_URL || DEFAULT_APP_URL } = deps;
  const { requireUser } = auth;

  const ctx = {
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
    const user = c.get('user');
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
    const user = c.get('user');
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
