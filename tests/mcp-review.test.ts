import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { resolveSubmissionHomework } from '../lib.ts';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import {
  applySubmissionReview,
  loadDetailedSubmission,
} from '../server/modules/review-service.ts';
import type { AuthRole } from '../server/types.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const REVIEW_TOOL_NAMES = [
  'get_submission',
  'get_submission_photos',
  'review_submission',
  'annotate_submission_photo',
  'delete_submission_annotation',
] as const;

interface SubmissionPayload {
  submission: {
    id: string;
    questions: { id: string }[];
    reviews: { verdict: string }[];
    attachments: { id: string; url: string }[];
  };
}

interface PhotosPayload {
  attachments: { id: string; imageIncluded: boolean }[];
}

interface ReviewPayload {
  status: string;
  manualScore: number;
  maxScore: number;
  reviews: { verdict: string }[];
}

interface AnnotationPayload {
  annotation: { kind: string; geometry: { x: number; y: number } };
}

interface ImageContentBlock {
  type: string;
  mimeType?: string;
  data?: string;
}

async function makeEnv({ isDev = false } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-mcp-review-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev,
  });

  async function req<T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    {
      body = undefined,
      formData = undefined,
      cookie = '',
      bearer = '',
    }: {
      body?: unknown;
      formData?: FormData;
      cookie?: string;
      bearer?: string;
    } = {},
  ): Promise<{ status: number; json: T; cookie: string }> {
    const headers = new Headers();
    if (body !== undefined && formData === undefined) headers.set('Content-Type', 'application/json');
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

  async function bootstrapActors() {
    const adminReg = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: { email: 'admin@mcp-review.local', password: 'password123', fullName: 'Админ Проверки' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req<{ code: string }>('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacher1 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@mcp-review.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await req<{ user: { id: string } }>('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@mcp-review.local',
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
        email: 'student@mcp-review.local',
        password: 'password123',
        fullName: 'Ученик Альфа',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const hwRes = await req<{ id: string }>('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Проверка через MCP',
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

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: teacher1.json.user, cookie: teacher1.cookie },
      teacher2: { user: teacher2.json.user, cookie: teacher2.cookie },
      student: { user: student.json.user, cookie: student.cookie },
      homeworkId,
      assignmentId,
      attachmentId,
      submissionId,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, req, connectMcp, bootstrapActors, cleanup };
}

test('MCP review tools load submissions, return photo bytes, apply reviews, annotate, and enforce RBAC', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    // 1. Полный сценарий: преподаватель и ученик, домашка, задание, загрузка фото и отправка работы
    const { teacher1, teacher2, student, submissionId, attachmentId } = await env.bootstrapActors();

    const teacherClient = await env.connectMcp('teacher', teacher1.user.id);
    const otherTeacherClient = await env.connectMcp('teacher', teacher2.user.id);
    const studentClient = await env.connectMcp('student', student.user.id);
    clients.push(teacherClient, otherTeacherClient, studentClient);

    // 2. get_submission отдаёт работу с вложениями, без оценок
    const detail = await teacherClient.callTool({
      name: 'get_submission',
      arguments: { submission_id: submissionId },
    });
    assert.equal(detail.isError, undefined);
    // Tool results are unvalidated JSON from the SDK boundary; the frozen contract shape is asserted below.
    const submission = (detail.structuredContent as unknown as SubmissionPayload).submission;
    assert.equal(submission.id, submissionId);
    assert.equal(submission.questions.length, 2);
    assert.equal(submission.reviews.length, 0);
    assert.equal(submission.attachments.length, 1);
    assert.equal(submission.attachments[0].id, attachmentId);
    assert.equal(submission.attachments[0].url.includes('/api/media/'), true);

    // 3. get_submission_photos возвращает реальные байты изображения
    const photos = await teacherClient.callTool({
      name: 'get_submission_photos',
      arguments: { submission_id: submissionId, question_id: 'q2' },
    });
    assert.equal(photos.isError, undefined);
    // SDK tool output is untyped at this boundary.
    const photoMeta = (photos.structuredContent as unknown as PhotosPayload).attachments;
    assert.equal(photoMeta.length, 1);
    assert.equal(photoMeta[0].imageIncluded, true);
    // SDK tool output is untyped at this boundary.
    const imageBlock = (photos.content as unknown as ImageContentBlock[]).find((block) => block.type === 'image');
    assert.ok(imageBlock);
    assert.equal(imageBlock.mimeType, 'image/png');
    assert.equal(imageBlock.data, VALID_PNG.toString('base64'));

    // 4. review_submission сохраняет оценку и баллы, затем переводит работу на доработку
    const reviewed = await teacherClient.callTool({
      name: 'review_submission',
      arguments: {
        submission_id: submissionId,
        reviews: [{ question_id: 'q2', verdict: 'correct', points: 2, max_points: 2, comment_md: 'Верно' }],
        status: 'reviewed',
        summary_comment: 'Работа зачтена',
      },
    });
    assert.equal(reviewed.isError, undefined);
    // SDK tool output is untyped at this boundary.
    const reviewedBody = reviewed.structuredContent as unknown as ReviewPayload;
    assert.equal(reviewedBody.status, 'reviewed');
    // q1 (number, верный ответ) даёт 1 балл автопроверки, q2 (открытый) — 2 балла проверки.
    assert.equal(reviewedBody.manualScore, 3);
    assert.equal(reviewedBody.maxScore, 3);
    assert.equal(reviewedBody.reviews.length, 1);
    assert.equal(reviewedBody.reviews[0].verdict, 'correct');

    const [reviewedRow] = await env.sql<{ status: string; manual_score: number; summary_comment: string }>`
      SELECT status, manual_score, summary_comment FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(reviewedRow.status, 'reviewed');
    assert.equal(Number(reviewedRow.manual_score), 3);
    assert.equal(reviewedRow.summary_comment, 'Работа зачтена');

    // Update review without status keeps DB status and normalizes a spaced question id.
    const updated = await teacherClient.callTool({
      name: 'review_submission',
      arguments: {
        submission_id: submissionId,
        reviews: [{ question_id: ' q2 ', verdict: 'correct', points: 2, max_points: 2, comment_md: 'Уточнение' }],
      },
    });
    assert.equal(updated.isError, undefined);
    // SDK tool output is untyped at this boundary.
    const updatedBody = updated.structuredContent as unknown as ReviewPayload;
    assert.equal(updatedBody.status, 'reviewed');
    assert.equal(updatedBody.reviews.length, 1);

    const revision = await teacherClient.callTool({
      name: 'review_submission',
      arguments: {
        submission_id: submissionId,
        status: 'needs_revision',
        summary_comment: 'Нужно подробнее расписать доказательство',
      },
    });
    assert.equal(revision.isError, undefined);
    // SDK tool output is untyped at this boundary.
    assert.equal((revision.structuredContent as unknown as ReviewPayload).status, 'needs_revision');
    const [revisionRow] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(revisionRow.status, 'needs_revision');

    const reopened = await teacherClient.callTool({
      name: 'review_submission',
      arguments: { submission_id: submissionId, status: 'in_review' },
    });
    assert.equal(reopened.isError, undefined);
    // SDK tool output is untyped at this boundary.
    assert.equal((reopened.structuredContent as unknown as ReviewPayload).status, 'in_review');
    const [reopenedRow] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(reopenedRow.status, 'in_review');

    // 5. annotate_submission_photo сохраняет pin и отклоняет некорректную геометрию rect
    const pinned = await teacherClient.callTool({
      name: 'annotate_submission_photo',
      arguments: { attachment_id: attachmentId, kind: 'pin', x: 0.4, y: 0.5, comment_md: 'Ошибка здесь' },
    });
    assert.equal(pinned.isError, undefined);
    // SDK tool output is untyped at this boundary.
    const annotation = (pinned.structuredContent as unknown as AnnotationPayload).annotation;
    assert.equal(annotation.kind, 'pin');
    assert.equal(annotation.geometry.x, 0.4);
    assert.equal(annotation.geometry.y, 0.5);

    const badRect = await teacherClient.callTool({
      name: 'annotate_submission_photo',
      arguments: { attachment_id: attachmentId, kind: 'rect', x: 0.1, y: 0.1, w: 0, h: 0.2 },
    });
    assert.equal(badRect.isError, true);

    // 6. RBAC: чужой преподаватель не видит работу, ученику инструменты проверки недоступны
    const foreign = await otherTeacherClient.callTool({
      name: 'get_submission',
      arguments: { submission_id: submissionId },
    });
    assert.equal(foreign.isError, true);
    // SDK tool output is untyped at this boundary.
    const foreignContent = foreign.content as unknown as { type: string; text?: string }[];
    assert.equal(String(foreignContent[0]?.text).includes('Нет доступа'), true);

    const teacherTools = (await teacherClient.listTools()).tools.map((tool) => tool.name);
    const studentTools = (await studentClient.listTools()).tools.map((tool) => tool.name);
    for (const name of REVIEW_TOOL_NAMES) {
      assert.equal(teacherTools.includes(name), true);
      assert.equal(studentTools.includes(name), false);
    }

    // get_submission works without configured storage: attachment URLs fall back to the API route.
    const noStorageServer = createMcpServer({
      sql: env.sql,
      mcpActor: { isTutorSecret: false, role: 'teacher', userId: teacher1.user.id },
    });
    const [nsServerTransport, nsClientTransport] = InMemoryTransport.createLinkedPair();
    const noStorageClient = new Client({ name: 'mcp-no-storage-test', version: '1.0.0' });
    await Promise.all([noStorageServer.connect(nsServerTransport), noStorageClient.connect(nsClientTransport)]);
    clients.push(noStorageClient);
    const noStorageDetail = await noStorageClient.callTool({
      name: 'get_submission',
      arguments: { submission_id: submissionId },
    });
    assert.equal(noStorageDetail.isError, undefined);
    // SDK tool output is untyped at this boundary.
    const noStoragePayload = noStorageDetail.structuredContent as unknown as SubmissionPayload;
    assert.equal(noStoragePayload.submission.attachments[0].url.includes('/api/media/'), true);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
}, 60000);

test('MCP review defaults, atomic review batches, and annotation deletion RBAC', async () => {
  const env = await makeEnv();
  const clients: Client[] = [];
  try {
    const { teacher1, teacher2, submissionId, attachmentId } = await env.bootstrapActors();
    const teacherClient = await env.connectMcp('teacher', teacher1.user.id);
    const otherTeacherClient = await env.connectMcp('teacher', teacher2.user.id);
    clients.push(teacherClient, otherTeacherClient);

    // partial без баллов отклоняется до любых записей
    const partial = await teacherClient.callTool({
      name: 'review_submission',
      arguments: {
        submission_id: submissionId,
        reviews: [{ question_id: 'q1', verdict: 'partial' }],
      },
    });
    assert.equal(partial.isError, true);
    const partialContent = partial.content as unknown as { type: string; text?: string }[];
    assert.equal(
      String(partialContent[0]?.text).includes('Для вердикта partial или revision укажите баллы'),
      true,
    );
    const afterPartial = await env.sql`
      SELECT id FROM submission_reviews WHERE submission_id = ${submissionId}
    `;
    assert.equal(afterPartial.length, 0);

    // атомарность: валидная оценка q2 откатывается вместе с несуществующим заданием
    const atomic = await teacherClient.callTool({
      name: 'review_submission',
      arguments: {
        submission_id: submissionId,
        reviews: [
          { question_id: 'q2', verdict: 'correct', points: 1 },
          { question_id: 'missing-question', verdict: 'correct' },
        ],
      },
    });
    assert.equal(atomic.isError, true);
    const afterAtomic = await env.sql`
      SELECT question_id FROM submission_reviews WHERE submission_id = ${submissionId}
    `;
    assert.equal(afterAtomic.length, 0);
    const [afterAtomicStatus] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(afterAtomicStatus.status, 'submitted');

    // correct без баллов получает максимум задания (q2: maxPoints=2)
    const correct = await teacherClient.callTool({
      name: 'review_submission',
      arguments: {
        submission_id: submissionId,
        reviews: [{ question_id: 'q2', verdict: 'correct' }],
      },
    });
    assert.equal(correct.isError, undefined);
    const correctBody = correct.structuredContent as unknown as {
      status: string;
      reviews: { questionId: string; verdict: string; points: number; maxPoints: number }[];
    };
    assert.equal(correctBody.status, 'in_review');
    assert.equal(correctBody.reviews.length, 1);
    assert.equal(correctBody.reviews[0].points, 2);
    assert.equal(correctBody.reviews[0].maxPoints, 2);

    // удаление пометки: чужой преподаватель получает ошибку и пометка остаётся
    const pinned = await teacherClient.callTool({
      name: 'annotate_submission_photo',
      arguments: { attachment_id: attachmentId, kind: 'pin', x: 0.2, y: 0.3, comment_md: 'Проверить шаг' },
    });
    assert.equal(pinned.isError, undefined);
    const pinnedPayload = pinned.structuredContent as unknown as { annotation: { id: string } };
    const annotationId = pinnedPayload.annotation.id;

    const foreignDelete = await otherTeacherClient.callTool({
      name: 'delete_submission_annotation',
      arguments: { annotation_id: annotationId },
    });
    assert.equal(foreignDelete.isError, true);
    const foreignDeleteContent = foreignDelete.content as unknown as { type: string; text?: string }[];
    assert.equal(String(foreignDeleteContent[0]?.text).includes('Нет доступа'), true);
    const afterForeign = await env.sql<{ id: string }>`
      SELECT id FROM attachment_annotations WHERE id = ${annotationId}
    `;
    assert.equal(afterForeign.length, 1);

    const ownDelete = await teacherClient.callTool({
      name: 'delete_submission_annotation',
      arguments: { annotation_id: annotationId },
    });
    assert.equal(ownDelete.isError, undefined);
    const ownDeleteBody = ownDelete.structuredContent as unknown as { annotationId: string; deleted: boolean };
    assert.equal(ownDeleteBody.annotationId, annotationId);
    assert.equal(ownDeleteBody.deleted, true);
    const afterOwn = await env.sql<{ id: string }>`
      SELECT id FROM attachment_annotations WHERE id = ${annotationId}
    `;
    assert.equal(afterOwn.length, 0);

    const missingDelete = await teacherClient.callTool({
      name: 'delete_submission_annotation',
      arguments: { annotation_id: annotationId },
    });
    assert.equal(missingDelete.isError, true);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await env.cleanup();
  }
}, 60000);

test('applySubmissionReview rolls back written reviews when finalize access is denied', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, homeworkId, submissionId } = await env.bootstrapActors();
    const storage = env.app.deps.storage;

    const [homeworkRow] = await env.sql<{ data: unknown; title: string }>`
      SELECT data, title FROM homework WHERE id = ${homeworkId} LIMIT 1
    `;
    assert.ok(homeworkRow);
    const homeworkData = resolveSubmissionHomework(null, homeworkRow.data, homeworkRow.title);

    // Initial access succeeds, but the access check repeated inside finalizeSubmissionTx fails
    // after the review has already been written in the same transaction.
    let accessCalls = 0;
    const denied = await applySubmissionReview({
      sql: env.sql,
      storage,
      submissionId,
      homeworkData,
      reviews: [{ questionId: 'q2', verdict: 'correct', points: 2 }],
      status: 'reviewed',
      actorId: teacher1.user.id,
      canAccess: async () => {
        accessCalls += 1;
        return accessCalls === 1;
      },
    });

    assert.equal(accessCalls, 2);
    if (denied.error === undefined) throw new Error('expected finalize access denial');
    assert.equal(denied.error, 'Нет доступа к этой работе');
    assert.equal(denied.code, 403);

    const persistedReviews = await env.sql<{ id: string }>`
      SELECT id FROM submission_reviews WHERE submission_id = ${submissionId}
    `;
    assert.equal(persistedReviews.length, 0);
    const [submissionAfterDenial] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(submissionAfterDenial.status, 'submitted');

    const loadedAfterDenial = await loadDetailedSubmission({ sql: env.sql, storage, submissionId });
    assert.ok(loadedAfterDenial);
    assert.equal(loadedAfterDenial.submission.status, 'submitted');
    assert.equal(loadedAfterDenial.submission.reviews.length, 0);

    // Same call with full access commits the review and moves the submission to reviewed.
    const succeeded = await applySubmissionReview({
      sql: env.sql,
      storage,
      submissionId,
      homeworkData,
      reviews: [{ questionId: 'q2', verdict: 'correct', points: 2 }],
      status: 'reviewed',
      actorId: teacher1.user.id,
      canAccess: async () => true,
    });
    if (succeeded.error !== undefined) throw new Error(`unexpected error: ${succeeded.error}`);
    assert.equal(succeeded.statusAfter, 'reviewed');
    assert.equal(succeeded.submission?.status, 'reviewed');

    const [submissionAfterSuccess] = await env.sql<{ status: string }>`
      SELECT status FROM submissions WHERE id = ${submissionId}
    `;
    assert.equal(submissionAfterSuccess.status, 'reviewed');
    const savedReviews = await env.sql<{ question_id: string; verdict: string; points: number }>`
      SELECT question_id, verdict, points FROM submission_reviews WHERE submission_id = ${submissionId}
    `;
    assert.equal(savedReviews.length, 1);
    assert.equal(savedReviews[0].question_id, 'q2');
    assert.equal(savedReviews[0].verdict, 'correct');
    assert.equal(Number(savedReviews[0].points), 2);

    const loadedAfterSuccess = await loadDetailedSubmission({ sql: env.sql, storage, submissionId });
    assert.ok(loadedAfterSuccess);
    assert.equal(loadedAfterSuccess.submission.status, 'reviewed');
    assert.equal(loadedAfterSuccess.submission.reviews.length, 1);
  } finally {
    await env.cleanup();
  }
}, 60000);
