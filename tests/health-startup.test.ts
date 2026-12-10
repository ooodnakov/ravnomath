import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createApp, redactRequestPath } from '../server/app-hono.ts';
import { runServerStartup } from '../server/app.ts';
import { createPgliteSql } from '../server/db.ts';
import { createLogger } from '../server/shared/logger.ts';
import type { AppLogger, DbRow, SqlClient } from '../server/types.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface HealthPayload {
  ok: boolean;
  db: string;
  migrations: { ready: boolean; status: string };
}

function makeSilentLogger(): { logger: AppLogger; events: Array<{ level: string; event: string; meta?: Record<string, unknown> }> } {
  const events: Array<{ level: string; event: string; meta?: Record<string, unknown> }> = [];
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

function wrapSqlWithHook(
  inner: SqlClient,
  onQuery: (text: string) => void | Promise<void>,
): SqlClient {
  const wrapped = (async <T extends DbRow = DbRow>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    const joined = strings.join('?');
    await onQuery(joined);
    return inner<T>(strings, ...values);
  }) as SqlClient;

  if (inner.query) {
    wrapped.query = async <T extends DbRow = DbRow>(text: string, values?: unknown[]): Promise<T[]> => {
      await onQuery(text);
      return inner.query!<T>(text, values);
    };
  }
  if (inner.transaction) {
    wrapped.transaction = async <T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T> => {
      return inner.transaction!((txInner) => fn(wrapSqlWithHook(txInner, onQuery)));
    };
  }
  return wrapped;
}

describe('/api/health migration and startup readiness', () => {
  test('returns 503 pending -> 503 initializing -> 503 failed on migration failure -> 200 ready after recovery', async () => {
    const db = new PGlite();
    await db.waitReady;
    const rawSql = createPgliteSql(db);
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-health-uploads-'));
    const fixtures = createTestContentFixtures('anymath-health-fixtures-');

    let shouldFailMigration = true;
    let releaseMigrationGate: (() => void) | null = null;
    let gatePromise: Promise<void> | null = null;

    const sql = wrapSqlWithHook(rawSql, async (text) => {
      if (text.includes('schema_migrations')) {
        if (gatePromise) {
          await gatePromise;
        }
        if (shouldFailMigration) {
          throw new Error('simulated_migration_failure_secret_details');
        }
      }
    });

    try {
      const app = createApp({
        sql,
        adminSecret: ADMIN_SECRET,
        tutorSecret: TUTOR_SECRET,
        uploadDir,
        notesDir: fixtures.notesDir,
        initialHomeworkPath: fixtures.initialHomeworkPath,
        starterBankPath: fixtures.starterBankPath,
        textbooksPath: fixtures.textbooksPath,
        logger: createLogger({ service: 'health-test' }),
        isDev: false,
      });

      // 1. Before initialization: DB SELECT 1 works, yet migrations are pending -> 503
      const pendingRes = await app.fetch(new Request('http://localhost/api/health'));
      expect(pendingRes.status).toBe(503);
      const pendingJson = (await pendingRes.json()) as HealthPayload;
      expect(pendingJson.ok).toBe(false);
      expect(pendingJson.db).toBe('ok');
      expect(pendingJson.migrations).toEqual({ ready: false, status: 'pending' });

      // 2. While initialization is in flight -> 503 initializing (non-blocking)
      gatePromise = new Promise<void>((resolve) => {
        releaseMigrationGate = resolve;
      });
      const initAttempt = app.ensureInitialized().catch((err: unknown) => err);
      await new Promise((resolve) => setTimeout(resolve, 20));

      const initializingRes = await app.fetch(new Request('http://localhost/api/health'));
      expect(initializingRes.status).toBe(503);
      const initializingJson = (await initializingRes.json()) as HealthPayload;
      expect(initializingJson.ok).toBe(false);
      expect(initializingJson.migrations).toEqual({ ready: false, status: 'initializing' });

      // 3. Release gate with migration failure -> 503 failed and no raw error leaked
      releaseMigrationGate!();
      gatePromise = null;
      const err = await initAttempt;
      expect(err).toBeInstanceOf(Error);

      const failedRes = await app.fetch(new Request('http://localhost/api/health'));
      expect(failedRes.status).toBe(503);
      const failedText = await failedRes.text();
      expect(failedText).not.toContain('simulated_migration_failure_secret_details');
      const failedJson = JSON.parse(failedText) as HealthPayload;
      expect(failedJson.ok).toBe(false);
      expect(failedJson.db).toBe('ok');
      expect(failedJson.migrations).toEqual({ ready: false, status: 'failed' });

      // 4. Retry succeeds -> 200 ready
      shouldFailMigration = false;
      await app.ensureInitialized();
      const readyRes = await app.fetch(new Request('http://localhost/api/health'));
      expect(readyRes.status).toBe(200);
      const readyJson = (await readyRes.json()) as HealthPayload;
      expect(readyJson.ok).toBe(true);
      expect(readyJson.db).toBe('ok');
      expect(readyJson.migrations).toEqual({ ready: true, status: 'ready' });
    } finally {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
      fixtures.cleanup();
    }
  });

  test('returns 503 if migrations succeed but startup content seed fails', async () => {
    const db = new PGlite();
    await db.waitReady;
    const rawSql = createPgliteSql(db);
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-health-seed-'));
    const fixtures = createTestContentFixtures('anymath-health-seed-fix-');
    const sql = wrapSqlWithHook(rawSql, (text) => {
      if (text.includes('INSERT INTO notes') || text.includes('FROM notes')) {
        throw new Error('simulated_seed_failure');
      }
    });

    try {
      const app = createApp({
        sql,
        adminSecret: ADMIN_SECRET,
        tutorSecret: TUTOR_SECRET,
        uploadDir,
        notesDir: fixtures.notesDir,
        initialHomeworkPath: fixtures.initialHomeworkPath,
        starterBankPath: fixtures.starterBankPath,
        textbooksPath: fixtures.textbooksPath,
        logger: createLogger({ service: 'health-seed-test' }),
        isDev: false,
      });

      await expect(app.ensureInitialized()).rejects.toThrow('simulated_seed_failure');
      const res = await app.fetch(new Request('http://localhost/api/health'));
      expect(res.status).toBe(503);
      const json = (await res.json()) as HealthPayload;
      expect(json.ok).toBe(false);
      expect(json.migrations).toEqual({ ready: true, status: 'failed' });
    } finally {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
      fixtures.cleanup();
    }
  });
});

