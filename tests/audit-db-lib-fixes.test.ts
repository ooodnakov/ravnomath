import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { grade, sanitizeHomework, type HomeworkData } from '../lib.ts';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import { createNotification } from '../server/modules/notifications.ts';
import { enqueueSubmissionOcr, OCR_QUEUE } from '../server/modules/ocr.ts';
import { createJobQueue } from '../server/shared/jobs.ts';
import { createMailer, type SendRawEmailPayload } from '../server/shared/mailer.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const OCR_SECRET = 'test-ocr-worker-secret-0123456789abcdef0123';

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function extractCookie(headers: Headers, name: string): string {
  const raw = headers.get('set-cookie') || '';
  const m = new RegExp(`(${name}=[^;]+)`).exec(raw);
  return m ? m[1] : '';
}

async function introspectSchema(db: PGlite) {
  const tables = (
    await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
    )
  ).rows.map((r) => r.table_name);

  const columns = (
    await db.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      "SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, column_name",
    )
  ).rows;

  const constraints = (
    await db.query<{ table_name: string; conname: string; contype: string; def: string }>(
      "SELECT tc.relname AS table_name, c.conname, c.contype, pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class tc ON tc.oid = c.conrelid JOIN pg_namespace n ON n.oid = tc.relnamespace WHERE n.nspname = 'public' ORDER BY tc.relname, c.conname",
    )
  ).rows;

  const indexes = (
    await db.query<{ tablename: string; indexname: string; indexdef: string }>(
      "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname",
    )
  ).rows;

  return { tables, columns, constraints, indexes };
}

test('Schema parity: migrations 0001..0029 and scripts/schema.sql produce identical schema on PGlite', async () => {
  const dbMig = new PGlite();
  const dbSchema = new PGlite();
  try {
    const migSql = createPgliteSql(dbMig);
    const res = await runMigrations(migSql);
    assert.ok(res.applied.includes('0029_audit_indexes'), '0029_audit_indexes must be applied');

    // Re-running 0029 statements directly must be idempotent
    const mig0029 = readFileSync(
      path.join(import.meta.dir, '..', 'server', 'migrations', '0029_audit_indexes.sql'),
      'utf8',
    );
    for (const stmt of splitSqlStatements(mig0029)) {
      await dbMig.query(stmt);
    }

    const schemaSqlText = readFileSync(
      path.join(import.meta.dir, '..', 'scripts', 'schema.sql'),
      'utf8',
    );
    for (const stmt of splitSqlStatements(schemaSqlText)) {
      await dbSchema.query(stmt);
    }

    const migSnap = await introspectSchema(dbMig);
    const schemaSnap = await introspectSchema(dbSchema);

    assert.deepEqual(schemaSnap.tables, migSnap.tables, 'Tables must match identically');
    assert.deepEqual(schemaSnap.columns, migSnap.columns, 'Columns must match identically');
    assert.deepEqual(schemaSnap.constraints, migSnap.constraints, 'Constraints must match identically');
    assert.deepEqual(schemaSnap.indexes, migSnap.indexes, 'Indexes must match identically');

    const indexNames = new Set(migSnap.indexes.map((i) => i.indexname));
    const expectedIndexes = [
      // Restored from 0002..0005
      'idx_sessions_user_id',
      'idx_sessions_expires_at',
      'idx_teacher_students_student_id',
      'idx_mcp_tokens_user_id',
      'idx_modules_course_id',
      'idx_enrollments_user_id',
      'idx_study_plans_student_id',
      'idx_plan_items_plan_id',
      'idx_assignments_student_id',
      'idx_assignments_teacher_id',
      'idx_submissions_student_id',
      'idx_submissions_assignment_id',
      'idx_submission_attachments_submission_id',
      'idx_submission_attachments_assignment_id',
      'idx_submission_reviews_submission_id',
      'idx_attachment_annotations_attachment_id',
      'idx_notifications_user_read',
      'idx_jobs_status_run_at',
      'idx_question_bank_topic',
      'idx_entitlements_user_scope',
      'idx_audit_log_actor_id',
      'idx_audit_log_entity',
      // Added in 0029_audit_indexes
      'idx_users_lower_email',
      'idx_question_bank_lower_topic',
      'idx_submissions_homework_id',
      'idx_submissions_status_created',
      'idx_assignments_homework_id',
      'idx_assignments_active_due_at',
      'idx_notes_module_id',
      'idx_notes_source',
      'idx_plan_items_assignment_id',
      'idx_plan_items_lesson_id',
      'idx_jobs_queue_status_run_at',
      'idx_jobs_running_locked_at',
      'idx_topic_mastery_next_review_at',
      'idx_submission_attachments_storage_key',
      'idx_submission_attachments_uploader_id',
      'idx_submission_ocr_runs_status_created',
      'idx_chat_messages_pair_created_id',
    ];
    for (const idx of expectedIndexes) {
      assert.ok(indexNames.has(idx), `Missing expected index: ${idx}`);
    }
  } finally {
    await dbMig.close();
    await dbSchema.close();
  }
}, 30_000);

