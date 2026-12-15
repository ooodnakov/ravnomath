import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import type { AuthRole, JobQueue } from '../server/types.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const OCR_TOOL_NAMES = ['request_submission_ocr', 'get_submission_ocr'] as const;

interface OcrRunPayload {
  run: {
    id: string;
    status: string;
    model: string;
    workerId: string;
    error: string | null;
    createdAt: string;
  };
}

interface OcrStatusPayload {
  ocr: {
    id: string;
    submissionId: string;
    status: string;
    model: string;
    matches: unknown[];
  } | null;
  workerOnline: boolean;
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

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-mcp-ocr-'));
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
      formData = undefined,
      cookie = '',
    }: { body?: unknown; formData?: FormData; cookie?: string } = {},
  ): Promise<{ status: number; json: T; cookie: string }> {
    const headers = new Headers();
    if (body !== undefined && formData === undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);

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
    const json = contentType.includes('application/json') ? ((await response.json()) as T) : (null as T);
    return { status: response.status, json, cookie: nextCookie };
  }

  async function connectMcp(role: AuthRole, userId: string, jobs?: JobQueue | null) {
    const server = createMcpServer({
      sql,
      storage: app.deps.storage,
      jobs,
      mcpActor: { isTutorSecret: false, role, userId },
    });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `mcp-ocr-${role}-test`, version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  function makeStubJobs() {
    const enqueued: unknown[] = [];
    const jobs: JobQueue = {
      ...app.deps.jobs,
      enqueueJob: async (input) => {
        enqueued.push(input);
        return app.deps.jobs.enqueueJob(input);
      },
    };
    return { jobs, enqueued };
  }

  async function bootstrapActors() {
    const adminReg = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: { email: 'admin@mcp-ocr.local', password: 'password123', fullName: 'Админ OCR' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacher1 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@mcp-ocr.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@mcp-ocr.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const sInv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    assert.equal(sInv.status, 201);

    const student = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student@mcp-ocr.local',
        password: 'password123',
        fullName: 'Ученик Альфа',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const hwRes = await req<{ id: string }>('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Распознавание через MCP',
        description: 'Работа с фотографией решения',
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
    const homeworkId = hwRes.json.id;

    const assignRes = await req<{ assignment: { id: string } }>('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student.json.user.id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(assignRes.status, 201);
    const assignmentId = assignRes.json.assignment.id;

    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'solution.png', { type: 'image/png' }));
    fd.append('assignmentId', assignmentId);
    fd.append('questionId', 'q2');
    const upload = await req<{ attachment: { id: string } }>('POST', '/api/media/upload', {
      cookie: student.cookie,
      formData: fd,
    });
    assert.equal(upload.status, 201);
    const attachmentId = upload.json.attachment.id;

    const submitRes = await req<{ submission: { id: string } }>(
      'POST',
      `/api/assignments/${assignmentId}/submit`,
      {
        cookie: student.cookie,
        body: {
          answers: { q1: 4, q2: 'Треугольники равны по двум сторонам и углу между ними' },
          attachmentIds: [attachmentId],
        },
      },
    );
    assert.equal(submitRes.status, 201);
    const submissionId = submitRes.json.submission.id;

    const assignNoAttach = await req<{ assignment: { id: string } }>('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student.json.user.id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(assignNoAttach.status, 201);
    const submitNoAttach = await req<{ submission: { id: string } }>(
      'POST',
      `/api/assignments/${assignNoAttach.json.assignment.id}/submit`,
      {
        cookie: student.cookie,
        body: {
          answers: { q1: 4, q2: 'Без фотографии' },
        },
      },
    );
    assert.equal(submitNoAttach.status, 201);
    const noAttachmentSubmissionId = submitNoAttach.json.submission.id;

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: teacher1.json.user, cookie: teacher1.cookie },
      teacher2: { user: teacher2.json.user, cookie: teacher2.cookie },
      student: { user: student.json.user, cookie: student.cookie },
      homeworkId,
      assignmentId,
      attachmentId,
      submissionId,
      noAttachmentSubmissionId,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, req, connectMcp, makeStubJobs, bootstrapActors, cleanup };
}

test('MCP OCR tools enqueue OCR runs, report status, and enforce RBAC', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    const { teacher1, teacher2, student, submissionId, noAttachmentSubmissionId } =
      await env.bootstrapActors();

    const stub = env.makeStubJobs();
    const teacherClient = await env.connectMcp('teacher', teacher1.user.id, stub.jobs);
    const teacherNoJobsClient = await env.connectMcp('teacher', teacher1.user.id);
    const otherTeacherClient = await env.connectMcp('teacher', teacher2.user.id, stub.jobs);
    const studentClient = await env.connectMcp('student', student.user.id, stub.jobs);
    clients.push(teacherClient, teacherNoJobsClient, otherTeacherClient, studentClient);

    const teacherTools = (await teacherClient.listTools()).tools.map((tool) => tool.name);
    const studentTools = (await studentClient.listTools()).tools.map((tool) => tool.name);
    for (const name of OCR_TOOL_NAMES) {
      assert.equal(teacherTools.includes(name), true);
      assert.equal(studentTools.includes(name), false);
    }

    // 1. Работа без вложений: распознавание не запускалось.
    const before = await teacherClient.callTool({
      name: 'get_submission_ocr',
      arguments: { submission_id: noAttachmentSubmissionId },
    });
    assert.equal(before.isError, undefined);
    const beforeBody = before.structuredContent as unknown as OcrStatusPayload;
    assert.equal(beforeBody.ocr, null);
    assert.equal(beforeBody.workerOnline, false);
    assert.equal(textOf(before).includes('Распознавание ещё не запускалось'), true);

    // 2. request_submission_ocr без force возвращает активный запуск, созданный при отправке работы.
    const requested = await teacherClient.callTool({
      name: 'request_submission_ocr',
      arguments: { submission_id: submissionId },
    });
    assert.equal(requested.isError, undefined);
    assert.equal((requested.structuredContent as unknown as OcrRunPayload).run.status, 'queued');
    assert.equal(stub.enqueued.length, 0);

    // 3. force перезапускает распознавание новым заданием очереди.
    const forced = await teacherClient.callTool({
      name: 'request_submission_ocr',
      arguments: { submission_id: submissionId, force: true },
    });
    assert.equal(forced.isError, undefined);
    const forcedBody = forced.structuredContent as unknown as OcrRunPayload;
    assert.equal(forcedBody.run.status, 'queued');
    assert.equal(forcedBody.run.error, null);
    assert.equal(typeof forcedBody.run.id, 'string');
    assert.equal(typeof forcedBody.run.createdAt, 'string');
    assert.equal(stub.enqueued.length, 1);

    // 4. get_submission_ocr возвращает созданный запуск.
    const status = await teacherClient.callTool({
      name: 'get_submission_ocr',
      arguments: { submission_id: submissionId },
    });
    assert.equal(status.isError, undefined);
    const statusBody = status.structuredContent as unknown as OcrStatusPayload;
    assert.ok(statusBody.ocr);
    assert.equal(statusBody.ocr.id, forcedBody.run.id);
    assert.equal(statusBody.ocr.submissionId, submissionId);
    assert.equal(statusBody.ocr.status, 'queued');
    assert.equal(statusBody.ocr.matches.length, 0);
    assert.equal(statusBody.workerOnline, false);
    assert.equal(textOf(status).includes('queued'), true);

    // 5. Работа без вложений не ставится в распознавание.
    const noAttachments = await teacherClient.callTool({
      name: 'request_submission_ocr',
      arguments: { submission_id: noAttachmentSubmissionId },
    });
    assert.equal(noAttachments.isError, true);
    assert.equal(textOf(noAttachments).includes('нет вложений'), true);
    assert.equal(stub.enqueued.length, 1);

    // 6. Чужой преподаватель не имеет доступа.
    const foreignRequest = await otherTeacherClient.callTool({
      name: 'request_submission_ocr',
      arguments: { submission_id: submissionId },
    });
    assert.equal(foreignRequest.isError, true);
    assert.equal(textOf(foreignRequest).includes('Нет доступа к этой работе'), true);

    const foreignStatus = await otherTeacherClient.callTool({
      name: 'get_submission_ocr',
      arguments: { submission_id: submissionId },
    });
    assert.equal(foreignStatus.isError, true);
    assert.equal(textOf(foreignStatus).includes('Нет доступа к этой работе'), true);

    // 6. Без очереди заданий запуск недоступен.
    const noJobs = await teacherNoJobsClient.callTool({
      name: 'request_submission_ocr',
      arguments: { submission_id: submissionId },
    });
    assert.equal(noJobs.isError, true);
    assert.equal(textOf(noJobs).includes('Очередь заданий недоступна'), true);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
}, 60000);
