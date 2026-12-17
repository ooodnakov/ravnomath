import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import { enqueueDueReminders } from '../server/modules/reminders.ts';
import {
  getSavedUploadTarget,
  listUploadTargets,
  resolveUploadTarget,
  setSavedUploadTarget,
  validateAndSelectUploadTarget,
} from '../server/modules/telegram/media.ts';
import {
  buildStudentLessonReaderScreen,
  buildStudentLessonsTopicsScreen,
  buildStudentMenuScreen,
  buildStudentPlanScreen,
} from '../server/modules/telegram/student.ts';
import { checkAccess, getAccessibleLessonIds } from '../server/shared/entitlements.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000020000050001e226059b0000000049454e44ae426082',
  'hex',
);

async function setupEnv(opts: { includeBundledNotes?: boolean } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-audit-sec-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    includeBundledNotes: opts.includeBundledNotes ?? false,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    reqOpts: {
      body?: unknown;
      formData?: FormData;
      cookie?: string;
      bearer?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const headers = new Headers(reqOpts.headers || {});
    if (reqOpts.body !== undefined) headers.set('Content-Type', 'application/json');
    if (reqOpts.cookie) headers.set('Cookie', reqOpts.cookie);
    if (reqOpts.bearer) headers.set('Authorization', `Bearer ${reqOpts.bearer}`);
    const res = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body:
          reqOpts.formData !== undefined
            ? reqOpts.formData
            : reqOpts.body !== undefined
              ? JSON.stringify(reqOpts.body)
              : undefined,
      }),
    );
    const sc = res.headers.get('set-cookie') || '';
    const m = /(math_session=[^;]+)/.exec(sc);
    const cookie = m ? m[1] : reqOpts.cookie || '';
    const ct = res.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = ct.includes('application/json') ? await res.json() : null;
    return { status: res.status, json, cookie };
  }

  async function bootstrapUsers() {
    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@audit.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@audit.test',
        password: 'password123',
        fullName: 'Преподаватель',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    const studentA = await req('POST', '/api/auth/register', {
      body: {
        email: 'student-a@audit.test',
        password: 'password123',
        fullName: 'Ученик А',
        inviteCode: sInv.json.code,
      },
    });
    const studentB = await req('POST', '/api/auth/register', {
      body: {
        email: 'student-b@audit.test',
        password: 'password123',
        fullName: 'Ученик Б',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(studentA.status, 201);
    assert.equal(studentB.status, 201);

    return {
      admin: { user: admin.json.user, cookie: admin.cookie },
      teacher: { user: teacher.json.user, cookie: teacher.cookie },
      studentA: { user: studentA.json.user, cookie: studentA.cookie },
      studentB: { user: studentB.json.user, cookie: studentB.cookie },
    };
  }

  async function connectMcp(actor: { role: 'student' | 'teacher' | 'admin'; userId: string }) {
    const server = createMcpServer({
      sql,
      storage: app.deps.storage,
      jobs: app.deps.jobs,
      mcpActor: { isTutorSecret: false, role: actor.role, userId: actor.userId },
    });
    const [t1, t2] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `audit-${actor.role}`, version: '1.0.0' });
    await Promise.all([server.connect(t1), client.connect(t2)]);
    return {
      client,
      close: async () => {
        await client.close();
        await server.close();
      },
    };
  }

  return {
    db,
    sql,
    app,
    req,
    bootstrapUsers,
    connectMcp,
    cleanup: async () => {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('1. Analytics uses 0..100 mastery_score scale without *100 inflation and excludes archived assignments', async () => {
  const env = await setupEnv();
  try {
    const { teacher, studentA } = await env.bootstrapUsers();

    // Seed topic_mastery on real 0..100 scale (as produced by computeNextMasteryState)
    await env.sql`
      INSERT INTO topic_mastery (user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at)
      VALUES
        (${studentA.user.id}, 'Дроби', 5, 2, 2.0, 6.0, 42.6, now(), now() - interval '1 day'),
        (${studentA.user.id}, 'Уравнения', 6, 5, 8.0, 4.0, 78.2, now(), now() + interval '5 days')
    `;

    // Create 2 assignments and archive one
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Проверка аналитики',
        questions: [{ id: 'q1', type: 'number', prompt: '2+2', answer: 4, topic: 'Дроби' }],
      },
    });
    assert.equal(hwRes.status, 201);

    const a1 = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: studentA.user.id, homeworkId: hwRes.json.id, titleOverride: 'Активное' },
    });
    const a2 = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: studentA.user.id, homeworkId: hwRes.json.id, titleOverride: 'Архивное' },
    });
    assert.equal(a1.status, 201);
    assert.equal(a2.status, 201);
    await env.sql`UPDATE assignments SET archived_at = now() WHERE id = ${a2.json.assignment.id}`;

    const dash = await env.req('GET', '/api/me/dashboard', { cookie: studentA.cookie });
    assert.equal(dash.status, 200);
    assert.equal(dash.json.summary.todoCount, 1);
    assert.equal(dash.json.summary.avgMasteryPct, 61); // Math.round((43 + 78) / 2)
    assert.deepEqual(
      dash.json.weakTopics.map((t: { topic: string; masteryPct: number }) => [t.topic, t.masteryPct]),
      [
        ['Дроби', 43],
        ['Уравнения', 78],
      ],
    );

    const teacherAnalytics = await env.req('GET', '/api/teacher/analytics?days=30', {
      cookie: teacher.cookie,
    });
    assert.equal(teacherAnalytics.status, 200);
    const byTopic = new Map(
      teacherAnalytics.json.topTopics.map((t: { topic: string; avgMasteryPct: number }) => [
        t.topic,
        t.avgMasteryPct,
      ]),
    );
    assert.equal(byTopic.get('Дроби'), 43);
    assert.equal(byTopic.get('Уравнения'), 78);
    assert.equal(teacherAnalytics.json.studentsNeedingAttention.length, 1);
    assert.equal(teacherAnalytics.json.studentsNeedingAttention[0].avgMasteryPct, 61);
  } finally {
    await env.cleanup();
  }
});

