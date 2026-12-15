import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

interface SubmitPayload {
  submission: {
    id: string;
    assignmentId: string;
    attemptNo: number;
    status: string;
    autoScore: number | null;
    manualScore: number | null;
    maxScore: number;
  };
  autoFinalized: boolean;
  attachmentCount: number;
  idempotent: boolean;
}

interface PhotoPayload {
  attachmentId: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  imageIncluded: boolean;
}

interface ContentBlock {
  type: string;
  text?: string;
  mimeType?: string;
  data?: string;
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-mcp-student-submit-'));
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
    { body = undefined, cookie = '' }: { body?: unknown; cookie?: string } = {},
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
      jobs: app.deps.jobs,
      mcpActor: { isTutorSecret: false, role, userId },
    });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: `mcp-${role}-submit-test`, version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  async function bootstrapActors() {
    const adminReg = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: { email: 'admin@mcp-submit.local', password: 'password123', fullName: 'Админ Отправки' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(tInv.status, 201);

    const teacher = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher@mcp-submit.local',
        password: 'password123',
        fullName: 'Учитель Отправки',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    const sInv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 3 },
    });
    assert.equal(sInv.status, 201);

    const student = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'student@mcp-submit.local',
        password: 'password123',
        fullName: 'Ученик Отправки',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const otherStudent = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'other@mcp-submit.local',
        password: 'password123',
        fullName: 'Другой Ученик',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(otherStudent.status, 201);

    const hwRes = await req<{ id: string }>('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Отправка через MCP',
        description: 'Работа со снимком решения',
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

    const hwNoAttRes = await req<{ id: string }>('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Без вложений',
        description: 'Работа без снимков',
        allowAttachments: false,
        questions: [{ id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $x = 1$', answer: 1 }],
      },
    });
    assert.equal(hwNoAttRes.status, 201);

    const assignRes = await req<{ assignment: { id: string } }>('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.json.user.id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(assignRes.status, 201);

    const noAttAssignRes = await req<{ assignment: { id: string } }>('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.json.user.id, homeworkId: hwNoAttRes.json.id, maxAttempts: 3 },
    });
    assert.equal(noAttAssignRes.status, 201);

    const otherAssignRes = await req<{ assignment: { id: string } }>('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: otherStudent.json.user.id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(otherAssignRes.status, 201);

    return {
      teacher: { user: teacher.json.user, cookie: teacher.cookie },
      student: { user: student.json.user, cookie: student.cookie },
      otherStudent: { user: otherStudent.json.user, cookie: otherStudent.cookie },
      assignmentId: assignRes.json.assignment.id,
      noAttachmentsAssignmentId: noAttAssignRes.json.assignment.id,
      otherAssignmentId: otherAssignRes.json.assignment.id,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, uploadDir, connectMcp, bootstrapActors, cleanup };
}

test('MCP student submit tool saves photo attachment, enforces idempotency and access, and serves photos', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    const { teacher, student, otherStudent, assignmentId, otherAssignmentId } =
      await env.bootstrapActors();

    const studentClient = await env.connectMcp('student', student.user.id);
    const otherStudentClient = await env.connectMcp('student', otherStudent.user.id);
    const teacherClient = await env.connectMcp('teacher', teacher.user.id);
    clients.push(studentClient, otherStudentClient, teacherClient);

    // 1. Отправка работы с одним PNG-снимком создаёт работу со статусом submitted и вложением.
    const submitted = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: { q1: 4 },
        photos: [
          {
            data_base64: VALID_PNG.toString('base64'),
            question_id: 'q2',
            name: 'solution.png',
            mime_type: 'image/png',
          },
        ],
        idempotency_key: 'student-submit-key-1',
      },
    });
    assert.equal(submitted.isError, undefined);
    const submitBody = submitted.structuredContent as unknown as SubmitPayload;
    assert.equal(submitBody.submission.status, 'submitted');
    assert.equal(submitBody.autoFinalized, false);
    assert.equal(submitBody.attachmentCount, 1);
    assert.equal(submitBody.idempotent, false);
    const submissionId = submitBody.submission.id;

    const [subRow] = await env.sql<{ status: string; attempt_no: number; student_id: string }>`
      SELECT status, attempt_no, student_id FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(subRow.status, 'submitted');
    assert.equal(Number(subRow.attempt_no), 1);
    assert.equal(subRow.student_id, student.user.id);

    const attRows = await env.sql<{ id: string; question_id: string; mime_type: string; storage_key: string }>`
      SELECT id, question_id, mime_type, storage_key
      FROM submission_attachments
      WHERE submission_id = ${submissionId}
    `;
    assert.equal(attRows.length, 1);
    assert.equal(attRows[0].question_id, 'q2');
    assert.equal(attRows[0].mime_type, 'image/png');
    const attachmentId = attRows[0].id;

    const ocrJobs = await env.sql<{ id: string }>`
      SELECT id FROM jobs WHERE queue = 'ocr_homework'
    `;
    assert.equal(ocrJobs.length, 1);

    // 2. Повтор с тем же idempotency_key возвращает ту же работу и не оставляет лишних вложений.
    const replayed = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: { q1: 4 },
        photos: [
          {
            data_base64: VALID_PNG.toString('base64'),
            question_id: 'q2',
            name: 'solution.png',
            mime_type: 'image/png',
          },
        ],
        idempotency_key: 'student-submit-key-1',
      },
    });
    assert.equal(replayed.isError, undefined);
    const replayBody = replayed.structuredContent as unknown as SubmitPayload;
    assert.equal(replayBody.submission.id, submissionId);
    assert.equal(replayBody.idempotent, true);

    const [subCountRow] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submissions WHERE assignment_id = ${assignmentId}
    `;
    assert.equal(Number(subCountRow.cnt), 1);
    const [attCountRow] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt
      FROM submission_attachments
      WHERE assignment_id = ${assignmentId}
    `;
    assert.equal(Number(attCountRow.cnt), 1);

    // 3. Чужое назначение отклоняется, вложений не появляется.
    const foreign = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: otherAssignmentId,
        answers: { q1: 4 },
        photos: [{ data_base64: VALID_PNG.toString('base64'), question_id: 'q2' }],
      },
    });
    assert.equal(foreign.isError, true);
    const [foreignAttCount] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt
      FROM submission_attachments
      WHERE assignment_id = ${otherAssignmentId}
    `;
    assert.equal(Number(foreignAttCount.cnt), 0);

    // 4. Некорректный base64 отклоняется без осиротевших строк в БД и файлов в хранилище.
    const filesBeforeInvalid = listFilesRecursive(env.uploadDir);
    const [attBeforeRow] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submission_attachments
    `;
    const invalidPhoto = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: { q1: 4 },
        photos: [{ data_base64: '%%%not-valid-base64%%%', question_id: 'q2' }],
      },
    });
    assert.equal(invalidPhoto.isError, true);
    const [attAfterRow] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submission_attachments
    `;
    assert.equal(Number(attAfterRow.cnt), Number(attBeforeRow.cnt));
    assert.deepEqual(listFilesRecursive(env.uploadDir), filesBeforeInvalid);

    // 5. Ученик получает точные байты своего снимка.
    const photo = await studentClient.callTool({
      name: 'get_my_submission_photo',
      arguments: { submission_id: submissionId, attachment_id: attachmentId },
    });
    assert.equal(photo.isError, undefined);
    const photoBody = photo.structuredContent as unknown as PhotoPayload;
    assert.equal(photoBody.attachmentId, attachmentId);
    assert.equal(photoBody.mimeType, 'image/png');
    assert.equal(photoBody.imageIncluded, true);
    assert.equal(photoBody.url.includes('/api/media/'), true);
    const blocks = photo.content as unknown as ContentBlock[];
    assert.equal(blocks[0]?.type, 'text');
    const imageBlock = blocks.find((block) => block.type === 'image');
    assert.ok(imageBlock);
    assert.equal(imageBlock.mimeType, 'image/png');
    assert.equal(imageBlock.data, VALID_PNG.toString('base64'));

    // 6. Другой ученик и преподаватель не могут получить фото через ученический инструмент.
    const foreignPhoto = await otherStudentClient.callTool({
      name: 'get_my_submission_photo',
      arguments: { submission_id: submissionId, attachment_id: attachmentId },
    });
    assert.equal(foreignPhoto.isError, true);

    const teacherTools = (await teacherClient.listTools()).tools.map((tool) => tool.name);
    assert.equal(teacherTools.includes('get_my_submission_photo'), false);
    assert.equal(teacherTools.includes('submit_my_assignment'), false);
    let teacherDenied = false;
    try {
      const denied = await teacherClient.callTool({
        name: 'get_my_submission_photo',
        arguments: { submission_id: submissionId, attachment_id: attachmentId },
      });
      teacherDenied = Boolean(denied.isError);
    } catch {
      teacherDenied = true;
    }
    assert.equal(teacherDenied, true);

    // 7. PDF-вложение возвращает ссылку без image-блока.
    const pdfSubmit = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: { q1: 4 },
        photos: [
          {
            data_base64: VALID_PDF.toString('base64'),
            question_id: 'q2',
            name: 'solution.pdf',
            mime_type: 'application/pdf',
          },
        ],
      },
    });
    assert.equal(pdfSubmit.isError, undefined);
    const pdfBody = pdfSubmit.structuredContent as unknown as SubmitPayload;
    assert.equal(pdfBody.submission.attemptNo, 2);
    const [pdfAtt] = await env.sql<{ id: string }>`
      SELECT id FROM submission_attachments WHERE submission_id = ${pdfBody.submission.id}
    `;
    assert.ok(pdfAtt);

    const pdfPhoto = await studentClient.callTool({
      name: 'get_my_submission_photo',
      arguments: { submission_id: pdfBody.submission.id, attachment_id: pdfAtt.id },
    });
    assert.equal(pdfPhoto.isError, undefined);
    const pdfPhotoBody = pdfPhoto.structuredContent as unknown as PhotoPayload;
    assert.equal(pdfPhotoBody.mimeType, 'application/pdf');
    assert.equal(pdfPhotoBody.imageIncluded, false);
    assert.equal(pdfPhotoBody.url.includes('/api/media/'), true);
    const pdfBlocks = pdfPhoto.content as unknown as ContentBlock[];
    assert.equal(pdfBlocks.some((block) => block.type === 'image'), false);
    assert.equal(pdfBlocks[0]?.type, 'text');
    assert.equal(String(pdfBlocks[0]?.text).includes(pdfPhotoBody.url), true);

    // 8. Ошибка ядра (все задания пропущены без вложений) не оставляет файлов и строк вложений.
    const filesBeforeCoreError = listFilesRecursive(env.uploadDir);
    const [attBeforeCoreError] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submission_attachments
    `;
    const coreError = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: {},
        skipped: ['q1', 'q2'],
      },
    });
    assert.equal(coreError.isError, true);
    const [attAfterCoreError] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submission_attachments
    `;
    assert.equal(Number(attAfterCoreError.cnt), Number(attBeforeCoreError.cnt));
    assert.deepEqual(listFilesRecursive(env.uploadDir), filesBeforeCoreError);

    // 9. Повтор с тем же idempotency_key и фото успешен даже после отключения вложений:
    // возвращается та же работа, новых файлов и строк вложений не появляется.
    await env.sql`
      UPDATE homework SET allow_attachments = false
      WHERE id = (SELECT homework_id FROM assignments WHERE id = ${assignmentId})
    `;
    const filesBeforeReplay = listFilesRecursive(env.uploadDir);
    const [attBeforeReplay] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submission_attachments
    `;
    const [subBeforeReplay] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submissions WHERE assignment_id = ${assignmentId}
    `;
    const replayAfterDisable = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: { q1: 4 },
        photos: [
          {
            data_base64: VALID_PNG.toString('base64'),
            question_id: 'q2',
            name: 'solution.png',
            mime_type: 'image/png',
          },
        ],
        idempotency_key: 'student-submit-key-1',
      },
    });
    assert.equal(replayAfterDisable.isError, undefined);
    const replayAfterDisableBody = replayAfterDisable.structuredContent as unknown as SubmitPayload;
    assert.equal(replayAfterDisableBody.submission.id, submissionId);
    assert.equal(replayAfterDisableBody.idempotent, true);
    assert.equal(replayAfterDisableBody.attachmentCount, 1);
    const [attAfterReplay] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submission_attachments
    `;
    assert.equal(Number(attAfterReplay.cnt), Number(attBeforeReplay.cnt));
    const [subAfterReplay] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt FROM submissions WHERE assignment_id = ${assignmentId}
    `;
    assert.equal(Number(subAfterReplay.cnt), Number(subBeforeReplay.cnt));
    assert.deepEqual(listFilesRecursive(env.uploadDir), filesBeforeReplay);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
}, 60000);