test('lib.ts: expression whitespace with allowBlank, legacy correct preservation, own-property lookup, unknown type rejection, unsafe visual URL stripping', () => {
  // 1. expression whitespace-only with allowBlank: true -> null result, not error
  const exprHw: HomeworkData = {
    title: 'Алгебра',
    questions: [
      { id: 'e1', type: 'expression', prompt: 'Упростите', correct: 'x^2 - 1' },
    ],
  };
  const blankRes = grade(exprHw, { e1: '   \t ' }, [], { allowBlank: true });
  assert.equal(blankRes.error, undefined);
  assert.equal(blankRes.results?.e1, null);

  const strictBlankRes = grade(exprHw, { e1: '   ' }, [], { allowBlank: false });
  assert.ok(strictBlankRes.error, 'Whitespace-only expression must error when allowBlank is false');

  // 2. sanitizeHomework preserves legacy `correct` on expression when includeAnswers: true, strips when false
  const hiddenSan = sanitizeHomework(exprHw, { includeAnswers: false });
  const hiddenQ = hiddenSan.questions[0] as unknown as Record<string, unknown>;
  assert.equal(hiddenQ.correct, undefined);
  assert.equal(hiddenQ.answer, undefined);

  const shownSan = sanitizeHomework(exprHw, { includeAnswers: true });
  const shownQ = shownSan.questions[0] as unknown as Record<string, unknown>;
  assert.equal(shownQ.correct, 'x^2 - 1');

  // 3. Prototype property lookup guard in grade()
  const protoHw: HomeworkData = {
    title: 'Прототип',
    questions: [
      { id: 'toString', type: 'open', prompt: 'Поясните' },
      { id: 'constructor', type: 'number', prompt: 'Число', answer: 5 },
    ],
  };
  const protoStrict = grade(protoHw, {}, [], { allowBlank: false });
  assert.equal(protoStrict.error, 'Ответьте на все задания перед отправкой');

  const protoBlank = grade(protoHw, {}, [], { allowBlank: true });
  assert.equal(protoBlank.error, undefined);
  assert.equal(protoBlank.results?.toString, null);
  assert.equal(protoBlank.results?.constructor, null);

  // 4. Unknown question type must return error instead of falling through to fraction
  const unknownHw = {
    title: 'Неизвестный тип',
    questions: [
      { id: 'u1', type: 'matrix_future_type', prompt: 'Матрица', answer: '1/2' },
    ],
  } as unknown as HomeworkData;
  const unknownRes = grade(unknownHw, { u1: { numerator: 1, denominator: 2 } });
  assert.equal(unknownRes.error, 'Неизвестный тип задания');

  // 5. sanitizeVisual strips unsafe image URLs from DB rows
  const visualHw: HomeworkData = {
    title: 'Иллюстрации',
    questions: [
      {
        id: 'v1',
        type: 'number',
        prompt: 'Плохой js url',
        answer: 1,
        visual: { kind: 'image', url: 'javascript:alert(1)', alt: 'bad' },
      },
      {
        id: 'v2',
        type: 'number',
        prompt: 'Плохой http url',
        answer: 2,
        visual: { kind: 'image', url: 'http://insecure.example/a.png', alt: 'http' },
      },
      {
        id: 'v3',
        type: 'number',
        prompt: 'Плохой protocol-relative url',
        answer: 3,
        visual: { kind: 'image', url: '//evil.example/a.png' },
      },
      {
        id: 'v4',
        type: 'number',
        prompt: 'Безопасный https url',
        answer: 4,
        visual: { kind: 'image', url: 'https://cdn.example.com/fig.png', alt: 'fig' },
      },
      {
        id: 'v5',
        type: 'number',
        prompt: 'Безопасный относительный url',
        answer: 5,
        visual: { kind: 'image', url: '/media/fig.png' },
      },
      {
        id: 'v6',
        type: 'number',
        prompt: 'Диаграмма с подмешанным плохим url',
        answer: 6,
        visual: { kind: 'plot', spec: 'y = x', url: 'javascript:alert(2)' },
      },
    ],
  };
  const sanVisual = sanitizeHomework(visualHw);
  assert.equal((sanVisual.questions[0] as any).visual, undefined);
  assert.equal((sanVisual.questions[1] as any).visual, undefined);
  assert.equal((sanVisual.questions[2] as any).visual, undefined);
  assert.deepEqual((sanVisual.questions[3] as any).visual, {
    kind: 'image',
    url: 'https://cdn.example.com/fig.png',
    alt: 'fig',
  });
  assert.deepEqual((sanVisual.questions[4] as any).visual, {
    kind: 'image',
    url: '/media/fig.png',
  });
  assert.deepEqual((sanVisual.questions[5] as any).visual, {
    kind: 'plot',
    spec: 'y = x',
  });
});

