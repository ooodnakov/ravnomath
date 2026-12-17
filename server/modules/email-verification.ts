import type { Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import type { AppDeps, AppEnv, AppLogger, JobQueue, Mailer, SqlClient } from '../types.ts';
import { randomToken, sha256Hex } from '../shared/crypto.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { buildPasswordResetEmail } from '../shared/mailer.ts';
import { hashPassword } from '../shared/password.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { SESSION_COOKIE, writeAuditLog } from './auth.ts';

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface RequestOriginContext {
  req: {
    url: string;
    header(name: string): string | undefined;
  };
}

export interface IssueEmailVerificationInput {
  sql: SqlClient;
  mailer?: Mailer | null;
  jobs?: JobQueue | null;
  logger?: AppLogger | null;
  userId: string;
  email: string;
  fullName?: string;
  appOrigin: string;
  deliverImmediately?: boolean;
}

export interface IssueEmailVerificationResult {
  sent: boolean;
  token?: string;
}

type ConsumeVerificationResult =
  | { ok: false; error: string }
  | { ok: true; userId: string; email: string };

type ResetPasswordTxResult = { ok: false } | { ok: true; userId: string };

function resolveAppOrigin(
  c: RequestOriginContext,
  { isDev, appUrl }: { isDev?: boolean; appUrl?: string },
): string {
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
}: IssueEmailVerificationInput): Promise<IssueEmailVerificationResult> {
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
      void jobs.processNext().catch((err: unknown) => {
        logger?.warn?.('email_verification_kick_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    return { sent: true, token: rawToken };
  }

  await mailer.sendMail({ to: cleanEmail, subject, text, html });
  return { sent: true, token: rawToken };
}

async function consumeVerificationToken(
  sql: SqlClient,
  rawToken: unknown,
): Promise<ConsumeVerificationResult> {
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
    actorId: String(row.user_id),
    action: 'auth.email_verified',
    entityType: 'user',
    entityId: String(row.user_id),
    meta: { email: updated[0].email },
  });

  return { ok: true, userId: String(updated[0].id), email: String(updated[0].email) };
}

