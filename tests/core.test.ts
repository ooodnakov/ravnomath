import { test } from 'bun:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { PGlite } from '@electric-sql/pglite';

import {
  validateHomework,
  sanitizeHomework,
  grade,
  isQuestionGroup,
  type HomeworkData,
} from '../lib.ts';
import { createPgliteSql } from '../server/db.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures, SYNTHETIC_NOTES } from './helpers/fixtures.ts';
import { runMigrations, getAppliedMigrations, splitSqlStatements } from '../server/migrate.ts';
import { hashPassword, hashPasswordScrypt, verifyPassword } from '../server/shared/password.ts';
import { createStorage, normalizeStorageKey } from '../server/shared/storage.ts';
import {
  createHostRoutingMiddleware,
  renderHtmlForMode,
  resolveHostAction,
} from '../server/shared/host-routing.ts';
import { resolveRedirectUri } from '../server/modules/telegram-auth.ts';
import { createJobQueue } from '../server/shared/jobs.ts';
import { checkAccess } from '../server/shared/entitlements.ts';
import { extractClientIp, rateLimit } from '../server/shared/rate-limit.ts';
import { createApp } from '../server/app-hono.ts';
import type { AppContext, AppDeps, AppEnv } from '../server/types.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface ReqOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
}

interface ReqResult {
  status: number;
  headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
  setCookieHeader: string;
}

async function makeTestEnv({ isDev = false }: { isDev?: boolean } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-test-uploads-'));
  const fixtures = createTestContentFixtures('anymath-core-fixtures-');
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    notesDir: fixtures.notesDir,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    starterBankPath: fixtures.starterBankPath,
    textbooksPath: fixtures.textbooksPath,
    isDev,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, cookie = '', bearer = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { status: response.status, headers: response.headers, json, cookie: nextCookie, setCookieHeader };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { db, sql, app, uploadDir, req, cleanup };
}

test('lib.ts supports open question type while preserving sanitization and grading', () => {
  const openHw: HomeworkData = {
    title: 'Смешанная работа',
    questions: [
      { id: 'q1', type: 'number', prompt: '2+2', answer: 4, maxPoints: 1 },
      {
        id: 'q2',
        type: 'open',
        topic: 'Уравнения',
        prompt: 'Решите подробно $2x + 1 = 9$',
        answer: '$2x = 8 \\Rightarrow x = 4$',
        rubric: '1 балл за шаг, 1 балл за ответ',
        maxPoints: 2,
      },
    ],
  };

  assert.equal(validateHomework(openHw), null);
  assert.ok(validateHomework({ ...openHw, questions: [{ ...openHw.questions[1], maxPoints: 0 }] }));
  assert.ok(validateHomework({ ...openHw, questions: [{ ...openHw.questions[1], maxPoints: 101 }] }));
  assert.ok(validateHomework({ ...openHw, questions: [{ ...openHw.questions[1], rubric: 'a'.repeat(2001) }] }));
  assert.ok(validateHomework({ ...openHw, questions: [{ ...openHw.questions[1], answer: 'a'.repeat(4001) }] }));

  const clean = sanitizeHomework(openHw);
  const cleanQ2 = clean.questions[1];
  assert.ok(!isQuestionGroup(cleanQ2));
  assert.equal(cleanQ2.maxPoints, 2);
  assert.equal('answer' in cleanQ2, false);
  assert.equal('rubric' in cleanQ2, false);

  const gradedText = grade(openHw, { q1: 4, q2: '  2x = 8, x = 4  ' });
  assert.equal(gradedText.error, undefined);
  assert.deepEqual(gradedText.answers, { q1: 4, q2: '2x = 8, x = 4' });
  assert.deepEqual(gradedText.results, { q1: true, q2: null });

  // Empty string is allowed for photo-only open submissions
  const gradedEmpty = grade(openHw, { q1: 4, q2: '' });
  assert.equal(gradedEmpty.error, undefined);
  assert.deepEqual(gradedEmpty.answers, { q1: 4, q2: '' });
  assert.deepEqual(gradedEmpty.results, { q1: true, q2: null });

  assert.ok(grade(openHw, { q1: 4, q2: 'x'.repeat(10001) }).error);
  assert.ok(grade(openHw, { q1: 4, q2: 123 }).error);
});

test('all SQL migrations run idempotently twice on PGlite', async () => {
  const migrationsDirUrl = new URL('../server/migrations/', import.meta.url);
  const migrationFiles = readdirSync(migrationsDirUrl)
    .filter((file) => /^\d+_.*\.sql$/i.test(file))
    .sort((a, b) => a.localeCompare(b, 'en'));
  const expectedVersions = migrationFiles.map((file) => file.replace(/\.sql$/i, ''));
  assert.ok(migrationFiles.length >= 9, 'expected at least 9 SQL migrations');

  const db = new PGlite();
  await db.waitReady;
  try {
    const sql = createPgliteSql(db);
    const first = await runMigrations(sql);
    assert.equal(first.total, migrationFiles.length);
    assert.equal(first.applied.length, migrationFiles.length);

    const second = await runMigrations(sql);
    assert.equal(second.total, migrationFiles.length);
    assert.equal(second.applied.length, 0);

    // Re-running raw DDL statements directly across all migrations must remain idempotent
    for (const file of migrationFiles) {
      const ddl = readFileSync(new URL(file, migrationsDirUrl), 'utf8');
      for (const stmt of splitSqlStatements(ddl)) {
        await sql.query(stmt, []);
      }
    }

    // Verify grammatical_gender check constraint rejects invalid values
    await assert.rejects(
      () => sql`
        INSERT INTO users (id, email, password_hash, full_name, role, grammatical_gender)
        VALUES ('bad-gender', 'bad@example.com', 'hash', 'Test', 'student', 'other')
      `,
    );

    const applied = await getAppliedMigrations(sql);
    assert.deepEqual(
      applied.map((r) => r.version),
      expectedVersions,
    );
  } finally {
    await db.close();
  }
}, 30_000);

test('password hashing and verification (scrypt + constant time)', async () => {
  const scryptHash = await hashPasswordScrypt('S3cretPass!');
  assert.ok(scryptHash.startsWith('scrypt$32768$8$1$'));
  assert.equal(await verifyPassword('S3cretPass!', scryptHash), true);
  assert.equal(await verifyPassword('WrongPass!', scryptHash), false);
  assert.equal(await verifyPassword('', scryptHash), false);
  assert.equal(await verifyPassword('S3cretPass!', 'scrypt$bad$hash'), false);

  const defaultHash = await hashPassword('AnotherPass99');
  assert.equal(await verifyPassword('AnotherPass99', defaultHash), true);
  assert.equal(await verifyPassword('wrong', defaultHash), false);
});

test('local storage provider writes, reads, deletes, signs URLs, and blocks traversal', async () => {
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-storage-test-'));
  try {
    const storage = createStorage({ uploadDir, signingSecret: ADMIN_SECRET });
    const health = await storage.checkHealth();
    assert.equal(health.ok, true);
    assert.equal(health.driver, 'local');

    assert.throws(() => normalizeStorageKey('../etc/passwd'));
    assert.throws(() => normalizeStorageKey('a/../../b'));

    const putRes = await storage.put('submissions/att-1.txt', Buffer.from('hello math'));
    assert.equal(putRes.size, 10);
    assert.equal(await storage.exists('submissions/att-1.txt'), true);

    const got = await storage.get('submissions/att-1.txt');
    assert.ok(got);
    assert.equal(got.buffer.toString('utf8'), 'hello math');

    const signed = storage.signDownloadUrl('att-1', { expiresInSec: 300 });
    const parsed = new URL(signed, 'http://localhost');
    const exp = parsed.searchParams.get('exp');
    const sig = parsed.searchParams.get('sig');
    assert.equal(storage.verifyDownloadSignature('att-1', exp, sig), true);
    assert.equal(storage.verifyDownloadSignature('att-2', exp, sig), false);
    assert.equal(storage.verifyDownloadSignature('att-1', String(Math.floor(Date.now() / 1000) - 10), sig), false);

    assert.equal(await storage.delete('submissions/att-1.txt'), true);
    assert.equal(await storage.exists('submissions/att-1.txt'), false);
  } finally {
    rmSync(uploadDir, { recursive: true, force: true });
  }
});

