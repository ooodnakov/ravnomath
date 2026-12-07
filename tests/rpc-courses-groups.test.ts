import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hc } from 'hono/client';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';
import { createApp } from '../server/app-hono.ts';
import type { CoursesRpcApp } from '../shared/contracts/courses.ts';
import type { GroupsRpcApp } from '../shared/contracts/groups.ts';
import type { LessonNotesRpcApp } from '../shared/contracts/lesson-notes.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

async function makeEnv({ isDev = false } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-rpc-courses-groups-'));
  const fixtures = createTestContentFixtures('anymath-rpc-cg-fixtures-');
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

  async function bootstrapUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@w1a.local', password: 'password123', fullName: 'Админ W1A' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacher1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@w1a.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1Reg.status, 201);

    const teacher2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@w1a.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher2Reg.status, 201);

    const s1Inv = await req('POST', '/api/teacher/invites', {
      cookie: teacher1Reg.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(s1Inv.status, 201);

    const student1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@w1a.local',
        password: 'password123',
        fullName: 'Ученик Первый',
        grade: '8 класс',
        inviteCode: s1Inv.json.code,
      },
    });
    assert.equal(student1Reg.status, 201);

    const student2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@w1a.local',
        password: 'password123',
        fullName: 'Ученик Второй',
        grade: '8 класс',
        inviteCode: s1Inv.json.code,
      },
    });
    assert.equal(student2Reg.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: teacher1Reg.json.user, cookie: teacher1Reg.cookie },
      teacher2: { user: teacher2Reg.json.user, cookie: teacher2Reg.cookie },
      student1: { user: student1Reg.json.user, cookie: student1Reg.cookie },
      student2: { user: student2Reg.json.user, cookie: student2Reg.cookie },
    };
  }

  function makeFetch(authHeaders: Record<string, string> = {}) {
    return (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      for (const [k, v] of Object.entries(authHeaders)) {
        if (!headers.has(k)) headers.set(k, v);
      }
      const reqObj =
        input instanceof Request
          ? new Request(input, { ...init, headers })
          : new Request(String(input), { ...init, headers });
      return app.fetch(reqObj);
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { db, sql, app, req, bootstrapUsers, makeFetch, cleanup };
}

test('PUT /api/courses/:id/modules/:moduleId supports full/partial updates, validation, and RBAC via hc<CoursesRpcApp>', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2, student1 } = await env.bootstrapUsers();

    const t1Client = hc<CoursesRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: teacher1.cookie }),
    });
    const t2Client = hc<CoursesRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: teacher2.cookie }),
    });
    const adminClient = hc<CoursesRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: admin.cookie }),
    });

    // Teacher 1 creates two courses and one module in each
    const c1Res = await t1Client.api.courses.$post({ json: { title: 'Алгебра 8' } });
    assert.equal(c1Res.status, 201);
    const course1Id = (await c1Res.json()).course.id;

    const c2Res = await t1Client.api.courses.$post({ json: { title: 'Алгебра 9' } });
    assert.equal(c2Res.status, 201);
    const course2Id = (await c2Res.json()).course.id;

    const m1Res = await t1Client.api.courses[':id'].modules.$post({
      param: { id: course1Id },
      json: { title: 'Исходный модуль', topic: 'Дроби', sortOrder: 10 },
    });
    assert.equal(m1Res.status, 201);
    const mod1Id = (await m1Res.json()).module.id;

    const m2Res = await t1Client.api.courses[':id'].modules.$post({
      param: { id: course2Id },
      json: { title: 'Модуль другого курса', topic: 'Функции', sortOrder: 20 },
    });
    assert.equal(m2Res.status, 201);
    const mod2Id = (await m2Res.json()).module.id;

    // 1. Happy path: update all fields via typed hc
    const fullUpd = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod1Id },
      json: { title: '  Квадратные уравнения  ', topic: '  Уравнения  ', sortOrder: 5 },
    });
    assert.equal(fullUpd.status, 200);
    const fullUpdBody = await fullUpd.json();
    assert.equal(fullUpdBody.module.id, mod1Id);
    assert.equal(fullUpdBody.module.courseId, course1Id);
    assert.equal(fullUpdBody.module.title, 'Квадратные уравнения');
    assert.equal(fullUpdBody.module.topic, 'Уравнения');
    assert.equal(fullUpdBody.module.sortOrder, 5);
    assert.equal(typeof fullUpdBody.module.createdAt, 'string');

    // 2. Partial update: only title -> topic and sortOrder stay intact
    const partialTitle = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod1Id },
      json: { title: 'Теорема Виета' },
    });
    assert.equal(partialTitle.status, 200);
    const partialTitleBody = await partialTitle.json();
    assert.equal(partialTitleBody.module.title, 'Теорема Виета');
    assert.equal(partialTitleBody.module.topic, 'Уравнения');
    assert.equal(partialTitleBody.module.sortOrder, 5);

    // Partial update: only sortOrder -> title and topic stay intact
    const partialOrder = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod1Id },
      json: { sortOrder: 25 },
    });
    assert.equal(partialOrder.status, 200);
    const partialOrderBody = await partialOrder.json();
    assert.equal(partialOrderBody.module.title, 'Теорема Виета');
    assert.equal(partialOrderBody.module.topic, 'Уравнения');
    assert.equal(partialOrderBody.module.sortOrder, 25);

    // Partial update: empty object -> keeps everything
    const noopUpd = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod1Id },
      json: {},
    });
    assert.equal(noopUpd.status, 200);
    const noopBody = await noopUpd.json();
    assert.equal(noopBody.module.title, 'Теорема Виета');
    assert.equal(noopBody.module.topic, 'Уравнения');
    assert.equal(noopBody.module.sortOrder, 25);

    // Verify persistence via GET /api/courses/:id
    const detail = await t1Client.api.courses[':id'].$get({ param: { id: course1Id } });
    assert.equal(detail.status, 200);
    const detailBody = await detail.json();
    assert.equal(detailBody.course.modules[0].title, 'Теорема Виета');
    assert.equal(detailBody.course.modules[0].topic, 'Уравнения');
    assert.equal(detailBody.course.modules[0].sortOrder, 25);

    // 3. Validation 400 checks
    const emptyTitle = await env.req('PUT', `/api/courses/${course1Id}/modules/${mod1Id}`, {
      cookie: teacher1.cookie,
      body: { title: '   ' },
    });
    assert.equal(emptyTitle.status, 400);
    assert.equal(emptyTitle.json.error, 'Укажите название модуля до 160 символов');

    const longTitle = await env.req('PUT', `/api/courses/${course1Id}/modules/${mod1Id}`, {
      cookie: teacher1.cookie,
      body: { title: 'а'.repeat(161) },
    });
    assert.equal(longTitle.status, 400);
    assert.equal(longTitle.json.error, 'Укажите название модуля до 160 символов');

    const longTopic = await env.req('PUT', `/api/courses/${course1Id}/modules/${mod1Id}`, {
      cookie: teacher1.cookie,
      body: { topic: 'б'.repeat(61) },
    });
    assert.equal(longTopic.status, 400);

    const floatOrder = await env.req('PUT', `/api/courses/${course1Id}/modules/${mod1Id}`, {
      cookie: teacher1.cookie,
      body: { sortOrder: 3.14 },
    });
    assert.equal(floatOrder.status, 400);

    // 4. RBAC: anonymous 401 and student 403 beat 400 validation
    const anonBad = await env.req('PUT', `/api/courses/${course1Id}/modules/${mod1Id}`, {
      body: { title: '' },
    });
    assert.equal(anonBad.status, 401);

    const studentBad = await env.req('PUT', `/api/courses/${course1Id}/modules/${mod1Id}`, {
      cookie: student1.cookie,
      body: { title: '' },
    });
    assert.equal(studentBad.status, 403);

    // Non-owner teacher -> 403 Нет доступа к этому курсу
    const nonOwner = await t2Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod1Id },
      json: { title: 'Чужое редактирование' },
    });
    assert.equal(nonOwner.status, 403);
    assert.equal((await nonOwner.json()).error, 'Нет доступа к этому курсу');

    // Admin can update another teacher's course module
    const adminUpd = await adminClient.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod1Id },
      json: { topic: 'Квадратные уравнения' },
    });
    assert.equal(adminUpd.status, 200);
    assert.equal((await adminUpd.json()).module.topic, 'Квадратные уравнения');

    // 5. Missing course / missing module / cross-course module -> 404
    const missingCourse = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: 'nonexistent-course', moduleId: mod1Id },
      json: { title: 'Нет курса' },
    });
    assert.equal(missingCourse.status, 404);
    assert.equal((await missingCourse.json()).error, 'Курс не найден');

    const missingMod = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: 'nonexistent-module' },
      json: { title: 'Нет модуля' },
    });
    assert.equal(missingMod.status, 404);
    assert.equal((await missingMod.json()).error, 'Модуль не найден');

    const crossCourseMod = await t1Client.api.courses[':id'].modules[':moduleId'].$put({
      param: { id: course1Id, moduleId: mod2Id },
      json: { title: 'Чужой модуль другого курса' },
    });
    assert.equal(crossCourseMod.status, 404);
    assert.equal((await crossCourseMod.json()).error, 'Модуль не найден');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('GroupsRpcApp end-to-end CRUD, membership, bulk assign, validation, and RBAC via hc<GroupsRpcApp>', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, teacher2, student1, student2 } = await env.bootstrapUsers();

    const t1Groups = hc<GroupsRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: teacher1.cookie }),
    });
    const t2Groups = hc<GroupsRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: teacher2.cookie }),
    });

    // Middleware before validator: anonymous 401 and student 403 beat invalid JSON payload 400
    assert.equal((await env.req('POST', '/api/teacher/groups', { body: { title: '' } })).status, 401);
    assert.equal(
      (await env.req('POST', '/api/teacher/groups', { cookie: student1.cookie, body: { title: '' } })).status,
      403,
    );

    // Validation 400 on create
    const badTitle = await env.req('POST', '/api/teacher/groups', {
      cookie: teacher1.cookie,
      body: { title: '   ' },
    });
    assert.equal(badTitle.status, 400);
    assert.equal(badTitle.json.error, 'Укажите название группы от 1 до 120 символов');

    // Create group with student1
    const createRes = await t1Groups.api.teacher.groups.$post({
      json: {
        title: '8А — Олимпиадная',
        description: 'Понедельник и среда',
        studentIds: [student1.user.id],
      },
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    const groupId = createdBody.group.id;
    assert.equal(createdBody.group.title, '8А — Олимпиадная');
    assert.equal(createdBody.group.description, 'Понедельник и среда');
    assert.equal(typeof createdBody.group.createdAt, 'string');
    assert.equal(createdBody.group.members.length, 1);
    assert.equal(createdBody.group.members[0].id, student1.user.id);
    assert.equal(typeof createdBody.group.members[0].addedAt, 'string');

    // List groups
    const listRes = await t1Groups.api.teacher.groups.$get();
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.groups.length, 1);
    assert.equal(listBody.groups[0].id, groupId);

    // Patch group
    const patchRes = await t1Groups.api.teacher.groups[':id'].$patch({
      param: { id: groupId },
      json: { title: '8А — Профиль', description: null },
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.group.title, '8А — Профиль');
    assert.equal(patchBody.group.description, '');

    // Add member using single studentId
    const addSingleRes = await t1Groups.api.teacher.groups[':id'].members.$post({
      param: { id: groupId },
      json: { studentId: student2.user.id },
    });
    assert.equal(addSingleRes.status, 200);
    const addSingleBody = await addSingleRes.json();
    assert.equal(addSingleBody.ok, true);
    assert.equal(addSingleBody.group.members.length, 2);

    // Empty member payload -> 400
    const badMembers = await env.req('POST', `/api/teacher/groups/${groupId}/members`, {
      cookie: teacher1.cookie,
      body: { studentIds: [] },
    });
    assert.equal(badMembers.status, 400);
    assert.equal(badMembers.json.error, 'Укажите хотя бы одного ученика');

    // Cross-teacher isolation -> 403
    const forbiddenPatch = await t2Groups.api.teacher.groups[':id'].$patch({
      param: { id: groupId },
      json: { title: 'Чужое' },
    });
    assert.equal(forbiddenPatch.status, 403);

    // Create homework and bulk assign to group via hc
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'RPC групповая работа',
        questions: [{ id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $3x = 12$', answer: 4 }],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = hwRes.json.id;

    // Invalid dueAt -> 400
    const badDue = await env.req('POST', `/api/teacher/groups/${groupId}/assign`, {
      cookie: teacher1.cookie,
      body: { homeworkId: hwId, dueAt: 'not-a-date' },
    });
    assert.equal(badDue.status, 400);
    assert.equal(badDue.json.error, 'Некорректная дата dueAt');

    const assignRes = await t1Groups.api.teacher.groups[':id'].assign.$post({
      param: { id: groupId },
      json: {
        homeworkId: hwId,
        titleOverride: 'Работа для 8А',
        dueAt: '2027-06-01T18:00:00.000Z',
        maxAttempts: 5,
        showAnswersAfterReview: false,
      },
    });
    assert.equal(assignRes.status, 201);
    const assignBody = await assignRes.json();
    assert.equal(assignBody.ok, true);
    assert.equal(assignBody.assignedCount, 2);
    assert.equal(assignBody.assignmentIds.length, 2);

    // Remove member via hc
    const removeRes = await t1Groups.api.teacher.groups[':id'].members[':studentId'].$delete({
      param: { id: groupId, studentId: student2.user.id },
    });
    assert.equal(removeRes.status, 200);
    const removeBody = await removeRes.json();
    assert.equal(removeBody.ok, true);
    assert.equal(removeBody.group.members.length, 1);

    // Delete group via hc
    const delRes = await t1Groups.api.teacher.groups[':id'].$delete({
      param: { id: groupId },
    });
    assert.equal(delRes.status, 200);
    const delBody = await delRes.json();
    assert.equal(delBody.ok, true);
    assert.equal(delBody.id, groupId);

    const afterDel = await t1Groups.api.teacher.groups.$get();
    assert.equal(afterDel.status, 200);
    assert.equal((await afterDel.json()).groups.length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('LessonNotesRpcApp end-to-end CRUD, anchor handling, and RBAC via hc<LessonNotesRpcApp>', async () => {
  const env = await makeEnv();
  try {
    const { student1, student2 } = await env.bootstrapUsers();

    const s1Notes = hc<LessonNotesRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: student1.cookie }),
    });
    const s2Notes = hc<LessonNotesRpcApp>('http://localhost', {
      fetch: env.makeFetch({ Cookie: student2.cookie }),
    });

    // Middleware before validator: anonymous 401 beats 400
    assert.equal(
      (await env.req('POST', '/api/lessons/initial-note-01/notes', { body: { content: '' } })).status,
      401,
    );
    assert.equal((await env.req('PATCH', '/api/lesson-notes/any-id', { body: { content: '' } })).status, 401);

    // Validation 400 on empty content
    const badNote = await env.req('POST', '/api/lessons/initial-note-01/notes', {
      cookie: student1.cookie,
      body: { content: '   ' },
    });
    assert.equal(badNote.status, 400);
    assert.equal(badNote.json.error, 'Текст заметки должен содержать от 1 до 5000 символов');

    // Create note with anchor (including spaces preserved in prefix/suffix and truncation over limits)
    const longPrefix = `${'P'.repeat(95)} начало `;
    const longSuffix = ` конец ${'S'.repeat(95)}`;
    const createRes = await s1Notes.api.lessons[':id'].notes.$post({
      param: { id: 'initial-note-01' },
      json: {
        content: '  Важная заметка по уроку  ',
        quote: '  Основное свойство  ',
        prefix: longPrefix,
        suffix: longSuffix,
      },
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    const noteId = createdBody.note.id;
    assert.equal(createdBody.note.noteId, 'initial-note-01');
    assert.equal(createdBody.note.content, 'Важная заметка по уроку');
    assert.equal(createdBody.note.quote, 'Основное свойство');
    assert.equal(createdBody.note.prefix, longPrefix.slice(-80));
    assert.equal(createdBody.note.suffix, longSuffix.slice(0, 80));
    assert.equal(typeof createdBody.note.createdAt, 'string');
    assert.equal(typeof createdBody.note.updatedAt, 'string');

    // List lesson notes
    const lessonListRes = await s1Notes.api.lessons[':id'].notes.$get({
      param: { id: 'initial-note-01' },
    });
    assert.equal(lessonListRes.status, 200);
    const lessonListBody = await lessonListRes.json();
    assert.equal(lessonListBody.notes.length, 1);
    assert.equal(lessonListBody.notes[0].id, noteId);

    // List all my lesson notes (includes lessonTitle & lessonTopic)
    const myListRes = await s1Notes.api.me['lesson-notes'].$get();
    assert.equal(myListRes.status, 200);
    const myListBody = await myListRes.json();
    assert.equal(myListBody.notes.length, 1);
    assert.equal(myListBody.notes[0].id, noteId);
    assert.ok(myListBody.notes[0].lessonTitle.length > 0);
    assert.equal(typeof myListBody.notes[0].lessonTopic, 'string');

    // Cross-student isolation: student2 cannot patch or delete student1's note
    const s2Patch = await s2Notes.api['lesson-notes'][':id'].$patch({
      param: { id: noteId },
      json: { content: 'Чужое редактирование' },
    });
    assert.equal(s2Patch.status, 404);

    const s2Delete = await s2Notes.api['lesson-notes'][':id'].$delete({
      param: { id: noteId },
    });
    assert.equal(s2Delete.status, 404);

    // Patch note by owner
    const patchRes = await s1Notes.api['lesson-notes'][':id'].$patch({
      param: { id: noteId },
      json: { content: 'Обновлённый текст заметки' },
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.note.content, 'Обновлённый текст заметки');
    assert.equal(patchBody.note.quote, 'Основное свойство');

    // Delete note by owner
    const delRes = await s1Notes.api['lesson-notes'][':id'].$delete({
      param: { id: noteId },
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).ok, true);

    const afterDel = await s1Notes.api.me['lesson-notes'].$get();
    assert.equal(afterDel.status, 200);
    assert.equal((await afterDel.json()).notes.length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('OpenAPI 3.1.0 schema includes canonical paths and schemas for course module PUT, groups, and lesson-notes', async () => {
  const env = await makeEnv({ isDev: true });
  try {
    const specRes = await env.req('GET', '/api/openapi.json');
    assert.equal(specRes.status, 200);
    const doc = specRes.json;
    assert.equal(doc.openapi, '3.1.0');

    const expectedPaths: Record<string, string[]> = {
      '/api/courses/{id}/modules/{moduleId}': ['put', 'delete'],
      '/api/teacher/groups': ['get', 'post'],
      '/api/teacher/groups/{id}': ['patch', 'delete'],
      '/api/teacher/groups/{id}/members': ['post'],
      '/api/teacher/groups/{id}/members/{studentId}': ['delete'],
      '/api/teacher/groups/{id}/assign': ['post'],
      '/api/me/lesson-notes': ['get'],
      '/api/lessons/{id}/notes': ['get', 'post'],
      '/api/lesson-notes/{id}': ['patch', 'delete'],
    };

    for (const [routePath, methods] of Object.entries(expectedPaths)) {
      assert.ok(doc.paths?.[routePath], `Missing OpenAPI path: ${routePath}`);
      for (const method of methods) {
        assert.ok(doc.paths[routePath][method], `Missing method ${method.toUpperCase()} on ${routePath}`);
      }
    }

    const expectedSchemas = [
      'UpdateCourseModuleBody',
      'GroupMember',
      'StudentGroup',
      'CreateGroupBody',
      'UpdateGroupBody',
      'AddGroupMembersBody',
      'BulkAssignGroupBody',
      'GroupsListResponse',
      'GroupResponse',
      'GroupMutationResponse',
      'DeleteGroupResponse',
      'BulkAssignGroupResponse',
      'LessonNote',
      'MyLessonNote',
      'CreateLessonNoteBody',
      'UpdateLessonNoteBody',
      'MyLessonNotesListResponse',
      'LessonNotesListResponse',
      'LessonNoteResponse',
    ];

    for (const schemaName of expectedSchemas) {
      assert.ok(doc.components?.schemas?.[schemaName], `Missing OpenAPI schema: ${schemaName}`);
    }
  } finally {
    await env.cleanup();
  }
}, 30_000);
