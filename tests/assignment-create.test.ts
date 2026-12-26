import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { SqlClient } from '../server/types.ts';
import { createHomework, registerUser, registerInvitedUser } from './helpers/factories.ts';
import { createTestEnvironment } from './helpers/app-env.ts';
import { connectMcpClient } from './helpers/mcp.ts';

const HomeworkResponseSchema = z.object({ id: z.string() });
const ErrorResponseSchema = z.object({ error: z.string() });
const AssignmentResponseSchema = z.object({
  assignment: z.object({
    id: z.string(),
    studentId: z.string(),
    homeworkId: z.string(),
    teacherId: z.string().nullable(),
    titleOverride: z.string(),
    title: z.string(),
    dueAt: z.string().nullable(),
    maxAttempts: z.number().int(),
    status: z.string(),
    showAnswersAfterReview: z.boolean(),
    createdAt: z.string(),
    gradingMode: z.string().optional(),
    allowAttachments: z.boolean().optional(),
  }),
});
const McpAssignmentResponseSchema = z.object({
  assignment: z.object({
    id: z.string(),
    student_id: z.string(),
    homework_id: z.string(),
    title: z.string(),
    due_at: z.string().nullable(),
    max_attempts: z.number().int(),
    status: z.string(),
    created_at: z.string(),
  }),
});
const JsonRecordSchema = z.record(z.string(), z.unknown());

function firstText(result: Record<string, unknown>): string {
  const block = Array.isArray(result.content) ? result.content[0] : undefined;
  if (block && typeof block === 'object' && 'text' in block && typeof block.text === 'string') {
    return block.text;
  }
  return '';
}

function readMcpAssignment(result: Record<string, unknown>): z.infer<typeof McpAssignmentResponseSchema>['assignment'] {
  return McpAssignmentResponseSchema.parse(result.structuredContent).assignment;
}

function readJsonField(value: unknown, field: string): unknown {
  if (!value) return undefined;
  const row: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  const parsed = JsonRecordSchema.safeParse(row);
  return parsed.success ? parsed.data[field] : undefined;
}

async function makeEnv() {
  const { app, sql, req, cleanup } = await createTestEnvironment();

  async function bootstrap() {
    const admin = await registerUser(req, 'admin@example.test', 'password123', 'Администратор');
    const teacher = (name: string) => registerInvitedUser(req, {
      inviterCookie: admin.cookie, role: 'teacher', email: name + '@example.test', fullName: name,
    });
    const teacher1 = await teacher('teacher1');
    const teacher2 = await teacher('teacher2');
    const student = (name: string, inviterCookie: string) => registerInvitedUser(req, {
      inviterCookie, role: 'student', email: name + '@example.test', fullName: name,
    });
    const studentA = await student('student-a', teacher1.cookie);
    const studentB = await student('student-b', teacher2.cookie);
    const hw = await createHomework(req, {
      cookie: teacher1.cookie, title: 'Базовая работа', gradingMode: 'mixed', allowAttachments: true,
    });
    const homeworkId = HomeworkResponseSchema.parse(hw.json).id;
    await sql`UPDATE users SET telegram_id = 'assignment-create-tg-a' WHERE id = ${studentA.user.id}`;
    await sql`UPDATE users SET telegram_id = 'assignment-create-tg-b' WHERE id = ${studentB.user.id}`;
    return { teacher1, studentA, studentB, homeworkId };
  }

  return { app, sql, req, bootstrap, cleanup };
}

interface DbContext {
  sql: SqlClient;
}

async function loadCreateAudit(env: DbContext, assignmentId: string) {
  return env.sql`
    SELECT * FROM audit_log
    WHERE action = 'assignment.create' AND entity_id = ${assignmentId}
  `;
}

async function loadAssignmentNotification(env: DbContext, assignmentId: string) {
  return env.sql`
    SELECT * FROM notifications
    WHERE kind = 'assignment_assigned' AND link = ${`/assignment/${assignmentId}`}
  `;
}

async function loadTelegramJob(env: DbContext, assignmentId: string) {
  const jobs = await env.sql`SELECT * FROM jobs WHERE queue = 'telegram_notify' ORDER BY created_at ASC`;
  return jobs.filter((job) => String(readJsonField(job.payload, 'assignmentId') || '') === assignmentId);
}