test('2. Private standalone lessons (is_public=false) are blocked everywhere unless explicitly in study plan', async () => {
  const env = await setupEnv();
  try {
    const { teacher, studentA, studentB } = await env.bootstrapUsers();

    // Create a textbook, one public lesson, and one private standalone lesson
    const tbRes = await env.req('POST', '/api/teacher/textbooks', {
      cookie: teacher.cookie,
      body: { id: 'tb-audit', title: 'Учебник 7 класс', grade: '7' },
    });
    assert.equal(tbRes.status, 201);

    const pubNoteRes = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: {
        title: 'Публичный урок',
        topic: 'Алгебра',
        summary: 'Открытый конспект',
        content: '## Раздел 1\nТекст\n## Раздел 2\nЕщё текст',
        isPublic: true,
        textbooks: [{ textbookId: 'tb-audit', section: '§1', pages: '10-12' }],
      },
    });
    const privNoteRes = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: {
        title: 'Скрытый черновик урока',
        topic: 'Секретная тема',
        summary: 'Только для плана',
        content: '## Закрытая теория\nСЕКРЕТ_УРОКА',
        isPublic: false,
        textbooks: [{ textbookId: 'tb-audit', section: '§99', pages: '200' }],
      },
    });
    assert.equal(pubNoteRes.status, 201);
    assert.equal(privNoteRes.status, 201);
    const pubId = pubNoteRes.json.note.id as string;
    const privId = privNoteRes.json.note.id as string;

    // checkAccess & getAccessibleLessonIds deny private lesson for students
    assert.equal(
      await checkAccess({ sql: env.sql, user: studentA.user, scopeType: 'lesson', scopeId: privId }),
      false,
    );
    assert.equal(
      await checkAccess({ sql: env.sql, user: studentA.user, scopeType: 'lesson', scopeId: pubId }),
      true,
    );
    const batchBefore = await getAccessibleLessonIds({
      sql: env.sql,
      user: studentA.user,
      lessons: [
        { id: pubId, moduleId: null, isPublic: true },
        { id: privId, moduleId: null, isPublic: false },
      ],
    });
    assert.equal(batchBefore.has(pubId), true);
    assert.equal(batchBefore.has(privId), false);

    // Public/student REST /api/notes, /api/notes/:id, /api/textbooks hide private lesson
    const anonNotes = await env.req('GET', '/api/notes?slim=1');
    assert.equal(anonNotes.status, 200);
    assert.ok(!anonNotes.json.notes.some((n: { id: string }) => n.id === privId));
    const pubSlim = anonNotes.json.notes.find((n: { id: string }) => n.id === pubId);
    assert.equal(pubSlim.content, '');
    assert.equal(pubSlim.sectionCount, 2);

    assert.equal((await env.req('GET', `/api/notes/${privId}`)).status, 403);
    assert.equal((await env.req('GET', `/api/notes/${privId}`, { cookie: studentA.cookie })).status, 403);

    const anonTb = await env.req('GET', '/api/textbooks');
    assert.equal(anonTb.status, 200);
    const tbAnonLessons = anonTb.json.textbooks.find((t: { id: string }) => t.id === 'tb-audit').lessons;
    assert.deepEqual(
      tbAnonLessons.map((l: { id: string }) => l.id),
      [pubId],
    );

    const stuTb = await env.req('GET', '/api/textbooks', { cookie: studentA.cookie });
    const tbStuLessons = stuTb.json.textbooks.find((t: { id: string }) => t.id === 'tb-audit').lessons;
    assert.deepEqual(
      tbStuLessons.map((l: { id: string }) => l.id),
      [pubId],
    );

    // Teacher still sees private lesson in /api/textbooks
    const teacherTb = await env.req('GET', '/api/textbooks', { cookie: teacher.cookie });
    const tbTeacherLessons = teacherTb.json.textbooks.find((t: { id: string }) => t.id === 'tb-audit').lessons;
    assert.ok(tbTeacherLessons.some((l: { id: string }) => l.id === privId));

    // Student MCP list_lessons, get_lesson, save_my_lesson_note deny private lesson
    const mcpA = await env.connectMcp({ role: 'student', userId: studentA.user.id });
    const mcpB = await env.connectMcp({ role: 'student', userId: studentB.user.id });
    try {
      const listRes = await mcpA.client.callTool({ name: 'list_lessons', arguments: {} });
      const listedIds = ((listRes.structuredContent as { lessons: Array<{ id: string }> }).lessons || []).map(
        (l) => l.id,
      );
      assert.ok(listedIds.includes(pubId));
      assert.ok(!listedIds.includes(privId));

      const getPrivRes = await mcpA.client.callTool({ name: 'get_lesson', arguments: { id: privId } });
      assert.equal(getPrivRes.isError, true);

      const savePrivRes = await mcpA.client.callTool({
        name: 'save_my_lesson_note',
        arguments: { lesson_id: privId, content: 'Попытка записи' },
      });
      assert.equal(savePrivRes.isError, true);

      // Telegram screens also hide and deny private lesson
      const stuARow = (await env.sql`SELECT * FROM users WHERE id = ${studentA.user.id}`)[0];
      const topicsScreenBefore = await buildStudentLessonsTopicsScreen({
        sql: env.sql,
        baseUrl: 'https://math.example.test',
        user: stuARow,
        checkAccess,
      });
      assert.ok(!topicsScreenBefore.text.includes('Секретная тема'));

      const readerBefore = await buildStudentLessonReaderScreen({
        sql: env.sql,
        baseUrl: 'https://math.example.test',
        user: stuARow,
        checkAccess,
        noteId: privId,
      });
      assert.ok(readerBefore.text.includes('Доступ ограничен'));
      assert.ok(!readerBefore.text.includes('СЕКРЕТ_УРОКА'));

      // Now add the private lesson to studentA's study plan
      const planRes = await env.req('POST', '/api/teacher/plans', {
        cookie: teacher.cookie,
        body: {
          studentId: studentA.user.id,
          title: 'План А',
          items: [{ kind: 'lesson', lessonId: privId, title: 'Изучить закрытый урок' }],
        },
      });
      assert.equal(planRes.status, 201);

      // Student A now has access across REST, textbooks, MCP, Telegram; Student B is still denied!
      assert.equal(
        await checkAccess({ sql: env.sql, user: studentA.user, scopeType: 'lesson', scopeId: privId }),
        true,
      );
      assert.equal(
        await checkAccess({ sql: env.sql, user: studentB.user, scopeType: 'lesson', scopeId: privId }),
        false,
      );

      assert.equal((await env.req('GET', `/api/notes/${privId}`, { cookie: studentA.cookie })).status, 200);
      assert.equal((await env.req('GET', `/api/notes/${privId}`, { cookie: studentB.cookie })).status, 403);

      const stuATbAfter = await env.req('GET', '/api/textbooks', { cookie: studentA.cookie });
      const tbALessons = stuATbAfter.json.textbooks.find((t: { id: string }) => t.id === 'tb-audit').lessons;
      assert.ok(tbALessons.some((l: { id: string }) => l.id === privId));

      const listAfterA = await mcpA.client.callTool({ name: 'list_lessons', arguments: {} });
      assert.ok(
        (listAfterA.structuredContent as { lessons: Array<{ id: string }> }).lessons.some((l) => l.id === privId),
      );
      const getAfterA = await mcpA.client.callTool({ name: 'get_lesson', arguments: { id: privId } });
      assert.notEqual(getAfterA.isError, true);

      const saveAfterA = await mcpA.client.callTool({
        name: 'save_my_lesson_note',
        arguments: { lesson_id: privId, content: 'Заметка А' },
      });
      assert.notEqual(saveAfterA.isError, true);
      const createdNoteId = (saveAfterA.structuredContent as { note: { id: string } }).note.id;

      const readerAfterA = await buildStudentLessonReaderScreen({
        sql: env.sql,
        baseUrl: 'https://math.example.test',
        user: stuARow,
        checkAccess,
        noteId: privId,
      });
      assert.ok(readerAfterA.text.includes('СЕКРЕТ_УРОКА'));

      // Student B still denied via MCP
      const getAfterB = await mcpB.client.callTool({ name: 'get_lesson', arguments: { id: privId } });
      assert.equal(getAfterB.isError, true);

      // Revoke plan item -> updating existing lesson note via save_my_lesson_note(note_id) is also blocked
      await env.sql`DELETE FROM plan_items WHERE lesson_id = ${privId}`;
      const updateAfterRevoke = await mcpA.client.callTool({
        name: 'save_my_lesson_note',
        arguments: { note_id: createdNoteId, content: 'Правка после отзыва доступа' },
      });
      assert.equal(updateAfterRevoke.isError, true);
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  } finally {
    await env.cleanup();
  }
});