test('S3 storage adapter (RustFS path-style + AWS SigV4) handles health, put, exists, get, delete', async () => {
  const objects = new Map<string, { body: Buffer; type: string }>();
  const seenAuth: Array<{ method?: string; url?: string; auth: string; sha: string }> = [];
  let failList = false;

  const server = http.createServer(async (req, res) => {
    const shaHeader = req.headers['x-amz-content-sha256'];
    seenAuth.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization || '',
      sha: typeof shaHeader === 'string' ? shaHeader : '',
    });
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && parsed.searchParams.get('list-type') === '2') {
      if (failList) {
        res.writeHead(403).end('AccessDenied');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/xml' }).end('<ListBucketResult></ListBucketResult>');
      return;
    }

    const key = parsed.pathname;
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      objects.set(key, {
        body: Buffer.concat(chunks),
        type: req.headers['content-type'] || 'application/octet-stream',
      });
      res.writeHead(200).end();
      return;
    }
    if (req.method === 'HEAD') {
      const found = objects.get(key);
      res.writeHead(found ? 200 : 404).end();
      return;
    }
    if (req.method === 'GET') {
      const found = objects.get(key);
      if (!found) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': found.type }).end(found.body);
      return;
    }
    if (req.method === 'DELETE') {
      const existed = objects.delete(key);
      res.writeHead(existed ? 204 : 404).end();
      return;
    }
    res.writeHead(405).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const { port } = addr;
  try {
    const storage = createStorage({
      s3Endpoint: `http://127.0.0.1:${port}`,
      s3Bucket: 'anymath',
      s3AccessKeyId: 'rustfs-key',
      s3SecretAccessKey: 'rustfs-secret',
      s3Region: 'us-east-1',
      s3Prefix: 'uploads',
      signingSecret: ADMIN_SECRET,
      forceFetchClient: true,
    });

    assert.equal(storage.driver, 's3');
    assert.equal(storage.engine, 'sigv4-fetch');

    const healthOk = await storage.checkHealth();
    assert.equal(healthOk.ok, true);
    assert.equal(healthOk.bucket, 'anymath');

    const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    await storage.put('assignments/a1/photo.png', payload, 'image/png');
    assert.equal(objects.has('/anymath/uploads/assignments/a1/photo.png'), true);
    assert.equal(await storage.exists('assignments/a1/photo.png'), true);

    const fetched = await storage.get('assignments/a1/photo.png');
    assert.ok(fetched);
    assert.equal(fetched.buffer.equals(payload), true);

    assert.equal(await storage.delete('assignments/a1/photo.png'), true);
    assert.equal(await storage.exists('assignments/a1/photo.png'), false);
    assert.equal(await storage.get('assignments/a1/photo.png'), null);

    // Verify SigV4 authorization headers were attached on every request
    assert.ok(seenAuth.length >= 5);
    for (const entry of seenAuth) {
      assert.ok(entry.auth.startsWith('AWS4-HMAC-SHA256 Credential=rustfs-key/'));
      assert.match(entry.sha, /^[0-9a-f]{64}$/);
    }

    failList = true;
    const healthFail = await storage.checkHealth();
    assert.equal(healthFail.ok, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30_000);

test('Postgres jobs queue enqueues, claims with SKIP LOCKED, completes, and retries failures', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    await runMigrations(sql);
    const jobs = createJobQueue({ sql });

    const job = await jobs.enqueueJob({ queue: 'demo', payload: { x: 42 }, maxAttempts: 2 });
    assert.equal(job.status, 'pending');

    const claimed = await jobs.claimNextJob('demo');
    assert.ok(claimed);
    assert.equal(claimed.id, job.id);
    assert.equal(claimed.status, 'running');
    assert.equal(claimed.attempts, 1);

    // No second job available
    assert.equal(await jobs.claimNextJob('demo'), null);

    // Fail once -> returns to pending for retry
    const retried = await jobs.failJob(job.id, 'temporary glitch', { retryDelaySec: 0 });
    assert.ok(retried);
    assert.equal(retried.status, 'pending');
    assert.equal(retried.last_error, 'temporary glitch');

    // Claim again and complete
    const claimed2 = await jobs.claimNextJob('demo');
    assert.ok(claimed2);
    assert.equal(claimed2.attempts, 2);
    const done = await jobs.completeJob(job.id);
    assert.ok(done);
    assert.equal(done.status, 'done');
  } finally {
    await db.close();
  }
}, 30_000);

