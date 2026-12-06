import {
  createHash,
  createPublicKey,
  randomUUID,
  verify as cryptoVerify,
  type JsonWebKeyInput,
} from 'node:crypto';
import type { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type {
  AppContext,
  AppDeps,
  AppEnv,
  AuthRole,
  DbRow,
  FetchLike,
  GrammaticalGender,
} from '../types.ts';
import { randomToken, safeEqualSecret, sha256Hex } from '../shared/crypto.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { hashPassword } from '../shared/password.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { createSession, publicUser, writeAuditLog } from './auth.ts';

export const TELEGRAM_OIDC_ISSUER = 'https://oauth.telegram.org';
export const TELEGRAM_OIDC_AUTH_URL = `${TELEGRAM_OIDC_ISSUER}/auth`;
export const TELEGRAM_OIDC_TOKEN_URL = `${TELEGRAM_OIDC_ISSUER}/token`;
export const TELEGRAM_OIDC_JWKS_URL = `${TELEGRAM_OIDC_ISSUER}/.well-known/jwks.json`;

const STATE_COOKIE = 'tg_oidc_state';
const STATE_TTL_SEC = 10 * 60;
const JWKS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SEC = 60;
const REGISTER_LOCK_KEY = 7281901;
const VALID_GENDERS: ReadonlySet<string> = new Set<GrammaticalGender>(['female', 'male', 'neutral']);
const ALLOWED_ALGS: ReadonlySet<string> = new Set(['RS256', 'ES256', 'EdDSA']);
const DEFAULT_APP_URL = 'https://app.example.com';

export interface RequestHeaderContext {
  req: {
    url: string;
    header(name: string): string | undefined;
  };
}

export type TelegramJwk = JsonWebKeyInput['key'] & {
  kid?: string;
  alg?: string;
};

export interface CreateJwksVerifierOptions {
  fetchImpl?: FetchLike;
  jwksUrl?: string;
}

export interface VerifyIdTokenOptions {
  clientId: string | number;
  expectedNonce?: string | null;
  nowSec?: number;
}

export interface VerifiedTelegramIdentity {
  telegramId: string;
  telegramUsername: string;
  fullName: string;
  payload: Record<string, unknown>;
}

type TelegramRegisterTxResult =
  | { errorCode: string }
  | {
      errorCode?: undefined;
      user: DbRow;
      existed: boolean;
      viaInvite?: boolean;
      isFirstUser?: boolean;
    };

function isGrammaticalGender(value: unknown): value is GrammaticalGender {
  return typeof value === 'string' && VALID_GENDERS.has(value);
}

function base64UrlToBuffer(value: unknown): Buffer {
  const normalized = String(value || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('base64url');
}

function isSecureRequest(c: AppContext, isDev: boolean): boolean {
  if (isDev) return false;
  const proto = c.req.header('x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim() === 'https';
  if (c.req.url.startsWith('https://')) return true;
  return process.env.NODE_ENV === 'production';
}

function sanitizeNextPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.length > 300) return '';
  return trimmed;
}

function isLocalHostHeader(hostHeader: unknown): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\]|::1)(?::\d+)?$/i.test(String(hostHeader || '').trim());
}

export function resolveRedirectUri(
  c: RequestHeaderContext,
  { isDev, appUrl }: { isDev?: boolean; appUrl?: string },
): string {
  const forwardedProto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim();
  const forwardedHost = (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0].trim();
  const cleanAppUrl = String(appUrl || '').trim().replace(/\/+$/, '');

  if (!isDev) {
    if (cleanAppUrl) {
      return `${cleanAppUrl}/api/auth/telegram/callback`;
    }
    if (!forwardedHost || !isLocalHostHeader(forwardedHost)) {
      return `${DEFAULT_APP_URL}/api/auth/telegram/callback`;
    }
  }
  if (forwardedHost) {
    const proto = forwardedProto || (c.req.url.startsWith('https://') ? 'https' : 'http');
    return `${proto}://${forwardedHost}/api/auth/telegram/callback`;
  }
  const url = new URL(c.req.url);
  return `${url.origin}/api/auth/telegram/callback`;
}

function defaultHomeForRole(role: unknown): string {
  return role === 'teacher' || role === 'admin' ? '/teacher' : '/plan';
}