test('3. Private and prac-* homeworks are blocked in media routes and Telegram /upload targets', async () => {
  const env = await setupEnv();
  try {
    const { teacher, studentA } = await env.bootstrapUsers();

    const privHwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Закрытая работа',
        isPublic: false,
        questions: [{ id: 'q1', type: 'open', prompt: 'Решите задачу' }],
      },
    });
    const pubHwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Публичная работа',
        isPublic: true,
        questions: [{ id: 'q1', type: 'open', prompt: 'Решите задачу' }],
      },
    });
    assert.equal(privHwRes.status, 201);
    assert.equal(pubHwRes.status, 201);
    const privHwId = privHwRes.json.id as string;
    const pubHwId = pubHwRes.json.id as string;

    const pracHwId = `prac-${randomUUID().slice(0, 8)}`;
    await env.sql`
      INSERT INTO homework (id, title, data, is_public, allow_attachments)
      VALUES (${pracHwId}, 'Тренировка', ${JSON.stringify({ title: 'Тренировка', questions: [] })}::jsonb, true, true)
    `;

    // Student cannot upload, read draft, or mint QR token for private or prac-* homeworkId
    for (const blockedHwId of [privHwId, pracHwId]) {
      const fd = new FormData();
      fd.append('file', new File([VALID_PNG], 'p.png', { type: 'image/png' }));
      fd.append('homeworkId', blockedHwId);
      assert.equal(
        (await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd })).status,
        404,
      );
      assert.equal(
        (await env.req('GET', `/api/media/draft?homeworkId=${blockedHwId}`, { cookie: studentA.cookie })).status,
        404,
      );
      assert.equal(
        (
          await env.req('POST', '/api/media/qr-token', {
            cookie: studentA.cookie,
            body: { homeworkId: blockedHwId, questionId: '' },
          })
        ).status,
        404,
      );
    }

    // Public homework still works for student
    const okFd = new FormData();
    okFd.append('file', new File([VALID_PNG], 'ok.png', { type: 'image/png' }));
    okFd.append('homeworkId', pubHwId);
    assert.equal(
      (await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: okFd })).status,
      201,
    );

    // Telegram media target resolvers exclude private & prac-* homeworks
    const baseUrl = 'https://math.example.test';
    assert.equal(
      await validateAndSelectUploadTarget(env.sql, studentA.user.id, 'homework', privHwId, baseUrl),
      null,
    );
    assert.equal(
      await validateAndSelectUploadTarget(env.sql, studentA.user.id, 'homework', pracHwId, baseUrl),
      null,
    );

    // Even if a stale telegram_bot_sessions row points to private homework, getSavedUploadTarget rejects it
    await setSavedUploadTarget(env.sql, studentA.user.id, 'homework', privHwId);
    assert.equal(await getSavedUploadTarget(env.sql, studentA.user.id, baseUrl), null);

    const targets = await listUploadTargets(env.sql, studentA.user.id, baseUrl);
    assert.ok(!targets.some((t) => t.homeworkId === privHwId || t.homeworkId === pracHwId));
    assert.ok(targets.some((t) => t.homeworkId === pubHwId));

    const resolved = await resolveUploadTarget(env.sql, studentA.user.id, baseUrl);
    assert.equal(resolved?.homeworkId, pubHwId);
  } finally {
    await env.cleanup();
  }
});