test('auth lifecycle, invites, strict RBAC isolation, curriculum, drafts, open submit, and lesson progress', async () => {
  const env = await makeTestEnv({ isDev: false });
  const { req, sql } = env;

  try {
    // 1. Health check (503 before init, 200 once migrations/seeds complete)
    const healthBefore = await req('GET', '/api/health');
    assert.equal(healthBefore.status, 503);
    assert.equal(healthBefore.json.ok, false);
    assert.equal(healthBefore.json.migrations.ready, false);

    await env.app.ensureInitialized();
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.db, 'ok');
    assert.equal(health.json.migrations.ready, true);
    assert.equal(health.json.migrations.status, 'ready');
    assert.equal(health.json.storage.ok, true);

    // 2. Unauthenticated checks
    const meBefore = await req('GET', '/api/auth/me');
    assert.equal(meBefore.status, 200);
    assert.equal(meBefore.json.user, null);
    assert.equal(meBefore.json.hasUsers, false);

    assert.equal((await req('GET', '/api/me/assignments')).status, 401);
    assert.equal((await req('GET', '/api/me/plan')).status, 401);
    assert.equal((await req('GET', '/api/teacher/students')).status, 401);
    assert.equal((await req('GET', '/api/admin/users')).status, 401);

    // 3. First user registers without invite -> becomes admin
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@example.com', password: 'password123', fullName: 'Главный Админ' },
    });
    assert.equal(adminReg.status, 201);
    assert.equal(adminReg.json.user.role, 'admin');
    assert.ok(adminReg.cookie.startsWith('math_session='));
    const adminCookie = adminReg.cookie;

    // Subsequent registration without invite succeeds as student by default (open signup) and ignores spoofed role
    const noInvite = await req('POST', '/api/auth/register', {
      body: { email: 'stranger@example.com', password: 'password123', fullName: 'Чужой', role: 'admin' },
    });
    assert.equal(noInvite.status, 201);
    assert.equal(noInvite.json.user.role, 'student');

    // 4. Admin creates course + module + teacher invite
    const courseRes = await req('POST', '/api/courses', {
      cookie: adminCookie,
      body: { title: 'Алгебра 7 класс', slug: 'algebra-7', gradeRange: '7' },
    });
    assert.equal(courseRes.status, 201);
    const courseId = courseRes.json.course.id;

    const modRes = await req('POST', `/api/courses/${courseId}/modules`, {
      cookie: adminCookie,
      body: { title: 'Уравнения', topic: 'Уравнения', sortOrder: 10 },
    });
    assert.equal(modRes.status, 201);
    const moduleId = modRes.json.module.id;

    const teacherInvRes = await req('POST', '/api/teacher/invites', {
      cookie: adminCookie,
      body: { role: 'teacher', maxUses: 1, expiresInDays: null },
    });
    assert.equal(teacherInvRes.status, 201);
    assert.ok(teacherInvRes.json.code.length >= 8);

    // Register Teacher 1 via invite
    const t1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@example.com',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: teacherInvRes.json.code,
      },
    });
    assert.equal(t1Reg.status, 201);
    assert.equal(t1Reg.json.user.role, 'teacher');
    const teacher1Cookie = t1Reg.cookie;
    const teacher1Id = t1Reg.json.user.id;

    // Teacher cannot create teacher invite
    const forbiddenTeacherInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher1Cookie,
      body: { role: 'teacher' },
    });
    assert.equal(forbiddenTeacherInv.status, 403);

    // Teacher 1 creates student invite tied to courseId (2 uses)
    const studentInvRes = await req('POST', '/api/teacher/invites', {
      cookie: teacher1Cookie,
      body: { role: 'student', courseId, maxUses: 2 },
    });
    assert.equal(studentInvRes.status, 201);

    // Register Student A and Student B using Teacher 1's invite
    const stAReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentA@example.com',
        password: 'password123',
        fullName: 'Ученик А',
        inviteCode: studentInvRes.json.code,
      },
    });
    assert.equal(stAReg.status, 201);
    assert.equal(stAReg.json.user.role, 'student');
    const studentACookie = stAReg.cookie;
    const studentAId = stAReg.json.user.id;

    const stBReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentB@example.com',
        password: 'password123',
        fullName: 'Ученик Б',
        inviteCode: studentInvRes.json.code,
      },
    });
    assert.equal(stBReg.status, 201);
    const studentBCookie = stBReg.cookie;
    const studentBId = stBReg.json.user.id;

    // Invite exhausted on 3rd use
    const stCReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentC@example.com',
        password: 'password123',
        fullName: 'Ученик В',
        inviteCode: studentInvRes.json.code,
      },
    });
    assert.equal(stCReg.status, 400);

    // Logout & Login lifecycle for Student A
    const logoutRes = await req('POST', '/api/auth/logout', { cookie: studentACookie });
    assert.equal(logoutRes.status, 200);
    assert.equal((await req('GET', '/api/me/assignments', { cookie: studentACookie })).status, 401);

    const loginRes = await req('POST', '/api/auth/login', {
      body: { email: 'studenta@example.com', password: 'password123' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.user.id, studentAId);
    const studentAFreshCookie = loginRes.cookie;

    // Student A sees enrolled course
    const stACourses = await req('GET', '/api/courses', { cookie: studentAFreshCookie });
    assert.equal(stACourses.status, 200);
    assert.equal(stACourses.json.courses.length, 1);
    assert.equal(stACourses.json.courses[0].modules.length, 1);

    // 5. Publish mixed auto+open homework & assign to Student A and Student B
    const hwCreate = await req('POST', '/api/teacher/homework', {
      cookie: teacher1Cookie,
      body: {
        title: 'Проверка с развёрнутым ответом',
        moduleId,
        questions: [
          { id: 'q1', type: 'number', topic: 'Уравнения', prompt: '3x = 12', answer: 4, maxPoints: 1 },
          {
            id: 'q2',
            type: 'open',
            topic: 'Уравнения',
            prompt: 'Распишите решение $2(x+1)=10$',
            answer: '$x = 4$',
            rubric: '1 балл за раскрытие, 1 балл за ответ',
            maxPoints: 2,
          },
        ],
      },
    });
    assert.equal(hwCreate.status, 201);
    const hwId = hwCreate.json.id;

    const asgnARes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1Cookie,
      body: { studentId: studentAId, homeworkId: hwId, maxAttempts: 2 },
    });
    assert.equal(asgnARes.status, 201);
    const asgnAId = asgnARes.json.assignment.id;

    const asgnBRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1Cookie,
      body: { studentId: studentBId, homeworkId: hwId, maxAttempts: 2 },
    });
    assert.equal(asgnBRes.status, 201);
    const asgnBId = asgnBRes.json.assignment.id;

    // 6. Study Plan + Lesson + Plan Items
    const planRes = await req('POST', '/api/teacher/plans', {
      cookie: teacher1Cookie,
      body: {
        studentId: studentAId,
        title: 'План Ученика А',
        items: [
          { kind: 'lesson', lessonId: 'initial-note-01', title: 'Изучить дроби', sortOrder: 10 },
          { kind: 'assignment', assignmentId: asgnAId, title: 'Решить уравнения', sortOrder: 20 },
        ],
      },
    });
    assert.equal(planRes.status, 201);
    const planId = planRes.json.plan.id;

    const addItemRes = await req('POST', `/api/teacher/plans/${planId}/items`, {
      cookie: teacher1Cookie,
      body: { kind: 'milestone', title: 'Контрольная точка', sortOrder: 30 },
    });
    assert.equal(addItemRes.status, 201);

    const mePlan = await req('GET', '/api/me/plan', { cookie: studentAFreshCookie });
    assert.equal(mePlan.status, 200);
    assert.equal(mePlan.json.plan.items.length, 3);

    // 7. STRICT RBAC ISOLATION: Student A vs Student B & staff endpoints
    assert.equal((await req('GET', `/api/assignments/${asgnBId}`, { cookie: studentAFreshCookie })).status, 403);
    assert.equal((await req('GET', `/api/assignments/${asgnBId}/draft`, { cookie: studentAFreshCookie })).status, 403);
    assert.equal(
      (await req('PUT', `/api/assignments/${asgnBId}/draft`, { cookie: studentAFreshCookie, body: { answers: { q1: 4 } } })).status,
      403,
    );
    assert.equal(
      (await req('POST', `/api/assignments/${asgnBId}/submit`, { cookie: studentAFreshCookie, body: { answers: { q1: 4, q2: 'ok' } } })).status,
      403,
    );
    assert.equal((await req('GET', '/api/teacher/students', { cookie: studentAFreshCookie })).status, 403);
    assert.equal((await req('GET', '/api/teacher/invites', { cookie: studentAFreshCookie })).status, 403);
    assert.equal((await req('GET', '/api/teacher/plans', { cookie: studentAFreshCookie })).status, 403);
    assert.equal((await req('GET', '/api/admin/users', { cookie: studentAFreshCookie })).status, 403);

    // 8. Server-side draft + open question submission for Student A
    const putDraft = await req('PUT', `/api/assignments/${asgnAId}/draft`, {
      cookie: studentAFreshCookie,
      body: { answers: { q1: 4, q2: 'черновик' } },
    });
    assert.equal(putDraft.status, 200);
    assert.deepEqual(putDraft.json.draft.payload, { answers: { q1: 4, q2: 'черновик' } });

    const getDraft = await req('GET', `/api/assignments/${asgnAId}/draft`, { cookie: studentAFreshCookie });
    assert.equal(getDraft.status, 200);
    assert.deepEqual(getDraft.json.draft.payload, { answers: { q1: 4, q2: 'черновик' } });

    // Assignment detail hides answers/rubric for student
    const asgnDetail = await req('GET', `/api/assignments/${asgnAId}`, { cookie: studentAFreshCookie });
    assert.equal(asgnDetail.status, 200);
    assert.equal(JSON.stringify(asgnDetail.json.homework).includes('"answer"'), false);
    assert.equal(JSON.stringify(asgnDetail.json.homework).includes('"rubric"'), false);

    // Student A submits assignment A
    const submitA = await req('POST', `/api/assignments/${asgnAId}/submit`, {
      cookie: studentAFreshCookie,
      body: {
        answers: { q1: 4, q2: '2x + 2 = 10, значит x = 4' },
        selfChecks: { q1: 'alone', q2: 'alone' },
      },
    });
    assert.equal(submitA.status, 201);
    assert.equal(submitA.json.ok, true);
    assert.equal(submitA.json.submission.attemptNo, 1);
    const subAId = submitA.json.submission.id;

    // Draft cleared after submit
    const draftAfter = await req('GET', `/api/assignments/${asgnAId}/draft`, { cookie: studentAFreshCookie });
    assert.deepEqual(draftAfter.json.draft.payload, {});

    // Teacher 1 got a notification
    const teacherNotifs = await sql`SELECT * FROM notifications WHERE user_id = ${teacher1Id} AND kind = 'submission_created'`;
    assert.equal(teacherNotifs.length, 1);

    // Student B CANNOT view Student A's submission!
    assert.equal((await req('GET', `/api/submissions/${subAId}`, { cookie: studentBCookie })).status, 403);

    // Student A sees own submission, but answers/results remain hidden until reviewed
    const subAViewBefore = await req('GET', `/api/submissions/${subAId}`, { cookie: studentAFreshCookie });
    assert.equal(subAViewBefore.status, 200);
    assert.equal(subAViewBefore.json.submission.answersVisible, false);
    assert.equal(subAViewBefore.json.submission.results, null);
    assert.equal(JSON.stringify(subAViewBefore.json.homework).includes('"answer"'), false);

    // Once marked reviewed, Student A sees results & answers (since show_answers_after_review = true)
    await sql`UPDATE submissions SET status = 'reviewed', reviewed_at = now() WHERE id = ${subAId}`;
    const subAViewAfter = await req('GET', `/api/submissions/${subAId}`, { cookie: studentAFreshCookie });
    assert.equal(subAViewAfter.status, 200);
    assert.equal(subAViewAfter.json.submission.answersVisible, true);
    assert.deepEqual(subAViewAfter.json.submission.results, { q1: true, q2: null });

    // 9. Lesson progress & bookmark sync + plan item completion
    const progPut = await req('PUT', '/api/lessons/initial-note-01/progress', {
      cookie: studentAFreshCookie,
      body: { scrollPct: 100, status: 'completed', bookmarks: ['sec-1'] },
    });
    assert.equal(progPut.status, 200);
    assert.equal(progPut.json.progress.status, 'completed');
    assert.deepEqual(progPut.json.progress.bookmarks, ['sec-1']);
    assert.ok(progPut.json.progress.completedAt);

    const progGet = await req('GET', '/api/lessons/initial-note-01/progress', { cookie: studentAFreshCookie });
    assert.equal(progGet.status, 200);
    assert.equal(progGet.json.progress.scrollPct, 100);

    // Plan item for initial-note-01 updated to 'done'
    const mePlanAfter = await req('GET', '/api/me/plan', { cookie: studentAFreshCookie });
    const lessonItem = mePlanAfter.json.plan.items.find((i: { lessonId?: string }) => i.lessonId === 'initial-note-01');
    assert.equal(lessonItem.status, 'done');

    // 10. Clean up module & course
    assert.equal((await req('DELETE', `/api/courses/${courseId}/modules/${moduleId}`, { cookie: adminCookie })).status, 200);
    assert.equal((await req('DELETE', `/api/courses/${courseId}`, { cookie: adminCookie })).status, 200);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('legacy /api/homework, /api/notes, /api/admin/notes, /api/submit, /api/tutor/* remain 100% compatible', async () => {
  const env = await makeTestEnv({ isDev: false });
  const { req } = env;

  try {
    // Public /api/homework returns sanitized seed homework
    const hwList = await req('GET', '/api/homework');
    assert.equal(hwList.status, 200);
    assert.ok(hwList.json.homeworks.some((h: { id: string }) => h.id === 'initial-homework-01'));
    assert.equal(JSON.stringify(hwList.json).includes('"answer"'), false);

    // Public /api/notes returns synced markdown notes
    const notesList = await req('GET', '/api/notes');
    assert.equal(notesList.status, 200);
    assert.equal(notesList.json.notes.length, SYNTHETIC_NOTES.length);
    for (const id of ['initial-note-01', 'initial-note-02', 'initial-note-03', 'initial-note-04']) {
      assert.ok(notesList.json.notes.some((n: { id: string }) => n.id === id));
    }

    // Legacy /api/admin/notes requires ADMIN_SECRET (or admin session)
    assert.equal((await req('GET', '/api/admin/notes')).status, 401);

    const createNote = await req('POST', '/api/admin/notes', {
      bearer: ADMIN_SECRET,
      body: { title: 'Тестовый конспект', topic: 'Тест', content: 'Текст с $x+1$', order: 5 },
    });
    assert.equal(createNote.status, 201);
    const noteId = createNote.json.note.id;

    const updateNote = await req('PUT', '/api/admin/notes', {
      bearer: ADMIN_SECRET,
      body: { id: noteId, title: 'Обновлённый конспект', topic: 'Тест', content: 'Новый текст', order: 6 },
    });
    assert.equal(updateNote.status, 200);
    assert.equal(updateNote.json.note.title, 'Обновлённый конспект');

    const deleteNote = await req('DELETE', `/api/admin/notes?id=${encodeURIComponent(noteId)}`, {
      bearer: ADMIN_SECRET,
    });
    assert.equal(deleteNote.status, 200);

    // Legacy /api/tutor/homework requires TUTOR_SECRET
    assert.equal((await req('GET', '/api/tutor/homework')).status, 401);
    const tutorHw = await req('GET', '/api/tutor/homework', { bearer: TUTOR_SECRET });
    assert.equal(tutorHw.status, 200);
    assert.ok(tutorHw.json.homeworks.length >= 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('dev bootstrap seeds demo accounts, course, modules, open homework, plan, and registerModule hook works', async () => {
  const env = await makeTestEnv({ isDev: true });
  const { app, req } = env;

  try {
    // Test registerModule extension point
    app.registerModule((honoApp: Hono<AppEnv>, deps: AppDeps) => {
      honoApp.get('/api/ext/ping', deps.auth.requireUser, (c) => c.json({ pong: c.get('user')?.email }));
    });

    const login = await req('POST', '/api/auth/login', {
      body: { email: 'student@math.local', password: 'demo1234' },
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.role, 'student');
    assert.equal(login.json.user.grammaticalGender, 'female');
    assert.equal(login.json.user.grade, '6 класс');

    const student2Login = await req('POST', '/api/auth/login', {
      body: { email: 'student2@math.local', password: 'demo1234' },
    });
    assert.equal(student2Login.status, 200);
    assert.equal(student2Login.json.user.grammaticalGender, 'male');
    assert.equal(student2Login.json.user.grade, '7 класс');

    const teacherLogin = await req('POST', '/api/auth/login', {
      body: { email: 'teacher@math.local', password: 'demo1234' },
    });
    assert.equal(teacherLogin.status, 200);
    assert.equal(teacherLogin.json.user.grammaticalGender, 'female');

    const adminLogin = await req('POST', '/api/auth/login', {
      body: { email: 'admin@math.local', password: 'demo1234' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.json.user.grammaticalGender, 'neutral');

    const ping = await req('GET', '/api/ext/ping', { cookie: login.cookie });
    assert.equal(ping.status, 200);
    assert.equal(ping.json.pong, 'student@math.local');

    const myAssignments = await req('GET', '/api/me/assignments', { cookie: login.cookie });
    assert.equal(myAssignments.status, 200);
    assert.equal(myAssignments.json.assignments.length, 2);

    const myPlan = await req('GET', '/api/me/plan', { cookie: login.cookie });
    assert.equal(myPlan.status, 200);
    assert.ok(myPlan.json.plan);
    assert.equal(myPlan.json.plan.items.length, 4);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('bootstrap-admin, admin user/teacher-student management, teacher isolation, entitlements, and MCP web endpoint', async () => {
  const env = await makeTestEnv({ isDev: false });
  const { req, sql } = env;

  try {
    // bootstrap-admin requires ADMIN_SECRET
    assert.equal(
      (await req('POST', '/api/auth/bootstrap-admin', { body: { email: 'a@x.ru', password: 'password123' } })).status,
      401,
    );
    const boot = await req('POST', '/api/auth/bootstrap-admin', {
      bearer: ADMIN_SECRET,
      body: { email: 'root@x.ru', password: 'password123', fullName: 'Рут' },
    });
    assert.equal(boot.status, 201);
    assert.equal(boot.json.user.role, 'admin');
    const adminCookie = boot.cookie;

    // Second bootstrap returns 409
    assert.equal(
      (await req('POST', '/api/auth/bootstrap-admin', {
        bearer: ADMIN_SECRET,
        body: { email: 'root2@x.ru', password: 'password123' },
      })).status,
      409,
    );

    // Create two teachers and one student
    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminCookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    const t1 = await req('POST', '/api/auth/register', {
      body: { email: 't1@x.ru', password: 'password123', fullName: 'Учитель 1', inviteCode: tInv.json.code },
    });
    const t2 = await req('POST', '/api/auth/register', {
      body: { email: 't2@x.ru', password: 'password123', fullName: 'Учитель 2', inviteCode: tInv.json.code },
    });
    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: t1.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const st = await req('POST', '/api/auth/register', {
      body: { email: 'st@x.ru', password: 'password123', fullName: 'Ученик', inviteCode: sInv.json.code },
    });

    // Teacher 1 sees student; Teacher 2 does NOT (strict isolation)
    assert.equal((await req('GET', `/api/teacher/students/${st.json.user.id}`, { cookie: t1.cookie })).status, 200);
    assert.equal((await req('GET', `/api/teacher/students/${st.json.user.id}`, { cookie: t2.cookie })).status, 403);

    // Admin links Teacher 2 <-> student, then Teacher 2 gains access, then unlinks
    const linkRes = await req('POST', '/api/admin/teacher-students', {
      cookie: adminCookie,
      body: { teacherId: t2.json.user.id, studentId: st.json.user.id, notes: 'Замена' },
    });
    assert.equal(linkRes.status, 201);
    assert.equal((await req('GET', `/api/teacher/students/${st.json.user.id}`, { cookie: t2.cookie })).status, 200);

    const unlinkRes = await req('DELETE', `/api/admin/teacher-students?teacherId=${t2.json.user.id}&studentId=${st.json.user.id}`, {
      cookie: adminCookie,
    });
    assert.equal(unlinkRes.status, 200);
    assert.equal((await req('GET', `/api/teacher/students/${st.json.user.id}`, { cookie: t2.cookie })).status, 403);

    // Admin deactivating user revokes active session immediately
    const usersList = await req('GET', '/api/admin/users', { cookie: adminCookie });
    assert.equal(usersList.status, 200);
    assert.equal(usersList.json.users.length, 4);

    const deactivate = await req('PATCH', '/api/admin/users', {
      cookie: adminCookie,
      body: { id: t2.json.user.id, active: false },
    });
    assert.equal(deactivate.status, 200);
    assert.equal(deactivate.json.user.active, false);
    assert.equal((await req('GET', '/api/teacher/students', { cookie: t2.cookie })).status, 401);

    // Explicit revoked entitlement blocks student lesson access
    await sql`
      INSERT INTO entitlements (id, user_id, scope_type, scope_id, status)
      VALUES ('ent-block-1', ${st.json.user.id}, 'lesson', 'initial-note-01', 'revoked')
    `;
    assert.equal((await req('GET', '/api/lessons/initial-note-01/progress', { cookie: st.cookie })).status, 403);

    // MCP web endpoint rejects unauthenticated and accepts TUTOR_SECRET
    const mcpUnauth = await env.app.fetch(new Request('http://localhost/api/mcp', { method: 'POST', body: '{}' }));
    assert.equal(mcpUnauth.status, 401);

    const mcpInit = await env.app.fetch(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TUTOR_SECRET}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test-core', version: '1.0.0' },
          },
        }),
      }),
    );
    assert.equal(mcpInit.status, 200);
    const mcpJson = (await mcpInit.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(mcpJson.result.serverInfo.name, 'anymath');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('host routing uses configured landing/app domains and 301 redirects legacy domains while preserving /api/*', async () => {
  const hostCfg = {
    landingHost: 'example.com',
    appUrl: 'https://app.example.com',
    landingUrl: 'https://example.com',
    legacyLandingHosts: 'legacy.example.com',
    legacyAppHosts: 'app.legacy.example.com',
  };

  // Single-host default when no landing/app env vars are configured
  assert.deepEqual(resolveHostAction({ host: 'any.example.org', pathname: '/' }), {
    kind: 'html',
    mode: 'app',
  });
  assert.deepEqual(resolveHostAction({ host: 'any.example.org', pathname: '/landing' }), {
    kind: 'html',
    mode: 'landing',
  });

  // Configured landing/app split routing
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname: '/' }), {
    kind: 'html',
    mode: 'landing',
  });
  assert.deepEqual(
    resolveHostAction({ ...hostCfg, host: 'example.com:443', pathname: '/login', search: '?next=/plan' }),
    {
      kind: 'redirect',
      status: 302,
      location: 'https://app.example.com/login?next=/plan',
    },
  );
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname: '/api/mcp' }), {
    kind: 'api',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname: '/assets/index.js' }), {
    kind: 'asset',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname: '/' }), {
    kind: 'html',
    mode: 'app',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname: '/teacher' }), {
    kind: 'html',
    mode: 'app',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname: '/landing' }), {
    kind: 'redirect',
    status: 302,
    location: 'https://example.com/',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'localhost:5173', pathname: '/landing' }), {
    kind: 'html',
    mode: 'landing',
  });

  // 301 permanent redirects for legacy domains on non-/api/* routes
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'legacy.example.com', pathname: '/' }), {
    kind: 'redirect',
    status: 301,
    location: 'https://example.com/',
  });
  assert.deepEqual(
    resolveHostAction({
      ...hostCfg,
      host: 'legacy.example.com',
      pathname: '/notes/drobi',
      search: '?from=old',
      landingHost: 'example.com,legacy.example.com',
    }),
    {
      kind: 'redirect',
      status: 301,
      location: 'https://example.com/notes/drobi?from=old',
    },
  );
  assert.deepEqual(
    resolveHostAction({
      ...hostCfg,
      host: 'app.legacy.example.com',
      pathname: '/plan',
      search: '?tab=active',
    }),
    {
      kind: 'redirect',
      status: 301,
      location: 'https://app.example.com/plan?tab=active',
    },
  );
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.legacy.example.com:443', pathname: '/' }), {
    kind: 'redirect',
    status: 301,
    location: 'https://app.example.com/',
  });

  // /api/* stays reachable on legacy hosts during transition
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'legacy.example.com', pathname: '/api/health' }), {
    kind: 'api',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.legacy.example.com', pathname: '/api/health' }), {
    kind: 'api',
  });

  // Hono middleware integration check
  const mwApp = new Hono();
  mwApp.use('*', createHostRoutingMiddleware(hostCfg));
  mwApp.get('/api/health', (c) => c.json({ ok: true }));
  mwApp.get('*', (c) => c.text('ok'));

  const legacyLandingRes = await mwApp.fetch(
    new Request('http://legacy.example.com/intro?ref=mail', {
      headers: { Host: 'legacy.example.com' },
    }),
  );
  assert.equal(legacyLandingRes.status, 301);
  assert.equal(legacyLandingRes.headers.get('location'), 'https://example.com/intro?ref=mail');

  const legacyAppRes = await mwApp.fetch(
    new Request('http://app.legacy.example.com/teacher?tab=queue', {
      headers: { Host: 'app.legacy.example.com' },
    }),
  );
  assert.equal(legacyAppRes.status, 301);
  assert.equal(legacyAppRes.headers.get('location'), 'https://app.example.com/teacher?tab=queue');

  const legacyHealthRes = await mwApp.fetch(
    new Request('http://app.legacy.example.com/api/health', {
      headers: { Host: 'app.legacy.example.com' },
    }),
  );
  assert.equal(legacyHealthRes.status, 200);
  assert.deepEqual(await legacyHealthRes.json(), { ok: true });

  // HTML rendering injects configured host/support/bot meta tags
  const baseHtml =
    '<!doctype html><html><head><title>Математика</title><meta name="description" content="old" /></head><body></body></html>';
  const landingHtml = renderHtmlForMode(baseHtml, {
    mode: 'landing',
    landingHost: 'example.com',
    appUrl: 'https://app.example.com',
    landingUrl: 'https://example.com',
    supportEmail: 'noreply@example.com',
    telegramBotHandle: '@anymath_bot',
  });
  assert.ok(landingHtml.includes('<meta name="anymath-mode" content="landing" />'));
  assert.ok(landingHtml.includes('<meta name="anymath-landing-host" content="example.com" />'));
  assert.ok(landingHtml.includes('<meta name="anymath-support-email" content="noreply@example.com" />'));
  assert.ok(landingHtml.includes('<meta name="anymath-telegram-bot" content="@anymath_bot" />'));
  assert.ok(landingHtml.includes('https://app.example.com'));
  assert.ok(landingHtml.includes('property="og:title"'));
  assert.ok(landingHtml.includes('уроки в KaTeX'));
  assert.ok(!landingHtml.includes('конспекты в KaTeX'));
  assert.ok(landingHtml.includes('rel="canonical" href="https://example.com/"'));

  const appHtml = renderHtmlForMode(baseHtml, { mode: 'app' });
  assert.ok(appHtml.includes('<meta name="anymath-mode" content="app" />'));
  assert.ok(!appHtml.includes('property="og:title"'));

  // Telegram OIDC redirect_uri canonicalizes to app.example.com in production and localhost in dev
  const makeFakeCtx = (url: string, headers: Record<string, string> = {}) =>
    ({
      req: {
        url,
        header: (name: string) => headers[name.toLowerCase()] || '',
      },
    }) as unknown as AppContext;
  assert.equal(
    resolveRedirectUri(
      makeFakeCtx('https://app.legacy.example.com/api/auth/telegram/start', {
        'x-forwarded-host': 'app.legacy.example.com',
        'x-forwarded-proto': 'https',
      }),
      { isDev: false, appUrl: 'https://app.example.com' },
    ),
    'https://app.example.com/api/auth/telegram/callback',
  );
  assert.equal(
    resolveRedirectUri(
      makeFakeCtx('https://app.legacy.example.com/api/auth/telegram/start', {
        host: 'app.legacy.example.com',
      }),
      { isDev: false, appUrl: '' },
    ),
    'http://localhost:8095/api/auth/telegram/callback',
  );
  assert.equal(
    resolveRedirectUri(
      makeFakeCtx('http://localhost:5173/api/auth/telegram/start', {
        host: 'localhost:5173',
      }),
      { isDev: true, appUrl: 'https://app.example.com' },
    ),
    'http://localhost:5173/api/auth/telegram/callback',
  );
});

