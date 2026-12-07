import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hc } from 'hono/client';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';
import { createApp } from '../server/app-hono.ts';
import type { AssignmentsRpcApp } from '../shared/contracts/assignments.ts';
import type { HomeworkRpcApp } from '../shared/contracts/homework.ts';
import type { PlansRpcApp } from '../shared/contracts/plans.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

async function makeEnv({ isDev = false } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-rpc-plans-assign-'));
  const fixtures = createTestContentFixtures('anymath-rpc-pa-fixtures-');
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
      body: { email: 'admin@pa.local', password: 'password123', fullName: 'Админ PA' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacher1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@pa.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1Reg.status, 201);

    const teacher2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@pa.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher2Reg.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher1Reg.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    assert.equal(sInv.status, 201);

    const student1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@pa.local',
        password: 'password123',
        fullName: 'Ученик Первый',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student1Reg.status, 201);

    const student2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@pa.local',
        password: 'password123',
        fullName: 'Ученик Второй',
        inviteCode: sInv.json.code,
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
    fixtures.cleanup();
  }

  return { db, sql, app, req, bootstrapUsers, makeFetch, cleanup };
}

test('OpenAPI 3.1.0 exposes canonical plans & assignments routes and schemas without legacy pathless duplicates', async () => {
  const env = await makeEnv({ isDev: false });
  try {
    const { teacher1 } = await env.bootstrapUsers();
    const specRes = await env.req('GET', '/api/openapi.json', { cookie: teacher1.cookie });
    assert.equal(specRes.status, 200);
    const doc = specRes.json;
    assert.equal(doc.openapi, '3.1.0');

    for (const schemaName of [
      'PlanItemKind',
      'PlanItemStatus',
      'PlanItem',
      'StudyPlan',
      'LessonProgressStatus',
      'LessonProgress',
      'MyPlanResponse',
      'PlansListResponse',
      'PlanResponse',
      'PlanItemResponse',
      'LessonProgressResponse',
      'AssignmentStatus',
      'AssignmentSubmissionStatus',
      'Assignment',
      'StudentAssignmentItem',
      'TeacherAssignmentItem',
      'AssignmentDraftPayload',
      'AssignmentDraft',
      'AssignmentAttachment',
      'AssignmentSubmissionSummary',
      'AssignmentHomework',
      'MyAssignmentsResponse',
      'AssignmentDetailResponse',
      'TeacherAssignmentsListResponse',
      'AssignmentResponse',
      'AssignmentDraftResponse',
    ]) {
      assert.ok(doc.components?.schemas?.[schemaName], `Missing OpenAPI schema: ${schemaName}`);
    }

    const expectedPaths: Record<string, string[]> = {
      '/api/me/plan': ['get'],
      '/api/teacher/plans': ['get', 'post'],
      '/api/teacher/plans/{id}': ['put', 'delete'],
      '/api/teacher/plans/{planId}/items': ['post'],
      '/api/teacher/plans/{planId}/items/{itemId}': ['put', 'delete'],
      '/api/lessons/{id}/progress': ['get', 'put'],
      '/api/me/assignments': ['get'],
      '/api/assignments/{id}': ['get'],
      '/api/teacher/assignments': ['get', 'post'],
      '/api/teacher/assignments/{id}': ['put', 'delete'],
      '/api/assignments/{id}/draft': ['get', 'put'],
    };

    for (const [routePath, methods] of Object.entries(expectedPaths)) {
      assert.ok(doc.paths?.[routePath], `Missing OpenAPI path: ${routePath}`);
      for (const method of methods) {
        assert.ok(doc.paths[routePath][method], `Missing method ${method.toUpperCase()} on ${routePath}`);
      }
    }

    // Legacy pathless aliases must NOT be duplicated in OpenAPI spec
    assert.equal(doc.paths['/api/teacher/plans']?.put, undefined);
    assert.equal(doc.paths['/api/teacher/plans']?.delete, undefined);
    assert.equal(doc.paths['/api/teacher/plans/{planId}/items']?.put, undefined);
    assert.equal(doc.paths['/api/teacher/plans/{planId}/items']?.delete, undefined);
    assert.equal(doc.paths['/api/teacher/assignments']?.put, undefined);
    assert.equal(doc.paths['/api/teacher/assignments']?.delete, undefined);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Plans & Assignments RBAC fires before validation (401/403 before 400/415) and preserves Russian errors', async () => {
  const env = await makeEnv({ isDev: false });
  try {
    const { teacher1, teacher2, student1 } = await env.bootstrapUsers();

    // Anonymous gets 401 before 400 validation across all protected endpoints
    assert.equal((await env.req('GET', '/api/me/plan')).status, 401);
    assert.equal((await env.req('POST', '/api/teacher/plans', { body: {} })).status, 401);
    assert.equal((await env.req('PUT', '/api/teacher/plans/fake-id', { body: {} })).status, 401);
    assert.equal((await env.req('POST', '/api/teacher/plans/fake-id/items', { body: {} })).status, 401);
    assert.equal((await env.req('PUT', '/api/lessons/initial-note-01/progress', { body: { bookmarks: 'bad' } })).status, 401);
    assert.equal((await env.req('GET', '/api/me/assignments')).status, 401);
    assert.equal((await env.req('POST', '/api/teacher/assignments', { body: {} })).status, 401);
    assert.equal((await env.req('PUT', '/api/teacher/assignments/fake-id', { body: {} })).status, 401);
    assert.equal((await env.req('PUT', '/api/assignments/fake-id/draft', { rawBody: 'not-json' })).status, 401);

    // Student gets 403 before 400 or 415 on teacher endpoints
    assert.equal((await env.req('POST', '/api/teacher/plans', { cookie: student1.cookie, body: {} })).status, 403);
    assert.equal(
      (
        await env.req('POST', '/api/teacher/plans/fake-id/items', {
          cookie: student1.cookie,
          rawBody: 'plain',
          headers: { 'Content-Type': 'text/plain' },
        })
      ).status,
      403,
    );
    assert.equal((await env.req('POST', '/api/teacher/assignments', { cookie: student1.cookie, body: {} })).status, 403);
    assert.equal(
      (
        await env.req('PUT', '/api/teacher/assignments/fake-id', {
          cookie: student1.cookie,
          rawBody: 'plain',
          headers: { 'Content-Type': 'text/plain' },
        })
      ).status,
      403,
    );

    // Authored Russian validation errors pass through for authorized callers
    const badPlan = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, title: '   ' },
    });
    assert.equal(badPlan.status, 400);
    assert.equal(badPlan.json.error, 'Укажите ученика и название плана до 160 символов');

    const badAssignAttempts = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, homeworkId: 'initial-homework-01', maxAttempts: 99 },
    });
    assert.equal(badAssignAttempts.status, 400);
    assert.equal(
      badAssignAttempts.json.error,
      'Количество попыток (maxAttempts) должно быть целым числом от 1 до 50',
    );

    const badAssignDue = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, homeworkId: 'initial-homework-01', dueAt: 'not-a-date' },
    });
    assert.equal(badAssignDue.status, 400);
    assert.equal(badAssignDue.json.error, 'Некорректная дата dueAt');

    const badBookmarks = await env.req('PUT', '/api/lessons/initial-note-01/progress', {
      cookie: student1.cookie,
      body: { bookmarks: Array.from({ length: 51 }, (_, i) => `b${i}`) },
    });
    assert.equal(badBookmarks.status, 400);
    assert.equal(badBookmarks.json.error, 'Некорректный список закладок');

    // Unrelated teacher2 cannot create plan or assignment for teacher1's student1
    const unlinkedPlan = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher2.cookie,
      body: { studentId: student1.user.id, title: 'Чужой план' },
    });
    assert.equal(unlinkedPlan.status, 403);

    const unlinkedAssign = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher2.cookie,
      body: { studentId: student1.user.id, homeworkId: 'initial-homework-01' },
    });
    assert.equal(unlinkedAssign.status, 403);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Typed PlansRpcApp and AssignmentsRpcApp hc clients execute full end-to-end CRUD, sanitize homework, fire notifications, and keep legacy aliases', async () => {
  const env = await makeEnv({ isDev: false });
  try {
    const { teacher1, student1, student2 } = await env.bootstrapUsers();
    const teacherFetch = env.makeFetch({ Cookie: teacher1.cookie });
    const student1Fetch = env.makeFetch({ Cookie: student1.cookie });
    const student2Fetch = env.makeFetch({ Cookie: student2.cookie });

    const hwClient = hc<HomeworkRpcApp>('http://localhost', { fetch: teacherFetch });
    const teacherAssignClient = hc<AssignmentsRpcApp>('http://localhost', { fetch: teacherFetch });
    const student1AssignClient = hc<AssignmentsRpcApp>('http://localhost', { fetch: student1Fetch });
    const student2AssignClient = hc<AssignmentsRpcApp>('http://localhost', { fetch: student2Fetch });

    const teacherPlansClient = hc<PlansRpcApp>('http://localhost', { fetch: teacherFetch });
    const student1PlansClient = hc<PlansRpcApp>('http://localhost', { fetch: student1Fetch });

    // Create a homework containing secret answer, rubric, and modelAnswer to test sanitization
    const hwRes = await hwClient.api.teacher.homework.$post({
      json: {
        title: 'Секретная контрольная',
        description: 'Проверка санитизации и RPC',
        questions: [
          { id: 'q1', type: 'number', topic: 'Уравнения', prompt: 'Решите $3x = 12$', answer: 4 },
          {
            id: 'q2',
            type: 'open',
            topic: 'Доказательства',
            prompt: 'Объясните решение',
            rubric: 'Секретный критерий оценивания',
            modelAnswer: 'Секретное эталонное решение',
            maxPoints: 2,
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = (await hwRes.json()).id;

    // -------------------------------------------------------------------------
    // 1. AssignmentsRpcApp: create, list, update, student views, drafts, security
    // -------------------------------------------------------------------------
    const dueIso = '2027-06-15T18:00:00.000Z';
    const createAsgnRes = await teacherAssignClient.api.teacher.assignments.$post({
      json: {
        studentId: student1.user.id,
        homeworkId: hwId,
        titleOverride: 'Контрольная по уравнениям',
        dueAt: dueIso,
        maxAttempts: 4,
        showAnswersAfterReview: true,
      },
    });
    assert.equal(createAsgnRes.status, 201);
    const createdAsgnBody = await createAsgnRes.json();
    const assignmentId = createdAsgnBody.assignment.id;
    assert.equal(createdAsgnBody.assignment.title, 'Контрольная по уравнениям');
    assert.equal(createdAsgnBody.assignment.dueAt, dueIso);
    assert.equal(createdAsgnBody.assignment.maxAttempts, 4);
    assert.equal(createdAsgnBody.assignment.status, 'todo');
    assert.equal(typeof createdAsgnBody.assignment.createdAt, 'string');

    // Teacher list with and without studentId filter
    const listTeacherAsgnRes = await teacherAssignClient.api.teacher.assignments.$get({
      query: { studentId: student1.user.id },
    });
    assert.equal(listTeacherAsgnRes.status, 200);
    const listTeacherAsgnBody = await listTeacherAsgnRes.json();
    assert.equal(listTeacherAsgnBody.assignments.length, 1);
    assert.equal(listTeacherAsgnBody.assignments[0].id, assignmentId);
    assert.equal(listTeacherAsgnBody.assignments[0].studentName, 'Ученик Первый');

    // Update assignment via canonical /:id
    const updAsgnRes = await teacherAssignClient.api.teacher.assignments[':id'].$put({
      param: { id: assignmentId },
      json: { titleOverride: 'Контрольная по уравнениям (обн.)', maxAttempts: 5 },
    });
    assert.equal(updAsgnRes.status, 200);
    const updAsgnBody = await updAsgnRes.json();
    assert.equal(updAsgnBody.assignment.title, 'Контрольная по уравнениям (обн.)');
    assert.equal(updAsgnBody.assignment.maxAttempts, 5);

    // Student GET /api/me/assignments
    const myAsgnRes = await student1AssignClient.api.me.assignments.$get();
    assert.equal(myAsgnRes.status, 200);
    const myAsgnBody = await myAsgnRes.json();
    assert.equal(myAsgnBody.assignments.length, 1);
    assert.equal(myAsgnBody.assignments[0].id, assignmentId);
    assert.equal(myAsgnBody.assignments[0].questionCount, 2);
    assert.equal(myAsgnBody.assignments[0].lastSubmissionId, null);
    assert.equal(myAsgnBody.assignments[0].draftUpdatedAt, null);

    // Student GET /api/assignments/:id MUST sanitize answer, rubric, modelAnswer!
    const studentDetailRes = await student1AssignClient.api.assignments[':id'].$get({
      param: { id: assignmentId },
    });
    assert.equal(studentDetailRes.status, 200);
    const studentDetailBody = await studentDetailRes.json();
    assert.equal(studentDetailBody.assignment.id, assignmentId);
    assert.equal(studentDetailBody.assignment.attemptsUsed, 0);
    assert.equal(studentDetailBody.homework.id, hwId);
    const serializedStudentHw = JSON.stringify(studentDetailBody.homework);
    assert.equal(serializedStudentHw.includes('"answer"'), false);
    assert.equal(serializedStudentHw.includes('"rubric"'), false);
    assert.equal(serializedStudentHw.includes('"modelAnswer"'), false);
    assert.equal(serializedStudentHw.includes('Секретный критерий'), false);
    assert.equal(serializedStudentHw.includes('Секретное эталонное'), false);

    // Teacher GET /api/assignments/:id DOES see answer/rubric/modelAnswer
    const teacherDetailRes = await teacherAssignClient.api.assignments[':id'].$get({
      param: { id: assignmentId },
    });
    assert.equal(teacherDetailRes.status, 200);
    const serializedTeacherHw = JSON.stringify((await teacherDetailRes.json()).homework);
    assert.equal(serializedTeacherHw.includes('"answer":4'), true);
    assert.equal(serializedTeacherHw.includes('Секретный критерий'), true);
    assert.equal(serializedTeacherHw.includes('Секретное эталонное'), true);

    // Student2 cannot read student1's assignment or draft
    const forbiddenDetail = await student2AssignClient.api.assignments[':id'].$get({
      param: { id: assignmentId },
    });
    assert.equal(forbiddenDetail.status, 403);

    // Draft GET (empty) + PUT (flat payload + wrapped payload) + strict student-only write check
    const emptyDraftRes = await student1AssignClient.api.assignments[':id'].draft.$get({
      param: { id: assignmentId },
    });
    assert.equal(emptyDraftRes.status, 200);
    assert.deepEqual((await emptyDraftRes.json()).draft, { payload: {}, updatedAt: null });

    const teacherWriteDraft = await teacherAssignClient.api.assignments[':id'].draft.$put({
      param: { id: assignmentId },
      json: { answers: { q1: 4 } },
    });
    assert.equal(teacherWriteDraft.status, 403);

    const saveDraftRes = await student1AssignClient.api.assignments[':id'].draft.$put({
      param: { id: assignmentId },
      json: { answers: { q1: 4, q2: 'Черновик' } },
    });
    assert.equal(saveDraftRes.status, 200);
    const savedDraftBody = await saveDraftRes.json();
    assert.deepEqual(savedDraftBody.draft.payload, { answers: { q1: 4, q2: 'Черновик' } });
    assert.equal(typeof savedDraftBody.draft.updatedAt, 'string');

    // Wrapped { payload: ... } format also supported and assignment status moved todo -> in_progress
    const saveWrappedDraftRes = await student1AssignClient.api.assignments[':id'].draft.$put({
      param: { id: assignmentId },
      json: { payload: { answers: { q1: 4, q2: 'Обновлённый черновик' } } },
    });
    assert.equal(saveWrappedDraftRes.status, 200);
    assert.deepEqual((await saveWrappedDraftRes.json()).draft.payload, {
      answers: { q1: 4, q2: 'Обновлённый черновик' },
    });

    const getDraftAfter = await student1AssignClient.api.assignments[':id'].draft.$get({
      param: { id: assignmentId },
    });
    assert.equal(getDraftAfter.status, 200);
    assert.deepEqual((await getDraftAfter.json()).draft.payload, {
      answers: { q1: 4, q2: 'Обновлённый черновик' },
    });

    const myAsgnAfterDraftRes = await student1AssignClient.api.me.assignments.$get();
    assert.equal(myAsgnAfterDraftRes.status, 200);
    const myAsgnAfterDraft = await myAsgnAfterDraftRes.json();
    assert.equal(myAsgnAfterDraft.assignments[0].status, 'in_progress');
    assert.equal(typeof myAsgnAfterDraft.assignments[0].draftUpdatedAt, 'string');

    // Legacy pathless PUT /api/teacher/assignments alias still works
    const legacyUpdAsgn = await env.req('PUT', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { id: assignmentId, titleOverride: 'Через legacy PUT' },
    });
    assert.equal(legacyUpdAsgn.status, 200);
    assert.equal(legacyUpdAsgn.json.assignment.title, 'Через legacy PUT');

    // -------------------------------------------------------------------------
    // 2. PlansRpcApp: plan CRUD, item CRUD, curriculum notification hook, progress
    // -------------------------------------------------------------------------
    const createPlanRes = await teacherPlansClient.api.teacher.plans.$post({
      json: {
        studentId: student1.user.id,
        title: 'План на четверть',
        active: true,
        items: [
          { kind: 'lesson', lessonId: 'initial-note-01', title: 'Изучить конспект 1', sortOrder: 10 },
          { kind: 'assignment', assignmentId, title: 'Выполнить контрольную', sortOrder: 20 },
        ],
      },
    });
    assert.equal(createPlanRes.status, 201);
    const createdPlanBody = await createPlanRes.json();
    const planId = createdPlanBody.plan.id;
    assert.equal(createdPlanBody.plan.title, 'План на четверть');
    assert.equal(createdPlanBody.plan.items.length, 2);
    assert.equal(typeof createdPlanBody.plan.createdAt, 'string');

    // List teacher plans filtered by studentId
    const listPlansRes = await teacherPlansClient.api.teacher.plans.$get({
      query: { studentId: student1.user.id },
    });
    assert.equal(listPlansRes.status, 200);
    const listPlansBody = await listPlansRes.json();
    assert.equal(listPlansBody.plans.length, 1);
    assert.equal(listPlansBody.plans[0].id, planId);

    // Update plan via canonical /:id
    const updPlanRes = await teacherPlansClient.api.teacher.plans[':id'].$put({
      param: { id: planId },
      json: { title: 'План на четверть (обн.)', active: true },
    });
    assert.equal(updPlanRes.status, 200);
    assert.equal((await updPlanRes.json()).plan.title, 'План на четверть (обн.)');

    // Add plan item via canonical /:planId/items and verify curriculum.ts notification hook fires
    const createItemRes = await teacherPlansClient.api.teacher.plans[':planId'].items.$post({
      param: { planId },
      json: {
        kind: 'milestone',
        title: 'Промежуточный рубеж',
        dueAt: dueIso,
        sortOrder: 30,
        status: 'todo',
      },
    });
    assert.equal(createItemRes.status, 201);
    const createdItemBody = await createItemRes.json();
    const milestoneItemId = createdItemBody.item.id;
    assert.equal(createdItemBody.item.title, 'Промежуточный рубеж');
    assert.equal(createdItemBody.item.dueAt, dueIso);

    const planNotifs = await env.sql`
      SELECT kind, title, body, payload
      FROM notifications
      WHERE user_id = ${student1.user.id} AND kind = 'plan_updated'
    `;
    assert.equal(planNotifs.length, 1);
    assert.equal(planNotifs[0].title, 'Обновлён учебный план');
    assert.equal(planNotifs[0].body, 'Промежуточный рубеж');
    assert.equal(planNotifs[0].payload?.itemId, milestoneItemId);

    // Update plan item via canonical /:planId/items/:itemId
    const updItemRes = await teacherPlansClient.api.teacher.plans[':planId'].items[':itemId'].$put({
      param: { planId, itemId: milestoneItemId },
      json: { title: 'Промежуточный рубеж (готов)', status: 'in_progress', sortOrder: 25 },
    });
    assert.equal(updItemRes.status, 200);
    const updItemBody = await updItemRes.json();
    assert.equal(updItemBody.item.title, 'Промежуточный рубеж (готов)');
    assert.equal(updItemBody.item.status, 'in_progress');
    assert.equal(updItemBody.item.sortOrder, 25);

    // Student GET /api/me/plan
    const myPlanRes = await student1PlansClient.api.me.plan.$get();
    assert.equal(myPlanRes.status, 200);
    const myPlanBody = await myPlanRes.json();
    assert.ok(myPlanBody.plan);
    assert.equal(myPlanBody.plan.id, planId);
    assert.equal(myPlanBody.plan.items.length, 3);
    assert.equal(myPlanBody.plans.length, 1);

    // Lesson progress GET (unread) -> PUT (completed + bookmarks) -> verifies lesson plan item marked done
    const initProgRes = await student1PlansClient.api.lessons[':id'].progress.$get({
      param: { id: 'initial-note-01' },
    });
    assert.equal(initProgRes.status, 200);
    const initProgBody = await initProgRes.json();
    assert.equal(initProgBody.progress.status, 'unread');
    assert.equal(initProgBody.progress.scrollPct, 0);
    assert.equal(initProgBody.progress.completedAt, null);

    const updProgRes = await student1PlansClient.api.lessons[':id'].progress.$put({
      param: { id: 'initial-note-01' },
      json: { scrollPct: 100, status: 'completed', bookmarks: ['sec-intro', 'sec-proof'] },
    });
    assert.equal(updProgRes.status, 200);
    const updProgBody = await updProgRes.json();
    assert.equal(updProgBody.progress.status, 'completed');
    assert.equal(updProgBody.progress.scrollPct, 100);
    assert.deepEqual(updProgBody.progress.bookmarks, ['sec-intro', 'sec-proof']);
    assert.equal(typeof updProgBody.progress.completedAt, 'string');
    assert.equal(typeof updProgBody.progress.updatedAt, 'string');

    const myPlanAfterProgRes = await student1PlansClient.api.me.plan.$get();
    assert.equal(myPlanAfterProgRes.status, 200);
    const myPlanAfterProg = await myPlanAfterProgRes.json();
    const lessonPlanItem = myPlanAfterProg.plan?.items.find((it) => it.lessonId === 'initial-note-01');
    assert.equal(lessonPlanItem?.status, 'done');

    // Legacy pathless aliases for plans & plan items remain compatible
    const legacyUpdPlan = await env.req('PUT', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: { id: planId, title: 'План через legacy PUT' },
    });
    assert.equal(legacyUpdPlan.status, 200);
    assert.equal(legacyUpdPlan.json.plan.title, 'План через legacy PUT');

    const legacyUpdItem = await env.req('PUT', `/api/teacher/plans/${planId}/items`, {
      cookie: teacher1.cookie,
      body: { id: milestoneItemId, status: 'done' },
    });
    assert.equal(legacyUpdItem.status, 200);
    assert.equal(legacyUpdItem.json.item.status, 'done');

    // Delete plan item via canonical RPC
    const delItemRes = await teacherPlansClient.api.teacher.plans[':planId'].items[':itemId'].$delete({
      param: { planId, itemId: milestoneItemId },
    });
    assert.equal(delItemRes.status, 200);
    assert.equal((await delItemRes.json()).ok, true);

    // Delete plan via canonical RPC
    const delPlanRes = await teacherPlansClient.api.teacher.plans[':id'].$delete({
      param: { id: planId },
    });
    assert.equal(delPlanRes.status, 200);
    assert.equal((await delPlanRes.json()).ok, true);

    // Legacy pathless DELETE /api/teacher/plans & /api/teacher/assignments
    const tempPlanRes = await teacherPlansClient.api.teacher.plans.$post({
      json: { studentId: student1.user.id, title: 'Временный план' },
    });
    assert.equal(tempPlanRes.status, 201);
    const tempPlan = await tempPlanRes.json();

    const tempItemRes = await teacherPlansClient.api.teacher.plans[':planId'].items.$post({
      param: { planId: tempPlan.plan.id },
      json: { kind: 'milestone', title: 'Временный шаг' },
    });
    assert.equal(tempItemRes.status, 201);
    const tempItem = await tempItemRes.json();

    assert.equal(
      (
        await env.req('DELETE', `/api/teacher/plans/${tempPlan.plan.id}/items?itemId=${encodeURIComponent(tempItem.item.id)}`, {
          cookie: teacher1.cookie,
        })
      ).status,
      200,
    );
    assert.equal(
      (await env.req('DELETE', `/api/teacher/plans?id=${encodeURIComponent(tempPlan.plan.id)}`, { cookie: teacher1.cookie }))
        .status,
      200,
    );

    // Delete assignment via canonical RPC
    const delAsgnRes = await teacherAssignClient.api.teacher.assignments[':id'].$delete({
      param: { id: assignmentId },
    });
    assert.equal(delAsgnRes.status, 200);
    assert.equal((await delAsgnRes.json()).ok, true);

    // Legacy pathless DELETE /api/teacher/assignments
    const tempAsgnRes = await teacherAssignClient.api.teacher.assignments.$post({
      json: { studentId: student1.user.id, homeworkId: hwId },
    });
    assert.equal(tempAsgnRes.status, 201);
    const tempAsgn = await tempAsgnRes.json();
    assert.equal(
      (
        await env.req('DELETE', `/api/teacher/assignments?id=${encodeURIComponent(tempAsgn.assignment.id)}`, {
          cookie: teacher1.cookie,
        })
      ).status,
      200,
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);
