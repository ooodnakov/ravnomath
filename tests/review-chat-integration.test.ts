import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { isSafeRelativeUrl } from '../server/modules/chat.ts';
import { buildChatLink, parseChatSearchParams } from '../src/platform/chat/chatFormat.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-review-chat-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    {
      body = undefined,
      cookie = '',
      bearer = '',
    }: {
      body?: unknown;
      cookie?: string;
      bearer?: string;
    } = {},
  ) {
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
    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (contentType.includes('application/json')) {
      json = await response.json().catch(() => null);
    }
    return { status: response.status, json, cookie: nextCookie };
  }

  async function bootstrapSubmission() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@revchat.local', password: 'password123', fullName: 'Админ Теста' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacher1 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@revchat.local',
        password: 'password123',
        fullName: 'Преподаватель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@revchat.local',
        password: 'password123',
        fullName: 'Преподаватель Чужой',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(sInv.status, 201);

    const student1 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@revchat.local',
        password: 'password123',
        fullName: 'Ученик Первый',
        grade: '8 класс',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student1.status, 201);

    const hwId = 'hw-revchat-1';
    const hwData = {
      title: 'Линейные уравнения',
      description: 'Контрольная работа',
      questions: [
        {
          id: 'q1',
          type: 'number',
          prompt: 'Решите $2x = 10$',
          answer: 5,
          maxPoints: 2,
          topic: 'Линейные уравнения',
        },
        {
          id: 'q2',
          type: 'open',
          prompt: 'Распишите решение $3x - 9 = 0$',
          rubric: 'Верный перенос и деление на 3',
          maxPoints: 3,
          topic: 'Линейные уравнения',
        },
      ],
    };

    await sql`
      INSERT INTO homework (id, title, data, grading_mode, allow_attachments, created_by)
      VALUES (${hwId}, ${hwData.title}, ${JSON.stringify(hwData)}::jsonb, 'mixed', true, ${teacher1.json.user.id})
    `;

    const assignRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.json.user.id,
        homeworkId: hwId,
        titleOverride: 'Линейные уравнения · Вариант 1',
        maxAttempts: 3,
      },
    });
    assert.equal(assignRes.status, 201);
    const assignmentId = String(assignRes.json.assignment.id);

    const submitRes = await req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student1.cookie,
      body: {
        answers: { q1: 5, q2: '3x = 9, x = 3' },
      },
    });
    assert.equal(submitRes.status, 201);
    const submissionId = String(submitRes.json.submission.id);

    const reviewQ2 = await req('POST', `/api/teacher/submissions/${submissionId}/review`, {
      cookie: teacher1.cookie,
      body: {
        questionId: 'q2',
        verdict: 'correct',
        points: 3,
        maxPoints: 3,
        commentMd: 'Аккуратное решение',
      },
    });
    assert.equal(reviewQ2.status, 200);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: teacher1.json.user, cookie: teacher1.cookie },
      teacher2: { user: teacher2.json.user, cookie: teacher2.cookie },
      student1: { user: student1.json.user, cookie: student1.cookie },
      homeworkId: hwId,
      assignmentId,
      submissionId,
    };
  }

  return {
    sql,
    req,
    bootstrapSubmission,
    async close() {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('finalize reviewed with sendToChat: true creates submission chat message with safe contextRef', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, student1, assignmentId, submissionId } = await env.bootstrapSubmission();

    const finRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: teacher1.cookie,
      body: {
        status: 'reviewed',
        summaryComment: 'Отлично справился со всеми уравнениями.',
        sendToChat: true,
      },
    });

    assert.equal(finRes.status, 200);
    assert.equal(finRes.json.chatSent, true);
    assert.equal(finRes.json.submission.status, 'reviewed');
    assert.equal(finRes.json.submission.manualScore, 5);
    assert.equal(finRes.json.submission.maxScore, 5);

    const rows = await env.sql`
      SELECT id, teacher_id, student_id, group_id, sender_id, body, context_ref
      FROM chat_messages
      WHERE teacher_id = ${teacher1.user.id} AND student_id = ${student1.user.id}
      ORDER BY created_at ASC
    `;
    assert.equal(rows.length, 1);

    const msg = rows[0];
    assert.equal(msg.sender_id, teacher1.user.id);
    assert.equal(msg.group_id, null);
    assert.match(String(msg.body), /Проверка работы завершена/);
    assert.match(String(msg.body), /Отлично справился со всеми уравнениями/);

    const ctx = msg.context_ref as Record<string, unknown>;
    assert.ok(ctx && typeof ctx === 'object');
    assert.equal(ctx.type, 'submission');
    assert.equal(ctx.id, submissionId);
    assert.equal(ctx.assignmentId, assignmentId);
    assert.equal(ctx.title, 'Линейные уравнения · Вариант 1');
    assert.equal(ctx.status, 'reviewed');
    assert.equal(ctx.score, 5);
    assert.equal(ctx.maxScore, 5);
    assert.equal(ctx.url, `/submission/${encodeURIComponent(submissionId)}`);
    assert.equal(isSafeRelativeUrl(ctx.url), true);
  } finally {
    await env.close();
  }
});