test('MCP student submit tool enforces attachment policy and aggregate photo size', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    const { student, assignmentId, noAttachmentsAssignmentId } = await env.bootstrapActors();
    const studentClient = await env.connectMcp('student', student.user.id);
    clients.push(studentClient);

    const filesBefore = listFilesRecursive(env.uploadDir);

    // Вложения отключены для работы: фото отклоняется без записи в БД и хранилище.
    const disabled = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: noAttachmentsAssignmentId,
        answers: { q1: 1 },
        photos: [{ data_base64: VALID_PNG.toString('base64'), question_id: 'q1' }],
      },
    });
    assert.equal(disabled.isError, true);
    const disabledText = String((disabled.content as unknown as ContentBlock[])[0]?.text || '');
    assert.equal(disabledText.includes('Вложения отключены для этой работы'), true);
    const [disabledAttCount] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt
      FROM submission_attachments
      WHERE assignment_id = ${noAttachmentsAssignmentId}
    `;
    assert.equal(Number(disabledAttCount.cnt), 0);
    assert.deepEqual(listFilesRecursive(env.uploadDir), filesBefore);

    // Суммарный размер фото больше 16 МБ отклоняется, даже если каждый файл < 15 МБ.
    const largePng = Buffer.alloc(8.5 * 1024 * 1024);
    VALID_PNG.copy(largePng);
    const largeBase64 = largePng.toString('base64');
    const oversize = await studentClient.callTool({
      name: 'submit_my_assignment',
      arguments: {
        assignment_id: assignmentId,
        answers: { q1: 4 },
        photos: [
          { data_base64: largeBase64, question_id: 'q2', mime_type: 'image/png' },
          { data_base64: largeBase64, question_id: 'q2', mime_type: 'image/png' },
        ],
      },
    });
    assert.equal(oversize.isError, true);
    const oversizeText = String((oversize.content as unknown as ContentBlock[])[0]?.text || '');
    assert.equal(oversizeText.includes('Общий размер фото не должен превышать 16 МБ'), true);
    const [oversizeAttCount] = await env.sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt
      FROM submission_attachments
      WHERE assignment_id = ${assignmentId}
    `;
    assert.equal(Number(oversizeAttCount.cnt), 0);
    assert.deepEqual(listFilesRecursive(env.uploadDir), filesBefore);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
}, 60000);
