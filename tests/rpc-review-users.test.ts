import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hc } from 'hono/client';
import { createApp } from '../server/app-hono.ts';
import type { AuthAdminRpcApp } from '../shared/contracts/auth-admin.ts';
import type { ReviewRpcApp } from '../shared/contracts/review.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

async function makeEnv({ isDev = false } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-rpc-review-users-'));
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
      formData = undefined,
      cookie = '',
      bearer = '',
      headers: extraHeaders = {},
    }: {
      body?: unknown;
      formData?: FormData;
      cookie?: string;
      bearer?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const headers = new Headers(extraHeaders);
    if (body !== undefined && formData === undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: formData !== undefined ? formData : body !== undefined ? JSON.stringify(body) : undefined,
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

  async function bootstrapActors() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@rev.local', password: 'password123', fullName: 'Админ Проверки' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacher1 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@rev.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@rev.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    assert.equal(sInv.status, 201);

    const studentA = await req('POST', '/api/auth/register', {
      body: {
        email: 'studenta@rev.local',
        password: 'password123',
        fullName: 'Ученик Альфа',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(studentA.status, 201);

    const hwRes = await req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Смешанная работа RPC',
        description: 'Проверка и удаление ответов',
        allowAttachments: true,
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $3x = 12$', answer: 4 },
          {
            id: 'q2',
            type: 'open',
            topic: 'Геометрия',
            prompt: 'Докажите равенство треугольников',
            maxPoints: 2,
            rubric: '2 балла за полное доказательство',
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId: string = hwRes.json.id;

    const assignRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: studentA.json.user.id,
        homeworkId,
        maxAttempts: 3,
      },
    });
    assert.equal(assignRes.status, 201);
    const assignmentId: string = assignRes.json.assignment.id;

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: teacher1.json.user, cookie: teacher1.cookie },
      teacher2: { user: teacher2.json.user, cookie: teacher2.cookie },
      studentA: { user: studentA.json.user, cookie: studentA.cookie },
      homeworkId,
      assignmentId,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, uploadDir, req, makeFetch, bootstrapActors, cleanup };
}

