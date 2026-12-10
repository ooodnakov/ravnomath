import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { isIP } from 'node:net';
import type { FetchLike, SqlClient } from '../types.ts';

export interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

export interface VapidConfig extends VapidKeyPair {
  subject: string;
  source: 'env' | 'db';
}

export interface EnsureVapidConfigOptions {
  sql?: SqlClient;
  env?: Record<string, string | undefined>;
}

export interface CreateVapidAuthHeaderInput {
  audience: string;
  subject?: string;
  publicKey: string;
  privateKey: string;
  ttlSec?: number;
  nowSec?: number;
}

export interface EncryptWebPushPayloadInput {
  payload: unknown;
  userPublicKey: string;
  userAuthSecret: string;
}

export interface PushSubscriptionInput {
  endpoint?: string | null;
  p256dh?: string | null;
  auth?: string | null;
  keys?: {
    p256dh?: string | null;
    auth?: string | null;
  } | null;
}

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

export interface SendWebPushInput {
  subscription: PushSubscriptionInput | null | undefined;
  payload: unknown;
  vapid: {
    publicKey?: string;
    privateKey?: string;
    subject?: string;
  } | null | undefined;
  ttl?: number;
  urgency?: PushUrgency | string;
  fetchImpl?: FetchLike;
  allowInsecureTestEndpoint?: boolean;
}

export interface SendWebPushResult {
  ok: boolean;
  gone: boolean;
  status: number;
  error?: string;
}

const DEFAULT_VAPID_SUBJECT = 'mailto:admin@example.com';
const VAPID_SETTINGS_KEY = 'vapid_keys';
const BASE64_URL_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;
const RECORD_SIZE = 4096;
const MAX_PLAINTEXT_BYTES = 3993;
const VALID_URGENCIES: ReadonlySet<string> = new Set<PushUrgency>(['very-low', 'low', 'normal', 'high']);

const vapidCacheBySql = new WeakMap<SqlClient, VapidKeyPair>();
const vapidPendingBySql = new WeakMap<SqlClient, Promise<VapidKeyPair>>();

export function toBase64Url(input: Buffer | Uint8Array | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  return buf.toString('base64url');
}

export function fromBase64Url(str: unknown): Buffer | null {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (!trimmed || !BASE64_URL_RE.test(trimmed)) return null;
  const normalized = trimmed.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  if (!normalized || normalized.length % 4 === 1) return null;
  try {
    return Buffer.from(normalized, 'base64url');
  } catch {
    return null;
  }
}

function pad32(buf: Buffer): Buffer {
  if (buf.length === 32) return buf;
  if (buf.length < 32) {
    return Buffer.concat([Buffer.alloc(32 - buf.length), buf]);
  }
  throw new Error('Unexpected P-256 scalar length');
}

export function isValidP256PublicKey(value: unknown): boolean {
  const buf = fromBase64Url(value);
  return Boolean(buf && buf.length === 65 && buf[0] === 0x04);
}

export function isValidP256PrivateKey(value: unknown): boolean {
  const buf = fromBase64Url(value);
  if (!buf || buf.length !== 32) return false;
  return buf.some((b) => b !== 0);
}

export function isValidAuthSecret(value: unknown): boolean {
  const buf = fromBase64Url(value);
  return Boolean(buf && buf.length === 16);
}

/**
 * Generates an EC P-256 VAPID keypair in standard unpadded base64url encoding:
 * - publicKey: 65-byte uncompressed point (0x04 || x || y)
 * - privateKey: 32-byte raw scalar d
 */
export function generateVapidKeys(): VapidKeyPair {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKeyBuf = ecdh.getPublicKey();
  const privateKeyBuf = pad32(ecdh.getPrivateKey());
  if (publicKeyBuf.length !== 65 || publicKeyBuf[0] !== 0x04) {
    throw new Error('Failed to generate uncompressed P-256 public key');
  }
  return {
    publicKey: toBase64Url(publicKeyBuf),
    privateKey: toBase64Url(privateKeyBuf),
  };
}

/**
 * Resolves VAPID configuration from env vars or atomically loads/persists a
 * generated keypair in `app_settings` (key = 'vapid_keys'), cached per `sql`.
 */
