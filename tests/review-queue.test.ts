import { test } from 'bun:test';
import assert from 'node:assert/strict';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AuthRole } from '../server/types.ts';
import { queryReviewQueue } from '../server/modules/review-queue.ts';
import { createTestEnvironment } from './helpers/app-env.ts';
import { connectTestMcpClient } from './helpers/mcp.ts';
import { TEST_ADMIN_SECRET as ADMIN_SECRET } from './helpers/env.ts';

interface QueueMcpItem {
  id: string;
  assignment_id: string | null;
  homework_id: string;
  homework_title: string;
  student_id: string | null;
  student_name: string;
  attempt_no: number;
  status: string;
  auto_score: number | null;
  manual_score: number | null;
  max_score: number | null;
  attachment_count: number;
  submitted_at: string;
  reviewed_at: string | null;
}

interface QueueMcpPayload {
  items: QueueMcpItem[];
}

async function makeEnv() {
  const env = await createTestEnvironment();
  const connectMcp = (role: AuthRole, userId: string) => connectTestMcpClient({
    sql: env.sql, storage: env.app.deps.storage, role, userId,
  });
  return { ...env, connectMcp };
}

test('review queue applies actor, title, status, student and topic rules before limits', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    const adminReg = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: { email: 'admin@review-queue.local', password: 'password123', fullName: 'Админ Очереди' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInvite = await env.req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(teacherInvite.status, 201);

    const teacher1 = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@review-queue.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: teacherInvite.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@review-queue.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: teacherInvite.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const studentInvite1 = await env.req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(studentInvite1.status, 201);

    const studentA = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student-a@review-queue.local',
        password: 'password123',
        fullName: 'Ученик Альфа',
        inviteCode: studentInvite1.json.code,
      },
    });
    assert.equal(studentA.status, 201);

    const studentC = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student-c@review-queue.local',
        password: 'password123',
        fullName: 'Ученик Гамма',
        inviteCode: studentInvite1.json.code,
      },
    });
    assert.equal(studentC.status, 201);

    const studentInvite2 = await env.req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher2.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(studentInvite2.status, 201);

    const studentB = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student-b@review-queue.local',
        password: 'password123',
        fullName: 'Ученик Бета',
        inviteCode: studentInvite2.json.code,
      },
    });
    assert.equal(studentB.status, 201);

    const geometryTitle = 'Домашняя работа по геометрии';
    const algebraTitle = 'Домашняя работа по алгебре';
    const studentBHomeworkTitle = 'Работа Б после переименования';
    const geometryQuestions = [
      { id: 'q1', type: 'open', topic: 'Геометрия', prompt: 'Доказать равенство', maxPoints: 2 },
    ];
    const algebraQuestions = [
      { id: 'q1', type: 'open', topic: 'Алгебра', prompt: 'Решить уравнение', maxPoints: 2 },
    ];
    const studentBQuestions = [
      { id: 'q1', type: 'open', topic: 'Тригонометрия', prompt: 'Упростить выражение', maxPoints: 2 },
    ];

    await env.sql`
      INSERT INTO homework (id, title, data)
      VALUES
        ('hw-queue-geometry', ${geometryTitle}, ${JSON.stringify({ title: geometryTitle, questions: geometryQuestions })}::jsonb),
        ('hw-queue-algebra', ${algebraTitle}, ${JSON.stringify({ title: algebraTitle, questions: algebraQuestions })}::jsonb),
        ('hw-queue-student-b', 'Старое название Б', ${JSON.stringify({ title: 'Старое название Б', questions: studentBQuestions })}::jsonb)
    `;

    const oldSnapshotTitle = 'Прежнее название работы';
    const oldMatchId = 'sub-old-match';
    await env.sql`
      INSERT INTO submissions (
        id, homework_id, student_id, attempt_no, status, answers, results,
        auto_score, manual_score, max_score, homework_snapshot, created_at, reviewed_at
      )
      VALUES (
        ${oldMatchId},
        'hw-queue-geometry',
        ${studentA.json.user.id},
        1,
        'needs_revision',
        '{}'::jsonb,
        '{}'::jsonb,
        2,
        null,
        2,
        ${JSON.stringify({ title: oldSnapshotTitle, questions: geometryQuestions })}::jsonb,
        now() - interval '10 days',
        now() - interval '9 days'
      )
    `;

    const newerSnapshot = JSON.stringify({ title: algebraTitle, questions: algebraQuestions });
    await env.sql`
      INSERT INTO submissions (
        id, homework_id, student_id, attempt_no, status, answers, results,
        homework_snapshot, created_at
      )
      SELECT
        'sub-new-' || g,
        'hw-queue-algebra',
        ${studentC.json.user.id},
        1,
        'submitted',
        '{}'::jsonb,
        '{}'::jsonb,
        ${newerSnapshot}::jsonb,
        now() - (g * interval '1 minute')
      FROM generate_series(1, 205) AS g
    `;

    const studentBMatchId = 'sub-student-b-match';
    await env.sql`
      INSERT INTO submissions (
        id, homework_id, student_id, attempt_no, status, answers, results,
        homework_snapshot, created_at
      )
      VALUES (
        ${studentBMatchId},
        'hw-queue-student-b',
        ${studentB.json.user.id},
        1,
        'submitted',
        '{}'::jsonb,
        '{}'::jsonb,
        ${JSON.stringify({ title: '', questions: studentBQuestions })}::jsonb,
        now() - interval '30 seconds'
      )
    `;

    await env.sql`
      UPDATE homework SET title = 'Новое название геометрии' WHERE id = 'hw-queue-geometry'
    `;
    await env.sql`
      UPDATE homework SET title = ${studentBHomeworkTitle} WHERE id = 'hw-queue-student-b'
    `;

    // Shared query: teacher scoping and snapshot title fallback.
    const teacher1Scoped = await queryReviewQueue(env.sql, {
      actor: { isAdmin: false, teacherId: teacher1.json.user.id },
      studentId: studentB.json.user.id,
      limit: 200,
    });
    assert.equal(teacher1Scoped.length, 0);

    const unscopedTeacher = await queryReviewQueue(env.sql, {
      actor: { isAdmin: false, teacherId: null },
      limit: 200,
    });
    assert.equal(unscopedTeacher.length, 0);

    const teacher2Queue = await queryReviewQueue(env.sql, {
      actor: { isAdmin: false, teacherId: teacher2.json.user.id },
      limit: 200,
    });
    assert.equal(teacher2Queue.length, 1);
    assert.equal(teacher2Queue[0].id, studentBMatchId);
    assert.equal(teacher2Queue[0].homeworkTitle, studentBHomeworkTitle);
    assert.deepEqual(teacher2Queue[0].topics, ['Тригонометрия']);

    const adminFiltered = await queryReviewQueue(env.sql, {
      actor: { isAdmin: true, teacherId: null },
      studentId: studentA.json.user.id,
      limit: 200,
    });
    assert.ok(adminFiltered.some((item) => item.id === oldMatchId));
    assert.equal(adminFiltered.find((item) => item.id === oldMatchId)?.homeworkTitle, oldSnapshotTitle);

    const teacher1Topic = await queryReviewQueue(env.sql, {
      actor: { isAdmin: false, teacherId: teacher1.json.user.id },
      topic: '  геометрия  ',
      limit: 1,
    });
    assert.equal(teacher1Topic.length, 1);
    assert.equal(teacher1Topic[0].id, oldMatchId);
    assert.equal(teacher1Topic[0].homeworkTitle, oldSnapshotTitle);
    assert.equal(teacher1Topic[0].status, 'needs_revision');

    // API: topic/status/student filters happen before LIMIT 200 and keep snapshot titles.
    const apiTopic = await env.req<{ items: Array<Record<string, unknown>> }>(
      'GET',
      '/api/teacher/review-queue?topic=Геометрия',
      { cookie: teacher1.cookie },
    );
    assert.equal(apiTopic.status, 200);
    assert.equal(apiTopic.json.items.length, 1);
    assert.equal(apiTopic.json.items[0].id, oldMatchId);
    assert.equal(apiTopic.json.items[0].homeworkTitle, oldSnapshotTitle);
    assert.equal(apiTopic.json.items[0].studentName, 'Ученик Альфа');
    assert.deepEqual(apiTopic.json.items[0].topics, ['Геометрия']);

    const apiStatus = await env.req<{ items: Array<Record<string, unknown>> }>(
      'GET',
      '/api/teacher/review-queue?status=needs_revision',
      { cookie: teacher1.cookie },
    );
    assert.equal(apiStatus.status, 200);
    assert.equal(apiStatus.json.items.length, 1);
    assert.equal(apiStatus.json.items[0].id, oldMatchId);

    const apiStudent = await env.req<{ items: Array<Record<string, unknown>> }>(
      'GET',
      `/api/teacher/review-queue?studentId=${studentA.json.user.id}`,
      { cookie: teacher1.cookie },
    );
    assert.equal(apiStudent.status, 200);
    assert.equal(apiStudent.json.items.length, 1);
    assert.equal(apiStudent.json.items[0].id, oldMatchId);

    const apiUnrelatedStudent = await env.req('GET', `/api/teacher/review-queue?studentId=${studentB.json.user.id}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(apiUnrelatedStudent.status, 403);

    const apiTeacher2 = await env.req<{ items: Array<Record<string, unknown>> }>(
      'GET',
      `/api/teacher/review-queue?topic=Тригонометрия`,
      { cookie: teacher2.cookie },
    );
    assert.equal(apiTeacher2.status, 200);
    assert.equal(apiTeacher2.json.items.length, 1);
    assert.equal(apiTeacher2.json.items[0].id, studentBMatchId);
    assert.equal(apiTeacher2.json.items[0].homeworkTitle, studentBHomeworkTitle);

    const apiDefaultLimit = await env.req<{ items: Array<Record<string, unknown>> }>(
      'GET',
      '/api/teacher/review-queue',
      { cookie: teacher1.cookie },
    );
    assert.equal(apiDefaultLimit.status, 200);
    assert.equal(apiDefaultLimit.json.items.length, 200);
    assert.ok(apiDefaultLimit.json.items.every((item) => item.studentId !== studentB.json.user.id));

    const apiAdmin = await env.req<{ items: Array<Record<string, unknown>> }>(
      'GET',
      `/api/teacher/review-queue?studentId=${studentB.json.user.id}`,
      { bearer: ADMIN_SECRET },
    );
    assert.equal(apiAdmin.status, 200);
    assert.equal(apiAdmin.json.items.length, 1);
    assert.equal(apiAdmin.json.items[0].id, studentBMatchId);
    assert.equal(apiAdmin.json.items[0].homeworkTitle, studentBHomeworkTitle);

    // MCP: same filters before limit, topic support, and teacher boundaries.
    const teacher1Client = await env.connectMcp('teacher', teacher1.json.user.id);
    const teacher2Client = await env.connectMcp('teacher', teacher2.json.user.id);
    const adminClient = await env.connectMcp('admin', adminReg.json.user.id);
    clients.push(teacher1Client, teacher2Client, adminClient);

    const mcpTopic = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: { topic: 'геометрия', limit: 1 },
    });
    assert.equal(mcpTopic.isError, undefined);
    const mcpTopicItems = (mcpTopic.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpTopicItems.length, 1);
    assert.equal(mcpTopicItems[0].id, oldMatchId);
    assert.equal(mcpTopicItems[0].homework_title, oldSnapshotTitle);
    assert.equal(mcpTopicItems[0].status, 'needs_revision');
    assert.equal('homeworkTitle' in mcpTopicItems[0], false);

    const mcpStatus = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: { status: 'needs_revision', limit: 1 },
    });
    assert.equal(mcpStatus.isError, undefined);
    const mcpStatusItems = (mcpStatus.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpStatusItems.length, 1);
    assert.equal(mcpStatusItems[0].id, oldMatchId);

    const mcpStudent = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: { student_id: studentA.json.user.id, limit: 1 },
    });
    assert.equal(mcpStudent.isError, undefined);
    const mcpStudentItems = (mcpStudent.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpStudentItems.length, 1);
    assert.equal(mcpStudentItems[0].id, oldMatchId);

    const mcpTopicNotPending = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: { status: 'pending', topic: 'Геометрия' },
    });
    assert.equal(mcpTopicNotPending.isError, undefined);
    assert.equal((mcpTopicNotPending.structuredContent as unknown as QueueMcpPayload).items.length, 0);

    const mcpPending = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: { status: 'pending', limit: 1 },
    });
    assert.equal(mcpPending.isError, undefined);
    const mcpPendingItems = (mcpPending.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpPendingItems.length, 1);
    assert.equal(mcpPendingItems[0].status, 'submitted');

    const mcpTeacher1Unfiltered = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: {},
    });
    assert.equal(mcpTeacher1Unfiltered.isError, undefined);
    const mcpTeacher1Items = (mcpTeacher1Unfiltered.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpTeacher1Items.length, 30);
    assert.ok(mcpTeacher1Items.every((item) => item.student_id !== studentB.json.user.id));

    const mcpUnlinkedStudent = await teacher1Client.callTool({
      name: 'list_review_queue',
      arguments: { student_id: studentB.json.user.id },
    });
    assert.equal(mcpUnlinkedStudent.isError, true);

    const mcpTeacher2 = await teacher2Client.callTool({
      name: 'list_review_queue',
      arguments: {},
    });
    assert.equal(mcpTeacher2.isError, undefined);
    const mcpTeacher2Items = (mcpTeacher2.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpTeacher2Items.length, 1);
    assert.equal(mcpTeacher2Items[0].id, studentBMatchId);
    assert.equal(mcpTeacher2Items[0].homework_title, studentBHomeworkTitle);

    const mcpTeacher2Forbidden = await teacher2Client.callTool({
      name: 'list_review_queue',
      arguments: { student_id: studentA.json.user.id },
    });
    assert.equal(mcpTeacher2Forbidden.isError, true);

    const mcpAdmin = await adminClient.callTool({
      name: 'list_review_queue',
      arguments: { student_id: studentB.json.user.id },
    });
    assert.equal(mcpAdmin.isError, undefined);
    const mcpAdminItems = (mcpAdmin.structuredContent as unknown as QueueMcpPayload).items;
    assert.equal(mcpAdminItems.length, 1);
    assert.equal(mcpAdminItems[0].id, studentBMatchId);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
}, 60_000);
