import { randomUUID } from 'node:crypto';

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

async function readJsonBody(c) {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return null;
  }
}

export async function createNotification({
  sql,
  jobs = null,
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

  return rows.length ? formatNotification(rows[0]) : null;
}

export function registerNotificationRoutes(app, deps) {
  const { sql, auth } = deps;
  const { requireUser } = auth;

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