test('4. Anonymous Idempotency-Key never leaks answers across mismatched submissions, and admin note sync preserves bundled notes', async () => {
  const env = await setupEnv({ includeBundledNotes: true });
  try {
    const { admin, teacher, studentA, studentB } = await env.bootstrapUsers();

    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Открытый автотест',
        isPublic: true,
        gradingMode: 'auto',
        questions: [{ id: 'q1', type: 'number', prompt: '6*7', answer: 42, topic: 'Умножение' }],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = hwRes.json.id as string;

    // 4a. Short/guessable anonymous key is ignored for replay
    const anon1 = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': 'guess-1' },
      body: { homeworkId: hwId, answers: { q1: 42 } },
    });
    assert.equal(anon1.status, 201);
    const anon2 = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': 'guess-1' },
      body: { homeworkId: hwId, answers: { q1: 1 } },
    });
    assert.equal(anon2.status, 201);
    assert.notEqual(anon2.json.submissionId, anon1.json.submissionId);
    assert.equal(anon2.json.answers.q1, 1);

    // 4b. High-entropy anonymous key replays ONLY when submitted payload matches; mismatched answers never leak
    const highEntropyKey = `anon-${randomUUID()}`;
    const legit1 = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': highEntropyKey },
      body: { homeworkId: hwId, answers: { q1: 42 } },
    });
    assert.equal(legit1.status, 201);

    const attackerMismatch = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': highEntropyKey },
      body: { homeworkId: hwId, answers: { q1: 0 } },
    });
    assert.equal(attackerMismatch.status, 201);
    assert.notEqual(attackerMismatch.json.submissionId, legit1.json.submissionId);
    assert.equal(attackerMismatch.json.answers.q1, 0);
    assert.equal(attackerMismatch.json.results.q1, false);

    // Invalid empty answers with stolen key must 400 instead of replaying legit1
    const attackerEmpty = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': highEntropyKey },
      body: { homeworkId: hwId, answers: {} },
    });
    assert.equal(attackerEmpty.status, 400);

    // Exact same retry by same anonymous caller still replays cleanly
    const legitRetry = await env.req('POST', '/api/submit', {
      headers: { 'Idempotency-Key': highEntropyKey },
      body: { homeworkId: hwId, answers: { q1: 42 } },
    });
    assert.equal(legitRetry.status, 200);
    assert.equal(legitRetry.json.submissionId, legit1.json.submissionId);

    // 4c. Authenticated users are strictly isolated per user id
    const authKey = `user-key-${randomUUID()}`;
    const authA = await env.req('POST', '/api/submit', {
      cookie: studentA.cookie,
      headers: { 'Idempotency-Key': authKey },
      body: { homeworkId: hwId, answers: { q1: 42 } },
    });
    const authB = await env.req('POST', '/api/submit', {
      cookie: studentB.cookie,
      headers: { 'Idempotency-Key': authKey },
      body: { homeworkId: hwId, answers: { q1: 7 } },
    });
    assert.equal(authA.status, 201);
    assert.equal(authB.status, 201);
    assert.notEqual(authA.json.submissionId, authB.json.submissionId);
    assert.equal(authB.json.answers.q1, 7);

    // 4d. Manual POST /api/admin/notes/sync keeps bundled triangle-altitudes note
    const bundledBefore = await env.sql`SELECT id FROM notes WHERE id = 'repo:examples/triangle-altitudes'`;
    assert.equal(bundledBefore.length, 1);
    const syncRes = await env.req('POST', '/api/admin/notes/sync', { cookie: admin.cookie });
    assert.equal(syncRes.status, 200);
    const bundledAfter = await env.sql`SELECT id FROM notes WHERE id = 'repo:examples/triangle-altitudes'`;
    assert.equal(bundledAfter.length, 1);
  } finally {
    await env.cleanup();
  }
});