test('create_assignment parity: API and MCP share defaults, values, audit, notifications, and Telegram jobs', async () => {
  const env = await makeEnv();
  let closeMcp: (() => Promise<void>) | null = null;
  try {
    const { teacher1, studentA, homeworkId } = await env.bootstrap();

    const dueAt = '2030-01-02T03:04:05.000Z';
    const apiRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: studentA.user.id,
        homeworkId,
        titleOverride: '  Дополнительная практика  ',
        dueAt,
        maxAttempts: 7,
        showAnswersAfterReview: false,
      },
    });
    assert.equal(apiRes.status, 201);
    const apiAssignment = AssignmentResponseSchema.parse(apiRes.json).assignment;
    assert.equal(apiAssignment.studentId, studentA.user.id);
    assert.equal(apiAssignment.homeworkId, homeworkId);
    assert.equal(apiAssignment.teacherId, teacher1.user.id);
    assert.equal(apiAssignment.titleOverride, 'Дополнительная практика');
    assert.equal(apiAssignment.title, 'Дополнительная практика');
    assert.equal(apiAssignment.dueAt, dueAt);
    assert.equal(apiAssignment.maxAttempts, 7);
    assert.equal(apiAssignment.status, 'todo');
    assert.equal(apiAssignment.showAnswersAfterReview, false);
    assert.equal(apiAssignment.gradingMode, 'mixed');
    assert.equal(apiAssignment.allowAttachments, true);

    const mcp = await connectMcpClient({ sql: env.sql, jobs: env.app.deps.jobs, role: 'teacher', userId: teacher1.user.id });
    closeMcp = mcp.close;
    const mcpRes = await mcp.client.callTool({
      name: 'create_assignment',
      arguments: {
        student_id: studentA.user.id,
        homework_id: homeworkId,
        title_override: '  Дополнительная практика  ',
        due_at: dueAt,
        max_attempts: 7,
        show_answers_after_review: false,
      },
    });
    assert.equal(mcpRes.isError, undefined);
    const mcpAssignment = readMcpAssignment(mcpRes);
    assert.equal(mcpAssignment.student_id, apiAssignment.studentId);
    assert.equal(mcpAssignment.homework_id, apiAssignment.homeworkId);
    assert.equal(mcpAssignment.title, apiAssignment.title);
    assert.equal(mcpAssignment.due_at, apiAssignment.dueAt);
    assert.equal(mcpAssignment.max_attempts, apiAssignment.maxAttempts);
    assert.equal(mcpAssignment.status, apiAssignment.status);
    assert.ok(!Number.isNaN(Date.parse(mcpAssignment.created_at)));
    assert.notEqual(mcpAssignment.id, apiAssignment.id);
    assert.equal(firstText(mcpRes).includes(`id: ${mcpAssignment.id}`), true);

    for (const assignmentId of [apiAssignment.id, mcpAssignment.id]) {
      const auditRows = await loadCreateAudit(env, assignmentId);
      assert.equal(auditRows.length, 1);
      assert.equal(auditRows[0].actor_id, teacher1.user.id);
      assert.equal(auditRows[0].entity_type, 'assignment');
      assert.equal(readJsonField(auditRows[0].meta, 'studentId'), studentA.user.id);
      assert.equal(readJsonField(auditRows[0].meta, 'homeworkId'), homeworkId);

      const notifications = await loadAssignmentNotification(env, assignmentId);
      assert.equal(notifications.length, 1);
      assert.equal(notifications[0].user_id, studentA.user.id);
      assert.equal(notifications[0].title, 'Новое задание');
      assert.equal(notifications[0].body, 'Дополнительная практика');
      assert.equal(readJsonField(notifications[0].payload, 'assignmentId'), assignmentId);
      assert.equal(readJsonField(notifications[0].payload, 'homeworkId'), homeworkId);

      const telegramJobs = await loadTelegramJob(env, assignmentId);
      assert.equal(telegramJobs.length, 1);
      const jobPayload = telegramJobs[0].payload;
      assert.equal(readJsonField(jobPayload, 'userId'), studentA.user.id);
      assert.equal(readJsonField(jobPayload, 'notificationId'), String(notifications[0].id));
      assert.equal(readJsonField(jobPayload, 'kind'), 'assignment_assigned');
      assert.equal(readJsonField(jobPayload, 'title'), 'Новое задание');
      assert.equal(readJsonField(jobPayload, 'body'), 'Дополнительная практика');
      assert.equal(readJsonField(jobPayload, 'link'), `/assignment/${assignmentId}`);
      assert.equal(readJsonField(jobPayload, 'ctaLabel'), 'Открыть задание');
      assert.equal(readJsonField(jobPayload, 'homeworkId'), homeworkId);
    }
  } finally {
    if (closeMcp) await closeMcp();
    await env.cleanup();
  }
});