function appendQueryParam(path: string, key: string, value: string): string {
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

function fallbackPathForPurpose(purpose: unknown): string {
  if (purpose === 'link') return '/profile';
  if (purpose === 'register') return '/register';
  return '/login';
}

function verifyJwtSignature(
  alg: string,
  signingInputBuf: Buffer,
  sigBuf: Buffer,
  jwk: TelegramJwk,
): boolean {
  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  if (alg === 'RS256') {
    return cryptoVerify('RSA-SHA256', signingInputBuf, publicKey, sigBuf);
  }
  if (alg === 'ES256') {
    return cryptoVerify('SHA256', signingInputBuf, { key: publicKey, dsaEncoding: 'ieee-p1363' }, sigBuf);
  }
  if (alg === 'EdDSA') {
    return cryptoVerify(null, signingInputBuf, publicKey, sigBuf);
  }
  return false;
}

export function createJwksVerifier({
  fetchImpl = globalThis.fetch,
  jwksUrl = TELEGRAM_OIDC_JWKS_URL,
}: CreateJwksVerifierOptions = {}): (
  idToken: unknown,
  options: VerifyIdTokenOptions,
) => Promise<VerifiedTelegramIdentity> {
  let cache: { keys: TelegramJwk[]; fetchedAt: number } = { keys: [], fetchedAt: 0 };

  async function loadKeys(force = false): Promise<TelegramJwk[]> {
    if (!force && cache.keys.length && Date.now() - cache.fetchedAt < JWKS_TTL_MS) {
      return cache.keys;
    }
    const res = await fetchImpl(jwksUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`JWKS HTTP ${res.status}`);
    }
    const data = (await res.json()) as { keys?: unknown } | null;
    const keys = Array.isArray(data?.keys) ? (data.keys as TelegramJwk[]) : [];
    if (!keys.length) {
      throw new Error('Empty JWKS response');
    }
    cache = { keys, fetchedAt: Date.now() };
    return keys;
  }

  return async function verifyIdToken(
    idToken: unknown,
    { clientId, expectedNonce, nowSec = Math.floor(Date.now() / 1000) }: VerifyIdTokenOptions,
  ): Promise<VerifiedTelegramIdentity> {
    if (typeof idToken !== 'string') throw new Error('Missing id_token');
    const parts = idToken.split('.');
    if (parts.length !== 3) throw new Error('Malformed JWT');

    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(base64UrlToBuffer(parts[0]).toString('utf8')) as Record<string, unknown>;
      payload = JSON.parse(base64UrlToBuffer(parts[1]).toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new Error('Invalid JWT JSON');
    }

    const alg = typeof header?.alg === 'string' ? header.alg : '';
    if (!ALLOWED_ALGS.has(alg)) {
      throw new Error(`Unsupported JWT alg: ${alg || 'none'}`);
    }

    const kid = typeof header?.kid === 'string' ? header.kid : '';
    let keys = await loadKeys(false);
    let candidate = keys.find((k) => (!kid || k.kid === kid) && (!k.alg || k.alg === alg));
    if (!candidate) {
      keys = await loadKeys(true);
      candidate = keys.find((k) => (!kid || k.kid === kid) && (!k.alg || k.alg === alg));
    }
    if (!candidate) {
      throw new Error('Matching JWKS key not found');
    }

    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = base64UrlToBuffer(parts[2]);
    if (!verifyJwtSignature(alg, signingInput, signature, candidate)) {
      throw new Error('Invalid JWT signature');
    }

    if (payload?.iss !== TELEGRAM_OIDC_ISSUER) {
      throw new Error('Invalid token issuer');
    }

    const expectedAud = String(clientId);
    const aud = payload?.aud;
    const audValid = Array.isArray(aud) ? aud.map(String).includes(expectedAud) : String(aud) === expectedAud;
    if (!audValid) {
      throw new Error('Invalid token audience');
    }

    if (typeof payload?.exp !== 'number' || payload.exp <= nowSec - CLOCK_SKEW_SEC) {
      throw new Error('Token expired');
    }
    if (typeof payload?.iat === 'number' && payload.iat > nowSec + CLOCK_SKEW_SEC) {
      throw new Error('Token issued in the future');
    }
    if (expectedNonce && payload?.nonce !== undefined && String(payload.nonce) !== String(expectedNonce)) {
      throw new Error('Token nonce mismatch');
    }

    const rawId = payload?.id ?? payload?.sub;
    const telegramId = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
    if (!telegramId || telegramId.length > 64) {
      throw new Error('Missing Telegram user ID in token');
    }

    const telegramUsername =
      typeof payload?.preferred_username === 'string'
        ? payload.preferred_username.replace(/^@+/, '').trim().slice(0, 64)
        : '';

    const composedName = [payload?.given_name, payload?.family_name]
      .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
      .map((v) => v.trim())
      .join(' ');
    const rawName = typeof payload?.name === 'string' && payload.name.trim() ? payload.name.trim() : composedName;
    const fullName = (rawName || (telegramUsername ? `@${telegramUsername}` : 'Пользователь Telegram')).slice(0, 120);

    return { telegramId, telegramUsername, fullName, payload };
  };
}

