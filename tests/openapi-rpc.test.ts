import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hc } from 'hono/client';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import type { BankRpcApp } from '../shared/contracts/bank.ts';
import type { CoursesRpcApp } from '../shared/contracts/courses.ts';
import type { HomeworkRpcApp } from '../shared/contracts/homework.ts';
import type { NotesRpcApp } from '../shared/contracts/notes.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

async function makeEnv({ isDev = false } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-openapi-rpc-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev,
  });

  async function req(
    method: string,
    urlPath: string,
    {
      body = undefined,
      rawBody = undefined,
      cookie = '',
      bearer = '',
      headers: extraHeaders = {},
    }: {
      body?: unknown;
      rawBody?: string;
      cookie?: string;
      bearer?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const headers = new Headers(extraHeaders);
    if (body !== undefined && rawBody === undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookieHeader);
    const nextCookie = sessionMatch ? sessionMatch[1] : cookie;
    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    let text = '';
    if (contentType.includes('application/json')) {
      json = await response.json().catch(() => null);
    } else {
      text = await response.text();
    }
    return { status: response.status, headers: response.headers, json, text, cookie: nextCookie };
  }

  async function bootstrapUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@rpc.local', password: 'password123', fullName: 'Админ RPC' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacherReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@rpc.local',
        password: 'password123',
        fullName: 'Учитель RPC',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacherReg.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacherReg.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(sInv.status, 201);

    const studentReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@rpc.local',
        password: 'password123',
        fullName: 'Ученик RPC',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(studentReg.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher: { user: teacherReg.json.user, cookie: teacherReg.cookie },
      student: { user: studentReg.json.user, cookie: studentReg.cookie },
    };
  }

  function makeFetch(authHeaders: Record<string, string>) {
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
  }

  return { db, sql, app, req, bootstrapUsers, makeFetch, cleanup };
}

test('OpenAPI 3.1.0 schema and Scalar docs enforce production RBAC and expose migrated routes', async () => {
  const prodEnv = await makeEnv({ isDev: false });
  try {
    const { admin, teacher, student } = await prodEnv.bootstrapUsers();

    // Production RBAC: 401 anonymous, 403 student, 200 teacher/admin/ADMIN_SECRET
    assert.equal((await prodEnv.req('GET', '/api/openapi.json')).status, 401);
    assert.equal((await prodEnv.req('GET', '/api/docs')).status, 401);

    assert.equal((await prodEnv.req('GET', '/api/openapi.json', { cookie: student.cookie })).status, 403);
    assert.equal((await prodEnv.req('GET', '/api/docs', { cookie: student.cookie })).status, 403);

    const teacherSpec = await prodEnv.req('GET', '/api/openapi.json', { cookie: teacher.cookie });
    assert.equal(teacherSpec.status, 200);
    const doc = teacherSpec.json;

    assert.equal(doc.openapi, '3.1.0');
    assert.deepEqual(doc.servers, [{ url: '/' }]);
    assert.equal(doc.components?.securitySchemes?.cookieAuth?.name, 'math_session');
    assert.equal(doc.components?.securitySchemes?.bearerAuth?.scheme, 'bearer');

    for (const schemaName of [
      'AdminHomeworkRow',
      'Note',
      'QuestionBankItem',
      'Course',
      'CourseDetail',
      'CourseModule',
      'ErrorResponse',
      'OkResponse',
    ]) {
      assert.ok(doc.components?.schemas?.[schemaName], `Missing OpenAPI schema: ${schemaName}`);
    }

    const expectedPaths: Record<string, string[]> = {
      '/api/teacher/homework': ['get', 'post'],
      '/api/teacher/homework/{id}': ['put', 'delete'],
      '/api/admin/homework': ['get', 'post'],
      '/api/admin/homework/{id}': ['put', 'delete'],
      '/api/teacher/notes': ['get', 'post'],
      '/api/teacher/notes/{id}': ['put', 'delete'],
      '/api/admin/notes': ['get', 'post'],
      '/api/admin/notes/{id}': ['put', 'delete'],
      '/api/bank': ['get', 'post'],
      '/api/bank/{id}': ['put', 'delete'],
      '/api/courses': ['get', 'post'],
      '/api/courses/{id}': ['get', 'put', 'delete'],
      '/api/courses/{id}/modules': ['post'],
      '/api/courses/{id}/modules/{moduleId}': ['delete'],
    };

    for (const [routePath, methods] of Object.entries(expectedPaths)) {
      assert.ok(doc.paths?.[routePath], `Missing OpenAPI path: ${routePath}`);
      for (const method of methods) {
        assert.ok(doc.paths[routePath][method], `Missing method ${method.toUpperCase()} on ${routePath}`);
      }
    }

    // Admin cookie and ADMIN_SECRET bearer both work
    assert.equal((await prodEnv.req('GET', '/api/openapi.json', { cookie: admin.cookie })).status, 200);
    assert.equal((await prodEnv.req('GET', '/api/openapi.json', { bearer: ADMIN_SECRET })).status, 200);

    // Scalar HTML UI
    const docsRes = await prodEnv.req('GET', '/api/docs', { cookie: teacher.cookie });
    assert.equal(docsRes.status, 200);
    assert.ok(docsRes.headers.get('content-type')?.includes('text/html'));
    assert.ok(docsRes.text.includes('/api/openapi.json'));
    assert.ok(docsRes.text.includes('AnyMath API'));
  } finally {
    await prodEnv.cleanup();
  }

  // In dev mode (isDev: true), /api/openapi.json and /api/docs are accessible without auth
  const devEnv = await makeEnv({ isDev: true });
  try {
    const devSpec = await devEnv.req('GET', '/api/openapi.json');
    assert.equal(devSpec.status, 200);
    assert.equal(devSpec.json.openapi, '3.1.0');

    const devDocs = await devEnv.req('GET', '/api/docs');
    assert.equal(devDocs.status, 200);
    assert.ok(devDocs.text.includes('/api/openapi.json'));
  } finally {
    await devEnv.cleanup();
  }
}, 30_000);