test('5. Archived assignments are rejected/hidden across submit, MCP, Telegram, reminders, and plans', async () => {
  const env = await setupEnv();
  try {
    const { teacher, studentA } = await env.bootstrapUsers();

    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Работа для архивации',
        isPublic: false,
        questions: [{ id: 'q1', type: 'number', prompt: '3+3', answer: 6, topic: 'Сложение' }],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = hwRes.json.id as string;

    const dueIn12h = new Date(Date.now() + 12 * 3600_000).toISOString();
    const aArchivedRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: {
        studentId: studentA.user.id,
        homeworkId: hwId,
        titleOverride: 'Архивированное ДЗ',
        dueAt: dueIn12h,
      },
    });
    const aActiveRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: {
        studentId: studentA.user.id,
        homeworkId: hwId,
        titleOverride: 'Активное ДЗ',
        dueAt: dueIn12h,
      },
    });
    const archivedId = aArchivedRes.json.assignment.id as string;
    const activeId = aActiveRes.json.assignment.id as string;

    await env.sql`UPDATE assignments SET archived_at = now() WHERE id = ${archivedId}`;

    // Submit rejected with 404
    const submitArchived = await env.req('POST', `/api/assignments/${archivedId}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 6 } },
    });
    assert.equal(submitArchived.status, 404);

    // Plans reject attaching archived assignment (both plan create and add item)
    const createPlanBad = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: {
        studentId: studentA.user.id,
        title: 'План с архивом',
        items: [{ kind: 'assignment', assignmentId: archivedId, title: 'Шаг' }],
      },
    });
    assert.equal(createPlanBad.status, 400);

    const createPlanOk = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: { studentId: studentA.user.id, title: 'Нормальный план' },
    });
    assert.equal(createPlanOk.status, 201);
    const addItemBad = await env.req('POST', `/api/teacher/plans/${createPlanOk.json.plan.id}/items`, {
      cookie: teacher.cookie,
      body: { kind: 'assignment', assignmentId: archivedId, title: 'Архивный шаг' },
    });
    assert.equal(addItemBad.status, 400);

    // Reminders skip archived assignment and only remind about the active one
    const remRes = await enqueueDueReminders({ sql: env.sql, now: new Date() });
    assert.equal(remRes.deadlineCount, 1);
    const remLogs = await env.sql<{ ref_id: string }>`
      SELECT ref_id FROM reminder_log WHERE user_id = ${studentA.user.id} AND kind = 'deadline_24h'
    `;
    assert.deepEqual(
      remLogs.map((r) => r.ref_id),
      [activeId],
    );

    // Telegram menu, plan, and media upload targets exclude archived assignment
    const stuARow = (await env.sql`SELECT * FROM users WHERE id = ${studentA.user.id}`)[0];
    const baseUrl = 'https://math.example.test';
    const menuScreen = await buildStudentMenuScreen({ sql: env.sql, baseUrl, user: stuARow });
    assert.ok(menuScreen.text.includes('Открытые задания: <b>1</b>'));

    const planScreen = await buildStudentPlanScreen({ sql: env.sql, baseUrl, user: stuARow });
    assert.ok(planScreen.text.includes('Активное ДЗ'));
    assert.ok(!planScreen.text.includes('Архивированное ДЗ'));

    assert.equal(
      await validateAndSelectUploadTarget(env.sql, studentA.user.id, 'assignment', archivedId, baseUrl),
      null,
    );
    await setSavedUploadTarget(env.sql, studentA.user.id, 'assignment', archivedId);
    assert.equal(await getSavedUploadTarget(env.sql, studentA.user.id, baseUrl), null);
    const tgTargets = await listUploadTargets(env.sql, studentA.user.id, baseUrl);
    assert.ok(!tgTargets.some((t) => t.assignmentId === archivedId));
    assert.ok(tgTargets.some((t) => t.assignmentId === activeId));

    // Student MCP hides & rejects archived assignment
    const mcpA = await env.connectMcp({ role: 'student', userId: studentA.user.id });
    try {
      const listRes = await mcpA.client.callTool({ name: 'list_my_assignments', arguments: {} });
      const ids = (listRes.structuredContent as { assignments: Array<{ id: string }> }).assignments.map(
        (a) => a.id,
      );
      assert.deepEqual(ids, [activeId]);

      const getRes = await mcpA.client.callTool({
        name: 'get_my_assignment',
        arguments: { assignment_id: archivedId },
      });
      assert.equal(getRes.isError, true);

      const submitMcp = await mcpA.client.callTool({
        name: 'submit_my_assignment',
        arguments: {
          assignment_id: archivedId,
          answers: { q1: 6 },
          photos: [{ data_base64: VALID_PNG.toString('base64'), name: 'sol.png' }],
        },
      });
      assert.equal(submitMcp.isError, true);
    } finally {
      await mcpA.close();
    }
  } finally {
    await env.cleanup();
  }
});

test('6. Scoped plan_items hydration, transactional study plan creation, and batched attachment linking', async () => {
  const env = await setupEnv();
  try {
    const { teacher, studentA, studentB } = await env.bootstrapUsers();

    // 6a. Create plans for both students and verify hydration + MCP list scope plan_items with ANY(...)
    const pA = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: {
        studentId: studentA.user.id,
        title: 'План А',
        items: [{ kind: 'milestone', title: 'Веха А' }],
      },
    });
    const pB = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: {
        studentId: studentB.user.id,
        title: 'План Б',
        items: [{ kind: 'milestone', title: 'Веха Б' }],
      },
    });
    assert.equal(pA.status, 201);
    assert.equal(pB.status, 201);

    const myPlanA = await env.req('GET', '/api/me/plan', { cookie: studentA.cookie });
    assert.equal(myPlanA.status, 200);
    assert.equal(myPlanA.json.plan.items.length, 1);
    assert.equal(myPlanA.json.plan.items[0].title, 'Веха А');

    const mcpTeacher = await env.connectMcp({ role: 'teacher', userId: teacher.user.id });
    try {
      const mcpList = await mcpTeacher.client.callTool({
        name: 'manage_study_plan',
        arguments: { action: 'list', student_id: studentA.user.id },
      });
      assert.notEqual(mcpList.isError, true);
      const plans = (mcpList.structuredContent as { plans: Array<{ id: string; items: Array<{ title: string }> }> })
        .plans;
      assert.equal(plans.length, 1);
      assert.equal(plans[0].items.length, 1);
      assert.equal(plans[0].items[0].title, 'Веха А');
    } finally {
      await mcpTeacher.close();
    }

    // 6b. Transactional rollback: if inserting plan_items fails, study_plans row is NOT left orphaned
    const beforeCount = Number((await env.sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM study_plans`)[0].cnt);
    await env.sql`
      CREATE OR REPLACE FUNCTION fail_plan_item_trigger() RETURNS trigger AS $$
      BEGIN
        IF NEW.title = 'FORCE_TX_ROLLBACK' THEN
          RAISE EXCEPTION 'simulated plan_item failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `;
    await env.sql`
      CREATE TRIGGER trg_fail_plan_item
      BEFORE INSERT ON plan_items
      FOR EACH ROW EXECUTE FUNCTION fail_plan_item_trigger()
    `;
    try {
      const failedPlan = await env.req('POST', '/api/teacher/plans', {
        cookie: teacher.cookie,
        body: {
          studentId: studentA.user.id,
          title: 'Не должен сохраниться',
          items: [
            { kind: 'milestone', title: 'Первый шаг' },
            { kind: 'milestone', title: 'FORCE_TX_ROLLBACK' },
          ],
        },
      });
      assert.equal(failedPlan.status, 500);
      const afterCount = Number((await env.sql<{ cnt: number }>`SELECT COUNT(*)::int AS cnt FROM study_plans`)[0].cnt);
      assert.equal(afterCount, beforeCount);
    } finally {
      await env.sql`DROP TRIGGER IF EXISTS trg_fail_plan_item ON plan_items`;
      await env.sql`DROP FUNCTION IF EXISTS fail_plan_item_trigger()`;
    }

    // 6c. Batched submission_attachments linking links multiple draft photos in one submit
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Работа с несколькими фото',
        questions: [{ id: 'q1', type: 'open', prompt: 'Напишите решение' }],
      },
    });
    const asgnRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: studentA.user.id, homeworkId: hwRes.json.id },
    });
    const asgnId = asgnRes.json.assignment.id as string;

    const attIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const fd = new FormData();
      fd.append('file', new File([VALID_PNG], `page-${i}.png`, { type: 'image/png' }));
      fd.append('assignmentId', asgnId);
      fd.append('questionId', '');
      const up = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd });
      assert.equal(up.status, 201);
      attIds.push(up.json.attachment.id as string);
    }

    const subRes = await env.req('POST', `/api/assignments/${asgnId}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 'Смотрите фото' }, attachmentIds: attIds },
    });
    assert.equal(subRes.status, 201);
    const linkedRows = await env.sql<{ id: string }>`
      SELECT id FROM submission_attachments WHERE submission_id = ${subRes.json.submission.id}
    `;
    assert.equal(linkedRows.length, 3);
  } finally {
    await env.cleanup();
  }
});