test('finalize needs_revision with sendToChat: true and custom chatNote uses chatNote body', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, student1, submissionId } = await env.bootstrapSubmission();

    const customNote = 'Посмотри второе уравнение — нужно проверить знак при переносе.';
    const finRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: teacher1.cookie,
      body: {
        status: 'needs_revision',
        summaryComment: 'Нужна правка в задании 2',
        sendToChat: true,
        chatNote: customNote,
      },
    });

    assert.equal(finRes.status, 200);
    assert.equal(finRes.json.chatSent, true);
    assert.equal(finRes.json.submission.status, 'needs_revision');

    const rows = await env.sql`
      SELECT body, context_ref
      FROM chat_messages
      WHERE teacher_id = ${teacher1.user.id} AND student_id = ${student1.user.id}
    `;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].body, customNote);

    const ctx = rows[0].context_ref as Record<string, unknown>;
    assert.equal(ctx.type, 'submission');
    assert.equal(ctx.id, submissionId);
    assert.equal(ctx.status, 'needs_revision');
    assert.equal(isSafeRelativeUrl(ctx.url), true);
  } finally {
    await env.close();
  }
});

test('finalize with sendToChat: false or omitted does NOT create chat messages', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, student1, submissionId } = await env.bootstrapSubmission();

    const finOmitted = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: teacher1.cookie,
      body: {
        status: 'needs_revision',
        summaryComment: 'Без отправки в чат',
      },
    });
    assert.equal(finOmitted.status, 200);
    assert.equal(finOmitted.json.chatSent, false);

    const finFalse = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: teacher1.cookie,
      body: {
        status: 'reviewed',
        summaryComment: 'Снова без чата',
        sendToChat: false,
      },
    });
    assert.equal(finFalse.status, 200);
    assert.equal(finFalse.json.chatSent, false);

    const rows = await env.sql`
      SELECT id FROM chat_messages
      WHERE teacher_id = ${teacher1.user.id} AND student_id = ${student1.user.id}
    `;
    assert.equal(rows.length, 0);
  } finally {
    await env.close();
  }
});

test('RBAC prevents unlinked teachers, students, and guests from finalizing with sendToChat', async () => {
  const env = await makeEnv();
  try {
    const { teacher2, student1, submissionId } = await env.bootstrapSubmission();

    const guestRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      body: { status: 'reviewed', sendToChat: true },
    });
    assert.equal(guestRes.status, 401);

    const studentRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: student1.cookie,
      body: { status: 'reviewed', sendToChat: true },
    });
    assert.equal(studentRes.status, 403);

    const otherTeacherRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: teacher2.cookie,
      body: { status: 'reviewed', sendToChat: true },
    });
    assert.equal(otherTeacherRes.status, 403);

    const rows = await env.sql`SELECT id FROM chat_messages`;
    assert.equal(rows.length, 0);
  } finally {
    await env.close();
  }
});

