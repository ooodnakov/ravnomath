#!/usr/bin/env bun
/**
 * Real PostgreSQL (16) smoke test for CI and local disposable databases.
 *
 * Safety model:
 * - Requires explicit opt-in POSTGRES_SMOKE_ALLOW_DISPOSABLE=1.
 * - Requires POSTGRES_SMOKE_ADMIN_URL pointing at a loopback PostgreSQL server
 *   (e.g. postgresql://user:pass@127.0.0.1:5432/postgres).
 * - Never touches the database named in the URL. It always creates its own
 *   uniquely named `anymath_smoke_*` database, runs all checks there, and drops
 *   it after both worker pools have drained.
 *
 * Checks:
 * 1. Two independent PostgreSQL connections run migrations; the second run is
 *    a no-op and both connections observe the same schema_migrations state.
 * 2. The jobs queue uses FOR UPDATE SKIP LOCKED: while connection A holds a row
 *    lock on the oldest pending job in a transaction, connection B claims the
 *    next job without blocking, skips the locked row, and concurrent claims
 *    across both connections hand out every job exactly once.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { createSql } from '../server/db.ts';
import { runMigrations } from '../server/migrate.ts';
import { createJobQueue } from '../server/shared/jobs.ts';
import type { JobRecord, SqlClient } from '../server/types.ts';

const LOOPBACK_HOSTS: Record<string, true> = {
  '127.0.0.1': true,
  localhost: true,
  '::1': true,
  '[::1]': true,
};

export interface DisposableSmokeConfig {
  adminUrl: URL;
}

export function resolveDisposableSmokeConfig(env: Record<string, string | undefined>): DisposableSmokeConfig {
  if (env.POSTGRES_SMOKE_ALLOW_DISPOSABLE !== '1') {
    throw new Error(
      'Refusing to run Postgres smoke test: set POSTGRES_SMOKE_ALLOW_DISPOSABLE=1 to confirm a disposable local/CI PostgreSQL instance.',
    );
  }
  const rawUrl = env.POSTGRES_SMOKE_ADMIN_URL?.trim();
  if (!rawUrl) {
    throw new Error('POSTGRES_SMOKE_ADMIN_URL is required, e.g. postgresql://user:pass@127.0.0.1:5432/postgres');
  }
  let adminUrl: URL;
  try {
    adminUrl = new URL(rawUrl);
  } catch {
    throw new Error('POSTGRES_SMOKE_ADMIN_URL is not a valid URL.');
  }
  if (adminUrl.protocol !== 'postgres:' && adminUrl.protocol !== 'postgresql:') {
    throw new Error(`POSTGRES_SMOKE_ADMIN_URL must use postgres:// or postgresql:// (got "${adminUrl.protocol}").`);
  }
  if (adminUrl.search || adminUrl.hash)
    throw new Error('POSTGRES_SMOKE_ADMIN_URL must not override connection options');
  if (!Object.hasOwn(LOOPBACK_HOSTS, adminUrl.hostname.toLowerCase())) {
    throw new Error(
      `Refusing to run Postgres smoke test against non-loopback host "${adminUrl.hostname}"; only disposable local/CI PostgreSQL is allowed.`,
    );
  }
  return { adminUrl };
}

function createTempDatabaseName(): string {
  const name = `anymath_smoke_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  assert.match(
    name,
    /^anymath_smoke_[a-z0-9_]+$/,
    'temporary smoke database name must use the disposable anymath_smoke_ prefix',
  );
  assert.ok(name.length <= 63, 'temporary database name must fit a PostgreSQL identifier');
  return name;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${message} (timed out after ${ms}ms)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function claimMatch(job: JobRecord): { claimToken: string; attempt: number } {
  const claimToken = job.claim_token;
  assert.ok(typeof claimToken === 'string' && claimToken.length > 0, 'claimed job must carry a claim_token');
  return { claimToken, attempt: job.attempts };
}

async function main(): Promise<void> {
  const { adminUrl } = resolveDisposableSmokeConfig(process.env);
  const tempDbName = createTempDatabaseName();
  const adminPool = new Pool({
    connectionString: adminUrl.toString(),
    max: 1,
    application_name: 'anymath-smoke-admin',
    connectionTimeoutMillis: 10_000,
  });
  let poolA: Pool | null = null;
  let poolB: Pool | null = null;
  let created = false;
  let closed: PromiseSettledResult<void | undefined>[];

  try {
    await adminPool.query(`CREATE DATABASE "${tempDbName}"`);
    created = true;
    console.log(
      `[postgres-smoke] Created disposable database ${tempDbName} on ${adminUrl.hostname}:${adminUrl.port || '5432'}`,
    );

    const targetUrl = new URL(adminUrl.toString());
    targetUrl.pathname = `/${tempDbName}`;
    const poolOptions = {
      connectionString: targetUrl.toString(),
      max: 8,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    };
    poolA = new Pool({ ...poolOptions, application_name: 'anymath-smoke-a' });
    poolB = new Pool({ ...poolOptions, application_name: 'anymath-smoke-b' });
    const sqlA: SqlClient = createSql(poolA);
    const sqlB: SqlClient = createSql(poolB);

    const [pidA] = await sqlA<{ pid: number }>`SELECT pg_backend_pid() AS pid`;
    const [pidB] = await sqlB<{ pid: number }>`SELECT pg_backend_pid() AS pid`;
    assert.ok(pidA && pidB, 'both connections must report a backend pid');
    assert.notEqual(pidA.pid, pidB.pid, 'smoke test requires two independent PostgreSQL connections');

    // 1) Migration idempotency across two real connections.
    const firstRun = await runMigrations(sqlA);
    assert.ok(firstRun.total > 0, 'expected server/migrations to contain migration files');
    assert.equal(
      firstRun.applied.length,
      firstRun.total,
      'first migration run from connection A must apply every migration',
    );

    const secondRun = await runMigrations(sqlB);
    assert.deepEqual(secondRun.applied, [], 'second migration run from connection B must apply nothing');
    assert.equal(secondRun.total, firstRun.total, 'migration total must stay stable across runs');

    const appliedA = await sqlA<{ version: string }>`
      SELECT version FROM schema_migrations ORDER BY version ASC
    `;
    const appliedB = await sqlB<{ version: string }>`
      SELECT version FROM schema_migrations ORDER BY version ASC
    `;
    assert.equal(appliedA.length, firstRun.total);
    assert.deepEqual(
      appliedA.map((row) => row.version),
      appliedB.map((row) => row.version),
      'both connections must observe the same schema_migrations state',
    );
    const [jobsRelation] = await sqlB<{ relation: string | null }>`
      SELECT to_regclass('public.jobs')::text AS relation
    `;
    assert.equal(jobsRelation?.relation, 'jobs', 'migrations must create the jobs table');

    console.log(
      `[postgres-smoke] Migrations: applied ${firstRun.applied.length}/${firstRun.total} from connection A, 0 re-applied from connection B`,
    );

    // 2) Real queue SKIP LOCKED across two connections.
    const jobsA = createJobQueue({ sql: sqlA });
    const jobsB = createJobQueue({ sql: sqlB });
    const queue = `smoke_queue_${randomBytes(4).toString('hex')}`;
    const baseNow = Date.now();
    const firstJob = await jobsA.enqueueJob({
      queue,
      payload: { order: 1 },
      runAt: new Date(baseNow - 60_000),
      maxAttempts: 3,
    });
    const secondJob = await jobsA.enqueueJob({
      queue,
      payload: { order: 2 },
      runAt: new Date(baseNow - 30_000),
      maxAttempts: 3,
    });
    assert.equal(firstJob.status, 'pending');
    assert.equal(secondJob.status, 'pending');

    // Hold a row lock on the oldest job from connection A. Connection B must
    // skip that locked row (SKIP LOCKED) and claim the second job without blocking.
    const locker = await poolA.connect();
    let lockerInTx = false;
    let claimedSecond: JobRecord | null = null;
    try {
      await locker.query('BEGIN');
      lockerInTx = true;
      const locked = await locker.query('SELECT id FROM jobs WHERE id = $1 FOR UPDATE', [firstJob.id]);
      assert.equal(locked.rowCount, 1, 'locker must lock the oldest job row');

      claimedSecond = await withTimeout(jobsB.claimNextJob(queue), 8_000, 'SKIP LOCKED claim blocked on a locked row');
      assert.ok(claimedSecond, 'connection B must claim the second job while the first is locked');
      assert.equal(claimedSecond.id, secondJob.id);
      assert.equal(claimedSecond.status, 'running');
      assert.equal(claimedSecond.attempts, 1);

      const noPending = await withTimeout(
        jobsB.claimNextJob(queue),
        8_000,
        'second SKIP LOCKED claim blocked on the locked row',
      );
      assert.equal(noPending, null, 'connection B must skip the locked job and find no other job');

      await locker.query('COMMIT');
      lockerInTx = false;
    } catch (error) {
      if (lockerInTx) await locker.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      locker.release();
    }

    assert.ok(claimedSecond, 'expected connection B to have claimed the second job');
    const doneSecond = await jobsB.completeJob(claimedSecond.id, claimMatch(claimedSecond));
    assert.ok(doneSecond, 'claimed second job must complete');
    assert.equal(doneSecond.status, 'done');

    const claimedFirst = await withTimeout(jobsA.claimNextJob(queue), 8_000, 'claiming first job after lock release');
    assert.ok(claimedFirst, 'connection A must claim the oldest job after the lock is released');
    assert.equal(claimedFirst.id, firstJob.id);
    assert.equal(claimedFirst.status, 'running');
    assert.equal(claimedFirst.attempts, 1);

    const retried = await jobsA.failJob(firstJob.id, 'smoke transient failure', {
      retryDelaySec: 0,
      ...claimMatch(claimedFirst),
    });
    assert.ok(retried, 'failing a running job must return it to pending for retry');
    assert.equal(retried.status, 'pending');
    assert.equal(retried.attempts, 1);
    await Bun.sleep(25);

    const reclaimedFirst = await withTimeout(jobsB.claimNextJob(queue), 8_000, 'reclaiming retried job');
    assert.ok(reclaimedFirst, 'connection B must reclaim the retried job');
    assert.equal(reclaimedFirst.id, firstJob.id);
    assert.equal(reclaimedFirst.attempts, 2);
    const doneFirst = await jobsB.completeJob(reclaimedFirst.id, claimMatch(reclaimedFirst));
    assert.ok(doneFirst, 'retried job must complete');
    assert.equal(doneFirst.status, 'done');

    // Concurrent two-connection claims of N jobs must be unique.
    const batchQueue = `${queue}_batch`;
    const batchSize = 8;
    const enqueuedBatch: JobRecord[] = [];
    for (let index = 0; index < batchSize; index += 1) {
      enqueuedBatch.push(
        await jobsA.enqueueJob({
          queue: batchQueue,
          payload: { index },
          runAt: new Date(baseNow - 20_000 + index),
          maxAttempts: 2,
        }),
      );
    }
    const claimedBatch = await withTimeout(
      Promise.all(
        Array.from({ length: batchSize }, (_, index) =>
          index % 2 === 0 ? jobsA.claimNextJob(batchQueue) : jobsB.claimNextJob(batchQueue),
        ),
      ),
      15_000,
      'concurrent two-connection job claims blocked or timed out',
    );
    const claimedJobs: JobRecord[] = [];
    for (const job of claimedBatch) {
      assert.ok(job, 'every concurrent claim must return a job while pending work exists');
      claimedJobs.push(job);
    }
    const claimedIds = claimedJobs.map((job) => job.id);
    assert.equal(
      new Set(claimedIds).size,
      batchSize,
      'SKIP LOCKED concurrent claims must never hand out the same job twice',
    );
    assert.deepEqual(
      new Set(claimedIds),
      new Set(enqueuedBatch.map((job) => job.id)),
      'every enqueued job must be claimed exactly once',
    );
    for (const job of claimedJobs) {
      assert.equal(job.status, 'running');
      assert.equal(job.attempts, 1);
    }

    console.log(
      `[postgres-smoke] Queue: skipped locked row on connection B, retried and completed job on connection A, ${batchSize} concurrent claims were unique`,
    );
  } finally {
    closed = await Promise.allSettled([poolA?.end(), poolB?.end()]);
    try {
      // pg-pool can finish draining before its TCP sockets have closed. A normal
      // DROP waits for disconnects; FORCE races them and emits fatal 57P01 errors.
      if (created) await adminPool.query(`DROP DATABASE IF EXISTS "${tempDbName}"`);
    } finally {
      await adminPool.end();
    }
  }

  for (const result of closed) if (result.status === 'rejected') throw result.reason;
  console.log('[postgres-smoke] PASS');
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`[postgres-smoke] FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