describe('QR token request log redaction', () => {
  test('redactRequestPath masks QR token segments while preserving non-token routes', () => {
    expect(redactRequestPath('/api/media/qr/secret-token-123')).toBe('/api/media/qr/[redacted]');
    expect(redactRequestPath('/api/media/qr/secret-token-123/upload')).toBe('/api/media/qr/[redacted]/upload');
    expect(redactRequestPath('/api/qr/secret-token-456')).toBe('/api/qr/[redacted]');
    expect(redactRequestPath('/api/qr/secret-token-456/upload')).toBe('/api/qr/[redacted]/upload');
    expect(redactRequestPath('/api/media/qr-token')).toBe('/api/media/qr-token');
    expect(redactRequestPath('/api/health')).toBe('/api/health');
  });

  test('http_request logger never records raw QR upload tokens in logs', async () => {
    const db = new PGlite();
    await db.waitReady;
    const sql = createPgliteSql(db);
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-qr-log-'));
    const fixtures = createTestContentFixtures('anymath-qr-log-fix-');
    const { logger, events } = makeSilentLogger();

    try {
      const app = createApp({
        sql,
        adminSecret: ADMIN_SECRET,
        tutorSecret: TUTOR_SECRET,
        uploadDir,
        notesDir: fixtures.notesDir,
        initialHomeworkPath: fixtures.initialHomeworkPath,
        starterBankPath: fixtures.starterBankPath,
        textbooksPath: fixtures.textbooksPath,
        logger,
        isDev: false,
      });

      const secretToken = 'deadbeefcafebabe0123456789abcdef0123456789abcdef';
      const resGet = await app.fetch(new Request(`http://localhost/api/media/qr/${secretToken}`));
      expect(resGet.status).toBe(404);

      const resPost = await app.fetch(
        new Request(`http://localhost/api/media/qr/${secretToken}/upload`, { method: 'POST' }),
      );
      expect(resPost.status).toBe(404);

      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain(secretToken);
      const loggedPaths = events
        .filter((e) => e.event === 'http_request')
        .map((e) => e.meta?.path);
      expect(loggedPaths).toContain('/api/media/qr/[redacted]');
      expect(loggedPaths).toContain('/api/media/qr/[redacted]/upload');

      // Also verify app.onError redacts QR token paths when an unexpected error is thrown
      const errLogger = makeSilentLogger();
      const errApp = createApp({
        sql,
        adminSecret: ADMIN_SECRET,
        tutorSecret: TUTOR_SECRET,
        uploadDir,
        notesDir: fixtures.notesDir,
        initialHomeworkPath: fixtures.initialHomeworkPath,
        starterBankPath: fixtures.starterBankPath,
        textbooksPath: fixtures.textbooksPath,
        logger: errLogger.logger,
        isDev: false,
      });
      await errApp.ensureInitialized();
      errApp.get('/api/qr/:token/boom', () => {
        throw new Error('boom');
      });
      const boomRes = await errApp.fetch(new Request(`http://localhost/api/qr/${secretToken}/boom`));
      expect(boomRes.status).toBe(500);
      const errSerialized = JSON.stringify(errLogger.events);
      expect(errSerialized).not.toContain(secretToken);
      expect(
        errLogger.events.find((e) => e.event === 'api_error')?.meta?.path,
      ).toBe('/api/qr/[redacted]/boom');
    } finally {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
      fixtures.cleanup();
    }
  });
});

