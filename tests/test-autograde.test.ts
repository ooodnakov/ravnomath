import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

interface ReqOptions {
  body?: unknown;
  formData?: FormData;
  cookie?: string;
  bearer?: string;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-autograde-'));
  const fixtures = createTestContentFixtures();

  const app = createApp({
    sql,
    isDev: false,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    notesDir: fixtures.notesDir,
    starterBankPath: fixtures.starterBankPath,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    textbooksPath: fixtures.textbooksPath,
  });

  async function req(method: string, urlPath: string, opts: ReqOptions = {}): Promise<ReqResult> {
    const headers: Record<string, string> = {};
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
      body: { email: 'admin@test.local', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@test.local',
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
        email: 'student@test.local',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const student2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@test.local',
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

  return { sql, req, bootstrap, cleanup };
}

test('auto-gradable test without attachments finalizes immediately; attachments or manual mode keep submitted', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();

    // 1. Pure test homework (auto, allowAttachments: false)
    const testHwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Быстрый тест по уравнениям',
        gradingMode: 'auto',
        allowAttachments: false,
        questions: [
          {
            id: 'q1',
            type: 'number',
            topic: 'Линейные уравнения',
            prompt: 'Решите $2x = 10$',
            answer: 5,
            solution: '$x = 10 / 2 = 5$',
          },
          {
            id: 'q2',
            type: 'choice',
            topic: 'Линейные уравнения',
            prompt: 'Выберите корень $x + 3 = 7$',
            options: ['2', '4', '6'],
            answer: '4',
          },
        ],
      },
    });
    assert.equal(testHwRes.status, 201);
    assert.equal(testHwRes.json.homework.grading_mode, 'auto');
    assert.equal(testHwRes.json.homework.allow_attachments, false);
    const testHwId: string = testHwRes.json.id;

    // Assign with showAnswersAfterReview = true
    const asgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: testHwId, showAnswersAfterReview: true },
    });
    assert.equal(asgnRes.status, 201);
    const asgnId: string = asgnRes.json.assignment.id;

    // Submit without photos -> immediately reviewed & autoGraded
    const subRes = await env.req('POST', `/api/assignments/${asgnId}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 5, q2: '2' }, skipped: [], selfChecks: {}, hintsOpened: [], attachmentIds: [] },
    });
    assert.equal(subRes.status, 201);
    assert.equal(subRes.json.submission.status, 'reviewed');
    assert.equal(subRes.json.submission.autoGraded, true);
    assert.equal(subRes.json.submission.autoScore, 1);
    assert.equal(subRes.json.submission.manualScore, 1);
    assert.equal(subRes.json.submission.maxScore, 2);
    assert.equal(subRes.json.submission.answersVisible, true);
    assert.deepEqual(subRes.json.submission.results, { q1: true, q2: false });

    const subId: string = subRes.json.submission.id;

    // Assignment status is immediately 'reviewed'
    const aRow = (await env.sql`SELECT status FROM assignments WHERE id = ${asgnId}`)[0];
    assert.equal(aRow.status, 'reviewed');

    // Does NOT clutter teacher's pending review queue
    const pendingQueue = await env.req('GET', '/api/teacher/review-queue?status=pending', {
      cookie: teacher.cookie,
    });
    assert.equal(pendingQueue.status, 200);
    assert.equal(pendingQueue.json.items.some((it: { id: string }) => it.id === subId), false);

    // Student detail view immediately exposes answers, solution, and autoGraded flag
    const detail = await env.req('GET', `/api/submissions/${subId}`, { cookie: student.cookie });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.submission.autoGraded, true);
    assert.equal(detail.json.submission.answersVisible, true);
    assert.equal(detail.json.homework.questions[0].answer, 5);
    assert.equal(detail.json.homework.questions[0].solution, '$x = 10 / 2 = 5$');

    // Mastery updated once (2 questions); re-finalizing by teacher must NOT double-count
    const mastery1 = await env.sql<{ attempts: number; correct: number }>`
      SELECT attempts, correct FROM topic_mastery WHERE user_id = ${student.user.id} AND topic = 'Линейные уравнения'
    `;
    assert.equal(mastery1.length, 1);
    assert.equal(Number(mastery1[0].attempts), 2);
    assert.equal(Number(mastery1[0].correct), 1);

    const reFin = await env.req('POST', `/api/teacher/submissions/${subId}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'reviewed', summaryComment: 'Просмотрено' },
    });
    assert.equal(reFin.status, 200);
    const mastery2 = await env.sql<{ attempts: number; correct: number }>`
      SELECT attempts, correct FROM topic_mastery WHERE user_id = ${student.user.id} AND topic = 'Линейные уравнения'
    `;
    assert.equal(Number(mastery2[0].attempts), 2);

    // 2. Hidden answers setting: auto-graded test shows score but strips answer keys & solutions
    const hiddenAsgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: testHwId, showAnswersAfterReview: false },
    });
    const hiddenSubRes = await env.req('POST', `/api/assignments/${hiddenAsgnRes.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 5, q2: '4' }, skipped: [], selfChecks: {}, hintsOpened: [], attachmentIds: [] },
    });
    assert.equal(hiddenSubRes.status, 201);
    assert.equal(hiddenSubRes.json.submission.status, 'reviewed');
    assert.equal(hiddenSubRes.json.submission.autoScore, 2);
    assert.equal(hiddenSubRes.json.submission.answersVisible, false);
    assert.equal(hiddenSubRes.json.submission.results, undefined);

    const hiddenDetail = await env.req('GET', `/api/submissions/${hiddenSubRes.json.submission.id}`, {
      cookie: student.cookie,
    });
    assert.equal(hiddenDetail.json.submission.autoScore, 2);
    assert.equal(hiddenDetail.json.submission.answersVisible, false);
    assert.equal(hiddenDetail.json.submission.results, null);
    assert.equal(JSON.stringify(hiddenDetail.json.homework).includes('"answer"'), false);
    assert.equal(JSON.stringify(hiddenDetail.json.homework).includes('"solution"'), false);

    // 3. Solution homework with auto-gradable items: with photo -> stays submitted; without photo -> auto-grades
    const solHwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Работа с фото или автопроверкой',
        gradingMode: 'mixed',
        allowAttachments: true,
        questions: [{ id: 'q1', type: 'number', prompt: 'Найдите $3 + 4$', answer: 7 }],
      },
    });
    assert.equal(solHwRes.status, 201);
    const solAsgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: solHwRes.json.id },
    });
    const solAsgnId: string = solAsgnRes.json.assignment.id;

    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'work.png', { type: 'image/png' }));
    fd.append('assignmentId', solAsgnId);
    fd.append('questionId', '');
    const upRes = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: fd });
    assert.equal(upRes.status, 201);

    const withPhotoSub = await env.req('POST', `/api/assignments/${solAsgnId}/submit`, {
      cookie: student.cookie,
      body: {
        answers: { q1: 7 },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [upRes.json.attachment.id],
      },
    });
    assert.equal(withPhotoSub.status, 201);
    assert.equal(withPhotoSub.json.submission.status, 'submitted');
    assert.equal(withPhotoSub.json.submission.autoGraded, false);
    assert.equal(withPhotoSub.json.submission.answersVisible, false);

    // 4. Explicit manual gradingMode never auto-finalizes even without photo
    const manualHwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Всегда ручная проверка',
        gradingMode: 'manual',
        allowAttachments: true,
        questions: [{ id: 'q1', type: 'number', prompt: 'Найдите $2 + 2$', answer: 4 }],
      },
    });
    assert.equal(manualHwRes.json.homework.grading_mode, 'manual');
    const manualAsgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId: manualHwRes.json.id },
    });
    const manualSub = await env.req('POST', `/api/assignments/${manualAsgnRes.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 4 }, skipped: [], selfChecks: {}, hintsOpened: [], attachmentIds: [] },
    });
    assert.equal(manualSub.status, 201);
    assert.equal(manualSub.json.submission.status, 'submitted');
    assert.equal(manualSub.json.submission.autoGraded, false);

    // 5. Private/assigned homeworks must NEVER be auto-checked or leak keys via POST /api/submit;
    //    only explicitly published public homeworks (isPublic: true) work on GET /api/homework & POST /api/submit
    const privateSubmitAttempt = await env.req('POST', '/api/submit', {
      body: { homeworkId: testHwId, answers: { q1: 5, q2: '4' }, skipped: [], selfChecks: {}, hintsOpened: [] },
    });
    assert.equal(privateSubmitAttempt.status, 404);
    const privateManualAttempt = await env.req('POST', '/api/submit', {
      body: { homeworkId: manualHwRes.json.id, answers: { q1: 4 }, skipped: [], selfChecks: {}, hintsOpened: [] },
    });
    assert.equal(privateManualAttempt.status, 404);

    const pubTestHw = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Публичный тест',
        isPublic: true,
        gradingMode: 'auto',
        allowAttachments: false,
        questions: [
          { id: 'q1', type: 'number', topic: 'Линейные уравнения', prompt: 'Решите $2x = 10$', answer: 5 },
          { id: 'q2', type: 'choice', topic: 'Линейные уравнения', prompt: 'Выберите корень $x + 3 = 7$', options: ['2', '4', '6'], answer: '4' },
        ],
      },
    });
    assert.equal(pubTestHw.status, 201);
    assert.equal(pubTestHw.json.homework.is_public, true);

    const pubManualHw = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Публичная ручная работа',
        visibility: 'public',
        gradingMode: 'manual',
        allowAttachments: true,
        questions: [{ id: 'q1', type: 'number', prompt: 'Найдите $2 + 2$', answer: 4 }],
      },
    });
    assert.equal(pubManualHw.status, 201);
    assert.equal(pubManualHw.json.homework.is_public, true);

    const pubList = await env.req('GET', '/api/homework');
    assert.equal(pubList.status, 200);
    assert.equal(pubList.json.homeworks.some((h: { id: string }) => h.id === testHwId), false);
    assert.equal(pubList.json.homeworks.some((h: { id: string }) => h.id === pubTestHw.json.id), true);

    const pubTestSub = await env.req('POST', '/api/submit', {
      body: { homeworkId: pubTestHw.json.id, answers: { q1: 5, q2: '4' }, skipped: [], selfChecks: {}, hintsOpened: [] },
    });
    assert.equal(pubTestSub.status, 201);
    assert.equal(pubTestSub.json.status, 'reviewed');
    assert.equal(pubTestSub.json.autoGraded, true);
    assert.equal(pubTestSub.json.autoScore, 2);
    assert.equal(pubTestSub.json.maxScore, 2);
    assert.deepEqual(pubTestSub.json.results, { q1: true, q2: true });
    assert.equal(pubTestSub.json.homework.questions[0].answer, 5);

    const pubManualSub = await env.req('POST', '/api/submit', {
      body: { homeworkId: pubManualHw.json.id, answers: { q1: 4 }, skipped: [], selfChecks: {}, hintsOpened: [] },
    });
    assert.equal(pubManualSub.status, 201);
    assert.equal(pubManualSub.json.status, 'submitted');
    assert.equal(pubManualSub.json.autoGraded, false);
    assert.equal(pubManualSub.json.homework, undefined);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('course module lessons, student self-enrollment, lesson mini-quiz, and off-topic feedback work end-to-end', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher, student, student2 } = await env.bootstrap();

    // Create active course, module, and linked lesson
    const courseRes = await env.req('POST', '/api/courses', {
      cookie: admin.cookie,
      body: { title: 'Математика · 6 класс', gradeRange: '6 класс', status: 'active' },
    });
    assert.equal(courseRes.status, 201);
    const courseId: string = courseRes.json.course.id;

    const modRes = await env.req('POST', `/api/courses/${courseId}/modules`, {
      cookie: admin.cookie,
      body: { title: 'Дроби и проценты', topic: 'Дроби и проценты', sortOrder: 10 },
    });
    assert.equal(modRes.status, 201);
    const moduleId: string = modRes.json.module.id;

    const lessonId = 'lesson-fractions-01';
    await env.sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order, grade, subject, source, module_id)
      VALUES (
        ${lessonId},
        'Сложение дробей',
        'Дроби и проценты',
        'Базовые правила сложения дробей',
        '## Сложение\nСложите числители при общем знаменателе.',
        10,
        6,
        'Математика',
        'manual',
        ${moduleId}
      )
    `;

    // 1. GET /api/courses for staff returns modules WITH linked notes
    const staffCourses = await env.req('GET', '/api/courses', { cookie: teacher.cookie });
    assert.equal(staffCourses.status, 200);
    const staffCourse = staffCourses.json.courses.find((c: { id: string }) => c.id === courseId);
    assert.ok(staffCourse);
    assert.equal(staffCourse.modules[0].notes.length, 1);
    assert.equal(staffCourse.modules[0].notes[0].id, lessonId);

    // 2. Before self-enrollment, student cannot access gated lesson, but sees course in catalog
    const gatedBefore = await env.req('GET', `/api/notes/${lessonId}`, { cookie: student.cookie });
    assert.equal(gatedBefore.status, 403);

    const catalogBefore = await env.req('GET', '/api/courses/catalog', { cookie: student.cookie });
    assert.equal(catalogBefore.status, 200);
    const catCourseBefore = catalogBefore.json.courses.find((c: { id: string }) => c.id === courseId);
    assert.ok(catCourseBefore);
    assert.equal(catCourseBefore.enrolled, false);
    assert.equal(catCourseBefore.totalLessonCount, 1);

    // 3. Student self-enrolls -> immediately unlocks lesson
    const enrollRes = await env.req('POST', `/api/courses/${courseId}/enroll`, {
      cookie: student.cookie,
    });
    assert.equal(enrollRes.status, 201);
    assert.equal(enrollRes.json.enrolled, true);

    const gatedAfter = await env.req('GET', `/api/notes/${lessonId}`, { cookie: student.cookie });
    assert.equal(gatedAfter.status, 200);
    assert.equal(gatedAfter.json.note.id, lessonId);

    // 4. Student marks lesson completed -> generates 4-question auto-graded mini-quiz for lesson
    const progRes = await env.req('PUT', `/api/lessons/${lessonId}/progress`, {
      cookie: student.cookie,
      body: { status: 'completed', scrollPct: 100 },
    });
    assert.equal(progRes.status, 200);
    assert.equal(progRes.json.progress.status, 'completed');

    const catalogAfterDone = await env.req('GET', '/api/courses/catalog', { cookie: student.cookie });
    const catCourseDone = catalogAfterDone.json.courses.find((c: { id: string }) => c.id === courseId);
    assert.equal(catCourseDone.enrolled, true);
    assert.equal(catCourseDone.completedLessonCount, 1);
    assert.equal(catCourseDone.modules[0].notes[0].completed, true);

    const quizRes = await env.req('POST', '/api/me/practice/generate', {
      cookie: student.cookie,
      body: { lessonId, count: 4, autoOnly: true },
    });
    assert.equal(quizRes.status, 201);
    assert.ok(quizRes.json.title.startsWith('Мини-тест: Сложение дробей'));
    assert.ok(quizRes.json.questionCount >= 3 && quizRes.json.questionCount <= 4);

    const quizHw = (
      await env.sql`SELECT grading_mode, allow_attachments, data FROM homework WHERE id = ${quizRes.json.homeworkId}`
    )[0];
    assert.equal(quizHw.grading_mode, 'auto');
    assert.equal(quizHw.allow_attachments, false);
    assert.equal(quizHw.data.practiceMeta.lessonId, lessonId);

    // 5. Student flags q1 as 'off_topic'; other student cannot flag someone else's quiz
    const forbiddenFlag = await env.req('POST', '/api/me/practice/feedback', {
      cookie: student2.cookie,
      body: { homeworkId: quizRes.json.homeworkId, questionId: 'q1', reason: 'off_topic' },
    });
    assert.equal(forbiddenFlag.status, 403);

    const flagRes = await env.req('POST', '/api/me/practice/feedback', {
      cookie: student.cookie,
      body: {
        homeworkId: quizRes.json.homeworkId,
        assignmentId: quizRes.json.assignmentId,
        questionId: 'q1',
        reason: 'off_topic',
      },
    });
    assert.equal(flagRes.status, 201);
    assert.equal(flagRes.json.recorded, true);

    // Teacher inspects practice feedback list
    const fbList = await env.req('GET', '/api/teacher/practice-feedback', {
      cookie: teacher.cookie,
    });
    assert.equal(fbList.status, 200);
    assert.equal(fbList.json.items.length, 1);
    assert.equal(fbList.json.items[0].lessonId, lessonId);
    assert.equal(fbList.json.items[0].questionId, 'q1');
    assert.equal(fbList.json.items[0].reason, 'off_topic');
    assert.ok(fbList.json.items[0].bankItemId);

    // 6. Unenroll re-locks gated lesson
    const unenrollRes = await env.req('DELETE', `/api/courses/${courseId}/enroll`, {
      cookie: student.cookie,
    });
    assert.equal(unenrollRes.status, 200);
    assert.equal(unenrollRes.json.enrolled, false);

    const gatedRelocked = await env.req('GET', `/api/notes/${lessonId}`, { cookie: student.cookie });
    assert.equal(gatedRelocked.status, 403);
  } finally {
    await env.cleanup();
  }
}, 30_000);