export function registerEmailVerificationRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, isDev, auth, mailer, jobs, logger, appUrl = process.env.APP_URL || '' } = deps;
  const { requireUser } = auth;

  const verifyLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });
  const resendLimiter = rateLimit({ windowMs: 10 * 60_000, max: 5 });
  const forgotLimiter = rateLimit({ windowMs: 15 * 60_000, max: 10 });
  const resetLimiter = rateLimit({ windowMs: 15 * 60_000, max: 20 });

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
    const user = c.get('user')!;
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
        userId: String(cur.id),
        email: String(cur.email),
        fullName: String(cur.full_name || ''),
        appOrigin,
        deliverImmediately: true,
      });
      await writeAuditLog(sql, {
        actorId: String(cur.id),
        action: 'auth.email_verification_sent',
        entityType: 'user',
        entityId: String(cur.id),
      });
      return c.json({ ok: true, sent: true });
    } catch (err) {
      logger?.warn?.('email_verification_resend_failed', { error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: 'Не получилось отправить письмо. Попробуйте чуть позже.' }, 502);
    }
  });

  // POST /api/auth/forgot-password (always returns 200 { ok: true } to prevent account enumeration)
  app.post('/api/auth/forgot-password', forgotLimiter, async (c) => {
    const body = await readJsonBody(c);
    const cleanEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';

    if (
      cleanEmail &&
      cleanEmail.length <= 160 &&
      EMAIL_RE.test(cleanEmail) &&
      !cleanEmail.endsWith('@telegram.local') &&
      mailer?.enabled
    ) {
      try {
        const rows = await sql`
          SELECT id, email, full_name, active, credentials_version
          FROM users
          WHERE LOWER(email) = ${cleanEmail}
          LIMIT 1
        `;
        const target = rows[0];
        if (target && target.active !== false) {
          await sql`
            DELETE FROM password_reset_tokens
            WHERE user_id = ${target.id} AND consumed_at IS NULL
          `;

          const rawToken = randomToken(32);
          const tokenHash = sha256Hex(rawToken);
          const expiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString();
          const credentialsVersion = Number(target.credentials_version ?? 1);

          await sql`
            INSERT INTO password_reset_tokens (token_hash, user_id, credentials_version, expires_at)
            VALUES (${tokenHash}, ${target.id}, ${credentialsVersion}, ${expiresAt}::timestamptz)
          `;

          const appOrigin = resolveAppOrigin(c, { isDev, appUrl });
          const resetUrl = `${appOrigin.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(rawToken)}`;
          const buildReset =
            typeof mailer.buildPasswordResetEmail === 'function'
              ? mailer.buildPasswordResetEmail
              : buildPasswordResetEmail;
          const { subject, text, html } = buildReset({
            fullName: String(target.full_name || ''),
            resetUrl,
          });

          if (jobs && typeof jobs.enqueueJob === 'function') {
            await jobs.enqueueJob({
              queue: 'send_email',
              payload: {
                to: cleanEmail,
                subject,
                text,
                html,
                userId: target.id,
                kind: 'password_reset',
              },
            });
            if (typeof jobs.processNext === 'function') {
              void jobs.processNext().catch((err: unknown) => {
                logger?.warn?.('password_reset_kick_failed', {
                  error: err instanceof Error ? err.message : String(err),
                });
              });
            }
          } else {
            await mailer.sendMail({ to: cleanEmail, subject, text, html });
          }

          await writeAuditLog(sql, {
            actorId: String(target.id),
            action: 'auth.password_reset_requested',
            entityType: 'user',
            entityId: String(target.id),
          });
        }
      } catch (err) {
        logger?.warn?.('password_reset_request_failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return c.json({ ok: true });
  });

  // POST /api/auth/reset-password
  app.post('/api/auth/reset-password', resetLimiter, async (c) => {
    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (password.length < 8 || password.length > 128) {
      return c.json({ error: 'Пароль должен содержать от 8 до 128 символов' }, 400);
    }
    if (!token || token.length < 16 || token.length > 256) {
      return c.json({ error: 'Ссылка для сброса пароля недействительна или устарела' }, 400);
    }

    const tokenHash = sha256Hex(token);
    const nextHash = await hashPassword(password);

    const result = await runInTx<ResetPasswordTxResult>(sql, async (txSql) => {
      const consumed = await txSql`
        UPDATE password_reset_tokens prt
        SET consumed_at = now()
        FROM users u
        WHERE prt.token_hash = ${tokenHash}
          AND prt.consumed_at IS NULL
          AND prt.expires_at > now()
          AND u.id = prt.user_id
          AND u.active = true
          AND prt.credentials_version = u.credentials_version
        RETURNING prt.user_id
      `;
      if (!consumed.length) {
        return { ok: false };
      }

      const userId = String(consumed[0].user_id);
      await txSql`
        UPDATE users
        SET password_hash = ${nextHash},
            credentials_version = credentials_version + 1
        WHERE id = ${userId}
      `;
      await txSql`DELETE FROM sessions WHERE user_id = ${userId}`;
      await txSql`
        UPDATE oauth_tokens
        SET revoked_at = now()
        WHERE user_id = ${userId} AND revoked_at IS NULL
      `;
      await txSql`DELETE FROM mcp_tokens WHERE user_id = ${userId}`;
      await txSql`DELETE FROM push_subscriptions WHERE user_id = ${userId}`;
      await txSql`
        DELETE FROM password_reset_tokens
        WHERE user_id = ${userId} AND consumed_at IS NULL
      `;
      return { ok: true, userId };
    });

    if (!result.ok) {
      return c.json({ error: 'Ссылка для сброса пароля недействительна или уже использована' }, 400);
    }

    if (c.get('user')?.id === result.userId) {
      deleteCookie(c, SESSION_COOKIE, { path: '/' });
    }

    await writeAuditLog(sql, {
      actorId: result.userId,
      action: 'auth.password_reset_completed',
      entityType: 'user',
      entityId: result.userId,
    });

    return c.json({ ok: true });
  });
}

export { resolveAppOrigin };
