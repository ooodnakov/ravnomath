import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
  type ECDH,
} from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { createJobQueue } from '../server/shared/jobs.ts';
import {
  createVapidAuthorizationHeader,
  encryptWebPushPayload,
  ensureVapidConfig,
  fromBase64Url,
  generateVapidKeys,
  sendWebPushNotification,
  toBase64Url,
  validateEndpointUrl,
} from '../server/shared/web-push.ts';
import {
  DEFAULT_NOTIFICATION_PREFS,
  normalizeNotificationPrefs,
  notificationCategoryForKind,
} from '../server/modules/push.ts';
import { enqueueDueReminders } from '../server/modules/reminders.ts';
import type { FetchLike } from '../server/types.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface DeviceSubscription {
  endpoint: string;
  ecdh: ECDH;
  uaPublic: Buffer;
  authBuf: Buffer;
  payload: {
    endpoint: string;
    keys: {
      p256dh: string;
      auth: string;
    };
  };
}

interface PushDelivery {
  endpoint: string;
  headers: Record<string, string>;
  body: Buffer;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  decrypted: any;
  status: number;
}

interface ReqOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
  userAgent?: string;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

function makeDeviceSubscription(endpoint: string): DeviceSubscription {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const p256dh = toBase64Url(ecdh.getPublicKey());
  const authBuf = randomBytes(16);
  const auth = toBase64Url(authBuf);
  return {
    endpoint,
    ecdh,
    uaPublic: ecdh.getPublicKey(),
    authBuf,
    payload: {
      endpoint,
      keys: { p256dh, auth },
    },
  };
}

/**
 * Independent RFC 8291 (aes128gcm) decryptor using the subscriber's private key.
 */
function decryptAes128Gcm(encryptedBuf: Uint8Array, device: DeviceSubscription): Buffer {
  const buf = Buffer.from(encryptedBuf);
  assert.ok(buf.length >= 86 + 17, 'Encrypted payload must include 86-byte header + tag + delimiter');

  const salt = buf.subarray(0, 16);
  const recordSize = buf.readUInt32BE(16);
  const idlen = buf.readUInt8(20);
  assert.equal(recordSize, 4096);
  assert.equal(idlen, 65);

  const asPublic = buf.subarray(21, 86);
  assert.equal(asPublic[0], 0x04);

  const ciphertextAndTag = buf.subarray(86);
  const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const authTag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);

  const sharedSecret = device.ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), device.uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, device.authBuf, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
  );

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  let end = plaintext.length - 1;
  while (end >= 0 && plaintext[end] === 0x00) end -= 1;
  assert.equal(plaintext[end], 0x02, 'Final RFC 8188 record must end with 0x02 delimiter');
  return plaintext.subarray(0, end);
}

function verifyVapidHeader(
  authHeader: string | null | undefined,
  expectedPublicKey: string,
  expectedAudience?: string,
) {
  const match = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(
    authHeader || '',
  );
  assert.ok(match, `Invalid VAPID Authorization header: ${authHeader}`);
  const [, jwt, keyParam] = match;
  assert.equal(keyParam, expectedPublicKey);

  const [headerB64, claimsB64, sigB64] = jwt.split('.');
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as Record<string, unknown>;
  const claims = JSON.parse(Buffer.from(claimsB64, 'base64url').toString('utf8')) as {
    aud?: string;
    sub?: string;
    exp?: number;
  };
  assert.deepEqual(header, { typ: 'JWT', alg: 'ES256' });
  if (expectedAudience) {
    assert.equal(claims.aud, expectedAudience);
  }
  assert.ok(typeof claims.sub === 'string' && claims.sub.length > 0);
  assert.ok(typeof claims.exp === 'number' && Number.isInteger(claims.exp) && claims.exp > Math.floor(Date.now() / 1000));

  const pubBuf = fromBase64Url(expectedPublicKey);
  assert.ok(pubBuf);
  const pubKeyObj = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(pubBuf.subarray(1, 33)),
      y: toBase64Url(pubBuf.subarray(33, 65)),
    },
    format: 'jwk',
  });
  const sigBuf = fromBase64Url(sigB64);
  assert.ok(sigBuf);
  assert.equal(sigBuf.length, 64, 'ES256 IEEE P1363 signature must be 64 bytes');

  const valid = verify(
    'sha256',
    Buffer.from(`${headerB64}.${claimsB64}`, 'utf8'),
    { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
    sigBuf,
  );
  assert.equal(valid, true, 'VAPID JWT signature must verify with VAPID public key');
  return { header, claims, pubKeyObj, signingInput: `${headerB64}.${claimsB64}`, sigBuf };
}

