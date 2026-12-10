import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createECDH, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import { createMailer, type SendRawEmailPayload } from '../server/shared/mailer.ts';
import { toBase64Url } from '../server/shared/web-push.ts';
import type { FetchLike } from '../server/types.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

function extractCookie(headers: Headers, name: string): string {
  const raw = headers.get('set-cookie') || '';
  const m = new RegExp(`(${name}=[^;]+)`).exec(raw);
  return m ? m[1] : '';
}

async function makeTelegramOidcEnv() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid: 'tg-sec-key-1',
    alg: 'RS256',
  };
  const clientId = '987654321';
  const clientSecret = 'tg-oidc-secret-value';

  function signIdToken(claims: Record<string, unknown>): string {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'tg-sec-key-1', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        iss: 'https://oauth.telegram.org',
        aud: clientId,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      }),
    ).toString('base64url');
    const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${body}`, 'utf8'), privateKey).toString('base64url');
    return `${header}.${body}.${sig}`;
  }

  let nextClaims: Record<string, unknown> | null = null;
  const mockFetch: FetchLike = async (url) => {
    const u = String(url);
    if (u.endsWith('/.well-known/jwks.json')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.endsWith('/token')) {
      assert.ok(nextClaims, 'Expected nextClaims to be set before token exchange');
      return new Response(JSON.stringify({ id_token: signIdToken(nextClaims), token_type: 'Bearer' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${u}`);
  };

  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-tg-sec-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
    appUrl: 'https://app.example.com',
    telegramLoginClientId: clientId,
    telegramLoginClientSecret: clientSecret,
    fetchImpl: mockFetch,
  });

  async function req(
    method: string,
    urlPath: string,
    {
      body = undefined,
      cookie = '',
    }: {
      body?: unknown;
      cookie?: string;
    } = {},
  ) {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    const nextCookie = extractCookie(response.headers, 'math_session') || cookie;
    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (contentType.includes('application/json')) {
      json = await response.json().catch(() => null);
    }
    return { status: response.status, headers: response.headers, json, cookie: nextCookie };
  }

  return {
    db,
    sql,
    req,
    setNextClaims(claims: Record<string, unknown>) {
      nextClaims = claims;
    },
    async cleanup() {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('Profile edits isolate telegramContact from verified telegramId and cannot hijack Telegram login', async () => {
  const env = await makeTelegramOidcEnv();
  try {
    // 1. Bootstrap admin + student attacker
    const adminReg = await env.req('POST', '/api/auth/register', {
      body: { email: 'admin@sec.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(adminReg.status, 201);

    const inv = await env.req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(inv.status, 201);

    const attacker = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'attacker@sec.test',
        password: 'password123',
        fullName: 'Олег',
        inviteCode: inv.json.code,
      },
    });
    assert.equal(attacker.status, 201);

    // 2. Attacker tries to claim victim's numeric Telegram ID via PATCH /api/me/profile
    const hijackAttempt = await env.req('PATCH', '/api/me/profile', {
      cookie: attacker.cookie,
      body: { telegramId: '555999111' },
    });
    assert.equal(hijackAttempt.status, 400);

    // Unknown snake_case fields in PATCH /api/me/profile must also leave telegram_id/telegram_username untouched
    const snakeAttempt = await env.req('PATCH', '/api/me/profile', {
      cookie: attacker.cookie,
      body: { fullName: 'Олег Обновлённый', telegram_id: '555999111', telegram_username: 'victim' },
    });
    assert.equal(snakeAttempt.status, 200);
    assert.equal(snakeAttempt.json.user.telegramId, null);
    assert.equal(snakeAttempt.json.user.telegramUsername, '');

    // 3. Attacker sets editable telegramContact to victim's Telegram ID/handle
    const contactUpdate = await env.req('PATCH', '/api/me/profile', {
      cookie: attacker.cookie,
      body: { telegramContact: '555999111' },
    });
    assert.equal(contactUpdate.status, 200);
    assert.equal(contactUpdate.json.user.telegramContact, '555999111');
    assert.equal(contactUpdate.json.user.telegramId, null);

    // 4. Victim attempts Telegram OIDC login for 555999111 -> must NOT log into attacker's account
    const startLogin = await env.req('POST', '/api/auth/telegram/start', {
      body: { purpose: 'login' },
    });
    assert.equal(startLogin.status, 200);
    const loginUrl = new URL(startLogin.json.authorizeUrl);
    const loginCookie = extractCookie(startLogin.headers, 'tg_oidc_state');
    env.setNextClaims({
      sub: '555999111',
      id: 555999111,
      name: 'Жертва',
      preferred_username: 'victim_tg',
      nonce: loginUrl.searchParams.get('nonce'),
    });
    const loginCb = await env.req(
      'GET',
      `/api/auth/telegram/callback?code=c1&state=${encodeURIComponent(loginUrl.searchParams.get('state') || '')}`,
      { cookie: loginCookie },
    );
    assert.equal(loginCb.status, 302);
    assert.equal(loginCb.headers.get('location'), '/login?tg_error=not_linked');

    // 5. Verified OIDC link binds telegramId without overwriting telegramContact
    const victim = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'victim@sec.test',
        password: 'password123',
        fullName: 'Виктория',
        inviteCode: inv.json.code,
      },
    });
    assert.equal(victim.status, 201);
    const victimContact = await env.req('PATCH', '/api/me/profile', {
      cookie: victim.cookie,
      body: { telegramContact: '@vika_public' },
    });
    assert.equal(victimContact.status, 200);

    const startLink = await env.req('POST', '/api/auth/telegram/start', {
      cookie: victim.cookie,
      body: { purpose: 'link' },
    });
    const linkUrl = new URL(startLink.json.authorizeUrl);
    const linkCookie = extractCookie(startLink.headers, 'tg_oidc_state');
    env.setNextClaims({
      sub: '555999111',
      id: 555999111,
      name: 'Виктория',
      preferred_username: 'victim_tg',
      nonce: linkUrl.searchParams.get('nonce'),
    });
    const linkCb = await env.req(
      'GET',
      `/api/auth/telegram/callback?code=c2&state=${encodeURIComponent(linkUrl.searchParams.get('state') || '')}`,
      { cookie: `${victim.cookie}; ${linkCookie}` },
    );
    assert.equal(linkCb.status, 302);
    assert.equal(linkCb.headers.get('location'), '/profile?tg_linked=1');

    // 6. Profile edits on linked email+password user cannot clear or overwrite verified telegramId
    const clearViaProfile = await env.req('PATCH', '/api/me/profile', {
      cookie: victim.cookie,
      body: { telegramId: null },
    });
    assert.equal(clearViaProfile.status, 400);

    const changeViaProfile = await env.req('PATCH', '/api/me/profile', {
      cookie: victim.cookie,
      body: { telegramId: '111222333' },
    });
    assert.equal(changeViaProfile.status, 400);

    // Updating editable profile fields preserves verified binding and editable contact
    const editOtherFields = await env.req('PATCH', '/api/me/profile', {
      cookie: victim.cookie,
      body: { fullName: 'Виктория Смирнова', telegramContact: '@vika_alt', telegramId: '555999111' },
    });
    assert.equal(editOtherFields.status, 200);
    assert.equal(editOtherFields.json.user.telegramId, '555999111');
    assert.equal(editOtherFields.json.user.telegramUsername, 'victim_tg');
    assert.equal(editOtherFields.json.user.telegramContact, '@vika_alt');

    // 7. Unlink via verified endpoint clears telegramId/telegramUsername, keeps telegramContact
    const unlinked = await env.req('POST', '/api/auth/telegram/unlink', { cookie: victim.cookie });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.json.user.telegramId, null);
    assert.equal(unlinked.json.user.telegramUsername, '');
    assert.equal(unlinked.json.user.telegramContact, '@vika_alt');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Sole-login-method protection blocks profile edits from removing or changing telegramId on Telegram-only accounts', async () => {
  const env = await makeTelegramOidcEnv();
  try {
    const adminReg = await env.req('POST', '/api/auth/register', {
      body: { email: 'admin@sole.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(adminReg.status, 201);

    const inv = await env.req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(inv.status, 201);

    // Register pure Telegram-only student (tg_777888999@telegram.local)
    const startReg = await env.req('POST', '/api/auth/telegram/start', {
      body: { purpose: 'register', inviteCode: inv.json.code, grammaticalGender: 'male' },
    });
    assert.equal(startReg.status, 200);
    const regUrl = new URL(startReg.json.authorizeUrl);
    const regStateCookie = extractCookie(startReg.headers, 'tg_oidc_state');
    env.setNextClaims({
      sub: '777888999',
      id: 777888999,
      name: 'Дмитрий ТГ',
      preferred_username: 'dmitry_math',
      nonce: regUrl.searchParams.get('nonce'),
    });
    const regCb = await env.req(
      'GET',
      `/api/auth/telegram/callback?code=creg&state=${encodeURIComponent(regUrl.searchParams.get('state') || '')}`,
      { cookie: regStateCookie },
    );
    assert.equal(regCb.status, 302);
    const tgCookie = extractCookie(regCb.headers, 'math_session');
    assert.ok(tgCookie.startsWith('math_session='));

    // Unlink endpoint rejects
    const unlinkRes = await env.req('POST', '/api/auth/telegram/unlink', { cookie: tgCookie });
    assert.equal(unlinkRes.status, 400);

    // Profile PATCH trying to clear or replace telegramId also rejects with matching sole-login-method error
    for (const badBody of [{ telegramId: null }, { telegramId: '' }, { telegramId: '123456789' }]) {
      const patchRes = await env.req('PATCH', '/api/me/profile', {
        cookie: tgCookie,
        body: badBody,
      });
      assert.equal(patchRes.status, 400);
      assert.equal(patchRes.json.error, unlinkRes.json.error);
    }

    // Profile PATCH updating editable fields (including telegramContact) succeeds without touching telegramId
    const okPatch = await env.req('PATCH', '/api/me/profile', {
      cookie: tgCookie,
      body: { fullName: 'Дмитрий Иванов', telegramContact: '@dmitry_contact', grade: '10 класс' },
    });
    assert.equal(okPatch.status, 200);
    assert.equal(okPatch.json.user.fullName, 'Дмитрий Иванов');
    assert.equal(okPatch.json.user.telegramContact, '@dmitry_contact');
    assert.equal(okPatch.json.user.telegramId, '777888999');
    assert.equal(okPatch.json.user.telegramUsername, 'dmitry_math');

    // User can still log in via Telegram OIDC afterwards
    const startLogin = await env.req('POST', '/api/auth/telegram/start', {
      body: { purpose: 'login' },
    });
    const loginUrl = new URL(startLogin.json.authorizeUrl);
    const loginStateCookie = extractCookie(startLogin.headers, 'tg_oidc_state');
    env.setNextClaims({
      sub: '777888999',
      id: 777888999,
      name: 'Дмитрий ТГ',
      preferred_username: 'dmitry_math',
      nonce: loginUrl.searchParams.get('nonce'),
    });
    const loginCb = await env.req(
      'GET',
      `/api/auth/telegram/callback?code=clogin&state=${encodeURIComponent(loginUrl.searchParams.get('state') || '')}`,
      { cookie: loginStateCookie },
    );
    assert.equal(loginCb.status, 302);
    assert.equal(loginCb.headers.get('location'), '/plan');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Migration 0027 migrates legacy non-numeric profile handles to telegram_contact, preserves verified numeric telegram_id, and is idempotent', async () => {
  const db = new PGlite();
  const sql = createPgliteSql(db);
  try {
    // Apply migrations 0001..0025 first (everything except 0027)
    const migrationsDir = path.resolve(import.meta.dir, '../server/migrations');
    await runMigrations(sql, { migrationsDir });

    // Simulate pre-0027 state by removing 0027 columns/record and inserting legacy rows
    await sql`DELETE FROM schema_migrations WHERE version = '0027_auth_security'`;
    await sql`DROP INDEX IF EXISTS idx_push_subscriptions_session_id`;
    await sql`ALTER TABLE push_subscriptions DROP COLUMN IF EXISTS session_id`;
    await sql`ALTER TABLE password_reset_tokens DROP COLUMN IF EXISTS credentials_version`;
    await sql`ALTER TABLE users DROP COLUMN IF EXISTS credentials_version`;
    await sql`ALTER TABLE users DROP COLUMN IF EXISTS telegram_contact`;

    await sql`
      INSERT INTO users (id, email, password_hash, full_name, role, telegram_id, telegram_username)
      VALUES
        ('u-handle', 'legacy@test.local', 'hash1', 'Legacy Handle', 'student', '@legacy_handle', ''),
        ('u-verified', 'verified@test.local', 'hash2', 'Verified User', 'student', '555123456', 'verified_tg'),
        ('u-tg-only', 'tg_777000111@telegram.local', 'hash3', 'TG Only', 'student', '777000111', 'tg_only')
    `;

    // Run 0027 migration via runMigrations
    const res1 = await runMigrations(sql, { migrationsDir });
    assert.deepEqual(res1.applied, ['0027_auth_security']);

    const rows = await sql<{
      id: string;
      telegram_id: string | null;
      telegram_contact: string;
      telegram_username: string;
    }>`
      SELECT id, telegram_id, telegram_contact, telegram_username
      FROM users
      ORDER BY id
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));

    assert.equal(byId.get('u-handle')?.telegram_id, null);
    assert.equal(byId.get('u-handle')?.telegram_contact, '@legacy_handle');

    assert.equal(byId.get('u-verified')?.telegram_id, '555123456');
    assert.equal(byId.get('u-verified')?.telegram_contact, '');
    assert.equal(byId.get('u-verified')?.telegram_username, 'verified_tg');

    assert.equal(byId.get('u-tg-only')?.telegram_id, '777000111');
    assert.equal(byId.get('u-tg-only')?.telegram_contact, '');

    // Re-executing 0027 SQL statements directly must remain idempotent
    const rawSql = readFileSync(path.join(migrationsDir, '0027_auth_security.sql'), 'utf8');
    for (const stmt of splitSqlStatements(rawSql)) {
      if (typeof sql.query === 'function') {
        await sql.query(stmt, []);
      }
    }

    const rowsAfter = await sql<{ id: string; telegram_id: string | null; telegram_contact: string }>`
      SELECT id, telegram_id, telegram_contact FROM users ORDER BY id
    `;
    const byIdAfter = new Map(rowsAfter.map((r) => [r.id, r]));
    assert.equal(byIdAfter.get('u-handle')?.telegram_contact, '@legacy_handle');
    assert.equal(byIdAfter.get('u-verified')?.telegram_id, '555123456');
    assert.equal(byIdAfter.get('u-tg-only')?.telegram_id, '777000111');
  } finally {
    await db.close();
  }
}, 30_000);

test('Password reset tokens are revoked and fail credential-version check after password or email change', async () => {
  const sentEmails: SendRawEmailPayload[] = [];
  const mailer = createMailer({
    user: 'noreply@example.com',
    from: 'Математика <noreply@example.com>',
    sendRaw: async (msg) => {
      sentEmails.push(msg);
    },
  });

  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-reset-ver-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
    mailer,
    appUrl: 'https://app.example.com',
  });

  async function req(method: string, urlPath: string, { body, cookie = '' }: { body?: unknown; cookie?: string } = {}) {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    const res = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    const nextCookie = extractCookie(res.headers, 'math_session') || cookie;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json, cookie: nextCookie };
  }

  function extractResetToken(emailText: string): string {
    const m = /token=([A-Za-z0-9_-]+)/.exec(emailText);
    assert.ok(m, 'Reset email must include token');
    return decodeURIComponent(m[1]);
  }

  try {
    const reg = await req('POST', '/api/auth/register', {
      body: { email: 'user@reset.test', password: 'password123', fullName: 'Тест Пользователь' },
    });
    assert.equal(reg.status, 201);
    const userId = String(reg.json.user.id);
    while (await app.deps.jobs.processNext()) {}
    sentEmails.length = 0;

    // 1. Issue reset token #1, then change password -> token #1 is revoked and rejected
    const forgot1 = await req('POST', '/api/auth/forgot-password', { body: { email: 'user@reset.test' } });
    assert.equal(forgot1.status, 200);
    while (await app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    const token1 = extractResetToken(sentEmails[0].text);
    sentEmails.length = 0;

    const changePw = await req('POST', '/api/auth/change-password', {
      cookie: reg.cookie,
      body: { currentPassword: 'password123', newPassword: 'newPassword456' },
    });
    assert.equal(changePw.status, 200);

    const activeTokensAfterPw = await sql`
      SELECT token_hash FROM password_reset_tokens WHERE user_id = ${userId} AND consumed_at IS NULL
    `;
    assert.equal(activeTokensAfterPw.length, 0);

    const useToken1 = await req('POST', '/api/auth/reset-password', {
      body: { token: token1, password: 'attackerPassword9' },
    });
    assert.equal(useToken1.status, 400);

    // 2. Issue reset token #2, then change email -> token #2 is revoked and rejected
    const forgot2 = await req('POST', '/api/auth/forgot-password', { body: { email: 'user@reset.test' } });
    assert.equal(forgot2.status, 200);
    while (await app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    const token2 = extractResetToken(sentEmails[0].text);
    sentEmails.length = 0;

    const changeEmail = await req('POST', '/api/me/email', {
      cookie: reg.cookie,
      body: { email: 'updated@reset.test' },
    });
    assert.equal(changeEmail.status, 200);
    while (await app.deps.jobs.processNext()) {}
    sentEmails.length = 0;

    const activeTokensAfterEmail = await sql`
      SELECT token_hash FROM password_reset_tokens WHERE user_id = ${userId} AND consumed_at IS NULL
    `;
    assert.equal(activeTokensAfterEmail.length, 0);

    const useToken2 = await req('POST', '/api/auth/reset-password', {
      body: { token: token2, password: 'attackerPassword9' },
    });
    assert.equal(useToken2.status, 400);

    // 3. Even if an unconsumed token with stale credentials_version exists in DB, reset-password rejects it
    const forgot3 = await req('POST', '/api/auth/forgot-password', { body: { email: 'updated@reset.test' } });
    assert.equal(forgot3.status, 200);
    while (await app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    const token3 = extractResetToken(sentEmails[0].text);
    sentEmails.length = 0;

    await sql`UPDATE users SET credentials_version = credentials_version + 1 WHERE id = ${userId}`;
    const staleVersionReset = await req('POST', '/api/auth/reset-password', {
      body: { token: token3, password: 'attackerPassword9' },
    });
    assert.equal(staleVersionReset.status, 400);

    // 4. Fresh reset token issued at current credentials_version works cleanly
    const forgot4 = await req('POST', '/api/auth/forgot-password', { body: { email: 'updated@reset.test' } });
    assert.equal(forgot4.status, 200);
    while (await app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    const token4 = extractResetToken(sentEmails[0].text);

    const okReset = await req('POST', '/api/auth/reset-password', {
      body: { token: token4, password: 'finalPassword789' },
    });
    assert.equal(okReset.status, 200);

    const loginNew = await req('POST', '/api/auth/login', {
      body: { email: 'updated@reset.test', password: 'finalPassword789' },
    });
    assert.equal(loginNew.status, 200);
  } finally {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
}, 30_000);

test('Logout removes device push subscription by endpoint or session binding without affecting other devices', async () => {
  const pushedEndpoints: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    pushedEndpoints.push(String(url));
    return new Response(null, { status: 201 });
  };

  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-logout-push-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
    fetchImpl,
  });

  function makePushKeys() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return {
      p256dh: toBase64Url(ecdh.getPublicKey()),
      auth: toBase64Url(randomBytes(16)),
    };
  }

  async function req(method: string, urlPath: string, { body, cookie = '' }: { body?: unknown; cookie?: string } = {}) {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    const res = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    const nextCookie = extractCookie(res.headers, 'math_session') || cookie;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json, cookie: nextCookie };
  }

  try {
    const s1 = await req('POST', '/api/auth/register', {
      body: { email: 'push-user@test.local', password: 'password123', fullName: 'Пуш Юзер' },
    });
    assert.equal(s1.status, 201);
    const userId = String(s1.json.user.id);

    const s2 = await req('POST', '/api/auth/login', {
      body: { email: 'push-user@test.local', password: 'password123' },
    });
    assert.equal(s2.status, 200);

    const s3 = await req('POST', '/api/auth/login', {
      body: { email: 'push-user@test.local', password: 'password123' },
    });
    assert.equal(s3.status, 200);

    const endpoint1 = 'https://fcm.googleapis.com/fcm/send/device-1';
    const endpoint2 = 'https://fcm.googleapis.com/fcm/send/device-2';
    const endpoint3 = 'https://fcm.googleapis.com/fcm/send/device-3';

    assert.equal(
      (await req('POST', '/api/me/push-subscriptions', { cookie: s1.cookie, body: { endpoint: endpoint1, keys: makePushKeys() } })).status,
      201,
    );
    assert.equal(
      (await req('POST', '/api/me/push-subscriptions', { cookie: s2.cookie, body: { endpoint: endpoint2, keys: makePushKeys() } })).status,
      201,
    );
    assert.equal(
      (await req('POST', '/api/me/push-subscriptions', { cookie: s3.cookie, body: { endpoint: endpoint3, keys: makePushKeys() } })).status,
      201,
    );

    // 1. Unauthenticated logout passing endpoint2 must NOT delete endpoint2
    const anonLogout = await req('POST', '/api/auth/logout', { body: { endpoint: endpoint2 } });
    assert.equal(anonLogout.status, 200);

    // 2. Logout on device 1 passing endpoint1 removes only device 1's subscription
    const out1 = await req('POST', '/api/auth/logout', { cookie: s1.cookie, body: { endpoint: endpoint1 } });
    assert.equal(out1.status, 200);

    // 3. Logout on device 3 WITHOUT passing endpoint still removes session-bound device 3 subscription
    const out3 = await req('POST', '/api/auth/logout', { cookie: s3.cookie });
    assert.equal(out3.status, 200);

    const remaining = await sql<{ endpoint: string }>`
      SELECT endpoint FROM push_subscriptions WHERE user_id = ${userId}
    `;
    assert.deepEqual(remaining.map((r) => r.endpoint), [endpoint2]);

    // 4. Subsequent web_push job delivers ONLY to remaining active device 2
    await app.deps.jobs.enqueueJob({
      queue: 'web_push',
      payload: { userId, title: 'Тест', body: 'Проверка', url: '/' },
    });
    while (await app.deps.jobs.processNext()) {}
    assert.deepEqual(pushedEndpoints, [endpoint2]);
  } finally {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
}, 30_000);