test('DELETE /api/teacher/submissions/:id enforces RBAC, cleans storage, audits, and resets assignment status only when last submission is deleted', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2, studentA, homeworkId, assignmentId } = await env.bootstrapActors();

    // Missing submission -> 404
    const missingRes = await env.req('DELETE', '/api/teacher/submissions/non-existent-sub', {
      cookie: teacher1.cookie,
    });
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.json.error, 'Ответы не найдены');

    // Unauthenticated -> 401
    assert.equal((await env.req('DELETE', '/api/teacher/submissions/any-id')).status, 401);

    // Upload attachment for attempt 1 and submit
    const fd1 = new FormData();
    fd1.append('file', new File([VALID_PNG], 'attempt1.png', { type: 'image/png' }));
    fd1.append('assignmentId', assignmentId);
    fd1.append('questionId', 'q2');
    const up1 = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd1 });
    assert.equal(up1.status, 201);
    const att1Id: string = up1.json.attachment.id;

    const sub1Res = await env.req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 4, q2: 'Первая попытка' },
        attachmentIds: [att1Id],
      },
    });
    assert.equal(sub1Res.status, 201);
    const sub1Id: string = sub1Res.json.submission.id;

    // Upload attachment for attempt 2 and submit
    const fd2 = new FormData();
    fd2.append('file', new File([VALID_PNG], 'attempt2.png', { type: 'image/png' }));
    fd2.append('assignmentId', assignmentId);
    fd2.append('questionId', 'q2');
    const up2 = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd2 });
    assert.equal(up2.status, 201);
    const att2Id: string = up2.json.attachment.id;

    const sub2Res = await env.req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 4, q2: 'Вторая попытка' },
        attachmentIds: [att2Id],
      },
    });
    assert.equal(sub2Res.status, 201);
    const sub2Id: string = sub2Res.json.submission.id;

    const attKeys1 = await env.sql<{ storage_key: string }>`
      SELECT storage_key FROM submission_attachments WHERE submission_id = ${sub1Id}
    `;
    const attKeys2 = await env.sql<{ storage_key: string }>`
      SELECT storage_key FROM submission_attachments WHERE submission_id = ${sub2Id}
    `;
    assert.equal(attKeys1.length, 1);
    assert.equal(attKeys2.length, 1);
    assert.equal(existsSync(path.join(env.uploadDir, attKeys1[0].storage_key)), true);
    assert.equal(existsSync(path.join(env.uploadDir, attKeys2[0].storage_key)), true);

    // Assignment status is 'submitted'
    const assignBefore = await env.sql<{ status: string }>`SELECT status FROM assignments WHERE id = ${assignmentId}`;
    assert.equal(assignBefore[0].status, 'submitted');

    // RBAC: student gets 403, unrelated teacher2 gets 403
    const stuDel = await env.req('DELETE', `/api/teacher/submissions/${sub1Id}`, { cookie: studentA.cookie });
    assert.equal(stuDel.status, 403);

    const otherTeacherDel = await env.req('DELETE', `/api/teacher/submissions/${sub1Id}`, {
      cookie: teacher2.cookie,
    });
    assert.equal(otherTeacherDel.status, 403);
    assert.equal(otherTeacherDel.json.error, 'Нет доступа к этим ответам');

    // Linked teacher1 deletes attempt 1 -> 200, file removed, assignment stays 'submitted' because attempt 2 remains!
    const del1 = await env.req('DELETE', `/api/teacher/submissions/${sub1Id}`, { cookie: teacher1.cookie });
    assert.equal(del1.status, 200);
    assert.deepEqual(del1.json, { ok: true, id: sub1Id });

    assert.equal(existsSync(path.join(env.uploadDir, attKeys1[0].storage_key)), false);
    assert.equal(existsSync(path.join(env.uploadDir, attKeys2[0].storage_key)), true);
    assert.equal((await env.sql`SELECT id FROM submissions WHERE id = ${sub1Id}`).length, 0);

    const assignAfterFirstDel = await env.sql<{ status: string }>`
      SELECT status FROM assignments WHERE id = ${assignmentId}
    `;
    assert.equal(assignAfterFirstDel[0].status, 'submitted');

    // Audit log recorded submission.delete
    const auditRows = await env.sql<{ action: string; entity_type: string; meta: Record<string, unknown> }>`
      SELECT action, entity_type, meta
      FROM audit_log
      WHERE entity_id = ${sub1Id} AND action = 'submission.delete'
    `;
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].entity_type, 'submission');
    assert.equal(auditRows[0].meta.studentId, studentA.user.id);
    assert.equal(auditRows[0].meta.assignmentId, assignmentId);
    assert.equal(auditRows[0].meta.homeworkId, homeworkId);

    // Linked teacher1 deletes attempt 2 (the last submission) -> file removed & assignment resets to 'todo'
    const del2 = await env.req('DELETE', `/api/teacher/submissions/${sub2Id}`, { cookie: teacher1.cookie });
    assert.equal(del2.status, 200);
    assert.deepEqual(del2.json, { ok: true, id: sub2Id });
    assert.equal(existsSync(path.join(env.uploadDir, attKeys2[0].storage_key)), false);

    const assignAfterLastDel = await env.sql<{ status: string }>`
      SELECT status FROM assignments WHERE id = ${assignmentId}
    `;
    assert.equal(assignAfterLastDel[0].status, 'todo');

    // Anonymous legacy submission (student_id IS NULL): denied (403) for non-admin teacher, allowed (200) for admin
    const anonSubId = 'anon-legacy-sub-001';
    await env.sql`
      INSERT INTO submissions (id, homework_id, student_id, assignment_id, answers, results, status)
      VALUES (${anonSubId}, ${homeworkId}, NULL, NULL, '{"q1":4}'::jsonb, '{"q1":true}'::jsonb, 'submitted')
    `;

    const teacherAnonDel = await env.req('DELETE', `/api/teacher/submissions/${anonSubId}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(teacherAnonDel.status, 403);
    assert.equal(teacherAnonDel.json.error, 'Нет доступа к этим ответам');

    const adminAnonDel = await env.req('DELETE', `/api/teacher/submissions/${anonSubId}`, {
      cookie: admin.cookie,
    });
    assert.equal(adminAnonDel.status, 200);
    assert.deepEqual(adminAnonDel.json, { ok: true, id: anonSubId });
    assert.equal((await env.sql`SELECT id FROM submissions WHERE id = ${anonSubId}`).length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Typed Hono RPC hc clients execute end-to-end ReviewRpcApp and AuthAdminRpcApp flows and preserve legacy aliases', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2, studentA, assignmentId } = await env.bootstrapActors();

    const teacher1Fetch = env.makeFetch({ Cookie: teacher1.cookie });
    const adminFetch = env.makeFetch({ Cookie: admin.cookie });

    const reviewClient = hc<ReviewRpcApp>('http://localhost', { fetch: teacher1Fetch });
    const teacherUsersClient = hc<AuthAdminRpcApp>('http://localhost', { fetch: teacher1Fetch });
    const adminUsersClient = hc<AuthAdminRpcApp>('http://localhost', { fetch: adminFetch });

    // Middleware-before-validator RBAC: 401/403 fires before Zod 400
    assert.equal((await env.req('POST', '/api/teacher/submissions/x/review', { body: {} })).status, 401);
    assert.equal(
      (await env.req('POST', '/api/teacher/submissions/x/review', { cookie: studentA.cookie, body: {} })).status,
      403,
    );
    assert.equal(
      (await env.req('PATCH', `/api/admin/users/${studentA.user.id}`, { cookie: teacher1.cookie, body: {} })).status,
      403,
    );
    assert.equal(
      (await env.req('POST', '/api/admin/teacher-students', { cookie: teacher1.cookie, body: {} })).status,
      403,
    );

    // 1. ReviewRpcApp end-to-end: upload -> submit -> review-queue -> detail -> annotations -> review -> finalize -> delete
    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'work.png', { type: 'image/png' }));
    fd.append('assignmentId', assignmentId);
    fd.append('questionId', 'q2');
    const up = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd });
    assert.equal(up.status, 201);
    const attId: string = up.json.attachment.id;

    const subRes = await env.req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 4, q2: 'Доказательство по двум сторонам и углу' },
        attachmentIds: [attId],
      },
    });
    assert.equal(subRes.status, 201);
    const subId: string = subRes.json.submission.id;

    const queueRes = await reviewClient.api.teacher['review-queue'].$get({
      query: { status: 'pending', topic: 'Геометрия' },
    });
    assert.equal(queueRes.status, 200);
    const queueBody = await queueRes.json();
    assert.equal(queueBody.items.length, 1);
    assert.equal(queueBody.items[0].id, subId);
    assert.equal(queueBody.items[0].attachmentCount, 1);
    assert.equal(typeof queueBody.items[0].submittedAt, 'string');

    const detailRes = await reviewClient.api.teacher.submissions[':id'].$get({
      param: { id: subId },
    });
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.submission.id, subId);
    assert.equal(detailBody.submission.questions.length, 2);
    assert.equal(detailBody.submission.attachments.length, 1);
    assert.equal(typeof detailBody.submission.attachments[0].createdAt, 'string');

    const addPinRes = await reviewClient.api.attachments[':id'].annotations.$post({
      param: { id: attId },
      json: {
        kind: 'pin',
        geometry: { x: 0.35, y: 0.45 },
        commentMd: 'Верный шаг',
        color: '#1f4fd8',
      },
    });
    assert.equal(addPinRes.status, 201);
    const addPinBody = await addPinRes.json();
    const annId = addPinBody.annotation.id;
    assert.equal(addPinBody.annotation.kind, 'pin');
    assert.equal(typeof addPinBody.annotation.createdAt, 'string');

    // Russian Zod validation messages pass through on review and auth-admin routes
    const badVerdict = await env.req('POST', `/api/teacher/submissions/${subId}/review`, {
      cookie: teacher1.cookie,
      body: { questionId: 'q2', verdict: 'invalid', points: 1 },
    });
    assert.equal(badVerdict.status, 400);
    assert.equal(badVerdict.json.error, 'Некорректный вердикт проверки');

    const badRect = await env.req('POST', `/api/attachments/${attId}/annotations`, {
      cookie: teacher1.cookie,
      body: { kind: 'rect', geometry: { x: 0.1, y: 0.2, w: 0, h: 0.3 } },
    });
    assert.equal(badRect.status, 400);
    assert.equal(badRect.json.error, 'Размеры рамки w и h должны быть числами в пределах (0, 1]');

    const badInvite = await env.req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 500 },
    });
    assert.equal(badInvite.status, 400);
    assert.equal(badInvite.json.error, 'maxUses должен быть целым числом от 1 до 100');

    const delPinRes = await reviewClient.api.attachments[':id'].annotations[':annId'].$delete({
      param: { id: attId, annId },
    });
    assert.equal(delPinRes.status, 200);
    assert.equal((await delPinRes.json()).ok, true);

    const revRes = await reviewClient.api.teacher.submissions[':id'].review.$post({
      param: { id: subId },
      json: {
        questionId: 'q2',
        verdict: 'correct',
        points: 2,
        maxPoints: 2,
        commentMd: 'Отличное доказательство',
      },
    });
    assert.equal(revRes.status, 200);
    const revBody = await revRes.json();
    assert.equal(revBody.review.verdict, 'correct');
    assert.equal(revBody.review.points, 2);
    assert.equal(typeof revBody.review.updatedAt, 'string');

    const finRes = await reviewClient.api.teacher.submissions[':id'].finalize.$post({
      param: { id: subId },
      json: { status: 'reviewed', summaryComment: 'Работа зачтена' },
    });
    assert.equal(finRes.status, 200);
    const finBody = await finRes.json();
    assert.equal(finBody.submission.status, 'reviewed');
    assert.equal(finBody.submission.manualScore, 3);
    assert.equal(finBody.submission.maxScore, 3);
    assert.equal(typeof finBody.submission.reviewedAt, 'string');

    const delSubRes = await reviewClient.api.teacher.submissions[':id'].$delete({
      param: { id: subId },
    });
    assert.equal(delSubRes.status, 200);
    assert.deepEqual(await delSubRes.json(), { ok: true, id: subId });

    // 2. AuthAdminRpcApp end-to-end: invites, teacher students, admin users, teacher-students
    const createInvRes = await teacherUsersClient.api.teacher.invites.$post({
      json: { role: 'student', maxUses: 2, expiresInDays: 7 },
    });
    assert.equal(createInvRes.status, 201);
    const createInvBody = await createInvRes.json();
    const inviteId = createInvBody.invite.id;
    assert.equal(createInvBody.invite.maxUses, 2);
    assert.equal(typeof createInvBody.invite.createdAt, 'string');
    assert.ok(createInvBody.code.length > 0);

    const listInvRes = await teacherUsersClient.api.teacher.invites.$get();
    assert.equal(listInvRes.status, 200);
    const listInvBody = await listInvRes.json();
    assert.ok(listInvBody.invites.some((inv) => inv.id === inviteId));

    const delInvRes = await teacherUsersClient.api.teacher.invites[':id'].$delete({
      param: { id: inviteId },
    });
    assert.equal(delInvRes.status, 200);
    assert.equal((await delInvRes.json()).ok, true);

    // Legacy pathless DELETE /api/teacher/invites?id=...
    const legacyInvRes = await teacherUsersClient.api.teacher.invites.$post({
      json: { role: 'student', maxUses: 1 },
    });
    assert.equal(legacyInvRes.status, 201);
    const legacyInvId = (await legacyInvRes.json()).invite.id;
    const legacyDelInv = await env.req('DELETE', `/api/teacher/invites?id=${legacyInvId}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(legacyDelInv.status, 200);
    assert.equal(legacyDelInv.json.ok, true);

    const listStudentsRes = await teacherUsersClient.api.teacher.students.$get();
    assert.equal(listStudentsRes.status, 200);
    const listStudentsBody = await listStudentsRes.json();
    assert.ok(listStudentsBody.students.some((s) => s.id === studentA.user.id));

    const studentDetailRes = await teacherUsersClient.api.teacher.students[':id'].$get({
      param: { id: studentA.user.id },
    });
    assert.equal(studentDetailRes.status, 200);
    const studentDetailBody = await studentDetailRes.json();
    assert.equal(studentDetailBody.student.id, studentA.user.id);
    assert.ok(Array.isArray(studentDetailBody.assignments));
    assert.ok(Array.isArray(studentDetailBody.topicMastery));

    const adminUsersRes = await adminUsersClient.api.admin.users.$get();
    assert.equal(adminUsersRes.status, 200);
    const adminUsersBody = await adminUsersRes.json();
    assert.equal(adminUsersBody.users.length, 4);
    assert.ok(
      adminUsersBody.teacherStudents.some(
        (l) => l.teacherId === teacher1.user.id && l.studentId === studentA.user.id,
      ),
    );

    const linkRes = await adminUsersClient.api.admin['teacher-students'].$post({
      json: { teacherId: teacher2.user.id, studentId: studentA.user.id, notes: 'Второй куратор' },
    });
    assert.equal(linkRes.status, 201);
    const linkBody = await linkRes.json();
    assert.equal(linkBody.notes, 'Второй куратор');

    const unlinkRes = await adminUsersClient.api.admin['teacher-students'].$delete({
      query: { teacherId: teacher2.user.id, studentId: studentA.user.id },
    });
    assert.equal(unlinkRes.status, 200);
    assert.equal((await unlinkRes.json()).ok, true);

    // Legacy JSON-body DELETE /api/admin/teacher-students still works
    await adminUsersClient.api.admin['teacher-students'].$post({
      json: { teacherId: teacher2.user.id, studentId: studentA.user.id },
    });
    const legacyBodyUnlink = await env.req('DELETE', '/api/admin/teacher-students', {
      cookie: admin.cookie,
      body: { teacherId: teacher2.user.id, studentId: studentA.user.id },
    });
    assert.equal(legacyBodyUnlink.status, 200);
    assert.equal(legacyBodyUnlink.json.ok, true);

    // PATCH /api/admin/users/:id via hc + legacy pathless PATCH /api/admin/users
    const patchRes = await adminUsersClient.api.admin.users[':id'].$patch({
      param: { id: studentA.user.id },
      json: { grade: '8 класс', grammaticalGender: 'female' },
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.user.grade, '8 класс');
    assert.equal(patchBody.user.grammaticalGender, 'female');

    const legacyPatch = await env.req('PATCH', '/api/admin/users', {
      cookie: admin.cookie,
      body: { id: studentA.user.id, grade: '9 класс' },
    });
    assert.equal(legacyPatch.status, 200);
    assert.equal(legacyPatch.json.user.grade, '9 класс');

    // DELETE /api/teacher/students/:id?mode=unlink via hc
    const unlinkStuRes = await teacherUsersClient.api.teacher.students[':id'].$delete({
      param: { id: studentA.user.id },
      query: { mode: 'unlink' },
    });
    assert.equal(unlinkStuRes.status, 200);
    const unlinkStuBody = await unlinkStuRes.json();
    assert.equal(unlinkStuBody.mode, 'unlinked');
    if (unlinkStuBody.mode === 'unlinked') {
      assert.equal(unlinkStuBody.studentId, studentA.user.id);
    }

    // Last-admin protection still enforced via canonical PATCH /api/admin/users/:id
    const lastAdminDemote = await adminUsersClient.api.admin.users[':id'].$patch({
      param: { id: admin.user.id },
      json: { role: 'teacher' },
    });
    assert.equal(lastAdminDemote.status, 400);
    const lastAdminBody = await lastAdminDemote.json();
    assert.equal('error' in lastAdminBody && lastAdminBody.error, 'Нельзя отключить или понизить последнего администратора');

    // DELETE /api/admin/users/:id via hc
    const delUserRes = await adminUsersClient.api.admin.users[':id'].$delete({
      param: { id: studentA.user.id },
    });
    assert.equal(delUserRes.status, 200);
    assert.deepEqual(await delUserRes.json(), { ok: true, deletedUserId: studentA.user.id });
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('OpenAPI 3.1.0 specification exposes all canonical review and auth-admin paths and updated description', async () => {
  const env = await makeEnv({ isDev: true });
  try {
    const res = await env.req('GET', '/api/openapi.json');
    assert.equal(res.status, 200);
    const doc = res.json;

    assert.equal(doc.openapi, '3.1.0');
    assert.ok(typeof doc.info?.description === 'string');
    for (const domain of ['домашние работы', 'уроки', 'банк заданий', 'курсы', 'группы', 'учебные планы', 'назначения', 'проверка', 'пользователи']) {
      assert.ok(doc.info.description.includes(domain), `OpenAPI description missing domain: ${domain}`);
    }

    const expectedPaths: Record<string, string[]> = {
      '/api/teacher/review-queue': ['get'],
      '/api/teacher/submissions/{id}': ['get', 'delete'],
      '/api/teacher/submissions/{id}/review': ['post'],
      '/api/teacher/submissions/{id}/finalize': ['post'],
      '/api/attachments/{id}/annotations': ['post'],
      '/api/attachments/{id}/annotations/{annId}': ['delete'],
      '/api/teacher/invites': ['get', 'post'],
      '/api/teacher/invites/{id}': ['delete'],
      '/api/teacher/students': ['get'],
      '/api/teacher/students/{id}': ['get', 'delete'],
      '/api/admin/users': ['get'],
      '/api/admin/users/{id}': ['patch', 'delete'],
      '/api/admin/teacher-students': ['post', 'delete'],
    };

    for (const [routePath, methods] of Object.entries(expectedPaths)) {
      assert.ok(doc.paths?.[routePath], `Missing OpenAPI path: ${routePath}`);
      for (const method of methods) {
        assert.ok(doc.paths[routePath][method], `Missing method ${method.toUpperCase()} on ${routePath}`);
      }
    }

    for (const schemaName of [
      'ReviewQueueItem',
      'DetailedSubmission',
      'SubmissionReview',
      'AttachmentAnnotation',
      'DeleteSubmissionResponse',
      'UserProfile',
      'Invite',
      'TeacherStudentSummary',
      'TeacherStudentDetailResponse',
      'AdminUsersListResponse',
    ]) {
      assert.ok(doc.components?.schemas?.[schemaName], `Missing OpenAPI schema: ${schemaName}`);
    }
  } finally {
    await env.cleanup();
  }
}, 30_000);