export async function ensureVapidConfig({
  sql,
  env = process.env,
}: EnsureVapidConfigOptions = {}): Promise<VapidConfig> {
  const subject =
    typeof env?.VAPID_SUBJECT === 'string' && env.VAPID_SUBJECT.trim()
      ? env.VAPID_SUBJECT.trim()
      : DEFAULT_VAPID_SUBJECT;

  const envPub = typeof env?.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  const envPriv = typeof env?.VAPID_PRIVATE_KEY === 'string' ? env.VAPID_PRIVATE_KEY.trim() : '';

  if (envPub && envPriv) {
    if (!isValidP256PublicKey(envPub) || !isValidP256PrivateKey(envPriv)) {
      throw new Error('Invalid VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY environment variables');
    }
    return {
      publicKey: envPub,
      privateKey: envPriv,
      subject,
      source: 'env',
    };
  }

  if (!sql) {
    throw new Error('ensureVapidConfig requires a sql instance when VAPID env vars are not set');
  }

  const cached = vapidCacheBySql.get(sql);
  if (cached) {
    return {
      publicKey: cached.publicKey,
      privateKey: cached.privateKey,
      subject,
      source: 'db',
    };
  }

  let pending = vapidPendingBySql.get(sql);
  if (!pending) {
    pending = (async (): Promise<VapidKeyPair> => {
      const existingRows = await sql<{ value_json: Partial<VapidKeyPair> | null }>`
        SELECT value_json
        FROM app_settings
        WHERE key = ${VAPID_SETTINGS_KEY}
        LIMIT 1
      `;
      let stored = existingRows[0]?.value_json;
      if (
        !stored ||
        typeof stored !== 'object' ||
        !isValidP256PublicKey(stored.publicKey) ||
        !isValidP256PrivateKey(stored.privateKey)
      ) {
        const generated = generateVapidKeys();
        await sql`
          INSERT INTO app_settings (key, value_json, updated_at)
          VALUES (${VAPID_SETTINGS_KEY}, ${JSON.stringify(generated)}::jsonb, now())
          ON CONFLICT (key) DO NOTHING
        `;
        const reloaded = await sql<{ value_json: Partial<VapidKeyPair> | null }>`
          SELECT value_json
          FROM app_settings
          WHERE key = ${VAPID_SETTINGS_KEY}
          LIMIT 1
        `;
        stored = reloaded[0]?.value_json;
        if (
          !stored ||
          typeof stored !== 'object' ||
          !isValidP256PublicKey(stored.publicKey) ||
          !isValidP256PrivateKey(stored.privateKey)
        ) {
          await sql`
            UPDATE app_settings
            SET value_json = ${JSON.stringify(generated)}::jsonb, updated_at = now()
            WHERE key = ${VAPID_SETTINGS_KEY}
          `;
          stored = generated;
        }
      }
      const pair: VapidKeyPair = {
        publicKey: String(stored.publicKey).trim(),
        privateKey: String(stored.privateKey).trim(),
      };
      vapidCacheBySql.set(sql, pair);
      return pair;
    })().finally(() => {
      vapidPendingBySql.delete(sql);
    });
    vapidPendingBySql.set(sql, pending);
  }

  const pair = await pending;
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    subject,
    source: 'db',
  };
}

/**
 * Creates an RFC 8292 VAPID Authorization header (`vapid t=<jwt>, k=<publicKey>`)
 * signed with ES256 (ECDSA P-256 + SHA-256, IEEE P1363 raw r||s signature).
 */
export function createVapidAuthorizationHeader({
  audience,
  subject = DEFAULT_VAPID_SUBJECT,
  publicKey,
  privateKey,
  ttlSec = 43200,
  nowSec = Math.floor(Date.now() / 1000),
}: CreateVapidAuthHeaderInput): string {
  if (typeof audience !== 'string' || !audience.trim()) {
    throw new Error('VAPID audience is required');
  }
  const cleanAudience = audience.trim().replace(/\/+$/, '');
  const cleanSubject =
    typeof subject === 'string' && subject.trim() ? subject.trim() : DEFAULT_VAPID_SUBJECT;

  const pubBuf = fromBase64Url(publicKey);
  const privBuf = fromBase64Url(privateKey);
  if (!pubBuf || pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    throw new Error('Invalid VAPID publicKey');
  }
  if (!privBuf || privBuf.length !== 32) {
    throw new Error('Invalid VAPID privateKey');
  }

  const clampedTtl = Math.min(86400, Math.max(60, Math.floor(Number(ttlSec) || 43200)));
  const exp = Math.floor(nowSec) + clampedTtl;

  const headerB64 = toBase64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claimsB64 = toBase64Url(
    JSON.stringify({
      aud: cleanAudience,
      exp,
      sub: cleanSubject,
    }),
  );
  const signingInput = `${headerB64}.${claimsB64}`;

  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: toBase64Url(pubBuf.subarray(1, 33)),
    y: toBase64Url(pubBuf.subarray(33, 65)),
    d: toBase64Url(privBuf),
  };
  const keyObj = createPrivateKey({ key: jwk, format: 'jwk' });

  const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  });

  const cleanPublicKey = toBase64Url(pubBuf);
  return `vapid t=${signingInput}.${toBase64Url(signature)}, k=${cleanPublicKey}`;
}