test('HTTPException 400/415, middleware-before-validator RBAC, and Russian Zod 400 validation', async () => {
  const env = await makeEnv({ isDev: false });
  try {
    const { teacher, student } = await env.bootstrapUsers();

    // Middleware-before-validator RBAC: 401/403 fires before Zod 400 or mediaTypeGate 415
    assert.equal((await env.req('POST', '/api/courses', { body: {} })).status, 401);
    assert.equal((await env.req('POST', '/api/courses', { cookie: student.cookie, body: {} })).status, 403);
    assert.equal(
      (
        await env.req('POST', '/api/bank', {
          cookie: student.cookie,
          rawBody: 'not json',
          headers: { 'Content-Type': 'text/plain' },
        })
      ).status,
      403,
    );
    assert.equal((await env.req('POST', '/api/admin/notes', { cookie: teacher.cookie, body: {} })).status, 403);

    // Malformed JSON -> HTTPException(400) mapped to Russian JSON error (not 500)
    const malformed = await env.req('POST', '/api/courses', {
      cookie: teacher.cookie,
      rawBody: '{"title": ',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error, 'Некорректные данные');

    // Wrong Content-Type -> HTTPException(415) mapped to Russian JSON error (not 500)
    const wrongType = await env.req('POST', '/api/courses', {
      cookie: teacher.cookie,
      rawBody: 'title=Algebra',
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(wrongType.status, 415);
    assert.equal(wrongType.json.error, 'Ожидается Content-Type: application/json');

    // Missing Content-Type with body -> HTTPException(415)
    const missingType = await env.req('POST', '/api/bank', {
      cookie: teacher.cookie,
      rawBody: '{"topic":"Алгебра"}',
    });
    assert.equal(missingType.status, 415);
    assert.equal(missingType.json.error, 'Ожидается Content-Type: application/json');

    // Authored Russian Zod errors pass through verbatim
    const badCourse = await env.req('POST', '/api/courses', {
      cookie: teacher.cookie,
      body: { title: '   ' },
    });
    assert.equal(badCourse.status, 400);
    assert.equal(badCourse.json.error, 'Укажите название курса до 160 символов');

    const badBankDiff = await env.req('POST', '/api/bank', {
      cookie: teacher.cookie,
      body: {
        topic: 'Алгебра',
        difficulty: 9,
        question: { type: 'number', prompt: '2+2', answer: 4 },
      },
    });
    assert.equal(badBankDiff.status, 400);
    assert.equal(badBankDiff.json.error, 'Сложность должна быть целым числом от 1 до 5');

    const badNote = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: { title: 'Пустой урок', content: '   ' },
    });
    assert.equal(badNote.status, 400);
    assert.equal(badNote.json.error, 'Добавьте текст конспекта');

    // Default Zod English messages (e.g. missing required fields) are normalized to Russian
    const emptyHw = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {},
    });
    assert.equal(emptyHw.status, 400);
    assert.equal(emptyHw.json.error, 'Некорректные данные');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Typed Hono RPC hc clients execute end-to-end CRUD across homework, notes, bank, and courses', async () => {
  const env = await makeEnv({ isDev: false });
  try {
    const { teacher } = await env.bootstrapUsers();
    const teacherFetch = env.makeFetch({ Cookie: teacher.cookie });
    const adminFetch = env.makeFetch({ Authorization: `Bearer ${ADMIN_SECRET}` });

    // 1. Courses RPC
    const coursesClient = hc<CoursesRpcApp>('http://localhost', { fetch: teacherFetch });
    const createCourseRes = await coursesClient.api.courses.$post({
      json: { title: 'Геометрия 8', description: 'Базовый курс', gradeRange: '8 класс' },
    });
    assert.equal(createCourseRes.status, 201);
    const createdCourseBody = await createCourseRes.json();
    const courseId = createdCourseBody.course.id;
    assert.equal(createdCourseBody.course.title, 'Геометрия 8');
    assert.equal(typeof createdCourseBody.course.createdAt, 'string');

    const addModRes = await coursesClient.api.courses[':id'].modules.$post({
      param: { id: courseId },
      json: { title: 'Треугольники', topic: 'Геометрия', sortOrder: 10 },
    });
    assert.equal(addModRes.status, 201);
    const createdModBody = await addModRes.json();
    const moduleId = createdModBody.module.id;
    assert.equal(createdModBody.module.sortOrder, 10);

    const listCoursesRes = await coursesClient.api.courses.$get();
    assert.equal(listCoursesRes.status, 200);
    const listCoursesBody = await listCoursesRes.json();
    assert.ok(listCoursesBody.courses.some((c) => c.id === courseId && c.modules.length === 1));

    const detailCourseRes = await coursesClient.api.courses[':id'].$get({ param: { id: courseId } });
    assert.equal(detailCourseRes.status, 200);
    const detailCourseBody = await detailCourseRes.json();
    assert.equal(detailCourseBody.course.modules[0].id, moduleId);
    assert.deepEqual(detailCourseBody.course.modules[0].notes, []);

    const updCourseRes = await coursesClient.api.courses[':id'].$put({
      param: { id: courseId },
      json: { title: 'Геометрия 8 (обновлён)', status: 'draft' },
    });
    assert.equal(updCourseRes.status, 200);
    const updCourseBody = await updCourseRes.json();
    assert.equal(updCourseBody.course.title, 'Геометрия 8 (обновлён)');
    assert.equal(updCourseBody.course.status, 'draft');

    // 2. Homework RPC (teacher + admin)
    const teacherHwClient = hc<HomeworkRpcApp>('http://localhost', { fetch: teacherFetch });
    const adminHwClient = hc<HomeworkRpcApp>('http://localhost', { fetch: adminFetch });

    const pubHwRes = await teacherHwClient.api.teacher.homework.$post({
      json: {
        title: 'RPC работа',
        description: 'Проверка hc',
        moduleId,
        questions: [{ id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $2x = 6$', answer: 3 }],
      },
    });
    assert.equal(pubHwRes.status, 201);
    const pubHwBody = await pubHwRes.json();
    const hwId = pubHwBody.id;
    assert.equal(pubHwBody.homework.module_id, moduleId);
    assert.equal(pubHwBody.homework.submission_count, 0);

    const updHwRes = await teacherHwClient.api.teacher.homework[':id'].$put({
      param: { id: hwId },
      json: {
        title: 'RPC работа (смешанная)',
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $2x = 6$', answer: 3 },
          { id: 'q2', type: 'open', topic: 'Геометрия', prompt: 'Обоснуйте ответ' },
        ],
      },
    });
    assert.equal(updHwRes.status, 200);
    const updHwBody = await updHwRes.json();
    assert.equal(updHwBody.homework.grading_mode, 'mixed');
    assert.equal(updHwBody.homework.module_id, moduleId);

    const adminListHwRes = await adminHwClient.api.admin.homework.$get();
    assert.equal(adminListHwRes.status, 200);
    const adminListHwBody = await adminListHwRes.json();
    assert.ok(adminListHwBody.homeworks.some((h) => h.id === hwId));

    const delHwRes = await teacherHwClient.api.teacher.homework[':id'].$delete({ param: { id: hwId } });
    assert.equal(delHwRes.status, 200);
    const delHwBody = await delHwRes.json();
    assert.equal(delHwBody.ok, true);
    assert.equal(delHwBody.deletedSubmissions, 0);

    // 3. Notes RPC (teacher + canonical admin /:id)
    const teacherNotesClient = hc<NotesRpcApp>('http://localhost', { fetch: teacherFetch });
    const adminNotesClient = hc<NotesRpcApp>('http://localhost', { fetch: adminFetch });

    const createNoteRes = await teacherNotesClient.api.teacher.notes.$post({
      json: { title: 'RPC урок', topic: 'Дроби', summary: 'Кратко', order: 12, content: 'Текст $a+b$' },
    });
    assert.equal(createNoteRes.status, 201);
    const createdNoteBody = await createNoteRes.json();
    const noteId = createdNoteBody.note.id;
    assert.equal(createdNoteBody.note.createdBy, teacher.user.id);

    const updNoteRes = await teacherNotesClient.api.teacher.notes[':id'].$put({
      param: { id: noteId },
      json: { title: 'RPC урок (обновлён)', topic: 'Дроби', content: 'Новый текст' },
    });
    assert.equal(updNoteRes.status, 200);
    const updNoteBody = await updNoteRes.json();
    assert.equal(updNoteBody.note.order, 12);

    const delNoteRes = await teacherNotesClient.api.teacher.notes[':id'].$delete({ param: { id: noteId } });
    assert.equal(delNoteRes.status, 200);
    assert.equal((await delNoteRes.json()).ok, true);

    // Admin canonical /api/admin/notes/:id PUT & DELETE via hc
    const adminCreateNote = await adminNotesClient.api.admin.notes.$post({
      json: { title: 'Админ RPC урок', topic: 'Алгебра', content: 'Контент' },
    });
    assert.equal(adminCreateNote.status, 201);
    const adminNoteId = (await adminCreateNote.json()).note.id;

    const adminUpdNote = await adminNotesClient.api.admin.notes[':id'].$put({
      param: { id: adminNoteId },
      json: { title: 'Админ RPC урок 2', topic: 'Алгебра', content: 'Контент 2' },
    });
    assert.equal(adminUpdNote.status, 200);
    assert.equal((await adminUpdNote.json()).note.title, 'Админ RPC урок 2');

    const adminDelNote = await adminNotesClient.api.admin.notes[':id'].$delete({ param: { id: adminNoteId } });
    assert.equal(adminDelNote.status, 200);
    assert.equal((await adminDelNote.json()).ok, true);

    // 4. Question Bank RPC
    const bankClient = hc<BankRpcApp>('http://localhost', { fetch: teacherFetch });
    const createBankRes = await bankClient.api.bank.$post({
      json: {
        topic: 'Уравнения',
        difficulty: 3,
        question: { type: 'number', prompt: 'Решите $5x = 25$', answer: 5 },
      },
    });
    assert.equal(createBankRes.status, 201);
    const createdBankBody = await createBankRes.json();
    const bankId = createdBankBody.item.id;
    assert.equal(createdBankBody.item.difficulty, 3);

    const listBankRes = await bankClient.api.bank.$get({
      query: { topic: 'Уравнения', difficulty: '3', q: '25' },
    });
    assert.equal(listBankRes.status, 200);
    const listBankBody = await listBankRes.json();
    assert.equal(listBankBody.items.length, 1);
    assert.equal(listBankBody.items[0].id, bankId);

    const updBankRes = await bankClient.api.bank[':id'].$put({
      param: { id: bankId },
      json: { difficulty: 4 },
    });
    assert.equal(updBankRes.status, 200);
    assert.equal((await updBankRes.json()).item.difficulty, 4);

    const delBankRes = await bankClient.api.bank[':id'].$delete({ param: { id: bankId } });
    assert.equal(delBankRes.status, 200);
    assert.equal((await delBankRes.json()).ok, true);

    // Clean up module & course via RPC
    const delModRes = await coursesClient.api.courses[':id'].modules[':moduleId'].$delete({
      param: { id: courseId, moduleId },
    });
    assert.equal(delModRes.status, 200);
    assert.equal((await delModRes.json()).ok, true);

    const delCourseRes = await coursesClient.api.courses[':id'].$delete({ param: { id: courseId } });
    assert.equal(delCourseRes.status, 200);
    assert.equal((await delCourseRes.json()).ok, true);
  } finally {
    await env.cleanup();
  }
}, 30_000);
