import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createJobQueue } from '../server/shared/jobs.ts';
import type { DbRow, JobQueue, SqlClient } from '../server/types.ts';
import { createMigratedTestDb } from './helpers/db.ts';

const OCR_QUEUE = 'ocr_homework';

async function seedOcrSubmission(sql: SqlClient): Promise<string> {
  const homeworkId = randomUUID();
  const submissionId = randomUUID();
  await sql`
    INSERT INTO homework (id, title, data)
    VALUES (${homeworkId}, 'OCR recovery', '{}'::jsonb)
  `;
  await sql`
    INSERT INTO submissions (id, homework_id, answers, results)
    VALUES (${submissionId}, ${homeworkId}, '{}'::jsonb, '{}'::jsonb)
  `;
  return submissionId;
}

async function seedStaleOcrJob(
  sql: SqlClient,
  jobs: JobQueue,
  {
    runStatus,
    claimToken = 'stale-claim',
    maxAttempts = 1,
  }: {
    runStatus: 'queued' | 'processing';
    claimToken?: string;
    maxAttempts?: number;
  },
): Promise<{ jobId: string; runId: string; submissionId: string }> {
  const submissionId = await seedOcrSubmission(sql);
  const runId = randomUUID();
  const job = await jobs.enqueueJob({
    queue: OCR_QUEUE,
    payload: { submissionId, ocrRunId: runId },
    maxAttempts,
  });
  await sql`
    UPDATE jobs
    SET status = 'running',
        attempts = ${maxAttempts},
        locked_at = now() - interval '10 minutes',
        claim_token = ${claimToken}
    WHERE id = ${job.id}
  `;
  await sql`
    INSERT INTO submission_ocr_runs (id, submission_id, job_id, status, attempt, claim_token)
    VALUES (${runId}, ${submissionId}, ${job.id}, ${runStatus}, ${maxAttempts}, ${claimToken})
  `;
  return { jobId: job.id, runId, submissionId };
}

function withInjectedOcrUpdateFailure(sql: SqlClient): {
  sql: SqlClient;
  disarm: () => void;
} {
  let armed = true;
  const shouldFail = (text: string) => armed && /\bUPDATE\s+submission_ocr_runs\b/i.test(text);

  function wrap(target: SqlClient): SqlClient {
    const wrapped = (async <T extends DbRow = DbRow>(
      strings: TemplateStringsArray,
      ...values: unknown[]
    ): Promise<T[]> => {
      if (shouldFail(strings.join(''))) throw new Error('injected OCR recovery failure');
      return target<T>(strings, ...values);
    }) as SqlClient;

    const query = async <T extends DbRow = DbRow>(text: string, values: unknown[] = []): Promise<T[]> => {
      if (shouldFail(text)) throw new Error('injected OCR recovery failure');
      return target.query!<T>(text, values);
    };
    wrapped.query = query;
    wrapped.unsafe = query;
    const transaction = async <T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T> => {
      if (typeof target.transaction === 'function') {
        return target.transaction((txSql) => fn(wrap(txSql)));
      }
      return fn(wrapped);
    };
    wrapped.transaction = transaction;
    wrapped.begin = transaction;
    return wrapped;
  }

  return {
    sql: wrap(sql),
    disarm: () => {
      armed = false;
    },
  };
}

test('expired final-attempt OCR job fails both queued and processing runs atomically and idempotently', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const jobs = createJobQueue({ sql });
    const queued = await seedStaleOcrJob(sql, jobs, { runStatus: 'queued' });
    const processing = await seedStaleOcrJob(sql, jobs, { runStatus: 'processing' });

    assert.equal(await jobs.claimNextJob(OCR_QUEUE), null);

    for (const fixture of [queued, processing]) {
      const [job] = await sql<{ status: string; locked_at: string | null; claim_token: string | null }>`
        SELECT status, locked_at, claim_token FROM jobs WHERE id = ${fixture.jobId}
      `;
      assert.equal(job.status, 'failed');
      assert.equal(job.locked_at, null);
      assert.equal(job.claim_token, null);

      const [run] = await sql<{
        status: string;
        claim_token: string | null;
        error: string | null;
        completed_at: string | null;
      }>`
        SELECT status, claim_token, error, completed_at
        FROM submission_ocr_runs
        WHERE id = ${fixture.runId}
      `;
      assert.equal(run.status, 'failed');
      assert.equal(run.claim_token, null);
      assert.ok(run.error && run.error.length > 0, 'failed OCR run must explain the timeout');
      assert.ok(run.completed_at, 'failed OCR run must record completed_at');
    }

    const firstRun = await sql<{ completed_at: string }>`
      SELECT completed_at FROM submission_ocr_runs WHERE id = ${queued.runId}
    `;
    assert.equal(await jobs.claimNextJob(OCR_QUEUE), null);
    const secondRun = await sql<{ completed_at: string }>`
      SELECT completed_at FROM submission_ocr_runs WHERE id = ${queued.runId}
    `;
    assert.equal(
      String(secondRun[0].completed_at),
      String(firstRun[0].completed_at),
      'repeated stale-lock recovery must be idempotent',
    );
  } finally {
    await db.close();
  }
});