test('create_assignment parity: defaults and ISO date validation match across API and MCP', async () => {
  const env = await makeEnv();
  let closeMcp: (() => Promise<void>) | null = null;
  try {
    const { teacher1, studentA, homeworkId } = await env.bootstrap();

    const apiRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId },
    });
    assert.equal(apiRes.status, 201);
    const apiAssignment = AssignmentResponseSchema.parse(apiRes.json).assignment;
    assert.equal(apiAssignment.titleOverride, '');
    assert.equal(apiAssignment.title, 'Базовая работа');
    assert.equal(apiAssignment.dueAt, null);
    assert.equal(apiAssignment.maxAttempts, 3);
    assert.equal(apiAssignment.showAnswersAfterReview, true);
    assert.equal(apiAssignment.gradingMode, 'mixed');
    assert.equal(apiAssignment.allowAttachments, true);

    const mcp = await connectMcpClient({ sql: env.sql, jobs: env.app.deps.jobs, role: 'teacher', userId: teacher1.user.id });
    closeMcp = mcp.close;
    const mcpRes = await mcp.client.callTool({
      name: 'create_assignment',
      arguments: { student_id: studentA.user.id, homework_id: homeworkId },
    });
    assert.equal(mcpRes.isError, undefined);
    const mcpAssignment = readMcpAssignment(mcpRes);
    assert.equal(mcpAssignment.title, apiAssignment.title);
    assert.equal(mcpAssignment.due_at, apiAssignment.dueAt);
    assert.equal(mcpAssignment.max_attempts, apiAssignment.maxAttempts);
    assert.equal(mcpAssignment.status, apiAssignment.status);

    const beforeAssignments = await env.sql`SELECT COUNT(*)::int AS cnt FROM assignments`;
    const beforeAudit = await env.sql`SELECT COUNT(*)::int AS cnt FROM audit_log WHERE action = 'assignment.create'`;

    const badApi = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId, dueAt: 'not-an-iso-date' },
    });
    assert.equal(badApi.status, 400);
    assert.equal(ErrorResponseSchema.parse(badApi.json).error, 'Некорректная дата dueAt');

    const badMcp = await mcp.client.callTool({
      name: 'create_assignment',
      arguments: { student_id: studentA.user.id, homework_id: homeworkId, due_at: 'not-an-iso-date' },
    });
    assert.equal(badMcp.isError, true);
    assert.equal(firstText(badMcp), 'Некорректная дата dueAt');

    const afterAssignments = await env.sql`SELECT COUNT(*)::int AS cnt FROM assignments`;
    const afterAudit = await env.sql`SELECT COUNT(*)::int AS cnt FROM audit_log WHERE action = 'assignment.create'`;
    assert.equal(Number(afterAssignments[0].cnt), Number(beforeAssignments[0].cnt));
    assert.equal(Number(afterAudit[0].cnt), Number(beforeAudit[0].cnt));
  } finally {
    if (closeMcp) await closeMcp();
    await env.cleanup();
  }
});

test('create_assignment denial: API and MCP deny unlinked students with no assignment, audit, notification, or job side effects', async () => {
  const env = await makeEnv();
  let closeMcp: (() => Promise<void>) | null = null;
  try {
    const { teacher1, studentB, homeworkId } = await env.bootstrap();

    const beforeAssignments = await env.sql`SELECT COUNT(*)::int AS cnt FROM assignments`;
    const beforeAudit = await env.sql`SELECT COUNT(*)::int AS cnt FROM audit_log WHERE action = 'assignment.create'`;
    const beforeNotifications = await env.sql`SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = ${studentB.user.id}`;
    const beforeJobs = await env.sql`SELECT COUNT(*)::int AS cnt FROM jobs WHERE queue = 'telegram_notify'`;

    const deniedApi = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentB.user.id, homeworkId },
    });
    assert.equal(deniedApi.status, 403);
    assert.equal(ErrorResponseSchema.parse(deniedApi.json).error, 'Нет доступа к этому ученику');

    const mcp = await connectMcpClient({ sql: env.sql, jobs: env.app.deps.jobs, role: 'teacher', userId: teacher1.user.id });
    closeMcp = mcp.close;
    const deniedMcp = await mcp.client.callTool({
      name: 'create_assignment',
      arguments: { student_id: studentB.user.id, homework_id: homeworkId },
    });
    assert.equal(deniedMcp.isError, true);
    assert.equal(firstText(deniedMcp), 'Нет доступа к этому ученику');

    const afterAssignments = await env.sql`SELECT COUNT(*)::int AS cnt FROM assignments`;
    const afterAudit = await env.sql`SELECT COUNT(*)::int AS cnt FROM audit_log WHERE action = 'assignment.create'`;
    const afterNotifications = await env.sql`SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = ${studentB.user.id}`;
    const afterJobs = await env.sql`SELECT COUNT(*)::int AS cnt FROM jobs WHERE queue = 'telegram_notify'`;
    assert.equal(Number(afterAssignments[0].cnt), Number(beforeAssignments[0].cnt));
    assert.equal(Number(afterAudit[0].cnt), Number(beforeAudit[0].cnt));
    assert.equal(Number(afterNotifications[0].cnt), Number(beforeNotifications[0].cnt));
    assert.equal(Number(afterJobs[0].cnt), Number(beforeJobs[0].cnt));
  } finally {
    if (closeMcp) await closeMcp();
    await env.cleanup();
  }
});
