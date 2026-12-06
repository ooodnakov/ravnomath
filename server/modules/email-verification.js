import { randomToken, sha256Hex } from '../shared/crypto.js';
import { readJsonBody } from '../shared/http.js';
import { rateLimit } from '../shared/rate-limit.js';
import { writeAuditLog } from './auth.js';

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;

function resolveAppOrigin(c, { isDev, appUrl }) {
  if (!isDev && appUrl) {
    return appUrl.replace(/\/+$/, '');
  }
  const forwardedProto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim();
  const forwardedHost = (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0].trim();
  if (forwardedHost) {
    const proto = forwardedProto || (c.req.url.startsWith('https://') ? 'https' : 'http');
    return `${proto}://${forwardedHost}`;
  }
  return new URL(c.req.url).origin;
}

export async function issueEmailVerification({
  sql,
  mailer,
  jobs = null,
  logger = null,
  userId,
  email,
  fullName = '',
  appOrigin,
  deliverImmediately = false,
}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!userId || !cleanEmail || cleanEmail.endsWith('@telegram.local')) {
    return { sent: false };
  }

  await sql`
    DELETE FROM email_verification_tokens
    WHERE user_id = ${userId} AND consumed_at IS NULL
  `;

  const rawToken = randomToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + VERIFY_TTL_MS).toISOString();

  await sql`
    INSERT INTO email_verification_tokens (token_hash, user_id, email, expires_at)
    VALUES (${tokenHash}, ${userId}, ${cleanEmail}, ${expiresAt}::timestamptz)
  `;

  if (!mailer?.enabled) {
    return { sent: false, token: rawToken };
  }

  const verifyUrl = `${appOrigin.replace(/\/+$/, '')}/api/auth/verify-email?token=${encodeURIComponent(rawToken)}`;
  const { subject, text, html } = mailer.buildVerificationEmail({ fullName, verifyUrl });

  if (deliverImmediately) {
    await mailer.sendMail({ to: cleanEmail, subject, text, html });
    return { sent: true, token: rawToken };
  }

  if (jobs && typeof jobs.enqueueJob === 'function') {
    await jobs.enqueueJob({
      queue: 'send_email',
      payload: { to: cleanEmail, subject, text, html, userId, kind: 'email_verification' },
    });
    // Kick immediate background attempt so confirmation email arrives within ~1s
    if (typeof jobs.processNext === 'function') {
      void jobs.processNext().catch((err) => {
        logger?.warn?.('email_verification_kick_failed', { error: err?.message || String(err) });
      });
    }
    return { sent: true, token: rawToken };
  }

  await mailer.sendMail({ to: cleanEmail, subject, text, html });
  return { sent: true, token: rawToken };
}

async function consumeVerificationToken(sql, rawToken) {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token || token.length < 16 || token.length > 256) {
    return { ok: false, error: 'Ссылка подтверждения недействительна или устарела' };
  }

  const tokenHash = sha256Hex(token);
  const consumed = await sql`
    UPDATE email_verification_tokens
    SET consumed_at = now()
    WHERE token_hash = ${tokenHash}
      AND consumed_at IS NULL
      AND expires_at > now()
    RETURNING *
  `;
  if (!consumed.length) {
    return { ok: false, error: 'Ссылка подтверждения недействительна или уже использована' };
  }

  const row = consumed[0];
  const updated = await sql`
    UPDATE users
    SET email_verified_at = COALESCE(email_verified_at, now())
    WHERE id = ${row.user_id}
      AND LOWER(email) = LOWER(${row.email})
      AND active = true
    RETURNING id, email, email_verified_at
  `;
  if (!updated.length) {
    return { ok: false, error: 'Аккаунт для этой ссылки не найден или адрес был изменён' };
  }

  await writeAuditLog(sql, {
    actorId: row.user_id,
    action: 'auth.email_verified',
    entityType: 'user',
    entityId: row.user_id,
    meta: { email: updated[0].email },
  });

  return { ok: true, userId: updated[0].id, email: updated[0].email };
}

export function registerEmailVerificationRoutes(app, deps) {
  const { sql, isDev, auth, mailer, logger, appUrl = process.env.APP_URL || '' } = deps;
  const { requireUser } = auth;

  const verifyLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });
  const resendLimiter = rateLimit({ windowMs: 10 * 60_000, max: 5 });

  // GET /api/auth/verify-email?token=... (link clicked from confirmation email)
  app.get('/api/auth/verify-email', verifyLimiter, async (c) => {
    const rawToken = c.req.query('token') || '';
    const isSignedIn = Boolean(c.get('user'));
    const baseTarget = isSignedIn ? '/profile' : '/login';

    const result = await consumeVerificationToken(sql, rawToken);
    if (!result.ok) {
      return c.redirect(`${baseTarget}?email_error=invalid`, 302);
    }
    return c.redirect(`${baseTarget}?email_verified=1`, 302);
  });

  // POST /api/auth/verify-email (JSON variant)
  app.post('/api/auth/verify-email', verifyLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);
    const result = await consumeVerificationToken(sql, body.token);
    if (!result.ok) {
      return c.json({ error: result.error }, 400);
    }
    return c.json({ ok: true, email: result.email });
  });

  // POST /api/auth/email/resend (signed-in user requests a fresh confirmation email)
  app.post('/api/auth/email/resend', requireUser, resendLimiter, async (c) => {
    if (!mailer?.enabled) {
      return c.json({ error: 'Отправка писем не настроена на сервере' }, 503);
    }
    const user = c.get('user');
    const rows = await sql`SELECT * FROM users WHERE id = ${user.id} LIMIT 1`;
    if (!rows.length) return c.json({ error: 'Пользователь не найден' }, 404);
    const cur = rows[0];

    if (typeof cur.email === 'string' && cur.email.toLowerCase().endsWith('@telegram.local')) {
      return c.json({ error: 'Для аккаунтов с входом через Telegram подтверждение почты не требуется' }, 400);
    }
    if (cur.email_verified_at) {
      return c.json({ error: 'Почта уже подтверждена' }, 400);
    }

    const recent = await sql`
      SELECT created_at FROM email_verification_tokens
      WHERE user_id = ${cur.id}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (recent.length) {
      const elapsed = Date.now() - new Date(recent[0].created_at).getTime();
      if (elapsed < RESEND_COOLDOWN_MS) {
        return c.json({ error: 'Письмо уже отправлено. Подождите минуту перед повторной отправкой.' }, 429);
      }
    }

    const appOrigin = resolveAppOrigin(c, { isDev, appUrl });
    try {
      await issueEmailVerification({
        sql,
        mailer,
        logger,
        userId: cur.id,
        email: cur.email,
        fullName: cur.full_name,
        appOrigin,
        deliverImmediately: true,
      });
      await writeAuditLog(sql, {
        actorId: cur.id,
        action: 'auth.email_verification_sent',
        entityType: 'user',
        entityId: cur.id,
      });
      return c.json({ ok: true, sent: true });
    } catch (err) {
      logger?.warn?.('email_verification_resend_failed', { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: 'Не получилось отправить письмо. Попробуйте чуть позже.' }, 502);
    }
  });
}

export { resolveAppOrigin };
