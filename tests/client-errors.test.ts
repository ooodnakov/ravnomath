import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { CLIENT_ERROR_AREAS, CLIENT_ERROR_KINDS } from '../shared/contracts/client-errors.ts';
import { CLIENT_ERROR_MAX_BODY_BYTES, CLIENT_ERROR_RATE_LIMIT_MAX } from '../server/modules/client-errors.ts';
import type { AppLogger, SqlClient } from '../server/types.ts';
import { createRequester } from './helpers/http.ts';

process.env.NODE_ENV = 'test';

const APP_URL = 'https://app.example.com';
const CANARY = 'canary-client-error-pii';

interface CapturedLog {
  level: string;
  event: string;
  meta?: Record<string, unknown>;
}

function makeLogger(): { logger: AppLogger; events: CapturedLog[] } {
  const events: CapturedLog[] = [];
  const make = (extra: Record<string, unknown> = {}): AppLogger => ({
    info(event, meta) {
      events.push({ level: 'info', event, meta: { ...extra, ...meta } });
    },
    warn(event, meta) {
      events.push({ level: 'warn', event, meta: { ...extra, ...meta } });
    },
    error(event, meta) {
      events.push({ level: 'error', event, meta: { ...extra, ...meta } });
    },
    child(childMeta = {}) {
      return make({ ...extra, ...childMeta });
    },
  });
  return { logger: make(), events };
}

const unusedSql = (() => {
  throw new Error('client error beacons must not query SQL');
}) as unknown as SqlClient;

function createClientErrorApp(appUrl = APP_URL) {
  const { logger, events } = makeLogger();
  const app = createApp({
    sql: unusedSql,
    adminSecret: 'test-admin-secret-0123456789abcdef012345',
    tutorSecret: 'test-tutor-secret-0123456789abcdef012345',
    uploadDir: path.join(tmpdir(), 'anymath-client-errors-unused'),
    appUrl,
    logger,
    isDev: false,
  });
  return { app, events };
}