test('profile GET/PATCH with grammaticalGender & grade and password change session revocation', async () => {
  const env = await makeTestEnv({ isDev: false });
  const { req, sql } = env;

  try {
    // Unauthenticated profile and password endpoints require login
    assert.equal((await req('GET', '/api/me/profile')).status, 401);
    assert.equal((await req('PATCH', '/api/me/profile', { body: { fullName: 'Тест' } })).status, 401);
    assert.equal((await req('POST', '/api/auth/change-password', { body: { currentPassword: 'a', newPassword: 'abcdef' } })).status, 401);

    // Register first user (admin) with custom gender & grade
    const adminReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'admin@profile.test',
        password: 'password123',
        fullName: 'Админ Профиль',
        grammaticalGender: 'male',
        grade: '',
      },
    });
    assert.equal(adminReg.status, 201);
    assert.equal(adminReg.json.user.grammaticalGender, 'male');
    assert.equal(adminReg.json.user.grade, '');

    // Create student invite and validate invalid register gender / grade rejected
    const inv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    assert.equal(inv.status, 201);

    assert.equal(
      (await req('POST', '/api/auth/register', {
        body: {
          email: 'bad@profile.test',
          password: 'password123',
          fullName: 'Ошибочный',
          inviteCode: inv.json.code,
          grammaticalGender: 'unknown',
        },
      })).status,
      400,
    );
    assert.equal(
      (await req('POST', '/api/auth/register', {
        body: {
          email: 'bad2@profile.test',
          password: 'password123',
          fullName: 'Ошибочный',
          inviteCode: inv.json.code,
          grade: 'x'.repeat(61),
        },
      })).status,
      400,
    );

    // Register student with female gender and 8 класс
    const stuReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'sofia@profile.test',
        password: 'oldpassword1',
        fullName: 'Софья Тестова',
        inviteCode: inv.json.code,
        grammaticalGender: 'female',
        grade: '8 класс',
      },
    });
    assert.equal(stuReg.status, 201);
    assert.equal(stuReg.json.user.grammaticalGender, 'female');
    assert.equal(stuReg.json.user.grade, '8 класс');
    const studentId = stuReg.json.user.id;

    // GET /api/me/profile
    const profGet = await req('GET', '/api/me/profile', { cookie: stuReg.cookie });
    assert.equal(profGet.status, 200);
    assert.equal(profGet.json.user.fullName, 'Софья Тестова');
    assert.equal(profGet.json.user.grammaticalGender, 'female');
    assert.equal(profGet.json.user.grade, '8 класс');

    // PATCH /api/me/profile validation rejections
    assert.equal((await req('PATCH', '/api/me/profile', { cookie: stuReg.cookie, body: { fullName: '   ' } })).status, 400);
    assert.equal((await req('PATCH', '/api/me/profile', { cookie: stuReg.cookie, body: { grammaticalGender: 'robot' } })).status, 400);
    assert.equal((await req('PATCH', '/api/me/profile', { cookie: stuReg.cookie, body: { grade: 'a'.repeat(61) } })).status, 400);
    assert.equal((await req('PATCH', '/api/me/profile', { cookie: stuReg.cookie, body: { telegramId: 't'.repeat(65) } })).status, 400);
    assert.equal((await req('PATCH', '/api/me/profile', { cookie: stuReg.cookie, body: { telegramContact: 't'.repeat(65) } })).status, 400);
    assert.equal((await req('PATCH', '/api/me/profile', { cookie: stuReg.cookie, body: { telegramId: '@sofia9' } })).status, 400);

    // PATCH /api/me/profile valid update (telegramContact is editable; telegramId stays untouched)
    const profPatch = await req('PATCH', '/api/me/profile', {
      cookie: stuReg.cookie,
      body: {
        fullName: 'Софья Орлова',
        grammaticalGender: 'neutral',
        grade: '9 класс',
        telegramContact: '@sofia9',
        timezone: 'Asia/Yekaterinburg',
      },
    });
    assert.equal(profPatch.status, 200);
    assert.equal(profPatch.json.user.fullName, 'Софья Орлова');
    assert.equal(profPatch.json.user.grammaticalGender, 'neutral');
    assert.equal(profPatch.json.user.grade, '9 класс');
    assert.equal(profPatch.json.user.telegramContact, '@sofia9');
    assert.equal(profPatch.json.user.telegramId, null);
    assert.equal(profPatch.json.user.timezone, 'Asia/Yekaterinburg');

    // Teacher list & detail reflect student's grammaticalGender and grade
    const studentsList = await req('GET', '/api/teacher/students', { cookie: adminReg.cookie });
    assert.equal(studentsList.status, 200);
    const listedStu = studentsList.json.students.find((s: { id: string }) => s.id === studentId);
    assert.equal(listedStu.grammaticalGender, 'neutral');
    assert.equal(listedStu.grade, '9 класс');

    const studentDetail = await req('GET', `/api/teacher/students/${studentId}`, { cookie: adminReg.cookie });
    assert.equal(studentDetail.status, 200);
    assert.equal(studentDetail.json.student.grammaticalGender, 'neutral');
    assert.equal(studentDetail.json.student.grade, '9 класс');

    // Open a second session for the same student
    const secondLogin = await req('POST', '/api/auth/login', {
      body: { email: 'sofia@profile.test', password: 'oldpassword1' },
    });
    assert.equal(secondLogin.status, 200);
    const otherSessionCookie = secondLogin.cookie;
    assert.notEqual(otherSessionCookie, stuReg.cookie);

    // Wrong current password and short new password rejected
    assert.equal(
      (await req('POST', '/api/auth/change-password', {
        cookie: stuReg.cookie,
        body: { currentPassword: 'wrong-password', newPassword: 'newpassword2' },
      })).status,
      400,
    );
    assert.equal(
      (await req('POST', '/api/auth/change-password', {
        cookie: stuReg.cookie,
        body: { currentPassword: 'oldpassword1', newPassword: '123' },
      })).status,
      400,
    );

    // Valid password change preserves current session & revokes other sessions
    const changed = await req('POST', '/api/auth/change-password', {
      cookie: stuReg.cookie,
      body: { currentPassword: 'oldpassword1', newPassword: 'newpassword2' },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.ok, true);

    assert.equal((await req('GET', '/api/me/profile', { cookie: stuReg.cookie })).status, 200);
    assert.equal((await req('GET', '/api/me/profile', { cookie: otherSessionCookie })).status, 401);

    // Old password fails login; new password succeeds
    assert.equal(
      (await req('POST', '/api/auth/login', { body: { email: 'sofia@profile.test', password: 'oldpassword1' } })).status,
      401,
    );
    assert.equal(
      (await req('POST', '/api/auth/login', { body: { email: 'sofia@profile.test', password: 'newpassword2' } })).status,
      200,
    );

    const auditRows = await sql`SELECT action FROM audit_log WHERE entity_id = ${studentId} AND action = 'auth.change_password'`;
    assert.equal(auditRows.length, 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('P0/P1 core hardening: rateLimit IP/cap, prod signing secret, stale job recovery, health sanitization, host routing, BigInt fractions, and register race', async () => {
  // 1. BigInt fraction cross-multiplication avoids IEEE-754 precision collision
  const bigFracHw: HomeworkData = {
    title: 'Большие дроби',
    questions: [{ id: 'q1', type: 'fraction', prompt: 'f', answer: '9007199254740991/9007199254740990' }],
  };
  const bigRes = grade(bigFracHw, { q1: { numerator: 9007199254740990, denominator: 9007199254740989 } });
  assert.equal(bigRes.results?.q1, false);
  const bigEq = grade(bigFracHw, { q1: { numerator: 9007199254740991, denominator: 9007199254740990 } });
  assert.equal(bigEq.results?.q1, true);

  // 2. extractClientIp prefers x-real-ip or rightmost x-forwarded-for hop
  const fakeCtx = (headers: Record<string, string>) =>
    ({ req: { header: (k: string) => headers[k.toLowerCase()], path: '/api/auth/login' } }) as unknown as AppContext;
  assert.equal(extractClientIp(fakeCtx({ 'x-real-ip': '203.0.113.5', 'x-forwarded-for': '1.2.3.4, 5.6.7.8' })), '203.0.113.5');
  assert.equal(extractClientIp(fakeCtx({ 'x-forwarded-for': '9.9.9.9, 198.51.100.2' })), '198.51.100.2');

  // 3. rateLimit enforces max and bounds key map size
  const mw = rateLimit({ windowMs: 60_000, max: 2, maxKeys: 3, force: true });
  const runMw = async (ip: string) => {
    let status = 200;
    const c = {
      req: { header: (k: string) => (k === 'x-real-ip' ? ip : undefined), path: '/test' },
      header: () => {},
      json: (_b: unknown, s: number) => { status = s; return s; },
    } as unknown as AppContext;
    await mw(c, async () => {});
    return status;
  };
  assert.equal(await runMw('10.0.0.1'), 200);
  assert.equal(await runMw('10.0.0.1'), 200);
  assert.equal(await runMw('10.0.0.1'), 429);
  // Evict oldest keys cleanly when maxKeys exceeded
  assert.equal(await runMw('10.0.0.2'), 200);
  assert.equal(await runMw('10.0.0.3'), 200);
  assert.equal(await runMw('10.0.0.4'), 200);

  // 4. Production signing secret fail-fast
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'anymath-prod-secret-'));
  try {
    assert.throws(
      () => createStorage({ uploadDir: tmpDir, signingSecret: '', requireSigningSecret: true }),
      /MEDIA_SIGNING_SECRET/,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. Dotted SPA routes are not misclassified as static assets
  const hostCfg = {
    landingHost: 'example.com',
    appUrl: 'https://app.example.com',
    landingUrl: 'https://example.com',
  };
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname: '/notes/v1.2' }), { kind: 'html', mode: 'app' });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname: '/notes/v1.2' }), {
    kind: 'redirect', status: 302, location: 'https://app.example.com/notes/v1.2',
  });
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname: '/favicon.ico' }), { kind: 'asset' });

  // 6. Live app tests: /api/health sanitization, stale job lock recovery, unknown entitlement scope, register race, last-admin protection, /api/submit all-skipped, /api/notes gating, PUT /api/admin/notes hash, 413 body limit
  const env = await makeTestEnv({ isDev: false });
  const { req, sql } = env;
  try {
    // Sanitized /api/health
    await env.app.ensureInitialized();
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.db, 'ok');
    assert.equal(health.json.migrations.ready, true);
    assert.equal(health.json.storage.driver, 'local');
    assert.equal('endpoint' in health.json.storage, false);
    assert.equal('bucket' in health.json.storage, false);

    // Concurrent first-user registration race -> strictly ONE admin and ONE student created
    const [r1, r2] = await Promise.all([
      req('POST', '/api/auth/register', { body: { email: 'race1@x.ru', password: 'password123', fullName: 'Первый' } }),
      req('POST', '/api/auth/register', { body: { email: 'race2@x.ru', password: 'password123', fullName: 'Второй' } }),
    ]);
    assert.deepEqual([r1.status, r2.status], [201, 201]);
    const roles = [r1.json.user.role, r2.json.user.role].sort();
    assert.deepEqual(roles, ['admin', 'student']);
    const adminRes = r1.json.user.role === 'admin' ? r1 : r2;
    assert.equal(adminRes.json.user.role, 'admin');

    // Last active admin cannot be deactivated or demoted via PATCH /api/admin/users/:id
    assert.equal(
      (await req('PATCH', `/api/admin/users/${adminRes.json.user.id}`, { cookie: adminRes.cookie, body: { active: false } })).status,
      400,
    );
    assert.equal(
      (await req('PATCH', `/api/admin/users/${adminRes.json.user.id}`, { cookie: adminRes.cookie, body: { role: 'teacher' } })).status,
      400,
    );

    // Unknown entitlement scopeType fails closed for students
    const inv = await req('POST', '/api/teacher/invites', { cookie: adminRes.cookie, body: { role: 'student' } });
    const stu = await req('POST', '/api/auth/register', {
      body: { email: 'ent@x.ru', password: 'password123', fullName: 'Ученик', inviteCode: inv.json.code },
    });
    assert.equal(await checkAccess({ sql, user: stu.json.user, scopeType: 'unknown_scope', scopeId: 'x' }), false);

    // Course-gated note is hidden on GET /api/notes for guest & unenrolled student, visible to admin
    const cRes = await req('POST', '/api/courses', { cookie: adminRes.cookie, body: { title: 'Платный курс' } });
    const mRes = await req('POST', `/api/courses/${cRes.json.course.id}/modules`, {
      cookie: adminRes.cookie, body: { title: 'Модуль 1' },
    });
    const gatedCreate = await req('POST', '/api/admin/notes', {
      cookie: adminRes.cookie,
      body: { id: 'gated-note-pub', title: 'Закрытый урок', content: 'Секрет', moduleId: mRes.json.module.id },
    });
    assert.equal(gatedCreate.status, 201);

    const guestNotes = await req('GET', '/api/notes');
    assert.equal(guestNotes.json.notes.some((n: { id: string }) => n.id === 'gated-note-pub'), false);
    const stuNotes = await req('GET', '/api/notes', { cookie: stu.cookie });
    assert.equal(stuNotes.json.notes.some((n: { id: string }) => n.id === 'gated-note-pub'), false);
    const adminNotes = await req('GET', '/api/notes', { cookie: adminRes.cookie });
    assert.equal(adminNotes.json.notes.some((n: { id: string }) => n.id === 'gated-note-pub'), true);

    // PUT /api/admin/notes without order still refreshes content_hash
    const hashBefore = (await sql`SELECT content_hash FROM notes WHERE id = 'gated-note-pub'`)[0].content_hash;
    const updNote = await req('PUT', '/api/admin/notes', {
      cookie: adminRes.cookie,
      body: { id: 'gated-note-pub', title: 'Закрытый урок', content: 'Новый текст урока' },
    });
    assert.equal(updNote.status, 200);
    const hashAfter = (await sql`SELECT content_hash FROM notes WHERE id = 'gated-note-pub'`)[0].content_hash;
    assert.notEqual(hashAfter, hashBefore);

    // Public POST /api/submit rejects all-skipped submissions
    const allQIds = (await req('GET', '/api/homework')).json.homeworks[0].questions.map((q: { id: string }) => q.id);
    const allSkipped = await req('POST', '/api/submit', {
      body: { homeworkId: 'initial-homework-01', answers: {}, skipped: allQIds },
    });
    assert.equal(allSkipped.status, 400);

    // Oversized JSON body (>512 KB) returns 413
    const huge = await req('POST', '/api/auth/login', {
      body: { email: 'a@b.ru', password: 'x'.repeat(600 * 1024) },
    });
    assert.equal(huge.status, 413);

    // Stale running job (>5m locked_at) is recovered by claimNextJob
    const jobs = createJobQueue({ sql });
    const job = await jobs.enqueueJob({ queue: 'stale_test', payload: { n: 1 } });
    await sql`UPDATE jobs SET status = 'running', attempts = 1, locked_at = now() - interval '10 minutes' WHERE id = ${job.id}`;
    const reclaimed = await jobs.claimNextJob('stale_test');
    assert.ok(reclaimed);
    assert.equal(reclaimed.id, job.id);
    assert.equal(reclaimed.attempts, 2);
  } finally {
    await env.cleanup();
  }
}, 30_000);


