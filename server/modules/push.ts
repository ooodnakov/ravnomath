import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type { AppDeps, AppEnv, DbRow } from '../types.ts';
import { readJsonBody } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import {
  ensureVapidConfig,
  isValidAuthSecret,
  isValidP256PublicKey,
  sendWebPushNotification,
} from '../shared/web-push.ts';

export type NotificationCategory =
  | 'review'
  | 'assignments'
  | 'reminders'
  | 'submissions'
  | 'students';

export type NotificationPrefs = Record<NotificationCategory, boolean>;

export interface SafePushSubscription {
  id: string;
  endpointHost: string;
  userAgent: string;
  createdAt: string | Date;
  lastUsedAt: string | Date | null;
}

export const DEFAULT_NOTIFICATION_PREFS: Readonly<NotificationPrefs> = Object.freeze({
  review: true,
  assignments: true,
  reminders: true,
  submissions: true,
  students: true,
});

const PREF_KEYS = Object.keys(DEFAULT_NOTIFICATION_PREFS) as NotificationCategory[];
const PREF_KEY_SET: ReadonlySet<string> = new Set(PREF_KEYS);
const MAX_SUBSCRIPTIONS_PER_USER = 10;

const KIND_TO_CATEGORY: Readonly<Record<string, NotificationCategory>> = Object.freeze({
  submission_reviewed: 'review',
  submission_needs_revision: 'review',
  needs_revision: 'review',
  assignment_assigned: 'assignments',
  assignment_created: 'assignments',
  plan_updated: 'assignments',
  deadline_24h: 'reminders',
  fsrs_weekly: 'reminders',
  submission_created: 'submissions',
  submission_submitted: 'submissions',
  submission_resubmitted: 'submissions',
  student_joined: 'students',
});

function isPrefKey(key: string): key is NotificationCategory {
  return PREF_KEY_SET.has(key);
}

export function normalizeNotificationPrefs(raw: unknown): NotificationPrefs {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const result = {} as NotificationPrefs;
  for (const key of PREF_KEYS) {
    result[key] = typeof src[key] === 'boolean' ? src[key] : DEFAULT_NOTIFICATION_PREFS[key];
  }
  return result;
}

export function notificationCategoryForKind(kind: unknown): NotificationCategory | null {
  if (typeof kind !== 'string') return null;
  return KIND_TO_CATEGORY[kind] || null;
}

function extractEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return '';
  }
}

function formatSafeSubscription(row: DbRow): SafePushSubscription {
  return {
    id: String(row.id),
    endpointHost: extractEndpointHost(String(row.endpoint || '')),
    userAgent: typeof row.user_agent === 'string' ? row.user_agent : '',
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || null,
  };
}

function validateHttpsEndpoint(endpoint: unknown): string | null {
  if (typeof endpoint !== 'string') return null;
  const trimmed = endpoint.trim();
  if (!trimmed || trimmed.length > 2000) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  return parsed.toString();
}