/**
 * Encrypts a push message body according to RFC 8291 (`aes128gcm`) and RFC 8188.
 * Returns a Buffer: header(86 bytes) || ciphertext || authTag(16 bytes).
 */
export function encryptWebPushPayload({
  payload,
  userPublicKey,
  userAuthSecret,
}: EncryptWebPushPayloadInput): Buffer {
  const uaPublic = fromBase64Url(userPublicKey);
  if (!uaPublic || uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  const authSecret = fromBase64Url(userAuthSecret);
  if (!authSecret || authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  let payloadBuf: Buffer;
  if (Buffer.isBuffer(payload)) {
    payloadBuf = payload;
  } else if (payload instanceof Uint8Array) {
    payloadBuf = Buffer.from(payload);
  } else if (typeof payload === 'string') {
    payloadBuf = Buffer.from(payload, 'utf8');
  } else {
    payloadBuf = Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
  }

  if (payloadBuf.length > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Web Push payload too large (${payloadBuf.length} > ${MAX_PLAINTEXT_BYTES} bytes)`);
  }

  const salt = randomBytes(16);
  const serverEcdh = createECDH('prime256v1');
  serverEcdh.generateKeys();
  const asPublic = serverEcdh.getPublicKey();
  if (asPublic.length !== 65 || asPublic[0] !== 0x04) {
    throw new Error('Failed to generate ephemeral P-256 key');
  }

  const ecdhSecret = serverEcdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8');
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, cekInfo, 16));

  const nonceInfo = Buffer.from('Content-Encoding: nonce\0', 'utf8');
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, nonceInfo, 12));

  // Final record delimiter 0x02 per RFC 8188 Section 2
  const plaintext = Buffer.concat([payloadBuf, Buffer.from([0x02])]);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // 86-byte aes128gcm header: salt(16) || rs(uint32BE=4096) || idlen(uint8=65) || keyid(65)
  const header = Buffer.alloc(86);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(65, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext, authTag]);
}

const EXACT_TRUSTED_PUSH_HOSTS: ReadonlySet<string> = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);

const TRUSTED_PUSH_HOST_SUFFIXES: readonly string[] = [
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
];

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isTrustedPushHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  if (
    !normalized ||
    normalized.startsWith('.') ||
    normalized.endsWith('.') ||
    normalized.includes('..') ||
    normalized.includes(':') ||
    normalized.includes('[') ||
    normalized.includes(']')
  ) {
    return false;
  }
  if (isIP(normalized) !== 0) return false;
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal') ||
    normalized.endsWith('.localdomain') ||
    normalized.endsWith('.arpa')
  ) {
    return false;
  }
  const labels = normalized.split('.');
  if (labels.length < 2 || !labels.every((label) => DNS_LABEL_RE.test(label))) {
    return false;
  }
  if (EXACT_TRUSTED_PUSH_HOSTS.has(normalized)) {
    return true;
  }
  return TRUSTED_PUSH_HOST_SUFFIXES.some(
    (suffix) => normalized.length > suffix.length && normalized.endsWith(suffix),
  );
}

export function validateEndpointUrl(
  endpoint: unknown,
  { allowInsecureTestEndpoint = false }: { allowInsecureTestEndpoint?: boolean } = {},
): URL | null {
  if (typeof endpoint !== 'string') return null;
  const trimmed = endpoint.trim();
  if (!trimmed || trimmed.length > 2000 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return null;
  }
  const schemeSep = trimmed.indexOf('://');
  if (schemeSep === -1) return null;
  const authority = (trimmed.slice(schemeSep + 3).split(/[/?#]/, 1)[0] || '').trim();
  if (!authority || authority.includes('@') || authority.endsWith(':')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return null;
  }

  if (
    allowInsecureTestEndpoint &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return parsed;
  }
  if (parsed.protocol !== 'https:') {
    return null;
  }
  // Only default HTTPS port 443 is allowed (URL normalizes :443 to '').
  if (parsed.port !== '') {
    return null;
  }
  if (!isTrustedPushHostname(parsed.hostname)) {
    return null;
  }
  return parsed;
}

function serializePushPayload(payload: unknown): Buffer {
  if (typeof payload === 'string') {
    const buf = Buffer.from(payload, 'utf8');
    if (buf.length <= MAX_PLAINTEXT_BYTES) return buf;
    return buf.subarray(0, MAX_PLAINTEXT_BYTES);
  }
  const raw = JSON.stringify(payload ?? {});
  if (Buffer.byteLength(raw, 'utf8') <= MAX_PLAINTEXT_BYTES) {
    return Buffer.from(raw, 'utf8');
  }
  const rec = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const safe = {
    title: String(rec.title || 'Математика').slice(0, 140),
    body: String(rec.body || '').slice(0, 400),
    url: String(rec.url || '/').slice(0, 500),
    kind: String(rec.kind || 'notification').slice(0, 80),
    tag: String(rec.tag || rec.kind || 'anymath').slice(0, 80),
  };
  return Buffer.from(JSON.stringify(safe), 'utf8');
}

/**
 * Encrypts and sends a Web Push notification to a subscriber endpoint.
 * Returns `{ ok: true, gone: false, status }` on 2xx,
 * `{ ok: false, gone: true, status }` on 404/410,
 * or `{ ok: false, gone: false, status, error }` otherwise.
 */
export async function sendWebPushNotification({
  subscription,
  payload,
  vapid,
  ttl = 86400,
  urgency = 'normal',
  fetchImpl = globalThis.fetch,
  allowInsecureTestEndpoint = false,
}: SendWebPushInput): Promise<SendWebPushResult> {
  const endpoint = subscription?.endpoint;
  const userPublicKey = subscription?.p256dh ?? subscription?.keys?.p256dh;
  const userAuthSecret = subscription?.auth ?? subscription?.keys?.auth;

  const parsedUrl = validateEndpointUrl(endpoint, { allowInsecureTestEndpoint });
  if (!parsedUrl) {
    return { ok: false, gone: false, status: 0, error: 'Invalid push endpoint URL' };
  }
  if (
    typeof userPublicKey !== 'string' ||
    typeof userAuthSecret !== 'string' ||
    !isValidP256PublicKey(userPublicKey) ||
    !isValidAuthSecret(userAuthSecret)
  ) {
    return { ok: false, gone: false, status: 0, error: 'Invalid push subscription keys' };
  }
  if (!vapid || !vapid.publicKey || !vapid.privateKey) {
    return { ok: false, gone: false, status: 0, error: 'Missing VAPID configuration' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, gone: false, status: 0, error: 'Fetch implementation unavailable' };
  }

  let encryptedBody: Buffer;
  let authorization: string;
  try {
    const payloadBuf = serializePushPayload(payload);
    encryptedBody = encryptWebPushPayload({
      payload: payloadBuf,
      userPublicKey,
      userAuthSecret,
    });
    authorization = createVapidAuthorizationHeader({
      audience: parsedUrl.origin,
      subject: vapid.subject || DEFAULT_VAPID_SUBJECT,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
    });
  } catch (error) {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const safeTtl = Math.max(0, Math.min(2_419_200, Math.floor(Number(ttl) || 86400)));
  const safeUrgency = VALID_URGENCIES.has(urgency) ? urgency : 'normal';

  try {
    const response = await fetchImpl(parsedUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        'Content-Length': String(encryptedBody.length),
        TTL: String(safeTtl),
        Urgency: safeUrgency,
        Authorization: authorization,
      },
      body: new Uint8Array(encryptedBody),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      return {
        ok: false,
        gone: false,
        status: response.status,
        error: 'Push endpoint redirect blocked',
      };
    }

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, gone: false, status: response.status };
    }
    if (response.status === 404 || response.status === 410) {
      return {
        ok: false,
        gone: true,
        status: response.status,
        error: `Push subscription expired (${response.status})`,
      };
    }
    const text = await response.text().catch(() => '');
    const detail = text.trim().slice(0, 240);
    return {
      ok: false,
      gone: false,
      status: response.status,
      error: detail || `Push service responded with ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      gone: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