test('grouped subquestions and custom numbering work end-to-end across submit, assignment, review, mastery, and QR upload', async () => {
  const env = await makeTestEnv({ isDev: false });
  const { req } = env;
  try {
    // Bootstrap admin and invite a student
    const admin = await req('POST', '/api/auth/bootstrap-admin', {
      bearer: ADMIN_SECRET,
      body: { email: 'admin-sub@test.ru', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const invite = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'student' },
    });
    assert.equal(invite.status, 201);

    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student-sub@test.ru',
        password: 'password123',
        fullName: 'Софья',
        inviteCode: invite.json.code,
      },
    });
    assert.equal(student.status, 201);
    const studentId = student.json.user.id;

    // Publish grouped homework with custom numbering via tutor route
    const hwBody = {
      title: 'ДЗ с подзаданиями',
      description: 'Проверка подзаданий',
      questions: [
        {
          id: 'q1',
          number: '1.1',
          type: 'number',
          topic: 'Пропорции',
          prompt: 'Найди $x$: $\\frac{x}{4} = 5$.',
          answer: 20,
        },
        {
          id: 'g2',
          number: '1.2',
          type: 'group',
          topic: 'Дроби и проценты',
          prompt: 'Представь $\\frac{7}{20}$ в двух формах:',
          hint: 'Умножь числитель и знаменатель на 5.',
          subquestions: [
            { id: 'g2_a', number: 'а', type: 'number', prompt: 'Десятичной дробью', answer: 0.35 },
            { id: 'g2_b', number: 'б', type: 'open', prompt: 'Объясни перевод в проценты', answer: '35%', rubric: 'Пояснение', maxPoints: 2 },
          ],
        },
      ],
    };

    const pub = await req('POST', '/api/tutor/homework', { bearer: TUTOR_SECRET, body: hwBody });
    assert.equal(pub.status, 201);
    const homeworkId = pub.json.id;

    // Public catalog returns sanitized grouped structure with custom numbers
    const pubList = await req('GET', '/api/homework');
    const published = pubList.json.homeworks.find((h: { id: string }) => h.id === homeworkId);
    assert.ok(published);
    assert.equal(published.gradingMode, 'mixed');
    assert.equal(published.questions[0].number, '1.1');
    assert.equal(published.questions[1].type, 'group');
    assert.equal(published.questions[1].number, '1.2');
    assert.equal(published.questions[1].subquestions[0].number, 'а');
    assert.equal(JSON.stringify(published).includes('"answer"'), false);
    assert.equal(JSON.stringify(published).includes('"rubric"'), false);

    // Public /api/submit accepts subquestion answers & parent group hint ID
    const guestSub = await req('POST', '/api/submit', {
      body: {
        homeworkId,
        answers: { q1: 20, g2_a: 0.35, g2_b: '35/100 = 35%' },
        skipped: [],
        selfChecks: { q1: 'alone', g2_a: 'alone', g2_b: 'hint' },
        hintsOpened: ['g2', 'g2_b'],
      },
    });
    assert.equal(guestSub.status, 201);

    // Assign to student and verify leaf questionCount = 3 (not 2)
    const asgn = await req('POST', '/api/teacher/assignments', {
      cookie: admin.cookie,
      body: { studentId, homeworkId, showAnswersAfterReview: true },
    });
    assert.equal(asgn.status, 201);
    const assignmentId = asgn.json.assignment.id;

    const myAsgns = await req('GET', '/api/me/assignments', { cookie: student.cookie });
    const myAsgn = myAsgns.json.assignments.find((a: { id: string }) => a.id === assignmentId);
    assert.equal(myAsgn.questionCount, 3);

    // QR upload token targeting a subquestion ID works and returns parent+sub prompt
    const qrRes = await req('POST', '/api/media/qr-token', {
      cookie: student.cookie,
      body: { assignmentId, questionId: 'g2_b' },
    });
    assert.equal(qrRes.status, 201);
    const qrInfo = await req('GET', `/api/media/qr/${qrRes.json.token}`);
    assert.equal(qrInfo.status, 200);
    assert.equal(qrInfo.json.questionNumber, '1.2б');
    assert.ok(qrInfo.json.questionPrompt.includes('Представь'));

    // Submit assignment
    const subRes = await req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student.cookie,
      body: {
        answers: { q1: 20, g2_a: 0.35, g2_b: '7/20 = 35/100 = 35%' },
        skipped: [],
        selfChecks: { q1: 'alone', g2_a: 'alone', g2_b: 'alone' },
        hintsOpened: ['g2'],
        attachmentIds: [],
      },
    });
    assert.equal(subRes.status, 201);
    const submissionId = subRes.json.submission.id;

    // Teacher detail view gets flattened questions with displayNumber and parentPrompt
    const tDetail = await req('GET', `/api/teacher/submissions/${submissionId}`, { cookie: admin.cookie });
    assert.equal(tDetail.status, 200);
    assert.equal(tDetail.json.submission.questions.length, 3);
    assert.equal(tDetail.json.submission.questions[1].displayNumber, '1.2а');
    assert.equal(tDetail.json.submission.questions[2].displayNumber, '1.2б');
    assert.equal(tDetail.json.submission.questions[2].parentNumber, '1.2');
    assert.ok(tDetail.json.submission.questions[2].parentPrompt.includes('Представь'));

    // Teacher reviews open subquestion and finalizes submission
    const revRes = await req('POST', `/api/teacher/submissions/${submissionId}/review`, {
      cookie: admin.cookie,
      body: { questionId: 'g2_b', verdict: 'correct', points: 2, maxPoints: 2, commentMd: 'Отлично' },
    });
    assert.equal(revRes.status, 200);

    const finRes = await req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: admin.cookie,
      body: { status: 'reviewed', summaryComment: 'Всё верно' },
    });
    assert.equal(finRes.status, 200);
    assert.equal(finRes.json.submission.manualScore, 4);
    assert.equal(finRes.json.submission.maxScore, 4);

    // Student sees answers inside subquestions once reviewed, with rubrics still stripped
    const sView = await req('GET', `/api/submissions/${submissionId}`, { cookie: student.cookie });
    assert.equal(sView.status, 200);
    assert.equal(sView.json.submission.answersVisible, true);
    assert.equal(sView.json.homework.questions[1].subquestions[0].answer, 0.35);
    assert.equal(sView.json.homework.questions[1].subquestions[1].answer, '35%');
    assert.equal(JSON.stringify(sView.json.homework).includes('"rubric"'), false);

    // Mastery inherited parent topic "Дроби и проценты" for both g2_a (auto) and g2_b (manual)
    const mastery = await req('GET', '/api/me/mastery', { cookie: student.cookie });
    const fracTopic = mastery.json.topics.find((t: { topic: string }) => t.topic === 'Дроби и проценты');
    assert.ok(fracTopic);
    assert.equal(fracTopic.attempts, 2);
    assert.equal(fracTopic.correct, 2);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('app initializes cleanly in both production and dev modes when external content directory is missing', async () => {
  for (const isDev of [false, true]) {
    const { db, sql } = await createMigratedTestDb();
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-empty-content-'));
    try {
      const app = createApp({
        sql,
        adminSecret: ADMIN_SECRET,
        tutorSecret: TUTOR_SECRET,
        uploadDir,
        notesDir: path.join(uploadDir, 'missing-notes'),
        initialHomeworkPath: path.join(uploadDir, 'missing-hw.json'),
        starterBankPath: path.join(uploadDir, 'missing-bank.json'),
        textbooksPath: path.join(uploadDir, 'missing-textbooks.json'),
        isDev,
      });

      const notesRes = await app.fetch(new Request('http://localhost/api/notes'));
      assert.equal(notesRes.status, 200);
      const notesJson = (await notesRes.json()) as { notes: unknown[] };
      assert.deepEqual(notesJson.notes, []);

      const tbRes = await app.fetch(new Request('http://localhost/api/textbooks'));
      assert.equal(tbRes.status, 200);
      const tbJson = (await tbRes.json()) as { textbooks: unknown[] };
      assert.deepEqual(tbJson.textbooks, []);

      const hwRes = await app.fetch(new Request('http://localhost/api/homework'));
      assert.equal(hwRes.status, 200);
      const hwJson = (await hwRes.json()) as { homeworks: Array<{ id: string }> };
      assert.equal(
        hwJson.homeworks.some((h) => h.id === 'initial-homework-01'),
        false,
      );
      if (isDev) {
        assert.equal(
          hwJson.homeworks.some((h) => h.id === 'initial-homework-02'),
          false,
        );
        const devHwRows = await sql<{ id: string; is_public: boolean }>`
          SELECT id, is_public FROM homework WHERE id = 'initial-homework-02'
        `;
        assert.equal(devHwRows.length, 1);
        assert.equal(devHwRows[0].is_public, false);
      } else {
        assert.deepEqual(hwJson.homeworks, []);
      }
    } finally {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    }
  }
}, 30_000);