async function makePushEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-push-test-'));

  const deliveries: PushDelivery[] = [];
  const devicesByEndpoint = new Map<string, DeviceSubscription>();
  const statusByEndpoint = new Map<string, number>();

  const fetchImpl: FetchLike = async (url, init = {}) => {
    const endpoint = String(url);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const bodyBuf = Buffer.isBuffer(init.body)
      ? init.body
      : init.body instanceof Uint8Array
        ? Buffer.from(init.body)
        : Buffer.from(String(init.body || ''), 'utf8');

    const device = devicesByEndpoint.get(endpoint);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let decrypted: any = null;
    if (device && bodyBuf.length > 86) {
      const plain = decryptAes128Gcm(bodyBuf, device);
      decrypted = JSON.parse(plain.toString('utf8'));
    }

    const status = statusByEndpoint.get(endpoint) ?? 201;
    deliveries.push({
      endpoint,
      headers,
      body: bodyBuf,
      decrypted,
      status,
    });

    return new Response(status >= 400 ? `error ${status}` : '', { status });
  };

  const jobs = createJobQueue({ sql, fetchImpl });
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    jobs,
    fetchImpl,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, cookie = '', bearer = '', userAgent = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
    if (userAgent) headers.set('User-Agent', userAgent);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookieHeader);
    const nextCookie = sessionMatch ? sessionMatch[1] : cookie;

    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (contentType.includes('application/json')) {
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    }

    return {
      status: response.status,
      json,
      cookie: nextCookie,
    };
  }

  async function drainJobs() {
    // Allow any microtask/non-blocking background kick to finish claiming or completing
    await new Promise((r) => setTimeout(r, 25));
    while (await jobs.processNext()) {
      // drain remaining pending jobs
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  function registerDevice(endpoint: string, status = 201) {
    const dev = makeDeviceSubscription(endpoint);
    devicesByEndpoint.set(endpoint, dev);
    statusByEndpoint.set(endpoint, status);
    return dev;
  }

  async function cleanup() {
    await drainJobs();
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return {
    app,
    sql,
    jobs,
    req,
    deliveries,
    registerDevice,
    statusByEndpoint,
    drainJobs,
    cleanup,
  };
}

test('RFC 8291 aes128gcm encryption round-trip decrypts byte-for-byte with receiver private key', () => {
  const device = makeDeviceSubscription('https://fcm.googleapis.com/fcm/send/device-1');
  const original = {
    title: 'Проверка уведомлений — Математика',
    body: 'Работа «Дроби и уравнения»: 5 из 5, формула $x^2 = 4$',
    url: '/submission/sub-42',
    kind: 'submission_reviewed',
    tag: 'submission_reviewed',
  };
  const originalJson = JSON.stringify(original);

  const encrypted = encryptWebPushPayload({
    payload: originalJson,
    userPublicKey: device.payload.keys.p256dh,
    userAuthSecret: device.payload.keys.auth,
  });

  // 86-byte header + plaintext + 1-byte delimiter (0x02) + 16-byte GCM auth tag
  const expectedLen = 86 + Buffer.byteLength(originalJson, 'utf8') + 1 + 16;
  assert.equal(encrypted.length, expectedLen);

  const decryptedBuf = decryptAes128Gcm(encrypted, device);
  assert.equal(decryptedBuf.toString('utf8'), originalJson);
  assert.deepEqual(JSON.parse(decryptedBuf.toString('utf8')), original);

  // Two encryptions of the same payload must use distinct salts & ephemeral keys
  const encrypted2 = encryptWebPushPayload({
    payload: originalJson,
    userPublicKey: device.payload.keys.p256dh,
    userAuthSecret: device.payload.keys.auth,
  });
  assert.notEqual(encrypted.subarray(0, 16).toString('hex'), encrypted2.subarray(0, 16).toString('hex'));
  assert.notEqual(encrypted.subarray(21, 86).toString('hex'), encrypted2.subarray(21, 86).toString('hex'));
});

test('RFC 8292 VAPID ES256 key generation and Authorization JWT verification', () => {
  const keys = generateVapidKeys();
  const pubBuf = fromBase64Url(keys.publicKey);
  const privBuf = fromBase64Url(keys.privateKey);
  assert.ok(pubBuf);
  assert.ok(privBuf);
  assert.equal(pubBuf.length, 65);
  assert.equal(pubBuf[0], 0x04);
  assert.equal(privBuf.length, 32);

  const header = createVapidAuthorizationHeader({
    audience: 'https://fcm.googleapis.com',
    subject: 'mailto:noreply@example.com',
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    ttlSec: 3600,
  });

  const verified = verifyVapidHeader(header, keys.publicKey, 'https://fcm.googleapis.com');
  assert.equal(verified.claims.sub, 'mailto:noreply@example.com');

  // Tampered payload must fail signature verification
  const tamperedValid = verify(
    'sha256',
    Buffer.from(`${verified.signingInput}x`, 'utf8'),
    { key: verified.pubKeyObj, dsaEncoding: 'ieee-p1363' },
    verified.sigBuf,
  );
  assert.equal(tamperedValid, false);
});

test('sendWebPushNotification rejects insecure HTTP endpoints unless explicitly enabled for tests', async () => {
  const keys = generateVapidKeys();
  const device = makeDeviceSubscription('http://127.0.0.1:9999/push');
  const blocked = await sendWebPushNotification({
    subscription: device.payload,
    payload: { title: 'Test' },
    vapid: { ...keys, subject: 'mailto:noreply@example.com' },
    fetchImpl: async () => new Response('', { status: 201 }),
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 0);

  const allowed = await sendWebPushNotification({
    subscription: device.payload,
    payload: { title: 'Test' },
    vapid: { ...keys, subject: 'mailto:noreply@example.com' },
    allowInsecureTestEndpoint: true,
    fetchImpl: async () => new Response('', { status: 201 }),
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.status, 201);
});

test('notification prefs normalization and category mapping helpers cover all kinds', () => {
  assert.deepEqual(normalizeNotificationPrefs(null), DEFAULT_NOTIFICATION_PREFS);
  assert.deepEqual(normalizeNotificationPrefs({ review: false, reminders: 'bad' }), {
    review: false,
    assignments: true,
    reminders: true,
    submissions: true,
    students: true,
    messages: true,
  });
  assert.equal(notificationCategoryForKind('submission_reviewed'), 'review');
  assert.equal(notificationCategoryForKind('submission_needs_revision'), 'review');
  assert.equal(notificationCategoryForKind('needs_revision'), 'review');
  assert.equal(notificationCategoryForKind('assignment_assigned'), 'assignments');
  assert.equal(notificationCategoryForKind('assignment_created'), 'assignments');
  assert.equal(notificationCategoryForKind('plan_updated'), 'assignments');
  assert.equal(notificationCategoryForKind('deadline_24h'), 'reminders');
  assert.equal(notificationCategoryForKind('fsrs_weekly'), 'reminders');
  assert.equal(notificationCategoryForKind('submission_created'), 'submissions');
  assert.equal(notificationCategoryForKind('submission_submitted'), 'submissions');
  assert.equal(notificationCategoryForKind('submission_resubmitted'), 'submissions');
  assert.equal(notificationCategoryForKind('student_joined'), 'students');
  assert.equal(notificationCategoryForKind('chat_message'), 'messages');
  assert.equal(notificationCategoryForKind('group_chat_message'), 'messages');
  assert.equal(notificationCategoryForKind('group_broadcast'), 'messages');
});

test('Push API: VAPID persistence, subscription validation/RBAC/pruning, test push with 410 cleanup, and category prefs', async () => {
  const env = await makePushEnv();
  try {
    const { req, sql, deliveries, registerDevice } = env;

    // 1. VAPID public key persists in app_settings and stays stable across calls
    const vapidRes1 = await req('GET', '/api/push/vapid-public-key');
    assert.equal(vapidRes1.status, 200);
    assert.equal(vapidRes1.json.enabled, true);
    const vapidPubBuf = fromBase64Url(vapidRes1.json.publicKey);
    assert.ok(vapidPubBuf);
    assert.equal(vapidPubBuf.length, 65);

    const vapidRes2 = await req('GET', '/api/push/vapid-public-key');
    assert.equal(vapidRes2.json.publicKey, vapidRes1.json.publicKey);

    const settingRows = await sql`SELECT value_json FROM app_settings WHERE key = 'vapid_keys'`;
    assert.equal(settingRows.length, 1);
    assert.equal(settingRows[0].value_json.publicKey, vapidRes1.json.publicKey);

    // Env override takes precedence over DB
    const envKeys = generateVapidKeys();
    const envCfg = await ensureVapidConfig({
      sql,
      env: {
        VAPID_PUBLIC_KEY: envKeys.publicKey,
        VAPID_PRIVATE_KEY: envKeys.privateKey,
        VAPID_SUBJECT: 'mailto:custom@example.com',
      },
    });
    assert.equal(envCfg.source, 'env');
    assert.equal(envCfg.publicKey, envKeys.publicKey);
    assert.equal(envCfg.subject, 'mailto:custom@example.com');

    // Unauthenticated endpoints require login
    assert.equal((await req('GET', '/api/me/push-subscriptions')).status, 401);
    assert.equal((await req('POST', '/api/me/push-subscriptions', { body: {} })).status, 401);
    assert.equal((await req('PATCH', '/api/me/notification-prefs', { body: { review: false } })).status, 401);
    assert.equal((await req('POST', '/api/me/push/test')).status, 401);

    // Register admin, student A, student B
    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@push.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const studentA = await req('POST', '/api/auth/register', {
      body: { email: 'studentA@push.test', password: 'password123', fullName: 'Софья Орлова' },
    });
    assert.equal(studentA.status, 201);

    const studentB = await req('POST', '/api/auth/register', {
      body: { email: 'studentB@push.test', password: 'password123', fullName: 'Иван Кузнецов' },
    });
    assert.equal(studentB.status, 201);

    // 2. Reject invalid subscription inputs (400)
    const validDev = registerDevice('https://fcm.googleapis.com/fcm/send/a1');
    assert.equal(
      (
        await req('POST', '/api/me/push-subscriptions', {
          cookie: studentA.cookie,
          body: { endpoint: 'http://insecure.example/sub', keys: validDev.payload.keys },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req('POST', '/api/me/push-subscriptions', {
          cookie: studentA.cookie,
          body: {
            endpoint: validDev.endpoint,
            keys: { p256dh: toBase64Url(randomBytes(32)), auth: validDev.payload.keys.auth },
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req('POST', '/api/me/push-subscriptions', {
          cookie: studentA.cookie,
          body: {
            endpoint: validDev.endpoint,
            keys: { p256dh: validDev.payload.keys.p256dh, auth: toBase64Url(randomBytes(8)) },
          },
        })
      ).status,
      400,
    );

    // 3. Subscribe & list safe metadata only (no p256dh/auth/raw endpoint leak)
    const subA1 = await req('POST', '/api/me/push-subscriptions', {
      cookie: studentA.cookie,
      body: validDev.payload,
      userAgent: 'TestBrowser/1.0',
    });
    assert.equal(subA1.status, 201);
    assert.equal(subA1.json.count, 1);
    assert.equal(subA1.json.subscription.endpointHost, 'fcm.googleapis.com');
    assert.equal(subA1.json.subscription.p256dh, undefined);
    assert.equal(subA1.json.subscription.auth, undefined);
    assert.equal(subA1.json.subscription.endpoint, undefined);

    const listA = await req('GET', '/api/me/push-subscriptions', { cookie: studentA.cookie });
    assert.equal(listA.status, 200);
    assert.equal(listA.json.count, 1);
    assert.deepEqual(listA.json.notificationPrefs, DEFAULT_NOTIFICATION_PREFS);
    assert.equal(JSON.stringify(listA.json).includes(validDev.payload.keys.p256dh), false);
    assert.equal(JSON.stringify(listA.json).includes(validDev.payload.keys.auth), false);

    // 4. Cross-user RBAC isolation: Student B cannot delete or unsubscribe Student A's device
    assert.equal(
      (
        await req('DELETE', `/api/me/push-subscriptions/${subA1.json.subscription.id}`, {
          cookie: studentB.cookie,
        })
      ).status,
      404,
    );
    const unsubOther = await req('POST', '/api/me/push-subscriptions/unsubscribe', {
      cookie: studentB.cookie,
      body: { endpoint: validDev.endpoint },
    });
    assert.equal(unsubOther.status, 200);
    assert.equal(unsubOther.json.removed, 0);

    // 5. POST /api/me/push/test delivers encrypted payload and auto-prunes 410 Gone subscriptions
    const goneDev = registerDevice('https://updates.push.services.mozilla.com/wpush/v2/a-gone', 410);
    const subAGone = await req('POST', '/api/me/push-subscriptions', {
      cookie: studentA.cookie,
      body: goneDev.payload,
    });
    assert.equal(subAGone.status, 201);
    assert.equal(subAGone.json.count, 2);

    deliveries.length = 0;
    const testPushRes = await req('POST', '/api/me/push/test', { cookie: studentA.cookie });
    assert.equal(testPushRes.status, 200);
    assert.deepEqual(testPushRes.json, { ok: true, sent: 1, failed: 0, pruned: 1, total: 2 });

    const okDelivery = deliveries.find((d) => d.endpoint === validDev.endpoint);
    assert.ok(okDelivery);
    assert.equal(okDelivery.headers['content-encoding'], 'aes128gcm');
    assert.equal(okDelivery.headers['content-type'], 'application/octet-stream');
    verifyVapidHeader(okDelivery.headers.authorization, vapidRes1.json.publicKey, 'https://fcm.googleapis.com');
    assert.equal(okDelivery.decrypted.title, 'Проверка уведомлений — Математика');
    assert.equal(okDelivery.decrypted.body, 'Push-уведомления работают на этом устройстве');
    assert.equal(okDelivery.decrypted.url, '/profile');

    const afterPrune = await req('GET', '/api/me/push-subscriptions', { cookie: studentA.cookie });
    assert.equal(afterPrune.json.count, 1);

    // 6. Notification prefs validation & update
    assert.equal(
      (
        await req('PATCH', '/api/me/notification-prefs', {
          cookie: studentA.cookie,
          body: { unknownKey: false },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await req('PATCH', '/api/me/notification-prefs', {
          cookie: studentA.cookie,
          body: { review: 'yes' },
        })
      ).status,
      400,
    );
    const patchPrefs = await req('PATCH', '/api/me/notification-prefs', {
      cookie: studentA.cookie,
      body: { reminders: false },
    });
    assert.equal(patchPrefs.status, 200);
    assert.equal(patchPrefs.json.notificationPrefs.reminders, false);
    assert.equal(patchPrefs.json.notificationPrefs.review, true);

    // 7. Max 10 subscriptions per user pruning + explicit unsubscribe/delete
    for (let i = 0; i < 11; i += 1) {
      const extra = registerDevice(`https://web.push.apple.com/QBw/extra-${i}`);
      const r = await req('POST', '/api/me/push-subscriptions', {
        cookie: studentB.cookie,
        body: extra.payload,
      });
      assert.equal(r.status, 201);
    }
    const listB = await req('GET', '/api/me/push-subscriptions', { cookie: studentB.cookie });
    assert.equal(listB.json.count, 10);

    const delOwn = await req('DELETE', `/api/me/push-subscriptions/${listB.json.subscriptions[0].id}`, {
      cookie: studentB.cookie,
    });
    assert.equal(delOwn.status, 200);
    const unsubOwn = await req('POST', '/api/me/push-subscriptions/unsubscribe', {
      cookie: studentA.cookie,
      body: { endpoint: validDev.endpoint },
    });
    assert.equal(unsubOwn.status, 200);
    assert.equal(unsubOwn.json.removed, 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('End-to-end event push triggers: invite signup, plan item, submit/resubmit, review, group bulk assign, reminders & pref gating', async () => {
  const env = await makePushEnv();
  try {
    const { req, sql, jobs, deliveries, registerDevice, drainJobs } = env;

    // 1. Seed admin & teacher
    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@events.test', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(admin.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@events.test',
        password: 'password123',
        fullName: 'Мария Петровна',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    // Subscribe teacher to Web Push BEFORE inviting students
    const teacherDev = registerDevice('https://fcm.googleapis.com/fcm/send/teacher-1');
    const teacherSub = await req('POST', '/api/me/push-subscriptions', {
      cookie: teacher.cookie,
      body: teacherDev.payload,
    });
    assert.equal(teacherSub.status, 201);

    // 2. Invite student signup -> teacher gets `student_joined` Web Push + In-App notification
    const studentInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    deliveries.length = 0;

    const studentA = await req('POST', '/api/auth/register', {
      body: {
        email: 'sofya@events.test',
        password: 'password123',
        fullName: 'Софья Орлова',
        grade: '7 класс',
        inviteCode: studentInv.json.code,
      },
    });
    assert.equal(studentA.status, 201);
    await drainJobs();

    const joinedPush = deliveries.find(
      (d) => d.endpoint === teacherDev.endpoint && d.decrypted?.kind === 'student_joined',
    );
    assert.ok(joinedPush, 'Teacher must receive Web Push when invited student joins');
    assert.equal(joinedPush.decrypted.title, 'Новый ученик по приглашению');
    assert.ok(joinedPush.decrypted.body.includes('Софья Орлова'));
    assert.equal(joinedPush.decrypted.url, `/teacher/students/${studentA.json.user.id}`);

    const studentB = await req('POST', '/api/auth/register', {
      body: {
        email: 'ivan@events.test',
        password: 'password123',
        fullName: 'Иван Кузнецов',
        inviteCode: studentInv.json.code,
      },
    });
    assert.equal(studentB.status, 201);
    await drainJobs();

    // Subscribe both students to Web Push
    const studentADev = registerDevice('https://wns2-bl2p.notify.windows.com/w/?token=student-a');
    const studentBDev = registerDevice('https://updates.push.services.mozilla.com/wpush/v2/student-b');
    await req('POST', '/api/me/push-subscriptions', { cookie: studentA.cookie, body: studentADev.payload });
    await req('POST', '/api/me/push-subscriptions', { cookie: studentB.cookie, body: studentBDev.payload });

    // 3. Create homework & verify category pref disables assignment push for Student B
    const hwRes = await req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Линейные уравнения',
        questions: [
          { id: 'q1', type: 'number', prompt: '$2x = 10$', answer: 5, topic: 'Уравнения' },
          { id: 'q2', type: 'open', prompt: 'Запишите решение', maxPoints: 2 },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id;

    // Student B mutes assignments & reminders
    await req('PATCH', '/api/me/notification-prefs', {
      cookie: studentB.cookie,
      body: { assignments: false, reminders: false },
    });

    // 4. Plan item added -> Student A gets `plan_updated` push linking to /plan
    const planRes = await req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: { studentId: studentA.json.user.id, title: 'План на неделю' },
    });
    assert.equal(planRes.status, 201);
    deliveries.length = 0;

    const addItemRes = await req('POST', `/api/teacher/plans/${planRes.json.plan.id}/items`, {
      cookie: teacher.cookie,
      body: { kind: 'milestone', title: 'Повторить формулы сокращённого умножения' },
    });
    assert.equal(addItemRes.status, 201);
    await drainJobs();

    const planPush = deliveries.find(
      (d) => d.endpoint === studentADev.endpoint && d.decrypted?.kind === 'plan_updated',
    );
    assert.ok(planPush, 'Student must receive Web Push on plan item addition');
    assert.equal(planPush.decrypted.title, 'Обновлён учебный план');
    assert.equal(planPush.decrypted.body, 'Повторить формулы сокращённого умножения');
    assert.equal(planPush.decrypted.url, '/plan');

    // 5. Group bulk assign -> pushes to Student A (enabled) and skips Student B (assignments=false)
    const groupRes = await req('POST', '/api/teacher/groups', {
      cookie: teacher.cookie,
      body: {
        title: '7 класс',
        studentIds: [studentA.json.user.id, studentB.json.user.id],
      },
    });
    assert.equal(groupRes.status, 201);
    deliveries.length = 0;

    const dueIn6h = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const bulkAssign = await req('POST', `/api/teacher/groups/${groupRes.json.group.id}/assign`, {
      cookie: teacher.cookie,
      body: {
        homeworkId,
        titleOverride: 'Контрольная по уравнениям',
        dueAt: dueIn6h,
        maxAttempts: 4,
      },
    });
    assert.equal(bulkAssign.status, 201);
    await drainJobs();

    const pushToA = deliveries.filter(
      (d) => d.endpoint === studentADev.endpoint && d.decrypted?.kind === 'assignment_assigned',
    );
    const pushToB = deliveries.filter(
      (d) => d.endpoint === studentBDev.endpoint && d.decrypted?.kind === 'assignment_assigned',
    );
    assert.equal(pushToA.length, 1, 'Student A must receive bulk group assign push');
    assert.equal(pushToA[0].decrypted.body, 'Контрольная по уравнениям');
    assert.equal(pushToB.length, 0, 'Student B with assignments=false must NOT receive push');

    // Locate Student A's assignment
    const asgnListA = await req('GET', '/api/me/assignments', { cookie: studentA.cookie });
    const assignmentAId = asgnListA.json.assignments[0].id;

    // 6. Reminders (24h deadline + FSRS weekly) -> enqueue web_push for A, respect reminders=false for B
    const now = new Date();
    const pastDueReview = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    await sql`
      INSERT INTO topic_mastery (user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at)
      VALUES
        (${studentA.json.user.id}, 'Дроби', 4, 2, 1.0, 6.0, 48.0, ${pastDueReview}::timestamptz, ${pastDueReview}::timestamptz),
        (${studentA.json.user.id}, 'Уравнения', 4, 2, 1.0, 6.0, 52.0, ${pastDueReview}::timestamptz, ${pastDueReview}::timestamptz),
        (${studentB.json.user.id}, 'Дроби', 4, 2, 1.0, 6.0, 48.0, ${pastDueReview}::timestamptz, ${pastDueReview}::timestamptz),
        (${studentB.json.user.id}, 'Уравнения', 4, 2, 1.0, 6.0, 52.0, ${pastDueReview}::timestamptz, ${pastDueReview}::timestamptz)
    `;
    deliveries.length = 0;

    const remStats = await enqueueDueReminders({ sql, jobs, now });
    assert.equal(remStats.deadlineCount, 2);
    assert.equal(remStats.fsrsCount, 2);
    assert.equal(remStats.pushEnqueued, 2, 'Only Student A (reminders=true) should get 2 reminder pushes');
    await drainJobs();

    const remPushesA = deliveries.filter((d) => d.endpoint === studentADev.endpoint);
    const remPushesB = deliveries.filter((d) => d.endpoint === studentBDev.endpoint);
    assert.equal(remPushesA.length, 2);
    assert.ok(remPushesA.some((d) => d.decrypted?.kind === 'deadline_24h'));
    assert.ok(remPushesA.some((d) => d.decrypted?.kind === 'fsrs_weekly' && d.decrypted?.url === '/mastery'));
    assert.equal(remPushesB.length, 0, 'Student B with reminders=false must receive 0 reminder pushes');

    // 7. Student submits attempt #1 -> teacher gets first-submission push
    deliveries.length = 0;
    const sub1 = await req('POST', `/api/assignments/${assignmentAId}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 5, q2: 'Первая попытка' }, selfChecks: { q1: 'alone', q2: 'alone' } },
    });
    assert.equal(sub1.status, 201);
    await drainJobs();

    const teacherSub1Push = deliveries.find((d) => d.endpoint === teacherDev.endpoint);
    assert.ok(teacherSub1Push, 'Teacher must get push on student first submit');
    assert.equal(teacherSub1Push.decrypted.title, 'Новая работа на проверку');
    assert.equal(teacherSub1Push.decrypted.url, `/teacher/submissions/${sub1.json.submission.id}`);

    // 8. Teacher returns needs_revision -> Student A gets review push
    deliveries.length = 0;
    const rev1 = await req('POST', `/api/teacher/submissions/${sub1.json.submission.id}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'needs_revision', summaryComment: 'Распишите второй шаг' },
    });
    assert.equal(rev1.status, 200);
    await drainJobs();

    const studentRevPush = deliveries.find(
      (d) => d.endpoint === studentADev.endpoint && d.decrypted?.kind === 'submission_needs_revision',
    );
    assert.ok(studentRevPush, 'Student A must receive push on needs_revision');
    assert.equal(studentRevPush.decrypted.title, 'Работа возвращена на доработку');

    // 9. Student resubmits attempt #2 -> teacher gets `submission_resubmitted` push
    deliveries.length = 0;
    const sub2 = await req('POST', `/api/assignments/${assignmentAId}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 5, q2: 'Исправленная попытка' }, selfChecks: { q1: 'alone', q2: 'alone' } },
    });
    assert.equal(sub2.status, 201);
    assert.equal(sub2.json.submission.attemptNo, 2);
    await drainJobs();

    const teacherSub2Push = deliveries.find((d) => d.endpoint === teacherDev.endpoint);
    assert.ok(teacherSub2Push, 'Teacher must get push on student resubmission');
    assert.equal(teacherSub2Push.decrypted.kind, 'submission_resubmitted');
    assert.equal(teacherSub2Push.decrypted.title, 'Работа отправлена на повторную проверку');
    assert.ok(teacherSub2Push.decrypted.body.includes('попытка 2'));

    // 10. Teacher disables submissions pref -> attempt #3 sends NO push to teacher
    await req('PATCH', '/api/me/notification-prefs', {
      cookie: teacher.cookie,
      body: { submissions: false },
    });
    deliveries.length = 0;
    const sub3 = await req('POST', `/api/assignments/${assignmentAId}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 5, q2: 'Третья попытка' }, selfChecks: { q1: 'alone', q2: 'alone' } },
    });
    assert.equal(sub3.status, 201);
    await drainJobs();
    assert.equal(
      deliveries.filter((d) => d.endpoint === teacherDev.endpoint).length,
      0,
      'Muted submissions category must suppress teacher push',
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Service Worker handles push and notificationclick while preserving /api/ bypass', () => {
  const sw = readFileSync('public/sw.js', 'utf8');
  assert.ok(sw.includes("addEventListener('push'"));
  assert.ok(sw.includes("addEventListener('notificationclick'"));
  assert.ok(sw.includes('showNotification'));
  assert.ok(sw.includes('clients.matchAll'));
  assert.ok(sw.includes('openWindow'));
  assert.ok(sw.includes("p.startsWith('/api/')"));
});

test('Web Push SSRF guard: rejects untrusted hosts, IPs, userinfo, non-443 ports, and blocks redirects', async () => {
  const keys = generateVapidKeys();
  const sample = makeDeviceSubscription('https://fcm.googleapis.com/fcm/send/valid');

  const invalidEndpoints = [
    'https://attacker.example/hook',
    'https://evil-fcm.googleapis.com/fcm/send/1',
    'https://fcm.googleapis.com.attacker.test/fcm/send/1',
    'https://evilnotify.windows.com/w/1',
    'https://127.0.0.1/fcm/send/1',
    'https://localhost/fcm/send/1',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/fcm/send/1',
    'https://[::1]/fcm/send/1',
    'https://user:pass@fcm.googleapis.com/fcm/send/1',
    'https://@fcm.googleapis.com/fcm/send/1',
    'https://fcm.googleapis.com:8443/fcm/send/1',
    'https://fcm.googleapis.com./fcm/send/1',
    'http://fcm.googleapis.com/fcm/send/1',
  ];

  for (const endpoint of invalidEndpoints) {
    assert.equal(validateEndpointUrl(endpoint), null, `validateEndpointUrl must reject ${endpoint}`);
    let fetchCalled = false;
    const sendRes = await sendWebPushNotification({
      subscription: { endpoint, keys: sample.payload.keys },
      payload: { title: 'Test' },
      vapid: { ...keys, subject: 'mailto:noreply@example.com' },
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response('', { status: 201 });
      },
    });
    assert.equal(sendRes.ok, false, `sendWebPushNotification must reject ${endpoint}`);
    assert.equal(sendRes.status, 0);
    assert.equal(fetchCalled, false, `fetchImpl must not be called for blocked endpoint ${endpoint}`);
  }

  const validEndpoints = [
    'https://fcm.googleapis.com/fcm/send/token-1',
    'https://fcm.googleapis.com:443/fcm/send/token-443',
    'https://updates.push.services.mozilla.com/wpush/v2/token-2',
    'https://autopush.push.services.mozilla.com/wpush/v2/token-3',
    'https://web.push.apple.com/QBw/token-4',
    'https://sg1p.push.apple.com/QBw/token-5',
    'https://wns2-bl2p.notify.windows.com/w/?token=6',
  ];
  for (const endpoint of validEndpoints) {
    assert.ok(validateEndpointUrl(endpoint), `validateEndpointUrl must accept ${endpoint}`);
  }

  // API registration rejects SSRF/untrusted endpoints with 400 and accepts trusted ones
  const env = await makePushEnv();
  try {
    const { req } = env;
    const stu = await req('POST', '/api/auth/register', {
      body: { email: 'ssrf-check@push.test', password: 'password123', fullName: 'Тест Безопасности' },
    });
    assert.equal(stu.status, 201);

    for (const endpoint of invalidEndpoints) {
      const res = await req('POST', '/api/me/push-subscriptions', {
        cookie: stu.cookie,
        body: { endpoint, keys: sample.payload.keys },
      });
      assert.equal(res.status, 400, `POST /api/me/push-subscriptions must reject ${endpoint}`);
    }

    const okReg = await req('POST', '/api/me/push-subscriptions', {
      cookie: stu.cookie,
      body: {
        endpoint: 'https://autopush.push.services.mozilla.com/wpush/v2/device-ok',
        keys: sample.payload.keys,
      },
    });
    assert.equal(okReg.status, 201);
    assert.equal(okReg.json.subscription.endpointHost, 'autopush.push.services.mozilla.com');
  } finally {
    await env.cleanup();
  }

  // sendWebPushNotification sets redirect: 'error' and blocks 3xx / redirected responses
  let observedRedirectMode: string | undefined;
  const redirectRes = await sendWebPushNotification({
    subscription: sample.payload,
    payload: { title: 'Test' },
    vapid: { ...keys, subject: 'mailto:noreply@example.com' },
    fetchImpl: async (_url, init) => {
      observedRedirectMode = init?.redirect;
      return new Response('', {
        status: 302,
        headers: { Location: 'https://127.0.0.1/internal' },
      });
    },
  });
  assert.equal(observedRedirectMode, 'error');
  assert.equal(redirectRes.ok, false);
  assert.equal(redirectRes.status, 302);

  // Also test when fetch throws on redirect (standard fetch behavior with redirect: 'error')
  const thrownRedirectRes = await sendWebPushNotification({
    subscription: sample.payload,
    payload: { title: 'Test' },
    vapid: { ...keys, subject: 'mailto:noreply@example.com' },
    fetchImpl: async (_url, init) => {
      assert.equal(init?.redirect, 'error');
      throw new TypeError('Failed to fetch: redirect mode is error');
    },
  });
  assert.equal(thrownRedirectRes.ok, false);
  assert.equal(thrownRedirectRes.status, 0);
});

test('Service Worker preserves foreign same-origin caches and always resolves a Response on miss', async () => {
  const swSource = readFileSync('public/sw.js', 'utf8');
  const listeners = new Map<string, Array<(event: any) => void>>();

  const cacheStore = new Map<string, Map<string, Response>>([
    ['anymath-shell-v1', new Map([['https://app.example/assets/old.js', new Response('old')]])],
    ['anymath-shell-v2', new Map([['https://app.example/assets/cached.js', new Response('cached-js', { status: 200 })]])],
    ['foreign-app-cache-v1', new Map([['https://app.example/foreign', new Response('foreign')]])],
    ['workbox-precache-v2', new Map([['https://app.example/wb', new Response('wb')]])],
  ]);

  const mockCaches = {
    async keys() {
      return [...cacheStore.keys()];
    },
    async delete(name: string) {
      return cacheStore.delete(name);
    },
    async open(name: string) {
      let bucket = cacheStore.get(name);
      if (!bucket) {
        bucket = new Map();
        cacheStore.set(name, bucket);
      }
      return {
        async put(req: Request, res: Response) {
          bucket!.set(req.url, res);
        },
        async match(reqOrUrl: Request | string) {
          const key = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
          return bucket!.get(key);
        },
        async keys() {
          return [...bucket!.keys()].map((url) => ({ url }));
        },
        async delete(reqOrUrl: Request | { url: string } | string) {
          const key = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
          return bucket!.delete(key);
        },
      };
    },
    async match(reqOrUrl: Request | string) {
      const key = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
      for (const bucket of cacheStore.values()) {
        const hit = bucket.get(key);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  let fetchBehavior: (req: Request) => Promise<Response> = async () => {
    throw new TypeError('Network offline');
  };
  let claimed = false;

  const selfObj: Record<string, any> = {
    location: { origin: 'https://app.example' },
    clients: {
      async claim() {
        claimed = true;
      },
    },
    skipWaiting: async () => {},
    addEventListener(type: string, fn: (event: any) => void) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
  };

  const context = vm.createContext({
    self: selfObj,
    caches: mockCaches,
    fetch: (req: Request) => fetchBehavior(req),
    Response,
    Request,
    URL,
  });
  vm.runInContext(swSource, context);

  // 1. activate cleans only obsolete anymath-* caches and leaves foreign caches intact
  const activateListeners = listeners.get('activate') ?? [];
  assert.equal(activateListeners.length, 1);
  const activatePromises: Promise<unknown>[] = [];
  activateListeners[0]({
    waitUntil(p: Promise<unknown>) {
      activatePromises.push(p);
    },
  });
  await Promise.all(activatePromises);
  assert.equal(claimed, true);
  assert.equal(cacheStore.has('anymath-shell-v1'), false, 'old anymath cache should be deleted');
  assert.equal(cacheStore.has('anymath-shell-v2'), true, 'active anymath cache must remain');
  assert.equal(cacheStore.has('foreign-app-cache-v1'), true, 'foreign same-origin cache must not be deleted');
  assert.equal(cacheStore.has('workbox-precache-v2'), true, 'foreign workbox cache must not be deleted');

  const fetchListeners = listeners.get('fetch') ?? [];
  assert.equal(fetchListeners.length, 1);

  async function dispatchFetch(url: string, mode: string = 'cors'): Promise<Response | null> {
    let responded: Promise<Response> | null = null;
    const waitPromises: Promise<unknown>[] = [];
    const req = { method: 'GET', url, mode } as unknown as Request;
    fetchListeners[0]({
      request: req,
      respondWith(p: Promise<Response>) {
        responded = Promise.resolve(p);
      },
      waitUntil(p: Promise<unknown>) {
        waitPromises.push(Promise.resolve(p));
      },
    });
    if (!responded) return null;
    const res = await responded;
    await Promise.all(waitPromises);
    return res;
  }

  // 2. Asset fetch with network error + cache miss MUST resolve to a Response (not undefined)
  const missAssetRes = await dispatchFetch('https://app.example/assets/missing-chunk.js');
  assert.ok(missAssetRes instanceof Response, 'cache+network miss must resolve to a Response');
  assert.equal(missAssetRes.status, 503);

  // 3. Asset fetch with network error + cache hit returns cached Response
  const hitAssetRes = await dispatchFetch('https://app.example/assets/cached.js');
  assert.ok(hitAssetRes instanceof Response);
  assert.equal(hitAssetRes.status, 200);
  assert.equal(await hitAssetRes.text(), 'cached-js');

  // 4. Navigation fetch with network error + cache miss returns 503 offline HTML Response
  const missNavRes = await dispatchFetch('https://app.example/student', 'navigate');
  assert.ok(missNavRes instanceof Response);
  assert.equal(missNavRes.status, 503);
  assert.ok((await missNavRes.text()).includes('Нет соединения с интернетом'));

  // 5. /api/ requests are bypassed (respondWith is not called)
  const apiRes = await dispatchFetch('https://app.example/api/me');
  assert.equal(apiRes, null);
});