export function registerPushRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, logger = null, fetchImpl = globalThis.fetch } = deps;
  const { requireUser } = auth;

  const testPushLimiter = rateLimit({
    windowMs: 5 * 60_000,
    max: 5,
    keyGenerator: (c) => `push-test:${c.get('user')?.id || 'anon'}`,
    message: 'Слишком много тестовых уведомлений. Подождите несколько минут.',
  });

  // GET /api/push/vapid-public-key
  app.get('/api/push/vapid-public-key', async (c) => {
    const vapid = await ensureVapidConfig({ sql });
    return c.json({
      enabled: true,
      publicKey: vapid.publicKey,
    });
  });

  // GET /api/me/push-subscriptions
  app.get('/api/me/push-subscriptions', requireUser, async (c) => {
    const user = c.get('user')!;
    const [subRows, userRows] = await Promise.all([
      sql`
        SELECT id, endpoint, user_agent, created_at, last_used_at
        FROM push_subscriptions
        WHERE user_id = ${user.id}
        ORDER BY created_at DESC
        LIMIT ${MAX_SUBSCRIPTIONS_PER_USER}
      `,
      sql`
        SELECT notification_prefs
        FROM users
        WHERE id = ${user.id}
        LIMIT 1
      `,
    ]);

    const subscriptions = subRows.map(formatSafeSubscription);
    const notificationPrefs = normalizeNotificationPrefs(userRows[0]?.notification_prefs);

    return c.json({
      subscriptions,
      count: subscriptions.length,
      notificationPrefs,
    });
  });

  // POST /api/me/push-subscriptions
  app.post('/api/me/push-subscriptions', requireUser, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Некорректные данные подписки' }, 400);
    }

    const endpoint = validateHttpsEndpoint(body.endpoint);
    if (!endpoint) {
      return c.json({ error: 'Укажите корректный HTTPS-адрес push-сервиса' }, 400);
    }

    const keys =
      body.keys && typeof body.keys === 'object' && !Array.isArray(body.keys)
        ? (body.keys as Record<string, unknown>)
        : null;
    const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
    const authSecret = typeof keys?.auth === 'string' ? keys.auth.trim() : '';

    if (!isValidP256PublicKey(p256dh)) {
      return c.json({ error: 'Некорректный ключ шифрования p256dh' }, 400);
    }
    if (!isValidAuthSecret(authSecret)) {
      return c.json({ error: 'Некорректный секрет auth подписки' }, 400);
    }

    const rawUa =
      typeof body.userAgent === 'string' && body.userAgent.trim()
        ? body.userAgent.trim()
        : c.req.header('user-agent') || '';
    const userAgent = rawUa.slice(0, 300);
    const id = randomUUID();
    const sessionId = c.get('sessionId') || null;

    const upserted = await sql`
      INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, user_agent, failed_count, last_used_at)
      VALUES (${id}, ${user.id}, ${sessionId}, ${endpoint}, ${p256dh}, ${authSecret}, ${userAgent}, 0, now())
      ON CONFLICT (endpoint)
      DO UPDATE SET
        user_id = EXCLUDED.user_id,
        session_id = EXCLUDED.session_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        failed_count = 0,
        last_used_at = now()
      RETURNING id, endpoint, user_agent, created_at, last_used_at
    `;

    // Keep at most MAX_SUBSCRIPTIONS_PER_USER per user, pruning the oldest
    await sql`
      DELETE FROM push_subscriptions
      WHERE user_id = ${user.id}
        AND id NOT IN (
          SELECT id
          FROM push_subscriptions
          WHERE user_id = ${user.id}
          ORDER BY COALESCE(last_used_at, created_at) DESC, created_at DESC
          LIMIT ${MAX_SUBSCRIPTIONS_PER_USER}
        )
    `;

    const countRows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM push_subscriptions
      WHERE user_id = ${user.id}
    `;

    return c.json(
      {
        ok: true,
        subscription: formatSafeSubscription(upserted[0]),
        count: Number(countRows[0]?.cnt || 0),
      },
      201,
    );
  });

  // POST /api/me/push-subscriptions/unsubscribe
  app.post('/api/me/push-subscriptions/unsubscribe', requireUser, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
    if (!endpoint || endpoint.length > 2000) {
      return c.json({ error: 'Укажите endpoint подписки' }, 400);
    }

    const deleted = await sql`
      DELETE FROM push_subscriptions
      WHERE endpoint = ${endpoint} AND user_id = ${user.id}
      RETURNING id
    `;

    return c.json({
      ok: true,
      removed: deleted.length,
    });
  });

  // DELETE /api/me/push-subscriptions/:id
  app.delete('/api/me/push-subscriptions/:id', requireUser, async (c) => {
    const user = c.get('user')!;
    const id = (c.req.param('id') || '').trim();
    if (!id) return c.json({ error: 'Подписка не найдена' }, 404);

    const deleted = await sql`
      DELETE FROM push_subscriptions
      WHERE id = ${id} AND user_id = ${user.id}
      RETURNING id
    `;
    if (!deleted.length) {
      return c.json({ error: 'Подписка не найдена' }, 404);
    }

    return c.json({ ok: true, id });
  });

  // PATCH /api/me/notification-prefs
  app.patch('/api/me/notification-prefs', requireUser, async (c) => {
    const user = c.get('user')!;
    const body = await readJsonBody(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Некорректные настройки уведомлений' }, 400);
    }

    const entries = Object.entries(body);
    if (entries.length === 0) {
      return c.json({ error: 'Укажите хотя бы одну категорию уведомлений' }, 400);
    }

    const patch: Partial<NotificationPrefs> = {};
    for (const [key, value] of entries) {
      if (!isPrefKey(key)) {
        return c.json({ error: `Неизвестная категория уведомлений: ${key}` }, 400);
      }
      if (typeof value !== 'boolean') {
        return c.json({ error: `Параметр ${key} должен быть логическим значением` }, 400);
      }
      patch[key] = value;
    }

    const existingRows = await sql`
      SELECT notification_prefs
      FROM users
      WHERE id = ${user.id}
      LIMIT 1
    `;
    const merged: NotificationPrefs = {
      ...normalizeNotificationPrefs(existingRows[0]?.notification_prefs),
      ...patch,
    };

    await sql`
      UPDATE users
      SET notification_prefs = ${JSON.stringify(merged)}::jsonb
      WHERE id = ${user.id}
    `;

    return c.json({
      ok: true,
      notificationPrefs: merged,
    });
  });

  // POST /api/me/push/test
  app.post('/api/me/push/test', requireUser, testPushLimiter, async (c) => {
    const user = c.get('user')!;
    const subs = await sql`
      SELECT id, endpoint, p256dh, auth, failed_count
      FROM push_subscriptions
      WHERE user_id = ${user.id}
      ORDER BY created_at DESC
      LIMIT ${MAX_SUBSCRIPTIONS_PER_USER}
    `;

    if (!subs.length) {
      return c.json({ ok: true, sent: 0, failed: 0, pruned: 0, total: 0 });
    }

    const vapid = await ensureVapidConfig({ sql });
    const payload = {
      title: 'Проверка уведомлений — Математика',
      body: 'Push-уведомления работают на этом устройстве',
      url: '/profile',
      kind: 'push_test',
      tag: 'anymath-test',
    };

    let sent = 0;
    let failed = 0;
    let pruned = 0;

    for (const sub of subs) {
      const res = await sendWebPushNotification({
        subscription: sub,
        payload,
        vapid,
        fetchImpl,
      });

      if (res.ok) {
        sent += 1;
        await sql`
          UPDATE push_subscriptions
          SET last_used_at = now(), failed_count = 0
          WHERE id = ${sub.id}
        `;
      } else if (res.gone) {
        pruned += 1;
        await sql`DELETE FROM push_subscriptions WHERE id = ${sub.id}`;
      } else {
        failed += 1;
        const nextFail = Number(sub.failed_count || 0) + 1;
        if (nextFail >= 5) {
          pruned += 1;
          await sql`DELETE FROM push_subscriptions WHERE id = ${sub.id}`;
        } else {
          await sql`
            UPDATE push_subscriptions
            SET failed_count = ${nextFail}
            WHERE id = ${sub.id}
          `;
        }
        logger?.warn?.('push_test_delivery_failed', {
          userId: user.id,
          subscriptionId: sub.id,
          status: res.status,
          error: res.error,
        });
      }
    }

    return c.json({
      ok: true,
      sent,
      failed,
      pruned,
      total: subs.length,
    });
  });
}
