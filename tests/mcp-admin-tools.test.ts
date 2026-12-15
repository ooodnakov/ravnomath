import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import type { AuthRole } from '../server/types.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

const ADMIN_TOOL_NAMES = [
  'get_teacher_analytics',
  'create_student_invite',
  'link_student',
  'update_assignment',
  'delete_assignment',
] as const;

interface AnalyticsPayload {
  scope: string;
  days: number;
  kpis: {
    totalStudents: number;
    submissionsInPeriod: number;
    submissionsTotal: number;
    avgScorePct: number | null;
  };
}

interface InvitePayload {
  invite: {
    id: string;
    role: string;
    teacherId: string | null;
    maxUses: number;
    usedCount: number;
    expiresAt: string | null;
    codePreview: string;
    createdAt: string;
  };
  code: string;
}

interface AssignmentPayload {
  assignment: {
    id: string;
    studentId: string;
    maxAttempts: number;
    status: string;
    titleOverride: string;
    title: string;
    showAnswersAfterReview: boolean;
  };
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-mcp-admin-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
  });

  async function req<T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    {
      body = undefined,
      cookie = '',
    }: {
      body?: unknown;
      cookie?: string;
    } = {},
  ): Promise<{ status: number; json: T; cookie: string }> {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);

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
    const json = contentType.includes('application/json') ? ((await response.json()) as T) : (null as T);
    return { status: response.status, json, cookie: nextCookie };
  }

  async function connectMcp(role: AuthRole, userId: string) {
    const server = createMcpServer({
      sql,
      storage: app.deps.storage,
      mcpActor: { isTutorSecret: false, role, userId },
    });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `mcp-${role}-test`, version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  async function connectMcpTutorSecret() {
    const server = createMcpServer({ sql, storage: app.deps.storage });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-tutor-secret-test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, req, connectMcp, connectMcpTutorSecret, cleanup };
}