describe('/api/client-errors beacon', () => {
  test('accepts allowlisted signals without auth and logs only kind and area', async () => {
    const { app, events } = createClientErrorApp();
    const req = createRequester(app, { baseUrl: APP_URL });

    for (let i = 0; i < CLIENT_ERROR_KINDS.length; i += 1) {
      const res = await req('POST', '/api/client-errors', {
        body: { kind: CLIENT_ERROR_KINDS[i], area: CLIENT_ERROR_AREAS[i] },
        headers: { Origin: APP_URL },
      });
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
    }

    for (const area of CLIENT_ERROR_AREAS) {
      const res = await req('POST', '/api/client-errors', {
        body: { kind: 'error', area },
        headers: { Origin: APP_URL, 'Sec-Fetch-Site': 'same-origin' },
      });
      expect(res.status).toBe(204);
    }

    // Same-origin referers are accepted when Origin is omitted; header-less synthetic clients too.
    const refererRes = await req('POST', '/api/client-errors', {
      body: { kind: 'render', area: 'lesson' },
      headers: { Referer: `${APP_URL}/lesson/1` },
    });
    expect(refererRes.status).toBe(204);
    const headerlessRes = await req('POST', '/api/client-errors', {
      body: { kind: 'chunk', area: 'other' },
    });
    expect(headerlessRes.status).toBe(204);

    // Standard JSON media types with parameters or structured suffixes are accepted.
    const charsetRes = await req('POST', '/api/client-errors', {
      rawBody: JSON.stringify({ kind: 'rejection', area: 'assignment' }),
      headers: { Origin: APP_URL, 'Content-Type': 'application/json; charset=utf-8' },
    });
    expect(charsetRes.status).toBe(204);
    const suffixRes = await req('POST', '/api/client-errors', {
      rawBody: JSON.stringify({ kind: 'rejection', area: 'assignment' }),
      headers: { Origin: APP_URL, 'Content-Type': 'application/problem+json' },
    });
    expect(suffixRes.status).toBe(204);

    const signals = events.filter((entry) => entry.event === 'client_error_signal');
    expect(signals).toHaveLength(CLIENT_ERROR_KINDS.length + CLIENT_ERROR_AREAS.length + 4);
    for (const signal of signals) {
      expect(signal.level).toBe('info');
      expect(Object.keys(signal.meta ?? {}).sort()).toEqual(['area', 'kind']);
      expect(CLIENT_ERROR_KINDS.some((kind) => kind === signal.meta?.kind)).toBe(true);
      expect(CLIENT_ERROR_AREAS.some((area) => area === signal.meta?.area)).toBe(true);
    }
  });

  test('enforces same-origin even on split landing hosts', async () => {
    const { app, events } = createClientErrorApp(APP_URL);
    const landingUrl = 'https://landing.example.com';
    const landingReq = createRequester(app, { baseUrl: landingUrl });

    const sameOrigin = await landingReq('POST', '/api/client-errors', {
      body: { kind: 'error', area: 'landing' },
      headers: { Origin: landingUrl, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(sameOrigin.status).toBe(204);

    const crossHost = await landingReq('POST', '/api/client-errors', {
      body: { kind: 'error', area: 'landing' },
      headers: { Origin: APP_URL },
    });
    expect(crossHost.status).toBe(403);

    const crossSite = await landingReq('POST', '/api/client-errors', {
      body: { kind: 'error', area: 'landing' },
      headers: { 'Sec-Fetch-Site': 'same-site' },
    });
    expect(crossSite.status).toBe(403);

    expect(events.filter((entry) => entry.event === 'client_error_signal')).toHaveLength(1);
  });

  test('rejects malformed, non-allowlisted, extra-field, unsafe-content-type and cross-origin requests', async () => {
    const { app, events } = createClientErrorApp();
    const req = createRequester(app, { baseUrl: APP_URL });
    const origin = { Origin: APP_URL };

    const badBodies: unknown[] = [
      {},
      { kind: 'error' },
      { area: 'other' },
      { kind: 'bogus', area: 'other' },
      { kind: 'error', area: 'bogus' },
      { kind: 'ERROR', area: 'other' },
      { kind: 'error', area: 'Other' },
      { kind: 'render ', area: 'lesson' },
      { kind: 1, area: 'other' },
      { kind: 'error', area: true },
      { kind: null, area: 'other' },
      { kind: 'constructor', area: 'other' },
      { kind: 'error', area: 'constructor' },
      { kind: 'error', area: 'other', message: CANARY },
      { kind: 'error', area: 'other', url: `https://evil.example/${CANARY}` },
      { kind: 'error', area: 'other', extra: 1 },
      [],
      ['error', 'other'],
      'error',
      null,
      42,
    ];

    for (const body of badBodies) {
      const res = await req('POST', '/api/client-errors', { body, headers: origin });
      expect(res.status).toBe(400);
      expect(res.json?.error).toBe('Некорректные данные');
    }

    const malformed = await req('POST', '/api/client-errors', {
      rawBody: `{"kind":"error","area":"other","note":"${CANARY}`,
      headers: { ...origin, 'Content-Type': 'application/json' },
    });
    expect(malformed.status).toBe(400);

    const emptyBody = await req('POST', '/api/client-errors', {
      rawBody: '',
      headers: { ...origin, 'Content-Type': 'application/json' },
    });
    expect(emptyBody.status).toBe(400);

    const validBody = JSON.stringify({ kind: 'error', area: 'other' });
    const wrongType = await req('POST', '/api/client-errors', {
      rawBody: validBody,
      headers: { ...origin, 'Content-Type': 'text/plain' },
    });
    expect(wrongType.status).toBe(415);
    expect(wrongType.json?.error).toBe('Ожидается Content-Type: application/json');

    const missingType = await req('POST', '/api/client-errors', {
      rawBody: validBody,
      headers: origin,
    });
    expect(missingType.status).toBe(415);

    const crossOriginHeaders: Array<Record<string, string>> = [
      { Origin: 'https://evil.example' },
      { Origin: 'https://app.example.com.evil.example' },
      { Origin: 'null' },
      { Origin: '' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'same-origin', Origin: 'https://evil.example' },
      { Referer: 'https://evil.example/lesson/1' },
      { Referer: 'javascript:alert(1)' },
    ];
    for (const headers of crossOriginHeaders) {
      const res = await req('POST', '/api/client-errors', {
        body: { kind: 'error', area: 'other', message: CANARY },
        headers,
      });
      expect(res.status).toBe(403);
    }

    expect(events.filter((entry) => entry.event === 'client_error_signal')).toHaveLength(0);
    expect(events.filter((entry) => entry.level === 'error')).toHaveLength(0);
    expect(JSON.stringify(events)).not.toContain(CANARY);
  });

  test('bounds the JSON body at the exact byte limit', async () => {
    const { app, events } = createClientErrorApp();
    const req = createRequester(app, { baseUrl: APP_URL });
    const payload = JSON.stringify({ kind: 'error', area: 'other' });
    const payloadBytes = Buffer.byteLength(payload, 'utf8');
    const maxPadding = CLIENT_ERROR_MAX_BODY_BYTES - payloadBytes;

    const atLimit = await req('POST', '/api/client-errors', {
      rawBody: `${' '.repeat(maxPadding)}${payload}`,
      headers: { Origin: APP_URL, 'Content-Type': 'application/json' },
    });
    expect(atLimit.status).toBe(204);

    const oneByteOver = await req('POST', '/api/client-errors', {
      rawBody: `${' '.repeat(maxPadding + 1)}${payload}`,
      headers: { Origin: APP_URL, 'Content-Type': 'application/json' },
    });
    expect(oneByteOver.status).toBe(413);
    expect(oneByteOver.json?.error).toBe('Слишком большое тело запроса');

    const oversizeWithDynamicField = await req('POST', '/api/client-errors', {
      rawBody: JSON.stringify({
        kind: 'error',
        area: 'other',
        stack: `${CANARY}${'x'.repeat(CLIENT_ERROR_MAX_BODY_BYTES)}`,
      }),
      headers: { Origin: APP_URL, 'Content-Type': 'application/json' },
    });
    expect(oversizeWithDynamicField.status).toBe(413);
    expect(events.filter((entry) => entry.event === 'client_error_signal')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(CANARY);
  });

  test('rate limits per client IP without leaking rejected signals into logs', async () => {
    const { app, events } = createClientErrorApp();
    const req = createRequester(app, { baseUrl: APP_URL });
    const headersFor = (ip: string) => ({ Origin: APP_URL, 'x-real-ip': ip });
    const body = { kind: 'chunk', area: 'other' };

    for (let i = 0; i < CLIENT_ERROR_RATE_LIMIT_MAX; i += 1) {
      const res = await req('POST', '/api/client-errors', {
        body,
        headers: headersFor('198.51.100.10'),
      });
      expect(res.status).toBe(204);
    }

    const limited = await req('POST', '/api/client-errors', {
      body,
      headers: headersFor('198.51.100.10'),
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect(typeof limited.json?.error).toBe('string');

    const otherIp = await req('POST', '/api/client-errors', {
      body,
      headers: headersFor('198.51.100.11'),
    });
    expect(otherIp.status).toBe(204);

    const signals = events.filter((entry) => entry.event === 'client_error_signal');
    expect(signals).toHaveLength(CLIENT_ERROR_RATE_LIMIT_MAX + 1);
  });
});