test('finalize succeeds even when chat sending cannot execute (e.g. ADMIN_SECRET without user actor)', async () => {
  const env = await makeEnv();
  try {
    const { submissionId } = await env.bootstrapSubmission();

    const finRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      bearer: ADMIN_SECRET,
      body: {
        status: 'reviewed',
        summaryComment: 'Проверено администратором',
        sendToChat: true,
      },
    });
    assert.equal(finRes.status, 200);
    assert.equal(finRes.json.submission.status, 'reviewed');
    assert.equal(finRes.json.chatSent, false);

    const rows = await env.sql`SELECT id FROM chat_messages`;
    assert.equal(rows.length, 0);
  } finally {
    await env.close();
  }
});

test('buildChatLink and parseChatSearchParams round-trip contextRefs for review, assignments, lessons, exams, and groups', () => {
  const submissionUrl = buildChatLink({
    basePath: '/teacher/messages',
    peerId: 'student-42',
    contextRef: {
      type: 'submission',
      id: 'sub-9',
      assignmentId: 'asgn-3',
      title: 'Дроби',
      status: 'reviewed',
      score: 4,
      maxScore: 5,
      url: '/submission/sub-9',
    },
  });
  const parsedSub = parseChatSearchParams(submissionUrl.slice(submissionUrl.indexOf('?')));
  assert.equal(parsedSub.peerId, 'student-42');
  assert.deepEqual(parsedSub.contextRef, {
    type: 'submission',
    id: 'sub-9',
    assignmentId: 'asgn-3',
    title: 'Дроби',
    status: 'reviewed',
    score: 4,
    maxScore: 5,
    url: '/submission/sub-9',
  });

  const assignmentUrl = buildChatLink({
    basePath: '/messages',
    contextRef: {
      type: 'assignment',
      id: 'asgn-3',
      homeworkId: 'hw-1',
      title: 'Уравнения',
      questionIndex: 2,
      questionLabel: '3б',
      url: '/assignment/asgn-3',
    },
  });
  const parsedAsgn = parseChatSearchParams(assignmentUrl.slice(assignmentUrl.indexOf('?')));
  assert.deepEqual(parsedAsgn.contextRef, {
    type: 'assignment',
    id: 'asgn-3',
    homeworkId: 'hw-1',
    title: 'Уравнения',
    questionIndex: 2,
    questionLabel: '3б',
    url: '/assignment/asgn-3',
  });

  const lessonUrl = buildChatLink({
    basePath: '/messages',
    contextRef: {
      type: 'lesson',
      id: 'linear-eq',
      slug: 'linear-eq',
      title: 'Линейные уравнения',
      topic: 'Алгебра',
      url: '/notes/linear-eq',
    },
  });
  const parsedLesson = parseChatSearchParams(lessonUrl.slice(lessonUrl.indexOf('?')));
  assert.deepEqual(parsedLesson.contextRef, {
    type: 'lesson',
    id: 'linear-eq',
    slug: 'linear-eq',
    title: 'Линейные уравнения',
    topic: 'Алгебра',
    url: '/notes/linear-eq',
  });

  const examUrl = buildChatLink({
    basePath: '/messages',
    contextRef: {
      type: 'exam_variant',
      id: 'oge:full',
      examType: 'ОГЭ',
      title: 'ОГЭ по математике · Полный вариант',
      taskNumber: 7,
      url: '/?exam=oge',
    },
  });
  const parsedExam = parseChatSearchParams(examUrl.slice(examUrl.indexOf('?')));
  assert.deepEqual(parsedExam.contextRef, {
    type: 'exam_variant',
    id: 'oge:full',
    examType: 'ОГЭ',
    title: 'ОГЭ по математике · Полный вариант',
    taskNumber: 7,
    url: '/?exam=oge',
  });

  const groupUrl = buildChatLink({
    basePath: '/teacher/messages',
    groupId: 'grp-7a',
  });
  const parsedGroup = parseChatSearchParams(groupUrl.slice(groupUrl.indexOf('?')));
  assert.equal(parsedGroup.groupId, 'grp-7a');
  assert.equal(parsedGroup.peerId, null);
});