test('stale worker acknowledgements cannot mutate a recovered final-attempt OCR job or run', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const jobs = createJobQueue({ sql });
    const fixture = await seedStaleOcrJob(sql, jobs, { runStatus: 'processing' });

    assert.equal(await jobs.claimNextJob(OCR_QUEUE), null);
    const claim = { claimToken: 'stale-claim', attempt: 1 };

    assert.equal(await jobs.extendJobLock(fixture.jobId, claim), false);
    assert.equal(await jobs.completeJob(fixture.jobId, claim), null);
    assert.equal(await jobs.failJob(fixture.jobId, 'late stale failure', claim), null);

    const [run] = await sql<{
      status: string;
      error: string | null;
      matches: unknown;
    }>`
      SELECT status, error, matches FROM submission_ocr_runs WHERE id = ${fixture.runId}
    `;
    assert.equal(run.status, 'failed');
    assert.notEqual(run.error, 'late stale failure');
    assert.deepEqual(run.matches, []);
  } finally {
    await db.close();
  }
});

test('stale-lock recovery rolls back the job transition when OCR run recovery fails', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const jobs = createJobQueue({ sql });
    const fixture = await seedStaleOcrJob(sql, jobs, { runStatus: 'processing' });
    const injected = withInjectedOcrUpdateFailure(sql);
    const failingJobs = createJobQueue({ sql: injected.sql });

    await assert.rejects(() => failingJobs.claimNextJob(OCR_QUEUE), /injected OCR recovery failure/);

    const [job] = await sql<{ status: string; claim_token: string | null }>`
      SELECT status, claim_token FROM jobs WHERE id = ${fixture.jobId}
    `;
    assert.equal(job.status, 'running');
    assert.equal(job.claim_token, 'stale-claim');

    const [run] = await sql<{ status: string; claim_token: string | null }>`
      SELECT status, claim_token FROM submission_ocr_runs WHERE id = ${fixture.runId}
    `;
    assert.equal(run.status, 'processing');
    assert.equal(run.claim_token, 'stale-claim');

    injected.disarm();
    assert.equal(await failingJobs.claimNextJob(OCR_QUEUE), null);
    const [recoveredJob] = await sql<{ status: string }>`
      SELECT status FROM jobs WHERE id = ${fixture.jobId}
    `;
    const [recoveredRun] = await sql<{ status: string }>`
      SELECT status FROM submission_ocr_runs WHERE id = ${fixture.runId}
    `;
    assert.equal(recoveredJob.status, 'failed');
    assert.equal(recoveredRun.status, 'failed');
  } finally {
    await db.close();
  }
});

test('legacy schema without submission_ocr_runs still recovers stale OCR jobs', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const jobs = createJobQueue({ sql });
    const submissionId = await seedOcrSubmission(sql);
    const job = await jobs.enqueueJob({
      queue: OCR_QUEUE,
      payload: { submissionId },
      maxAttempts: 1,
    });
    await sql`
      UPDATE jobs
      SET status = 'running',
          attempts = 1,
          locked_at = now() - interval '10 minutes',
          claim_token = 'legacy-claim'
      WHERE id = ${job.id}
    `;
    await sql`DROP TABLE submission_ocr_runs`;

    assert.equal(await jobs.claimNextJob(OCR_QUEUE), null);
    const [recovered] = await sql<{ status: string }>`
      SELECT status FROM jobs WHERE id = ${job.id}
    `;
    assert.equal(recovered.status, 'failed');
  } finally {
    await db.close();
  }
});

test('queue isolation keeps pending OCR work out of notification workers', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const jobs = createJobQueue({ sql });
    const submissionId = await seedOcrSubmission(sql);
    const ocrJob = await jobs.enqueueJob({
      queue: OCR_QUEUE,
      payload: { submissionId },
      maxAttempts: 2,
    });
    const notifyJob = await jobs.enqueueJob({
      queue: 'telegram_notify',
      payload: { title: 'queue isolation' },
      maxAttempts: 2,
    });

    const claimed = await jobs.claimNextJob('telegram_notify');
    assert.ok(claimed);
    assert.equal(claimed.id, notifyJob.id);

    const [ocrState] = await sql<{ status: string; attempts: number }>`
      SELECT status, attempts FROM jobs WHERE id = ${ocrJob.id}
    `;
    assert.equal(ocrState.status, 'pending');
    assert.equal(Number(ocrState.attempts), 0);
  } finally {
    await db.close();
  }
});
