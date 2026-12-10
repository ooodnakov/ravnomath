import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const OCR_SECRET = 'test-ocr-worker-secret-0123456789abcdef01';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

interface ReqOptions {
  body?: unknown;
  formData?: FormData;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-hw-hardening-'));
  const fixtures = createTestContentFixtures();

  const app = createApp({
    sql,
    isDev: false,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    ocrWorkerSecret: OCR_SECRET,
    uploadDir,
    notesDir: fixtures.notesDir,
    starterBankPath: fixtures.starterBankPath,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    textbooksPath: fixtures.textbooksPath,
  });

  async function req(method: string, urlPath: string, opts: ReqOptions = {}): Promise<ReqResult> {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    let body: string | FormData | undefined;
    if (opts.formData) {
      body = opts.formData;
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;

    const res = await app.fetch(new Request(`http://localhost${urlPath}`, { method, headers, body }));
    const raw = await res.text();
    let json: unknown = null;
    if (raw) {
      try {
        json = JSON.parse(raw);
      } catch {
        json = raw;
      }
    }
    const setCookie = res.headers.get('set-cookie') || '';
    const cookie = setCookie ? setCookie.split(';')[0] : '';
    return { status: res.status, json, cookie };
  }

  async function bootstrap() {
    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@hardening.local', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@hardening.local',
        password: 'password123',
        fullName: 'Учитель',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(sInv.status, 201);

    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@hardening.local',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const student2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@hardening.local',
        password: 'password123',
        fullName: 'Ученик 2',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student2.status, 201);

    return {
      admin: { user: admin.json.user, cookie: admin.cookie },
      teacher: { user: teacher.json.user, cookie: teacher.cookie },
      student: { user: student.json.user, cookie: student.cookie },
      student2: { user: student2.json.user, cookie: student2.cookie },
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { app, sql, req, bootstrap, cleanup };
}

test('High #1: private/assigned homeworks cannot be auto-checked or leaked via public endpoints', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();

    // Private homework created without isPublic (default is_public = false)
    const privHw = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Закрытая контрольная',
        gradingMode: 'auto',
        allowAttachments: false,
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $3x = 12$', answer: 4 },
        ],
      },
    });
    assert.equal(privHw.status, 201);
    assert.equal(privHw.json.homework.is_public, false);
    const privHwId = privHw.json.id as string;

    // Assign with showAnswersAfterReview: false
    const asgn = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: privHwId, showAnswersAfterReview: false },
    });
    assert.equal(asgn.status, 201);

    // Must not appear in GET /api/homework
    const catalog = await env.req('GET', '/api/homework');
    assert.equal(catalog.status, 200);
    assert.equal(catalog.json.homeworks.some((h: { id: string }) => h.id === privHwId), false);
    assert.ok(catalog.json.homeworks.some((h: { id: string }) => h.id === 'initial-homework-01'));

    // Public POST /api/submit (anonymous or logged in student) must reject with 404 and leak zero keys
    const anonTry = await env.req('POST', '/api/submit', {
      body: { homeworkId: privHwId, answers: { q1: 4 } },
    });
    assert.equal(anonTry.status, 404);
    assert.equal(anonTry.json.homework, undefined);
    assert.equal(anonTry.json.results, undefined);

    const stuTry = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      body: { homeworkId: privHwId, answers: { q1: 4 } },
    });
    assert.equal(stuTry.status, 404);

    // Explicitly publishing makes it public; unpublishing hides it again
    const pubUpd = await env.req('PUT', `/api/teacher/homework/${privHwId}`, {
      cookie: teacher.cookie,
      body: {
        title: 'Закрытая контрольная',
        isPublic: true,
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $3x = 12$', answer: 4 },
        ],
      },
    });
    assert.equal(pubUpd.status, 200);
    assert.equal(pubUpd.json.homework.is_public, true);

    const subOk = await env.req('POST', '/api/submit', {
      body: { homeworkId: privHwId, answers: { q1: 4 } },
    });
    assert.equal(subOk.status, 201);
    assert.equal(subOk.json.autoScore, 1);

    const unpubUpd = await env.req('PUT', `/api/teacher/homework/${privHwId}`, {
      cookie: teacher.cookie,
      body: {
        title: 'Закрытая контрольная',
        visibility: 'private',
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $3x = 12$', answer: 4 },
        ],
      },
    });
    assert.equal(unpubUpd.status, 200);
    assert.equal(unpubUpd.json.homework.is_public, false);

    const subBlockedAgain = await env.req('POST', '/api/submit', {
      body: { homeworkId: privHwId, answers: { q1: 4 } },
    });
    assert.equal(subBlockedAgain.status, 404);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('High #3: submission pins homework snapshot so later homework edits do not alter grading or review', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();

    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Исходная работа v1',
        questions: [
          { id: 'q1', type: 'number', topic: 'Уравнения', prompt: 'Решите $2x = 10$', answer: 5, maxPoints: 2 },
          {
            id: 'q2',
            type: 'open',
            topic: 'Геометрия',
            prompt: 'Докажите равенство треугольников',
            rubric: 'Исходная рубрика v1',
            maxPoints: 3,
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = hwRes.json.id as string;

    const asgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: hwId, showAnswersAfterReview: true },
    });
    const asgnId = asgnRes.json.assignment.id as string;

    // Upload whole-work photo so OCR uses pinned snapshot too
    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'work.png', { type: 'image/png' }));
    fd.append('assignmentId', asgnId);
    fd.append('questionId', '');
    const upRes = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
    assert.equal(upRes.status, 201);

    const subRes = await env.req('POST', `/api/assignments/${asgnId}/submit`, {
      cookie: student.cookie,
      body: {
        answers: { q1: 5, q2: 'Доказательство ученика' },
        attachmentIds: [upRes.json.attachment.id],
      },
    });
    assert.equal(subRes.status, 201);
    const subId = subRes.json.submission.id as string;

    // Teacher heavily edits the homework: changes title, changes q1 answer & maxPoints, removes q2, adds q3
    const editRes = await env.req('PUT', `/api/teacher/homework/${hwId}`, {
      cookie: teacher.cookie,
      body: {
        title: 'Переписанная работа v2',
        questions: [
          { id: 'q1', type: 'number', topic: 'Уравнения', prompt: 'Решите $2x = 100$', answer: 50, maxPoints: 10 },
          { id: 'q3', type: 'number', topic: 'Стереометрия', prompt: 'Новый вопрос', answer: 42, maxPoints: 5 },
        ],
      },
    });
    assert.equal(editRes.status, 200);

    // Teacher detail & student detail still see pinned v1 snapshot (including q2 and original rubric/maxPoints)
    const tDetail = await env.req('GET', `/api/teacher/submissions/${subId}`, { cookie: teacher.cookie });
    assert.equal(tDetail.status, 200);
    assert.equal(tDetail.json.submission.homeworkTitle, 'Исходная работа v1');
    assert.equal(tDetail.json.submission.questions.length, 2);
    assert.equal(tDetail.json.submission.questions[1].id, 'q2');
    assert.equal(tDetail.json.submission.questions[1].rubric, 'Исходная рубрика v1');

    // Review q2 (even though q2 was deleted from live homework!) and finalize
    const revQ2 = await env.req('POST', `/api/teacher/submissions/${subId}/review`, {
      cookie: teacher.cookie,
      body: { questionId: 'q2', verdict: 'correct', points: 3, maxPoints: 3 },
    });
    assert.equal(revQ2.status, 200);

    const finRes = await env.req('POST', `/api/teacher/submissions/${subId}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'reviewed', summaryComment: 'Проверено по старой версии' },
    });
    assert.equal(finRes.status, 200);
    // q1 (2 pts) + q2 (3 pts) = 5 out of 5 (NOT 15 from edited v2!)
    assert.equal(finRes.json.submission.manualScore, 5);
    assert.equal(finRes.json.submission.maxScore, 5);

    const sDetail = await env.req('GET', `/api/submissions/${subId}`, { cookie: student.cookie });
    assert.equal(sDetail.status, 200);
    assert.equal(sDetail.json.homework.title, 'Исходная работа v1');
    assert.equal(sDetail.json.homework.questions.length, 2);
    assert.equal(sDetail.json.homework.questions[0].answer, 5);

    // OCR worker claim & complete grades extracted answer against pinned v1 (5, not 50)
    const claimRes = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'gpu-1' },
    });
    assert.equal(claimRes.status, 200);
    assert.equal(claimRes.json.job.questions.length, 2);
    const completeRes = await env.req('POST', `/api/worker/ocr/${claimRes.json.job.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'gpu-1',
        claimToken: claimRes.json.job.claimToken,
        attempt: claimRes.json.job.attempt,
        matches: [{ questionId: 'q1', writtenLabel: '1', solutionMd: 'x=5', extractedAnswer: '5', confidence: 'high', regions: [] }],
        rawPages: [],
      },
    });
    assert.equal(completeRes.status, 200);
    const afterOcr = await env.req('GET', `/api/teacher/submissions/${subId}`, { cookie: teacher.cookie });
    assert.equal(afterOcr.json.submission.ocr.matches[0].autoCheck, true);

    // Older submission missing homework_snapshot falls back cleanly to current homework
    const legacySubId = randomUUID();
    await env.sql`
      INSERT INTO submissions (id, homework_id, student_id, assignment_id, attempt_no, status, answers, results, max_score)
      VALUES (${legacySubId}, ${hwId}, ${student.user.id}, ${asgnId}, 2, 'submitted', '{"q1":50}'::jsonb, '{"q1":true}'::jsonb, 15)
    `;
    const legacyView = await env.req('GET', `/api/teacher/submissions/${legacySubId}`, { cookie: teacher.cookie });
    assert.equal(legacyView.status, 200);
    assert.equal(legacyView.json.submission.homeworkTitle, 'Переписанная работа v2');
    assert.equal(legacyView.json.submission.questions.length, 2);
    assert.equal(legacyView.json.submission.questions[1].id, 'q3');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('High #4: atomic submission+OCR rollback, idempotent submit retries, and claim-scoped OCR guards', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();

    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'OCR и идемпотентность',
        isPublic: true,
        questions: [
          { id: 'q1', type: 'number', topic: 'Числа', prompt: 'Найдите $4+4$', answer: 8 },
          { id: 'q2', type: 'open', topic: 'Числа', prompt: 'Поясните решение' },
        ],
      },
    });
    const hwId = hwRes.json.id as string;

    const asgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: hwId, maxAttempts: 1 },
    });
    const asgnId = asgnRes.json.assignment.id as string;

    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'page1.png', { type: 'image/png' }));
    fd.append('assignmentId', asgnId);
    fd.append('questionId', '');
    const upRes = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
    const attId = upRes.json.attachment.id as string;

    // 1. Atomic rollback: if OCR job enqueue fails, submission + attachment link are rolled back too
    const origEnqueue = env.app.deps.jobs.enqueueJob;
    env.app.deps.jobs.enqueueJob = async () => {
      throw new Error('simulated enqueue failure');
    };
    const failTxRes = await env.req('POST', `/api/assignments/${asgnId}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 8, q2: 'ок' }, attachmentIds: [attId] },
    });
    assert.equal(failTxRes.status, 500);
    env.app.deps.jobs.enqueueJob = origEnqueue;

    assert.equal((await env.sql`SELECT id FROM submissions WHERE assignment_id = ${asgnId}`).length, 0);
    assert.equal((await env.sql`SELECT submission_id FROM submission_attachments WHERE id = ${attId}`)[0].submission_id, null);

    // 2. Idempotent retries on /api/assignments/:id/submit (even with maxAttempts = 1 & concurrent calls)
    const idemKey = `submit-${randomUUID()}`;
    const [r1, r2] = await Promise.all([
      env.req('POST', `/api/assignments/${asgnId}/submit`, {
        cookie: student.cookie,
        headers: { 'Idempotency-Key': idemKey },
        body: { answers: { q1: 8, q2: 'Решение' }, attachmentIds: [attId] },
      }),
      env.req('POST', `/api/assignments/${asgnId}/submit`, {
        cookie: student.cookie,
        headers: { 'Idempotency-Key': idemKey },
        body: { answers: { q1: 8, q2: 'Решение' }, attachmentIds: [attId] },
      }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 201]);
    assert.equal(r1.json.submission.id, r2.json.submission.id);
    const subId = r1.json.submission.id as string;
    assert.equal((await env.sql`SELECT id FROM submissions WHERE assignment_id = ${asgnId}`).length, 1);
    assert.equal((await env.sql`SELECT id FROM submission_ocr_runs WHERE submission_id = ${subId}`).length, 1);
    assert.equal(
      Number((await env.sql`SELECT attempts FROM topic_mastery WHERE user_id = ${student.user.id} AND topic = 'Числа'`)[0].attempts),
      1,
    );

    // Public /api/submit idempotency
    const pubKey = `pub-${randomUUID()}`;
    const [p1, p2] = await Promise.all([
      env.req('POST', '/api/submit', {
        headers: { 'Idempotency-Key': pubKey },
        body: { homeworkId: hwId, answers: { q1: 8, q2: 'Публичный' } },
      }),
      env.req('POST', '/api/submit', {
        headers: { 'Idempotency-Key': pubKey },
        body: { homeworkId: hwId, answers: { q1: 8, q2: 'Публичный' } },
      }),
    ]);
    assert.deepEqual([p1.status, p2.status].sort((a, b) => a - b), [200, 201]);
    assert.equal(p1.json.submissionId, p2.json.submissionId);

    // 3. Stale OCR attempt/claim token cannot overwrite newer attempt after lock expiry
    const claim1 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-1' },
    });
    assert.equal(claim1.status, 200);
    const job1 = claim1.json.job;
    assert.ok(job1.claimToken);
    assert.equal(job1.attempt, 1);

    // Expire stale lock so worker-2 claims attempt 2
    await env.sql`UPDATE jobs SET locked_at = now() - interval '10 minutes' WHERE id = ${job1.id}`;
    const claim2 = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-2' },
    });
    assert.equal(claim2.status, 200);
    const job2 = claim2.json.job;
    assert.equal(job2.id, job1.id);
    assert.equal(job2.attempt, 2);
    assert.notEqual(job2.claimToken, job1.claimToken);

    // Stale worker-1 heartbeat / fail / complete must all get 409
    assert.equal(
      (
        await env.req('POST', `/api/worker/ocr/${job1.id}/heartbeat`, {
          bearer: OCR_SECRET,
          body: { workerId: 'worker-1', claimToken: job1.claimToken, attempt: job1.attempt },
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await env.req('POST', `/api/worker/ocr/${job1.id}/fail`, {
          bearer: OCR_SECRET,
          body: { workerId: 'worker-1', claimToken: job1.claimToken, attempt: job1.attempt, error: 'stale fail' },
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await env.req('POST', `/api/worker/ocr/${job1.id}/complete`, {
          bearer: OCR_SECRET,
          body: {
            workerId: 'worker-1',
            claimToken: job1.claimToken,
            attempt: job1.attempt,
            matches: [{ questionId: 'q1', writtenLabel: '1', solutionMd: 'STALE', extractedAnswer: '999', confidence: 'low', regions: [] }],
            rawPages: [],
          },
        })
      ).status,
      409,
    );

    // Worker-2 completes attempt 2 cleanly
    const complete2 = await env.req('POST', `/api/worker/ocr/${job2.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-2',
        claimToken: job2.claimToken,
        attempt: job2.attempt,
        matches: [{ questionId: 'q1', writtenLabel: '1', solutionMd: 'FRESH', extractedAnswer: '8', confidence: 'high', regions: [] }],
        rawPages: [],
      },
    });
    assert.equal(complete2.status, 200);

    // Even after completion, stale worker-1 cannot overwrite or fail
    assert.equal(
      (
        await env.req('POST', `/api/worker/ocr/${job1.id}/complete`, {
          bearer: OCR_SECRET,
          body: { workerId: 'worker-1', claimToken: job1.claimToken, attempt: job1.attempt, matches: [], rawPages: [] },
        })
      ).status,
      409,
    );
    const subDetail = await env.req('GET', `/api/teacher/submissions/${subId}`, { cookie: teacher.cookie });
    assert.equal(subDetail.json.submission.ocr.status, 'done');
    assert.equal(subDetail.json.submission.ocr.matches[0].solutionMd, 'FRESH');

    // 4. OCR rerun supersedes an in-flight OCR job so old worker cannot overwrite new run
    const rerun1 = await env.req('POST', `/api/teacher/submissions/${subId}/ocr/rerun`, { cookie: teacher.cookie });
    assert.equal(rerun1.status, 202);
    const oldClaim = await env.req('POST', '/api/worker/ocr/claim', {
      bearer: OCR_SECRET,
      body: { workerId: 'worker-old' },
    });
    assert.equal(oldClaim.status, 200);

    const rerun2 = await env.req('POST', `/api/teacher/submissions/${subId}/ocr/rerun`, { cookie: teacher.cookie });
    assert.equal(rerun2.status, 202);

    const lateOldComplete = await env.req('POST', `/api/worker/ocr/${oldClaim.json.job.id}/complete`, {
      bearer: OCR_SECRET,
      body: {
        workerId: 'worker-old',
        claimToken: oldClaim.json.job.claimToken,
        attempt: oldClaim.json.job.attempt,
        matches: [],
        rawPages: [],
      },
    });
    assert.equal(lateOldComplete.status, 409);

    const latestDetail = await env.req('GET', `/api/teacher/submissions/${subId}`, { cookie: teacher.cookie });
    assert.equal(latestDetail.json.submission.ocr.id, rerun2.json.ocr.id);
    assert.equal(latestDetail.json.submission.ocr.status, 'queued');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Next #3: auto-reviewed plan_items get done status and manual FSRS mastery records at most once across re-finalizes', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();

    // 1. Auto-gradable test sets linked plan_items to 'done' (not 'reviewed')
    const autoHw = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Автотест для плана',
        gradingMode: 'auto',
        allowAttachments: false,
        questions: [{ id: 'q1', type: 'number', topic: 'Дроби', prompt: 'Найдите $1 + 1$', answer: 2 }],
      },
    });
    const autoAsgn = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: autoHw.json.id },
    });
    const autoAsgnId = autoAsgn.json.assignment.id as string;

    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: {
        studentId: student.user.id,
        title: 'Учебный план',
        items: [
          { kind: 'assignment', assignmentId: autoAsgnId, title: 'Пройти автотест' },
          { kind: 'milestone', title: 'Устаревший пункт' },
        ],
      },
    });
    assert.equal(planRes.status, 201);
    const autoItemId = planRes.json.plan.items[0].id as string;
    const legacyItemId = planRes.json.plan.items[1].id as string;
    // Simulate legacy 'reviewed' row in plan_items to confirm reader normalization
    await env.sql`UPDATE plan_items SET status = 'reviewed' WHERE id = ${legacyItemId}`;

    const autoSub = await env.req('POST', `/api/assignments/${autoAsgnId}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 2 } },
    });
    assert.equal(autoSub.status, 201);
    assert.equal(autoSub.json.submission.status, 'reviewed');

    const dbPlanItem = await env.sql<{ status: string }>`SELECT status FROM plan_items WHERE id = ${autoItemId}`;
    assert.equal(dbPlanItem[0].status, 'done');

    const myPlan = await env.req('GET', '/api/me/plan', { cookie: student.cookie });
    assert.equal(myPlan.status, 200);
    const fetchedAutoItem = myPlan.json.plan.items.find((it: { id: string }) => it.id === autoItemId);
    const fetchedLegacyItem = myPlan.json.plan.items.find((it: { id: string }) => it.id === legacyItemId);
    assert.equal(fetchedAutoItem.status, 'done');
    assert.equal(fetchedLegacyItem.status, 'done');

    // 2. Manual open-question FSRS mastery records at most once across reviewed -> needs_revision -> reviewed
    const openHw = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Открытая задача для FSRS',
        questions: [{ id: 'q1', type: 'open', topic: 'Планиметрия', prompt: 'Докажите теорему', maxPoints: 2 }],
      },
    });
    const openAsgn = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: openHw.json.id },
    });
    const openSub = await env.req('POST', `/api/assignments/${openAsgn.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 'Полное доказательство' }, selfChecks: { q1: 'alone' } },
    });
    assert.equal(openSub.status, 201);
    const openSubId = openSub.json.submission.id as string;

    await env.req('POST', `/api/teacher/submissions/${openSubId}/review`, {
      cookie: teacher.cookie,
      body: { questionId: 'q1', verdict: 'correct', points: 2, maxPoints: 2 },
    });

    const fin1 = await env.req('POST', `/api/teacher/submissions/${openSubId}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'reviewed', summaryComment: 'Зачтено' },
    });
    assert.equal(fin1.status, 200);

    const mastery1 = await env.sql<{ attempts: number; correct: number }>`
      SELECT attempts, correct FROM topic_mastery WHERE user_id = ${student.user.id} AND topic = 'Планиметрия'
    `;
    assert.equal(mastery1.length, 1);
    assert.equal(Number(mastery1[0].attempts), 1);
    assert.equal(Number(mastery1[0].correct), 1);

    // Flip back to needs_revision, then back to reviewed again
    const finNeedsRev = await env.req('POST', `/api/teacher/submissions/${openSubId}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'needs_revision', summaryComment: 'Передумал, нужна поправка' },
    });
    assert.equal(finNeedsRev.status, 200);

    const fin2 = await env.req('POST', `/api/teacher/submissions/${openSubId}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'reviewed', summaryComment: 'Снова зачтено' },
    });
    assert.equal(fin2.status, 200);

    const mastery2 = await env.sql<{ attempts: number; correct: number }>`
      SELECT attempts, correct FROM topic_mastery WHERE user_id = ${student.user.id} AND topic = 'Планиметрия'
    `;
    assert.equal(Number(mastery2[0].attempts), 1);
    assert.equal(Number(mastery2[0].correct), 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('New High #1: private course lessons remain private after module or course deletion', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student, student2 } = await env.bootstrap();

    const courseRes = await env.req('POST', '/api/courses', {
      cookie: teacher.cookie,
      body: { title: 'Закрытый курс', status: 'active' },
    });
    assert.equal(courseRes.status, 201);
    const courseId = courseRes.json.course.id as string;

    const mod1Res = await env.req('POST', `/api/courses/${courseId}/modules`, {
      cookie: teacher.cookie,
      body: { title: 'Модуль 1' },
    });
    const mod2Res = await env.req('POST', `/api/courses/${courseId}/modules`, {
      cookie: teacher.cookie,
      body: { title: 'Модуль 2' },
    });
    const mod1Id = mod1Res.json.module.id as string;
    const mod2Id = mod2Res.json.module.id as string;

    const note1Res = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: { title: 'Приватный урок 1', content: 'Секрет 1', moduleId: mod1Id },
    });
    assert.equal(note1Res.status, 201);
    assert.equal(note1Res.json.note.isPublic, false);
    const note1Id = note1Res.json.note.id as string;

    const note2Res = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: { title: 'Приватный урок 2', content: 'Секрет 2', moduleId: mod2Id },
    });
    assert.equal(note2Res.status, 201);
    const note2Id = note2Res.json.note.id as string;

    // Also test an explicitly private standalone note
    const standalonePriv = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: { title: 'Черновик урока', content: 'Личный черновик', isPublic: false },
    });
    assert.equal(standalonePriv.status, 201);
    assert.equal(standalonePriv.json.note.isPublic, false);
    const standalonePrivId = standalonePriv.json.note.id as string;

    // Student 1 enrolls in course and sees note1 & note2; Student 2 & guest cannot
    assert.equal((await env.req('POST', `/api/courses/${courseId}/enroll`, { cookie: student.cookie })).status, 201);
    assert.equal((await env.req('GET', `/api/notes/${note1Id}`, { cookie: student.cookie })).status, 200);
    assert.equal((await env.req('GET', `/api/notes/${note1Id}`, { cookie: student2.cookie })).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note1Id}`)).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${standalonePrivId}`, { cookie: student.cookie })).status, 403);

    // Delete module 1 -> note1 becomes module_id = NULL, MUST remain is_public = false & inaccessible to guest and students
    const delMod = await env.req('DELETE', `/api/courses/${courseId}/modules/${mod1Id}`, {
      cookie: teacher.cookie,
    });
    assert.equal(delMod.status, 200);

    const note1Db = await env.sql<{ module_id: string | null; is_public: boolean }>`
      SELECT module_id, is_public FROM notes WHERE id = ${note1Id}
    `;
    assert.equal(note1Db[0].module_id, null);
    assert.equal(note1Db[0].is_public, false);

    assert.equal((await env.req('GET', `/api/notes/${note1Id}`)).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note1Id}`, { cookie: student.cookie })).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note1Id}`, { cookie: student2.cookie })).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note1Id}`, { cookie: teacher.cookie })).status, 200);

    const guestNotesAfterModDel = await env.req('GET', '/api/notes');
    assert.equal(guestNotesAfterModDel.json.notes.some((n: { id: string }) => n.id === note1Id), false);
    assert.equal(guestNotesAfterModDel.json.notes.some((n: { id: string }) => n.id === standalonePrivId), false);
    assert.equal(guestNotesAfterModDel.json.notes.some((n: { id: string }) => n.id === 'initial-note-01'), true);

    // Delete whole course -> note2 becomes module_id = NULL, MUST remain is_public = false & inaccessible to guest and students
    const delCourse = await env.req('DELETE', `/api/courses/${courseId}`, {
      cookie: teacher.cookie,
    });
    assert.equal(delCourse.status, 200);

    const note2Db = await env.sql<{ module_id: string | null; is_public: boolean }>`
      SELECT module_id, is_public FROM notes WHERE id = ${note2Id}
    `;
    assert.equal(note2Db[0].module_id, null);
    assert.equal(note2Db[0].is_public, false);

    assert.equal((await env.req('GET', `/api/notes/${note2Id}`)).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note2Id}`, { cookie: student.cookie })).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note2Id}`, { cookie: student2.cookie })).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${note2Id}`, { cookie: teacher.cookie })).status, 200);
  } finally {
    await env.cleanup();
  }
}, 30_000);