describe('runServerStartup fail-fast behavior', () => {
  test('calls onFailure and never starts server on migration/init error', async () => {
    const { logger, events } = makeSilentLogger();
    let successCalled = false;
    let failureCalled = false;

    const ok = await runServerStartup({
      app: {
        ensureInitialized: async () => {
          throw new Error('migration boom');
        },
      },
      sql: (async () => []) as unknown as SqlClient,
      logger,
      seedBank: async () => ({ seeded: false, inserted: 0, total: 0 }),
      onSuccess: () => {
        successCalled = true;
      },
      onFailure: () => {
        failureCalled = true;
      },
    });

    expect(ok).toBe(false);
    expect(successCalled).toBe(false);
    expect(failureCalled).toBe(true);
    expect(events.some((e) => e.level === 'error' && e.event === 'startup_init_failed')).toBe(true);
  });

  test('calls onFailure and skips onSuccess if starter bank seed fails', async () => {
    const { logger, events } = makeSilentLogger();
    let successCalled = false;
    let failureCalled = false;

    const ok = await runServerStartup({
      app: {
        ensureInitialized: async () => {},
      },
      sql: (async () => []) as unknown as SqlClient,
      logger,
      seedBank: async () => {
        throw new Error('seed boom');
      },
      onSuccess: () => {
        successCalled = true;
      },
      onFailure: () => {
        failureCalled = true;
      },
    });

    expect(ok).toBe(false);
    expect(successCalled).toBe(false);
    expect(failureCalled).toBe(true);
    expect(events.some((e) => e.level === 'error' && e.event === 'startup_init_failed')).toBe(true);
  });

  test('calls onSuccess only after initialization and seeding succeed', async () => {
    const { logger, events } = makeSilentLogger();
    let successCalled = false;
    let failureCalled = false;

    const ok = await runServerStartup({
      app: {
        ensureInitialized: async () => {},
      },
      sql: (async () => []) as unknown as SqlClient,
      logger,
      seedBank: async () => ({ seeded: true, inserted: 12, total: 12 }),
      onSuccess: () => {
        successCalled = true;
      },
      onFailure: () => {
        failureCalled = true;
      },
    });

    expect(ok).toBe(true);
    expect(successCalled).toBe(true);
    expect(failureCalled).toBe(false);
    expect(events.some((e) => e.level === 'info' && e.event === 'starter_bank_seeded')).toBe(true);
  });
});