export function registerTelegramAuthRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const {
    sql,
    isDev,
    auth,
    logger,
    telegramBotToken = process.env.TELEGRAM_BOT_TOKEN || '',
    telegramLoginClientId = process.env.TELEGRAM_LOGIN_CLIENT_ID || '',
    telegramLoginClientSecret = process.env.TELEGRAM_LOGIN_CLIENT_SECRET || '',
    appUrl = process.env.APP_URL || '',
    fetchImpl = globalThis.fetch,
    telegramOidcTokenUrl = TELEGRAM_OIDC_TOKEN_URL,
    telegramOidcJwksUrl = TELEGRAM_OIDC_JWKS_URL,
  } = deps;
  const { requireUser } = auth;

  const clientId = String(telegramLoginClientId || '').trim();
  const clientSecret = String(telegramLoginClientSecret || '').trim();
  const botToken = String(telegramBotToken || '').trim();
  const oidcEnabled = Boolean(clientId && clientSecret);
  const verifyIdToken = createJwksVerifier({ fetchImpl, jwksUrl: telegramOidcJwksUrl });

  const startLimiter = rateLimit({ windowMs: 5 * 60_000, max: 30 });
  const callbackLimiter = rateLimit({ windowMs: 5 * 60_000, max: 60 });
  const testLimiter = rateLimit({ windowMs: 5 * 60_000, max: 6 });

  // GET /api/auth/telegram/config
  app.get('/api/auth/telegram/config', (c) => {
    return c.json({
      enabled: oidcEnabled,
      botNotificationsEnabled: Boolean(botToken),
    });
  });

  // POST /api/auth/telegram/start
  app.post('/api/auth/telegram/start', startLimiter, async (c) => {
    if (!oidcEnabled) {
      return c.json({ error: 'Вход через Telegram не настроен на сервере' }, 503);
    }

    const body = await readJsonBody(c);
    if (!body) return c.json({ error: 'Некорректные данные' }, 400);

    const purpose: 'register' | 'link' | 'login' =
      body.purpose === 'register' || body.purpose === 'link' || body.purpose === 'login'
        ? body.purpose
        : 'login';
    const nextPath = sanitizeNextPath(body.next);

    let targetUserId: string | null = null;
    let inviteCodeHash: string | null = null;
    let grammaticalGender: GrammaticalGender = 'neutral';

    if (purpose === 'link') {
      const user = c.get('user');
      if (!user) return c.json({ error: 'Требуется вход в систему' }, 401);
      targetUserId = user.id;
    }

    if (purpose === 'register') {
      if (body.grammaticalGender !== undefined && body.grammaticalGender !== null && body.grammaticalGender !== '') {
        if (!isGrammaticalGender(body.grammaticalGender)) {
          return c.json({ error: 'Некорректное значение grammaticalGender' }, 400);
        }
        grammaticalGender = body.grammaticalGender;
      }

      const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM users`;
      const hasUsers = Number(countRows[0]?.cnt || 0) > 0;
      const inviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';

      if (hasUsers) {
        if (!inviteCode) {
          return c.json({ error: 'Для регистрации нужен код приглашения от преподавателя' }, 400);
        }
        const hash = sha256Hex(inviteCode);
        const inviteRows = await sql`SELECT * FROM invites WHERE code_hash = ${hash} LIMIT 1`;
        if (!inviteRows.length) {
          return c.json({ error: 'Приглашение недействительно или истекло' }, 400);
        }
        const inv = inviteRows[0];
        if (inv.used_count >= inv.max_uses) {
          return c.json({ error: 'Лимит использований приглашения исчерпан' }, 400);
        }
        if (inv.expires_at && new Date(inv.expires_at).getTime() <= Date.now()) {
          return c.json({ error: 'Срок действия приглашения истёк' }, 400);
        }
        inviteCodeHash = hash;
      }
    }

    await sql`DELETE FROM telegram_oidc_states WHERE expires_at < now() - interval '1 hour'`;

    const state = randomToken(24);
    const stateHash = sha256Hex(state);
    const codeVerifier = randomToken(32);
    const codeChallenge = sha256Base64Url(codeVerifier);
    const nonce = randomToken(16);
    const redirectUri = resolveRedirectUri(c, { isDev, appUrl });
    const expiresAt = new Date(Date.now() + STATE_TTL_SEC * 1000).toISOString();

    await sql`
      INSERT INTO telegram_oidc_states (
        state_hash, purpose, code_verifier, nonce, redirect_uri,
        next_path, target_user_id, invite_code_hash, grammatical_gender, expires_at
      )
      VALUES (
        ${stateHash}, ${purpose}, ${codeVerifier}, ${nonce}, ${redirectUri},
        ${nextPath}, ${targetUserId}, ${inviteCodeHash}, ${grammaticalGender}, ${expiresAt}::timestamptz
      )
    `;

    setCookie(c, STATE_COOKIE, stateHash, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/api/auth/telegram/callback',
      maxAge: STATE_TTL_SEC,
      secure: isSecureRequest(c, isDev),
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid profile telegram:bot_access',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    return c.json({
      authorizeUrl: `${TELEGRAM_OIDC_AUTH_URL}?${params.toString()}`,
    });
  });

  // GET /api/auth/telegram/callback
  app.get('/api/auth/telegram/callback', callbackLimiter, async (c) => {
    const cookieHash = getCookie(c, STATE_COOKIE) || '';
    deleteCookie(c, STATE_COOKIE, { path: '/api/auth/telegram/callback' });

    const errorParam = (c.req.query('error') || '').trim();
    const state = (c.req.query('state') || '').trim();
    const code = (c.req.query('code') || '').trim();

    if (!oidcEnabled) {
      return c.redirect(appendQueryParam('/login', 'tg_error', 'disabled'), 302);
    }

    const stateHash = state ? sha256Hex(state) : '';
    let stateRow: DbRow | null = null;
    if (stateHash) {
      const deleted = await sql`
        DELETE FROM telegram_oidc_states
        WHERE state_hash = ${stateHash} AND expires_at > now()
        RETURNING *
      `;
      stateRow = deleted[0] || null;
    }

    const fallback = fallbackPathForPurpose(stateRow?.purpose || 'login');

    if (errorParam) {
      return c.redirect(appendQueryParam(fallback, 'tg_error', 'cancelled'), 302);
    }

    if (!stateRow || !code || !cookieHash || !safeEqualSecret(stateHash, cookieHash)) {
      return c.redirect(appendQueryParam(fallback, 'tg_error', 'state_invalid'), 302);
    }

    // Exchange authorization code for id_token
    let tokenPayload: Record<string, unknown> | null;
    try {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: String(stateRow.redirect_uri),
        code_verifier: String(stateRow.code_verifier),
        client_id: clientId,
      });
      const tokenRes = await fetchImpl(telegramOidcTokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          Authorization: `Basic ${basic}`,
        },
        body: form.toString(),
        signal: AbortSignal.timeout(12_000),
      });
      if (!tokenRes.ok) {
        logger?.warn?.('telegram_oidc_token_failed', { status: tokenRes.status });
        return c.redirect(appendQueryParam(fallback, 'tg_error', 'exchange_failed'), 302);
      }
      tokenPayload = (await tokenRes.json()) as Record<string, unknown> | null;
    } catch (err) {
      logger?.warn?.('telegram_oidc_token_error', { error: err instanceof Error ? err.message : String(err) });
      return c.redirect(appendQueryParam(fallback, 'tg_error', 'exchange_failed'), 302);
    }

    // Verify signed JWT id_token against Telegram JWKS
    let identity: VerifiedTelegramIdentity;
    try {
      identity = await verifyIdToken(tokenPayload?.id_token, {
        clientId,
        expectedNonce: stateRow.nonce ? String(stateRow.nonce) : null,
      });
    } catch (err) {
      logger?.warn?.('telegram_oidc_verify_failed', { error: err instanceof Error ? err.message : String(err) });
      return c.redirect(appendQueryParam(fallback, 'tg_error', 'token_invalid'), 302);
    }

    const { telegramId, telegramUsername, fullName } = identity;

    // Purpose 1: Link Telegram to existing signed-in user
    if (stateRow.purpose === 'link') {
      const currentUser = c.get('user');
      if (!currentUser || currentUser.id !== stateRow.target_user_id) {
        return c.redirect(appendQueryParam('/profile', 'tg_error', 'session_mismatch'), 302);
      }
      const existingOwner = await sql`
        SELECT id FROM users WHERE telegram_id = ${telegramId} AND id <> ${currentUser.id} LIMIT 1
      `;
      if (existingOwner.length) {
        return c.redirect(appendQueryParam('/profile', 'tg_error', 'already_linked'), 302);
      }
      await sql`
        UPDATE users
        SET telegram_id = ${telegramId}, telegram_username = ${telegramUsername}
        WHERE id = ${currentUser.id}
      `;
      await writeAuditLog(sql, {
        actorId: currentUser.id,
        action: 'auth.telegram_link',
        entityType: 'user',
        entityId: currentUser.id,
        meta: { telegramId, telegramUsername },
      });
      return c.redirect('/profile?tg_linked=1', 302);
    }

    // Purpose 2: Login existing linked account
    if (stateRow.purpose === 'login') {
      const users = await sql`SELECT * FROM users WHERE telegram_id = ${telegramId} LIMIT 1`;
      if (!users.length) {
        return c.redirect(appendQueryParam('/login', 'tg_error', 'not_linked'), 302);
      }
      const user = users[0];
      if (!user.active) {
        return c.redirect(appendQueryParam('/login', 'tg_error', 'inactive'), 302);
      }
      if (telegramUsername && user.telegram_username !== telegramUsername) {
        await sql`UPDATE users SET telegram_username = ${telegramUsername} WHERE id = ${user.id}`;
      }
      await createSession(sql, c, String(user.id), isDev);
      await writeAuditLog(sql, {
        actorId: String(user.id),
        action: 'auth.telegram_login',
        entityType: 'user',
        entityId: String(user.id),
        meta: { telegramId },
      });
      const dest = stateRow.next_path ? String(stateRow.next_path) : defaultHomeForRole(user.role);
      return c.redirect(dest, 302);
    }

    // Purpose 3: Register via invite (or login if Telegram already registered)
    const passwordHash = await hashPassword(randomToken(32));
    const newUserId = randomUUID();
    const syntheticEmail = `tg_${telegramId}@telegram.local`;

    const regResult = await runInTx<TelegramRegisterTxResult>(sql, async (txSql) => {
      await txSql`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;

      const byTelegram = await txSql`SELECT * FROM users WHERE telegram_id = ${telegramId} LIMIT 1`;
      if (byTelegram.length) {
        if (!byTelegram[0].active) return { errorCode: 'inactive' };
        if (telegramUsername && byTelegram[0].telegram_username !== telegramUsername) {
          await txSql`UPDATE users SET telegram_username = ${telegramUsername} WHERE id = ${byTelegram[0].id}`;
        }
        return { user: byTelegram[0], existed: true };
      }

      const countRows = await txSql`SELECT COUNT(*)::int AS cnt FROM users`;
      const isFirstUser = Number(countRows[0]?.cnt || 0) === 0;
      let role: AuthRole = 'admin';
      let invite: DbRow | null = null;

      if (!isFirstUser) {
        if (!stateRow.invite_code_hash) return { errorCode: 'invite_invalid' };
        const inviteRows = await txSql`
          SELECT * FROM invites WHERE code_hash = ${stateRow.invite_code_hash} LIMIT 1 FOR UPDATE
        `;
        if (!inviteRows.length) return { errorCode: 'invite_invalid' };
        invite = inviteRows[0];
        if (invite.used_count >= invite.max_uses) return { errorCode: 'invite_exhausted' };
        if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
          return { errorCode: 'invite_expired' };
        }
        role = invite.role as AuthRole;
        const updated = await txSql`
          UPDATE invites SET used_count = used_count + 1
          WHERE id = ${invite.id} AND used_count < max_uses RETURNING *
        `;
        if (!updated.length) return { errorCode: 'invite_exhausted' };
      }

      const inserted = await txSql`
        INSERT INTO users (
          id, email, password_hash, full_name, role,
          grammatical_gender, telegram_id, telegram_username
        )
        VALUES (
          ${newUserId}, ${syntheticEmail}, ${passwordHash}, ${fullName}, ${role},
          ${stateRow.grammatical_gender}, ${telegramId}, ${telegramUsername}
        )
        RETURNING *
      `;

      if (invite && role === 'student' && invite.teacher_id) {
        await txSql`
          INSERT INTO teacher_students (teacher_id, student_id)
          VALUES (${invite.teacher_id}, ${newUserId})
          ON CONFLICT (teacher_id, student_id) DO NOTHING
        `;
      }
      if (invite && invite.course_id) {
        const courseRows = await txSql`SELECT id FROM courses WHERE id = ${invite.course_id} LIMIT 1`;
        if (courseRows.length) {
          await txSql`
            INSERT INTO enrollments (id, user_id, course_id, teacher_id, status)
            VALUES (${randomUUID()}, ${newUserId}, ${invite.course_id}, ${invite.teacher_id}, 'active')
            ON CONFLICT (user_id, course_id) DO NOTHING
          `;
        }
      }

      return { user: inserted[0], existed: false, viaInvite: Boolean(invite), isFirstUser };
    });

    if (regResult.errorCode !== undefined) {
      return c.redirect(appendQueryParam('/register', 'tg_error', regResult.errorCode), 302);
    }

    await createSession(sql, c, String(regResult.user.id), isDev);
    await writeAuditLog(sql, {
      actorId: String(regResult.user.id),
      action: regResult.existed ? 'auth.telegram_login' : 'auth.telegram_register',
      entityType: 'user',
      entityId: String(regResult.user.id),
      meta: { telegramId, viaInvite: Boolean(regResult.viaInvite) },
    });

    const dest = stateRow.next_path ? String(stateRow.next_path) : defaultHomeForRole(regResult.user.role);
    return c.redirect(dest, 302);
  });

  // POST /api/auth/telegram/unlink
  app.post('/api/auth/telegram/unlink', requireUser, async (c) => {
    const user = c.get('user')!;
    const existing = await sql`SELECT * FROM users WHERE id = ${user.id} LIMIT 1`;
    if (!existing.length) return c.json({ error: 'Пользователь не найден' }, 404);
    const cur = existing[0];
    if (typeof cur.email === 'string' && cur.email.endsWith('@telegram.local')) {
      return c.json(
        { error: 'Нельзя отвязать Telegram от аккаунта без почты и пароля — вы потеряете доступ.' },
        400,
      );
    }
    const rows = await sql`
      UPDATE users
      SET telegram_id = NULL, telegram_username = ''
      WHERE id = ${user.id}
      RETURNING *
    `;
    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'auth.telegram_unlink',
      entityType: 'user',
      entityId: user.id,
    });
    return c.json({ user: publicUser(rows[0]) });
  });

  // POST /api/auth/telegram/test
  app.post('/api/auth/telegram/test', requireUser, testLimiter, async (c) => {
    if (!botToken) {
      return c.json({ error: 'Уведомления Telegram не настроены на сервере' }, 503);
    }
    const user = c.get('user')!;
    const rows = await sql`SELECT telegram_id FROM users WHERE id = ${user.id} LIMIT 1`;
    const chatId = rows[0]?.telegram_id || null;
    if (!chatId) {
      return c.json({ error: 'Сначала подключите Telegram в профиле' }, 400);
    }
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: 'Тестовое уведомление от платформы «Математика». Уведомления настроены и работают.',
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        const errBody = (await response.json().catch(() => null)) as { description?: unknown } | null;
        const desc = typeof errBody?.description === 'string' ? errBody.description : '';
        if (response.status === 403 || /blocked|initiated/i.test(desc)) {
          return c.json(
            { error: 'Бот не может написать первым — откройте бота в Telegram и нажмите «Запустить».' },
            400,
          );
        }
        return c.json({ error: `Telegram вернул ошибку (${response.status})` }, 502);
      }
      return c.json({ ok: true });
    } catch {
      return c.json({ error: 'Не получилось связаться с Telegram. Попробуйте позже.' }, 502);
    }
  });
}