test('OCR: recoverStaleLocks fails stuck processing runs, enqueueSubmissionOcr serializes concurrent reruns, and teacher OCR status computes stats in SQL', async () => {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-audit-ocr-'));
  try {
    const app = createApp({
      sql,
      adminSecret: ADMIN_SECRET,
      tutorSecret: TUTOR_SECRET,
      ocrWorkerSecret: OCR_SECRET,
      uploadDir,
      isDev: false,
    });
    const jobs = createJobQueue({ sql });

    const teacherId = randomUUID();
    const studentId = randomUUID();
    const hwId = 'hw-audit-ocr';
    const subId = randomUUID();
    const attId = randomUUID();

    await sql`
      INSERT INTO users (id, email, password_hash, full_name, role, active)
      VALUES
        (${teacherId}, 'teacher@ocr.audit', 'hash', 'Учитель', 'teacher', true),
        (${studentId}, 'student@ocr.audit', 'hash', 'Ученик', 'student', true)
    `;
    await sql`INSERT INTO teacher_students (teacher_id, student_id) VALUES (${teacherId}, ${studentId})`;
    await sql`
      INSERT INTO homework (id, title, data)
      VALUES (${hwId}, 'OCR работа', ${JSON.stringify({
        title: 'OCR работа',
        questions: [{ id: 'q1', type: 'number', prompt: '2+2', answer: 4 }],
      })}::jsonb)
    `;
    await sql`
      INSERT INTO submissions (id, homework_id, student_id, answers, results, status)
      VALUES (${subId}, ${hwId}, ${studentId}, '{}'::jsonb, '{}'::jsonb, 'submitted')
    `;
    await sql`
      INSERT INTO submission_attachments (id, submission_id, homework_id, uploader_id, storage_key, original_name, mime_type, size_bytes)
      VALUES (${attId}, ${subId}, ${hwId}, ${studentId}, 'ocr/test.png', 'test.png', 'image/png', 1234)
    `;

    // 1. Concurrent force reruns must leave strictly 1 active OCR run
    const [r1, r2, r3] = await Promise.all([
      enqueueSubmissionOcr({ sql, jobs, submissionId: subId, force: true }),
      enqueueSubmissionOcr({ sql, jobs, submissionId: subId, force: true }),
      enqueueSubmissionOcr({ sql, jobs, submissionId: subId, force: true }),
    ]);
    assert.ok(r1 && r2 && r3);

    const activeAfterForce = await sql<{ id: string; status: string }>`
      SELECT id, status FROM submission_ocr_runs
      WHERE submission_id = ${subId} AND status IN ('queued', 'processing')
    `;
    assert.equal(activeAfterForce.length, 1, 'Exactly one active OCR run must exist after concurrent reruns');

    // Concurrent non-force calls reuse the single active run
    const [n1, n2] = await Promise.all([
      enqueueSubmissionOcr({ sql, jobs, submissionId: subId, force: false }),
      enqueueSubmissionOcr({ sql, jobs, submissionId: subId, force: false }),
    ]);
    assert.equal(n1?.id, activeAfterForce[0].id);
    assert.equal(n2?.id, activeAfterForce[0].id);

    // 2. Stale-lock recovery for exhausted ocr_homework job marks stuck processing run as failed
    const activeRunId = activeAfterForce[0].id;
    const runRows = await sql<{ job_id: string }>`
      SELECT job_id FROM submission_ocr_runs WHERE id = ${activeRunId}
    `;
    const jobId = runRows[0].job_id;
    await sql`
      UPDATE jobs
      SET status = 'running',
          attempts = max_attempts,
          locked_at = now() - interval '10 minutes',
          claim_token = 'stale-claim'
      WHERE id = ${jobId}
    `;
    await sql`
      UPDATE submission_ocr_runs
      SET status = 'processing',
          claim_token = 'stale-claim',
          started_at = now() - interval '10 minutes'
      WHERE id = ${activeRunId}
    `;

    // Trigger recoverStaleLocks via claimNextJob
    const claimed = await jobs.claimNextJob(OCR_QUEUE);
    assert.equal(claimed, null);

    const failedJob = await sql<{ status: string }>`SELECT status FROM jobs WHERE id = ${jobId}`;
    assert.equal(failedJob[0].status, 'failed');

    const failedRun = await sql<{ status: string; claim_token: string | null; error: string | null; completed_at: string | null }>`
      SELECT status, claim_token, error, completed_at FROM submission_ocr_runs WHERE id = ${activeRunId}
    `;
    assert.equal(failedRun[0].status, 'failed');
    assert.equal(failedRun[0].claim_token, null);
    assert.ok(failedRun[0].error && failedRun[0].error.length > 0, 'Failed OCR run must have clear error');
    assert.ok(failedRun[0].completed_at, 'Failed OCR run must record completed_at');

    // 3. GET /api/teacher/ocr/status computes counts & avgPageMs via SQL projection
    const doneRunId = randomUUID();
    await sql`
      INSERT INTO submission_ocr_runs (id, submission_id, status, worker_id, model, duration_ms, raw_pages, matches, completed_at)
      VALUES (
        ${doneRunId},
        ${subId},
        'done',
        'worker-sql-proj',
        'qwen-vl',
        8500,
        ${JSON.stringify([
          { attachmentId: attId, pageIndex: 0, text: 'Page 1 very long OCR text', durationMs: 3000 },
          { attachmentId: attId, pageIndex: 1, text: 'Page 2 very long OCR text', durationMs: 5000 },
        ])}::jsonb,
        ${JSON.stringify([
          { questionId: 'q1', writtenLabel: '1', solutionMd: '2+2=4', extractedAnswer: '4', confidence: 'high', autoCheck: true, issues: '', regions: [] },
        ])}::jsonb,
        now()
      )
    `;

    const statusRes = await app.fetch(
      new Request('http://local/api/teacher/ocr/status', {
        headers: { Authorization: `Bearer ${ADMIN_SECRET}` },
      }),
    );
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as any;
    assert.equal(statusJson.summary.doneRuns, 1);
    assert.equal(statusJson.summary.failedRuns, 3); // 2 superseded by concurrent force reruns + 1 stale-lock failed
    assert.equal(statusJson.summary.totalPages, 2);
    assert.equal(statusJson.summary.totalMatches, 1);
    assert.equal(statusJson.summary.avgDurationMs, 8500);
    assert.equal(statusJson.summary.avgPageMs, 4000);
    const doneRecent = statusJson.recentRuns.find((r: any) => r.id === doneRunId);
    assert.ok(doneRecent);
    assert.equal(doneRecent.pagesCount, 2);
    assert.equal(doneRecent.matchesCount, 1);
  } finally {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
}, 30_000);

test('Auth, notifications, submissions & MCP: hasUsers, token/push revocation on password change/reset, telegram skip, and MCP last_used_at throttling', async () => {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-audit-auth-'));
  const sentEmails: SendRawEmailPayload[] = [];
  const mailer = createMailer({
    user: 'bot@test.local',
    from: 'AnyMath <bot@test.local>',
    sendRaw: async (payload) => {
      sentEmails.push(payload);
    },
  });
  try {
    const app = createApp({
      sql,
      adminSecret: ADMIN_SECRET,
      tutorSecret: TUTOR_SECRET,
      uploadDir,
      isDev: false,
      appUrl: 'https://app.example.com',
      mailer,
    });

    async function req(
      method: string,
      urlPath: string,
      opts: { body?: unknown; cookie?: string; bearer?: string; accept?: string } = {},
    ) {
      const headers: Record<string, string> = {};
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.cookie) headers.Cookie = opts.cookie;
      if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
      if (opts.accept) headers.Accept = opts.accept;
      const res = await app.fetch(
        new Request(`http://local${urlPath}`, {
          method,
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        }),
      );
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // non-JSON
      }
      return { status: res.status, headers: res.headers, json, cookie: extractCookie(res.headers, 'math_session') };
    }

    // 1. GET /api/auth/me on empty DB returns hasUsers: false
    const emptyMe = await req('GET', '/api/auth/me');
    assert.equal(emptyMe.status, 200);
    assert.equal(emptyMe.json.hasUsers, false);

    // Register student
    const reg = await req('POST', '/api/auth/register', {
      body: { email: 'student@audit.test', password: 'password123', fullName: 'Иван Петров' },
    });
    assert.equal(reg.status, 201);
    const userId = String(reg.json.user.id);
    const cookie = reg.cookie;

    const nonEmptyMe = await req('GET', '/api/auth/me', { cookie });
    assert.equal(nonEmptyMe.status, 200);
    assert.equal(nonEmptyMe.json.hasUsers, true);

    // 2. Notification skips telegram_notify when telegram_id is null/empty
    await createNotification({
      sql,
      jobs: app.deps.jobs,
      userId,
      kind: 'assignment_assigned',
      title: 'Новое задание',
      body: 'Тест',
      enqueueTelegram: true,
    });
    const tgJobsWhenEmpty = await sql`SELECT id FROM jobs WHERE queue = 'telegram_notify'`;
    assert.equal(tgJobsWhenEmpty.length, 0, 'Must not enqueue telegram_notify when user has no telegram_id');

    await sql`UPDATE users SET telegram_id = '123456789' WHERE id = ${userId}`;
    await createNotification({
      sql,
      jobs: app.deps.jobs,
      userId,
      kind: 'assignment_assigned',
      title: 'Новое задание 2',
      body: 'Тест 2',
      enqueueTelegram: true,
    });
    const tgJobsWhenLinked = await sql`SELECT id FROM jobs WHERE queue = 'telegram_notify'`;
    assert.equal(tgJobsWhenLinked.length, 1, 'Must enqueue telegram_notify when telegram_id is set');

    // 3. GET /api/me/submissions uses homework_snapshot->>'title' without leaking snapshot blob
    const hwId = 'hw-audit-sub';
    await sql`
      INSERT INTO homework (id, title, data)
      VALUES (${hwId}, 'Оригинал', ${JSON.stringify({
        title: 'Оригинал',
        questions: [{ id: 'q1', type: 'number', prompt: '1+1', answer: 2 }],
      })}::jsonb)
    `;
    await sql`
      INSERT INTO submissions (id, homework_id, student_id, answers, results, status, homework_snapshot)
      VALUES (
        ${randomUUID()},
        ${hwId},
        ${userId},
        '{"q1":2}'::jsonb,
        '{"q1":true}'::jsonb,
        'reviewed',
        ${JSON.stringify({ title: 'Снимок работы', questions: [] })}::jsonb
      )
    `;
    const mySubs = await req('GET', '/api/me/submissions', { cookie });
    assert.equal(mySubs.status, 200);
    assert.equal(mySubs.json.submissions.length, 1);
    assert.equal(mySubs.json.submissions[0].title, 'Снимок работы');
    assert.equal(mySubs.json.submissions[0].homework_snapshot, undefined);

    // 4. MCP last_used_at throttling (both mcp_tokens and oauth_tokens)
    const rawMcpToken = 'anymath_mcp_token_0123456789abcdef0123456789';
    const mcpTokenId = randomUUID();
    await sql`
      INSERT INTO mcp_tokens (id, user_id, label, token_hash)
      VALUES (${mcpTokenId}, ${userId}, 'CLI', ${sha256Hex(rawMcpToken)})
    `;

    const mcpInitBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'audit-test', version: '1.0' },
      },
    };
    const mcp1 = await req('POST', '/api/mcp', {
      bearer: rawMcpToken,
      body: mcpInitBody,
      accept: 'application/json, text/event-stream',
    });
    assert.equal(mcp1.status, 200);
    const ts1Row = await sql<{ last_used_at: Date | string | null }>`
      SELECT last_used_at FROM mcp_tokens WHERE id = ${mcpTokenId}
    `;
    assert.ok(ts1Row[0].last_used_at, 'First MCP request must set last_used_at');
    const ts1Iso = new Date(ts1Row[0].last_used_at!).toISOString();

    await new Promise((r) => setTimeout(r, 25));
    const mcp2 = await req('POST', '/api/mcp', {
      bearer: rawMcpToken,
      body: mcpInitBody,
      accept: 'application/json, text/event-stream',
    });
    assert.equal(mcp2.status, 200, 'Second MCP request within 5m must still authenticate');
    const ts2Row = await sql<{ last_used_at: Date | string | null }>`
      SELECT last_used_at FROM mcp_tokens WHERE id = ${mcpTokenId}
    `;
    assert.equal(
      new Date(ts2Row[0].last_used_at!).toISOString(),
      ts1Iso,
      'last_used_at must not be updated within 5 minutes',
    );

    // Backdate > 5 minutes -> next request updates last_used_at
    await sql`
      UPDATE mcp_tokens SET last_used_at = now() - interval '6 minutes' WHERE id = ${mcpTokenId}
    `;
    const staleRow = await sql<{ last_used_at: Date | string }>`
      SELECT last_used_at FROM mcp_tokens WHERE id = ${mcpTokenId}
    `;
    const mcp3 = await req('POST', '/api/mcp', {
      bearer: rawMcpToken,
      body: mcpInitBody,
      accept: 'application/json, text/event-stream',
    });
    assert.equal(mcp3.status, 200);
    const refreshedRow = await sql<{ last_used_at: Date | string }>`
      SELECT last_used_at FROM mcp_tokens WHERE id = ${mcpTokenId}
    `;
    assert.ok(
      new Date(refreshedRow[0].last_used_at).getTime() > new Date(staleRow[0].last_used_at).getTime(),
      'last_used_at must refresh after 5 minutes',
    );

    // Same throttling check for oauth_tokens
    const clientId = randomUUID();
    await sql`
      INSERT INTO oauth_clients (client_id, client_name)
      VALUES (${clientId}, 'Audit OAuth Client')
    `;
    const rawOauthToken = 'anymath_oauth_token_0123456789abcdef01234567';
    const oauthTokenId = randomUUID();
    await sql`
      INSERT INTO oauth_tokens (id, access_token_hash, client_id, user_id, expires_at)
      VALUES (${oauthTokenId}, ${sha256Hex(rawOauthToken)}, ${clientId}, ${userId}, now() + interval '1 hour')
    `;
    const oauthMcp1 = await req('POST', '/api/mcp', {
      bearer: rawOauthToken,
      body: mcpInitBody,
      accept: 'application/json, text/event-stream',
    });
    assert.equal(oauthMcp1.status, 200);
    const oTs1 = (await sql<{ last_used_at: Date | string }>`SELECT last_used_at FROM oauth_tokens WHERE id = ${oauthTokenId}`)[0]
      .last_used_at;
    await new Promise((r) => setTimeout(r, 25));
    const oauthMcp2 = await req('POST', '/api/mcp', {
      bearer: rawOauthToken,
      body: mcpInitBody,
      accept: 'application/json, text/event-stream',
    });
    assert.equal(oauthMcp2.status, 200);
    const oTs2 = (await sql<{ last_used_at: Date | string }>`SELECT last_used_at FROM oauth_tokens WHERE id = ${oauthTokenId}`)[0]
      .last_used_at;
    assert.equal(new Date(oTs2).toISOString(), new Date(oTs1).toISOString());

    // 5. change-password revokes oauth_tokens, deletes mcp_tokens & push_subscriptions
    await sql`
      INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth)
      VALUES (${randomUUID()}, ${userId}, 'https://push.example/device-change-pw', 'key', 'auth')
    `;
    const changePw = await req('POST', '/api/auth/change-password', {
      cookie,
      body: { currentPassword: 'password123', newPassword: 'newPassword456' },
    });
    assert.equal(changePw.status, 200);

    assert.equal((await sql`SELECT id FROM mcp_tokens WHERE user_id = ${userId}`).length, 0);
    assert.equal(
      (await sql`SELECT id FROM oauth_tokens WHERE user_id = ${userId} AND revoked_at IS NULL`).length,
      0,
    );
    assert.equal((await sql`SELECT id FROM push_subscriptions WHERE user_id = ${userId}`).length, 0);

    // Old tokens are now rejected by MCP
    assert.equal(
      (await req('POST', '/api/mcp', { bearer: rawMcpToken, body: mcpInitBody })).status,
      401,
    );
    assert.equal(
      (await req('POST', '/api/mcp', { bearer: rawOauthToken, body: mcpInitBody })).status,
      401,
    );

    // 6. reset-password also revokes oauth_tokens, deletes mcp_tokens & push_subscriptions
    const rawMcpToken2 = 'anymath_mcp_token_2_0123456789abcdef01234567';
    const rawOauthToken2 = 'anymath_oauth_token_2_0123456789abcdef012345';
    await sql`
      INSERT INTO mcp_tokens (id, user_id, label, token_hash)
      VALUES (${randomUUID()}, ${userId}, 'CLI 2', ${sha256Hex(rawMcpToken2)})
    `;
    await sql`
      INSERT INTO oauth_tokens (id, access_token_hash, client_id, user_id, expires_at)
      VALUES (${randomUUID()}, ${sha256Hex(rawOauthToken2)}, ${clientId}, ${userId}, now() + interval '1 hour')
    `;
    await sql`
      INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth)
      VALUES (${randomUUID()}, ${userId}, 'https://push.example/device-reset-pw', 'key', 'auth')
    `;

    sentEmails.length = 0;
    const forgot = await req('POST', '/api/auth/forgot-password', {
      body: { email: 'student@audit.test' },
    });
    assert.equal(forgot.status, 200);
    while (await app.deps.jobs.processNext()) {}
    const resetEmail = sentEmails.find((m) => m.text.includes('reset-password?token='));
    assert.ok(resetEmail, 'Reset email must be sent');
    const resetToken = /reset-password\?token=([A-Za-z0-9_-]+)/.exec(resetEmail.text)?.[1];
    assert.ok(resetToken);

    const resetRes = await req('POST', '/api/auth/reset-password', {
      body: { token: resetToken, password: 'resetPassword789' },
    });
    assert.equal(resetRes.status, 200);

    assert.equal((await sql`SELECT id FROM mcp_tokens WHERE user_id = ${userId}`).length, 0);
    assert.equal(
      (await sql`SELECT id FROM oauth_tokens WHERE user_id = ${userId} AND revoked_at IS NULL`).length,
      0,
    );
    assert.equal((await sql`SELECT id FROM push_subscriptions WHERE user_id = ${userId}`).length, 0);
    assert.equal(
      (await req('POST', '/api/mcp', { bearer: rawMcpToken2, body: mcpInitBody })).status,
      401,
    );
    assert.equal(
      (await req('POST', '/api/mcp', { bearer: rawOauthToken2, body: mcpInitBody })).status,
      401,
    );
  } finally {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }
}, 30_000);
