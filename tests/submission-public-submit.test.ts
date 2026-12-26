import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { HomeworkData } from '../lib.ts';
import { createTestEnvironment } from './helpers/app-env.ts';
import type { TestRequestOptions } from './helpers/http-types.ts';
import {
  normalizeAttachmentIds,
  prepareSubmissionGrading,
  resolveVerifiedAttachments,
  type PrepareSubmissionGradingResult,
} from '../server/modules/submission-grading.ts';
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

interface TestJson {
  ok?: boolean;
  error?: string;
  idempotent?: boolean;
  id: string;
  code: string;
  submissionId?: string;
  attachedCount?: number;
  status?: string;
  autoGraded?: boolean;
  autoScore?: number;
  maxScore?: number;
  results?: Record<string, boolean | null>;
  answers?: Record<string, unknown>;
  user: { id: string };
  attachment: { id: string; questionId?: string };
  assignment: { id: string };
  homework: {
    is_public?: boolean;
    grading_mode?: string;
    questions: Array<{ id: string; answer?: unknown }>;
  };
  submission: {
    id: string;
    status: string;
    maxScore: number;
    results?: Record<string, boolean | null>;
    answers?: Record<string, unknown>;
  };
}

async function makeEnv() {
  const env = await createTestEnvironment({ withContentFixtures: true });
  const req = (method: string, urlPath: string, opts?: TestRequestOptions) => env.req<TestJson>(method, urlPath, opts);

  async function bootstrap() {
    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@pubsub.local', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@pubsub.local',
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
        email: 'student@pubsub.local',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const student2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@pubsub.local',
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

  return { ...env, req, bootstrap };
}

function expectPrepared(result: PrepareSubmissionGradingResult) {
  if (result.error !== undefined) throw new Error(result.error);
  return result.prepared;
}

test('shared submission-grading helpers trim/dedupe attachment ids, prepare grading, score and snapshot', () => {
  assert.deepEqual(normalizeAttachmentIds([' a ', 'b', 'a', '', '   ', 7, 'b ']), ['a', 'b']);
  assert.deepEqual(normalizeAttachmentIds(undefined), []);
  assert.deepEqual(normalizeAttachmentIds('not-an-array'), []);

  const allowed = [{ id: 'b', question_id: 'q1' }];
  assert.deepEqual(resolveVerifiedAttachments(['a', 'b'], allowed), allowed);

  const autoHw: HomeworkData = {
    title: 'Авто',
    questions: [
      { id: 'a1', type: 'number', topic: 'Числа', prompt: 'Найдите 3+3', answer: 6, maxPoints: 3 },
      { id: 'a2', type: 'choice', topic: 'Числа', prompt: 'Выберите 2', options: ['1', '2'], answer: '2' },
    ],
  };
  const auto = expectPrepared(
    prepareSubmissionGrading({
      hw: autoHw,
      body: {
        answers: { a1: 6, a2: '1' },
        selfChecks: { a1: 'alone' },
        hintsOpened: ['a1', 'unknown'],
      },
      verifiedAttachments: [],
      homeworkTitle: 'Авто',
      gradingMode: 'auto',
    }),
  );
  assert.equal(auto.autoFinalized, true);
  assert.equal(auto.status, 'reviewed');
  assert.equal(auto.autoScore, 3);
  assert.equal(auto.maxScore, 4);
  assert.equal(auto.manualScore, 3);
  assert.deepEqual(auto.graded.results, { a1: true, a2: false });
  assert.deepEqual(auto.hintsOpened, ['a1']);
  assert.deepEqual(auto.selfChecks, { a1: 'alone' });
  assert.equal(auto.hwSnapshot.title, 'Авто');
  assert.equal(auto.hwSnapshot.gradingMode, 'auto');
  assert.equal(auto.questions.length, 2);

  const mixedHw: HomeworkData = {
    title: 'Смешанная',
    questions: [
      { id: 'q1', type: 'open', topic: 'Темы', prompt: 'Поясните решение' },
      { id: 'q2', type: 'number', topic: 'Темы', prompt: 'Найдите 5', answer: 5 },
    ],
  };
  const photoBacked = expectPrepared(
    prepareSubmissionGrading({
      hw: mixedHw,
      body: { answers: { q2: 5 } },
      verifiedAttachments: [{ id: 'att-1', question_id: '' }],
      homeworkTitle: 'Смешанная',
      gradingMode: 'mixed',
    }),
  );
  assert.equal(photoBacked.graded.answers.q1, '');
  assert.equal(photoBacked.graded.results.q2, true);
  assert.equal(photoBacked.autoFinalized, false);
  assert.equal(photoBacked.status, 'submitted');
  assert.equal(photoBacked.manualScore, null);

  const allSkipped = prepareSubmissionGrading({
    hw: autoHw,
    body: { answers: {}, skipped: ['a1', 'a2'] },
    verifiedAttachments: [],
    homeworkTitle: 'Авто',
    gradingMode: 'auto',
  });
  assert.equal(allSkipped.error, 'Ответьте хотя бы на одно задание перед отправкой');
  assert.equal(allSkipped.status, 400);

  const allSkippedPhoto = expectPrepared(
    prepareSubmissionGrading({
      hw: autoHw,
      body: { answers: {}, skipped: ['a1', 'a2'] },
      verifiedAttachments: [{ id: 'att-1', question_id: '' }],
      homeworkTitle: 'Авто',
      gradingMode: 'auto',
    }),
  );
  assert.equal(allSkippedPhoto.autoFinalized, false);
  assert.equal(allSkippedPhoto.status, 'submitted');

  const manual = expectPrepared(
    prepareSubmissionGrading({
      hw: autoHw,
      body: { answers: { a1: 6, a2: '2' } },
      verifiedAttachments: [],
      homeworkTitle: 'Авто',
      gradingMode: 'manual',
    }),
  );
  assert.equal(manual.autoFinalized, false);
  assert.equal(manual.status, 'submitted');
  assert.equal(manual.manualScore, null);
});

test('public /api/submit records auto-graded FSRS outcomes once for authenticated students only', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher, student } = await env.bootstrap();
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Публичный автотест',
        isPublic: true,
        gradingMode: 'auto',
        allowAttachments: false,
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Найдите 2+2', answer: 4 },
          { id: 'q2', type: 'choice', topic: 'Алгебра', prompt: 'Выберите 2', options: ['1', '2'], answer: '2' },
          { id: 'q3', type: 'number', topic: 'Геометрия', prompt: 'Найдите 3+3', answer: 6 },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id as string;
    const answers = { q1: 4, q2: '2', q3: 5 };

    // Guest: auto-finalized response preserved, no mastery rows
    const guest = await env.req('POST', '/api/submit', { body: { homeworkId, answers } });
    assert.equal(guest.status, 201);
    assert.equal(guest.json.ok, true);
    assert.equal(guest.json.status, 'reviewed');
    assert.equal(guest.json.autoGraded, true);
    assert.equal(guest.json.autoScore, 2);
    assert.equal(guest.json.maxScore, 3);
    assert.deepEqual(guest.json.results, { q1: true, q2: true, q3: false });
    assert.deepEqual(guest.json.answers, answers);
    assert.equal(guest.json.homework.questions[0].answer, 4);
    assert.equal((await env.sql`SELECT user_id FROM topic_mastery`).length, 0);

    // Guest idempotency: anonymous key (>=24 chars) replays identical payload and scopes by payload hash
    const anonKey = `anon-${randomUUID()}`;
    const anon1 = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': anonKey },
      body: { homeworkId, answers },
    });
    const anon2 = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': anonKey },
      body: { homeworkId, answers },
    });
    assert.equal(anon1.status, 201);
    assert.equal(anon2.status, 200);
    assert.equal(anon2.json.idempotent, true);
    assert.equal(anon1.json.submissionId, anon2.json.submissionId);

    const anonDifferentPayload = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': anonKey },
      body: { homeworkId, answers: { ...answers, q3: 6 } },
    });
    assert.equal(anonDifferentPayload.status, 201);
    assert.notEqual(anonDifferentPayload.json.submissionId, anon1.json.submissionId);
    assert.equal((await env.sql`SELECT user_id FROM topic_mastery`).length, 0);

    // Teacher and admin submissions never record FSRS mastery
    const asTeacher = await env.req('POST', '/api/submit', {
      cookie: teacher.cookie,
      body: { homeworkId, answers },
    });
    assert.equal(asTeacher.status, 201);
    const asAdmin = await env.req('POST', '/api/submit', {
      cookie: admin.cookie,
      body: { homeworkId, answers },
    });
    assert.equal(asAdmin.status, 201);
    assert.equal(
      (await env.sql`SELECT user_id FROM topic_mastery WHERE user_id IN (${teacher.user.id}, ${admin.user.id})`).length,
      0,
    );

    // Authenticated student: mastery recorded once across both topics
    const studentKey = `student-${randomUUID()}`;
    const studentSub = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      headers: { 'Idempotency-Key': studentKey },
      body: { homeworkId, answers },
    });
    assert.equal(studentSub.status, 201);
    const algebraRow = () =>
      env.sql<{ attempts: number; correct: number }>`
        SELECT attempts, correct FROM topic_mastery
        WHERE user_id = ${student.user.id} AND topic = 'Алгебра'
      `;
    const geometryRow = () =>
      env.sql<{ attempts: number; correct: number }>`
        SELECT attempts, correct FROM topic_mastery
        WHERE user_id = ${student.user.id} AND topic = 'Геометрия'
      `;
    assert.equal(Number((await algebraRow())[0].attempts), 2);
    assert.equal(Number((await algebraRow())[0].correct), 2);
    assert.equal(Number((await geometryRow())[0].attempts), 1);
    assert.equal(Number((await geometryRow())[0].correct), 0);
    assert.equal((await env.sql`SELECT user_id FROM topic_mastery WHERE user_id <> ${student.user.id}`).length, 0);

    // Idempotent replay returns the same submission without double-counting mastery
    const replay = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      headers: { 'Idempotency-Key': studentKey },
      body: { homeworkId, answers },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotent, true);
    assert.equal(replay.json.submissionId, studentSub.json.submissionId);
    assert.equal(Number((await algebraRow())[0].attempts), 2);
    assert.equal(Number((await geometryRow())[0].attempts), 1);

    // A fresh submission records outcomes again, matching assigned-attempt semantics
    const fresh = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      headers: { 'Idempotency-Key': `student-${randomUUID()}` },
      body: { homeworkId, answers },
    });
    assert.equal(fresh.status, 201);
    assert.equal(Number((await algebraRow())[0].attempts), 4);
    assert.equal(Number((await algebraRow())[0].correct), 4);
    assert.equal(Number((await geometryRow())[0].attempts), 2);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('public /api/submit preserves attachment privacy/scoping, allows photo-backed blanks, and enqueues OCR once', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student, student2 } = await env.bootstrap();
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Публичная работа с фото',
        isPublic: true,
        gradingMode: 'mixed',
        allowAttachments: true,
        questions: [
          { id: 'q1', type: 'open', topic: 'Темы', prompt: 'Опишите решение' },
          { id: 'q2', type: 'number', topic: 'Темы', prompt: 'Найдите 5', answer: 5 },
          { id: 'q3', type: 'number', topic: 'Темы', prompt: 'Найдите 7', answer: 7 },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id as string;

    const uploadHomeworkPhoto = async (cookie: string) => {
      const fd = new FormData();
      fd.append('file', new File([VALID_PNG], 'whole.png', { type: 'image/png' }));
      fd.append('homeworkId', homeworkId);
      const res = await env.req('POST', '/api/media/upload', { cookie, formData: fd });
      assert.equal(res.status, 201);
      return res.json.attachment as { id: string; questionId: string };
    };
    const att = await uploadHomeworkPhoto(student.cookie);

    // Anonymous submit cannot link a student's draft photo
    const anon = await env.req('POST', '/api/submit', {
      body: { homeworkId, answers: { q1: '', q2: 5, q3: 7 }, attachmentIds: [att.id] },
    });
    assert.equal(anon.status, 201);
    assert.equal(anon.json.attachedCount, 0);
    assert.equal(
      (await env.sql`SELECT submission_id FROM submission_attachments WHERE id = ${att.id}`)[0].submission_id,
      null,
    );
    assert.equal((await env.sql`SELECT id FROM submission_ocr_runs`).length, 0);

    // Another student cannot hijack the attachment
    const hijack = await env.req('POST', '/api/submit', {
      cookie: student2.cookie,
      body: { homeworkId, answers: { q1: '', q2: 5, q3: 7 }, attachmentIds: [att.id] },
    });
    assert.equal(hijack.status, 201);
    assert.equal(hijack.json.attachedCount, 0);

    // Student A submits with padded + duplicated id; omitted open q1 is satisfied by whole-work photo
    const key = `attach-${randomUUID()}`;
    const sub = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      headers: { 'Idempotency-Key': key },
      body: { homeworkId, answers: { q2: 5, q3: 6 }, attachmentIds: [` ${att.id} `, att.id] },
    });
    assert.equal(sub.status, 201);
    assert.equal(sub.json.attachedCount, 1);
    assert.equal(sub.json.status, 'submitted');
    assert.equal(sub.json.autoGraded, false);
    const subId = sub.json.submissionId as string;
    const linked = (
      await env.sql`SELECT submission_id, question_id FROM submission_attachments WHERE id = ${att.id}`
    )[0];
    assert.equal(linked.submission_id, subId);
    assert.equal(linked.question_id, '');
    assert.equal(
      (await env.sql`SELECT id FROM submission_ocr_runs WHERE submission_id = ${subId}`).length,
      1,
    );
    const masteryRow = () =>
      env.sql<{ attempts: number; correct: number }>`
        SELECT attempts, correct FROM topic_mastery
        WHERE user_id = ${student.user.id} AND topic = 'Темы'
      `;
    assert.equal(Number((await masteryRow())[0].attempts), 2);
    assert.equal(Number((await masteryRow())[0].correct), 1);

    // Replay returns the same submission without extra OCR runs or mastery increments
    const replay = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      headers: { 'Idempotency-Key': key },
      body: { homeworkId, answers: { q2: 5, q3: 6 }, attachmentIds: [` ${att.id} `, att.id] },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotent, true);
    assert.equal(replay.json.submissionId, subId);
    assert.equal(replay.json.status, 'submitted');
    assert.equal(replay.json.autoGraded, false);
    assert.equal(replay.json.attachedCount, 1);
    assert.equal((await env.sql`SELECT id FROM submission_ocr_runs`).length, 1);
    assert.equal(Number((await masteryRow())[0].attempts), 2);

    // Assignment-scoped attachments remain invisible to public submit (SQL access scope unchanged)
    const asgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId },
    });
    assert.equal(asgnRes.status, 201);
    const aFd = new FormData();
    aFd.append('file', new File([VALID_PNG], 'asgn.png', { type: 'image/png' }));
    aFd.append('assignmentId', asgnRes.json.assignment.id);
    const asgnAtt = (
      await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: aFd })
    ).json.attachment as { id: string };

    const scoped = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      body: { homeworkId, answers: { q1: '', q2: 5, q3: 7 }, attachmentIds: [asgnAtt.id] },
    });
    assert.equal(scoped.status, 201);
    assert.equal(scoped.json.attachedCount, 0);
    assert.equal(
      (await env.sql`SELECT submission_id FROM submission_attachments WHERE id = ${asgnAtt.id}`)[0].submission_id,
      null,
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('assigned submit shares trimmed/deduped attachment ids and records auto mastery once', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Назначенная смешанная работа',
        gradingMode: 'mixed',
        allowAttachments: true,
        questions: [
          { id: 'q1', type: 'open', topic: 'Темы', prompt: 'Поясните решение' },
          { id: 'q2', type: 'number', topic: 'Темы', prompt: 'Найдите 4', answer: 4, maxPoints: 2 },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id as string;

    const asgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId },
    });
    assert.equal(asgnRes.status, 201);
    const assignmentId = asgnRes.json.assignment.id as string;

    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'assigned.png', { type: 'image/png' }));
    fd.append('assignmentId', assignmentId);
    const att = (await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd })).json
      .attachment as { id: string };

    const key = `asgn-${randomUUID()}`;
    const submit = (paddedAttachmentId: string) =>
      env.req('POST', `/api/assignments/${assignmentId}/submit`, {
        cookie: student.cookie,
        headers: { 'Idempotency-Key': key },
        body: { answers: { q2: 4 }, attachmentIds: [paddedAttachmentId, paddedAttachmentId] },
      });
    const [r1, r2] = await Promise.all([submit(` ${att.id} `), submit(att.id)]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 201]);
    assert.equal(r1.json.submission.id, r2.json.submission.id);
    const subId = r1.json.submission.id as string;

    assert.equal(r1.json.submission.status, 'submitted');
    assert.equal(r1.json.submission.maxScore, 3);
    assert.equal(
      (await env.sql`SELECT submission_id FROM submission_attachments WHERE id = ${att.id}`)[0].submission_id,
      subId,
    );
    const submissionRow = (
      await env.sql`SELECT status, max_score, results, answers FROM submissions WHERE id = ${subId}`
    )[0];
    assert.equal(submissionRow.status, 'submitted');
    assert.equal(Number(submissionRow.max_score), 3);
    assert.deepEqual(submissionRow.results, { q1: null, q2: true });
    assert.equal(submissionRow.answers.q1, '');
    assert.equal((await env.sql`SELECT id FROM submission_ocr_runs WHERE submission_id = ${subId}`).length, 1);

    const subRow = (
      await env.sql`SELECT homework_snapshot FROM submissions WHERE id = ${subId}`
    )[0];
    assert.equal(subRow.homework_snapshot.title, 'Назначенная смешанная работа');
    assert.equal(subRow.homework_snapshot.gradingMode, 'mixed');

    const mastery = await env.sql<{ attempts: number; correct: number }>`
      SELECT attempts, correct FROM topic_mastery
      WHERE user_id = ${student.user.id} AND topic = 'Темы'
    `;
    assert.equal(Number(mastery[0].attempts), 1);
    assert.equal(Number(mastery[0].correct), 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);