function textOf(result: unknown): string {
  if (!result || typeof result !== 'object' || !('content' in result) || !Array.isArray(result.content)) return '';
  const parts: string[] = [];
  for (const block of result.content) {
    if (block && typeof block === 'object' && 'text' in block && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

test('MCP admin tools cover analytics, invites, student links, assignments, and RBAC', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    const adminReg = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: { email: 'admin@mcp-admin.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInvite = await env.req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(teacherInvite.status, 201);

    const teacher1 = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@mcp-admin.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: teacherInvite.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@mcp-admin.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: teacherInvite.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const foreignStudentInvite = await env.req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher2.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(foreignStudentInvite.status, 201);

    const foreignStudent = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student2@mcp-admin.local',
        password: 'password123',
        fullName: 'Ученик Второго',
        inviteCode: foreignStudentInvite.json.code,
      },
    });
    assert.equal(foreignStudent.status, 201);

    const homeworkRes = await env.req<{ id: string }>('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Работа для проверки инструментов',
        questions: [
          { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Найдите $2x$ при $x = 3$', answer: 6 },
        ],
      },
    });
    assert.equal(homeworkRes.status, 201);
    const homeworkId = homeworkRes.json.id;

    const ownStudentInvite = await env.req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(ownStudentInvite.status, 201);
    const ownStudent = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'own-student@mcp-admin.local',
        password: 'password123',
        fullName: 'Ученик Первого',
        inviteCode: ownStudentInvite.json.code,
      },
    });
    assert.equal(ownStudent.status, 201);

    const teacher1Client = await env.connectMcp('teacher', teacher1.json.user.id);
    const teacher2Client = await env.connectMcp('teacher', teacher2.json.user.id);
    const tutorSecretClient = await env.connectMcpTutorSecret();
    clients.push(teacher1Client, teacher2Client, tutorSecretClient);

    // get_teacher_analytics: teacher scope with days/kpis, admin secret gets platform scope
    const analyticsRes = await teacher1Client.callTool({
      name: 'get_teacher_analytics',
      arguments: { days: 7 },
    });
    assert.equal(analyticsRes.isError, undefined);
    // SDK tool output is untyped at this boundary; shape is asserted below.
    const analyticsBody = analyticsRes.structuredContent as unknown as { analytics: AnalyticsPayload };
    const analytics = analyticsBody.analytics;
    assert.equal(analytics.days, 7);
    assert.equal(analytics.scope, 'teacher');
    assert.equal(analytics.kpis.totalStudents, 1);
    assert.equal(typeof analytics.kpis.submissionsInPeriod, 'number');
    assert.equal(typeof analytics.kpis.submissionsTotal, 'number');
    assert.ok('avgScorePct' in analytics.kpis);
    assert.ok(textOf(analyticsRes).includes('7'));

    const platformRes = await tutorSecretClient.callTool({
      name: 'get_teacher_analytics',
      arguments: { days: 30 },
    });
    assert.equal(platformRes.isError, undefined);
    const platformBody = platformRes.structuredContent as unknown as { analytics: AnalyticsPayload };
    const platformAnalytics = platformBody.analytics;
    assert.equal(platformAnalytics.scope, 'platform');
    assert.equal(platformAnalytics.days, 30);
    assert.equal(platformAnalytics.kpis.totalStudents, 2);

    // create_student_invite: teacher creates a usable code, student registers and is linked
    const inviteRes = await teacher1Client.callTool({
      name: 'create_student_invite',
      arguments: { max_uses: 1, expires_in_days: 14 },
    });
    assert.equal(inviteRes.isError, undefined);
    const invitePayload = inviteRes.structuredContent as unknown as InvitePayload;
    assert.equal(invitePayload.invite.role, 'student');
    assert.equal(invitePayload.invite.teacherId, teacher1.json.user.id);
    assert.equal(invitePayload.invite.maxUses, 1);
    assert.equal(invitePayload.invite.usedCount, 0);
    assert.ok(invitePayload.code.length >= 8);
    const inviteText = textOf(inviteRes);
    assert.ok(inviteText.includes(invitePayload.code));
    assert.ok(inviteText.includes(`/invite/${invitePayload.code}`));

    const inviteAudit = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM audit_log
      WHERE action = 'invite.create' AND entity_id = ${invitePayload.invite.id}
    `;
    assert.equal(Number(inviteAudit[0]?.cnt || 0), 1);

    const invitedStudent = await env.req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student1@mcp-admin.local',
        password: 'password123',
        fullName: 'Ученик Первого',
        inviteCode: invitePayload.code,
      },
    });
    assert.equal(invitedStudent.status, 201);
    const student1Id = invitedStudent.json.user.id;

    const [student1Row] = await env.sql<{ role: string }>`
      SELECT role FROM users WHERE id = ${student1Id}
    `;
    assert.equal(student1Row?.role, 'student');

    const inviteLinkRows = await env.sql`
      SELECT 1 AS linked FROM teacher_students
      WHERE teacher_id = ${teacher1.json.user.id} AND student_id = ${student1Id}
    `;
    assert.equal(inviteLinkRows.length, 1);

    const [inviteUsedRow] = await env.sql<{ used_count: number }>`
      SELECT used_count FROM invites WHERE id = ${invitePayload.invite.id}
    `;
    assert.equal(Number(inviteUsedRow?.used_count || 0), 1);

    // link_student: teacher links an existing foreign student and sees them in list_students
    const linkRes = await teacher1Client.callTool({
      name: 'link_student',
      arguments: { student_id: foreignStudent.json.user.id, notes: 'Готовится к контрольной' },
    });
    assert.equal(linkRes.isError, undefined);
    assert.deepEqual(linkRes.structuredContent, {
      teacherId: teacher1.json.user.id,
      studentId: foreignStudent.json.user.id,
    });
    const [linkedRow] = await env.sql<{ notes: string }>`
      SELECT notes FROM teacher_students
      WHERE teacher_id = ${teacher1.json.user.id} AND student_id = ${foreignStudent.json.user.id}
    `;
    assert.equal(linkedRow?.notes, 'Готовится к контрольной');

    const studentsRes = await teacher1Client.callTool({ name: 'list_students', arguments: {} });
    assert.equal(studentsRes.isError, undefined);
    const studentsBody = studentsRes.structuredContent as unknown as { students: { id: string }[] };
    const students = studentsBody.students;
    assert.ok(students.some((student) => student.id === foreignStudent.json.user.id));
    assert.ok(students.some((student) => student.id === student1Id));

    // Assignment for teacher1's student
    const assignRes = await env.req<{ assignment: { id: string } }>('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1Id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(assignRes.status, 201);
    const assignmentId = assignRes.json.assignment.id;

    // Unrelated teacher cannot update or delete a foreign assignment
    const foreignUpdate = await teacher2Client.callTool({
      name: 'update_assignment',
      arguments: { assignment_id: assignmentId, max_attempts: 9 },
    });
    assert.equal(foreignUpdate.isError, true);
    assert.ok(textOf(foreignUpdate).includes('Нет доступа'));
    const [unchanged] = await env.sql<{ max_attempts: number }>`
      SELECT max_attempts FROM assignments WHERE id = ${assignmentId}
    `;
    assert.equal(Number(unchanged?.max_attempts), 3);

    const foreignDelete = await teacher2Client.callTool({
      name: 'delete_assignment',
      arguments: { assignment_id: assignmentId },
    });
    assert.equal(foreignDelete.isError, true);
    assert.ok(textOf(foreignDelete).includes('Нет доступа'));
    const stillThere = await env.sql`SELECT id FROM assignments WHERE id = ${assignmentId}`;
    assert.equal(stillThere.length, 1);

    // update_assignment changes fields and reflects in DB and audit log
    const updateRes = await teacher1Client.callTool({
      name: 'update_assignment',
      arguments: {
        assignment_id: assignmentId,
        max_attempts: 5,
        status: 'in_progress',
        title_override: 'Контрольная по алгебре',
        show_answers_after_review: false,
      },
    });
    assert.equal(updateRes.isError, undefined);
    const updatePayload = updateRes.structuredContent as unknown as AssignmentPayload;
    const updated = updatePayload.assignment;
    assert.equal(updated.id, assignmentId);
    assert.equal(updated.studentId, student1Id);
    assert.equal(updated.maxAttempts, 5);
    assert.equal(updated.status, 'in_progress');
    assert.equal(updated.titleOverride, 'Контрольная по алгебре');
    assert.equal(updated.title, 'Контрольная по алгебре');
    assert.equal(updated.showAnswersAfterReview, false);

    const [updatedRow] = await env.sql<{
      max_attempts: number;
      status: string;
      title_override: string;
      show_answers_after_review: boolean;
    }>`
      SELECT max_attempts, status, title_override, show_answers_after_review
      FROM assignments WHERE id = ${assignmentId}
    `;
    assert.equal(Number(updatedRow?.max_attempts), 5);
    assert.equal(updatedRow?.status, 'in_progress');
    assert.equal(updatedRow?.title_override, 'Контрольная по алгебре');
    assert.equal(updatedRow?.show_answers_after_review, false);

    const updateAudit = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM audit_log
      WHERE action = 'assignment.update' AND entity_id = ${assignmentId}
    `;
    assert.equal(Number(updateAudit[0]?.cnt || 0), 1);

    // delete_assignment removes the row and it disappears from list_assignments
    const deleteRes = await teacher1Client.callTool({
      name: 'delete_assignment',
      arguments: { assignment_id: assignmentId },
    });
    assert.equal(deleteRes.isError, undefined);
    assert.deepEqual(deleteRes.structuredContent, { ok: true, assignmentId });
    const deletedRows = await env.sql`SELECT id FROM assignments WHERE id = ${assignmentId}`;
    assert.equal(deletedRows.length, 0);

    const listAssignments = await teacher1Client.callTool({ name: 'list_assignments', arguments: {} });
    assert.equal(listAssignments.isError, undefined);
    const listBody = listAssignments.structuredContent as unknown as {
      assignments: { id: string }[];
    };
    const remaining = listBody.assignments;
    assert.ok(!remaining.some((assignment) => assignment.id === assignmentId));

    const deleteAudit = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM audit_log
      WHERE action = 'assignment.delete' AND entity_id = ${assignmentId}
    `;
    assert.equal(Number(deleteAudit[0]?.cnt || 0), 1);

    // Student MCP surface lacks all admin tools
    const studentClient = await env.connectMcp('student', student1Id);
    clients.push(studentClient);
    const studentTools = (await studentClient.listTools()).tools.map((tool) => tool.name);
    for (const name of ADMIN_TOOL_NAMES) {
      assert.equal(studentTools.includes(name), false);
    }
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
});
