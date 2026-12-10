import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import {
  MEDIA_STORAGE_CLEANUP_QUEUE,
  createMediaStorageCleanupHandler,
} from '../server/modules/media.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

interface ReqOptions {
  body?: unknown;
  formData?: FormData;
  cookie?: string;
  bearer?: string;
}

interface ReqResult {
  status: number;
  headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  buffer: Buffer | null;
  cookie: string;
}

async function makeEnv({ freshDb = false }: { freshDb?: boolean } = {}) {
  const { db, sql } = freshDb
    ? await (async () => {
        const fresh = new PGlite();
        await fresh.waitReady;
        return { db: fresh, sql: createPgliteSql(fresh) };
      })()
    : await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-assign-media-test-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, formData = undefined, cookie = '', bearer = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    if (body !== undefined && !formData) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: formData || (body !== undefined ? JSON.stringify(body) : undefined),
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookieHeader);
    const nextCookie = sessionMatch ? sessionMatch[1] : cookie;

    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    let buffer: Buffer | null = null;
    if (contentType.includes('application/json')) {
      json = await response.json().catch(() => null);
    } else {
      buffer = Buffer.from(await response.arrayBuffer());
    }
    return { status: response.status, headers: response.headers, json, buffer, cookie: nextCookie };
  }

  async function bootstrap() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@media-sec.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 5 },
    });
    assert.equal(teacherInv.status, 201);

    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@media-sec.local',
        password: 'password123',
        fullName: 'Учитель',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    const studentInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(studentInv.status, 201);

    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@media-sec.local',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: studentInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    const hwRes = await req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Контрольная с проверкой',
        description: 'Тест архивации и медиа',
        isPublic: true,
        gradingMode: 'mixed',
        questions: [
          { id: 'q1', type: 'number', prompt: 'Вычислите $2 + 2$', answer: 4, topic: 'Арифметика' },
          { id: 'q2', type: 'open', prompt: 'Докажите теорему', maxPoints: 2, topic: 'Геометрия' },
        ],
      },
    });
    assert.equal(hwRes.status, 201);

    const asgnRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: {
        studentId: student.json.user.id,
        homeworkId: hwRes.json.id,
        titleOverride: 'Персональная контрольная',
        maxAttempts: 3,
      },
    });
    assert.equal(asgnRes.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher: { user: teacher.json.user, cookie: teacher.cookie },
      student: { user: student.json.user, cookie: student.cookie },
      homeworkId: hwRes.json.id as string,
      assignment: asgnRes.json.assignment,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, uploadDir, req, bootstrap, cleanup };
}

test('0028_assignments_archive migration is idempotent and changes submission_attachments FK to ON DELETE SET NULL', async () => {
  const env = await makeEnv({ freshDb: true });
  try {
    const first = await runMigrations(env.sql);
    assert.ok(first.applied.includes('0028_assignments_archive'));

    const second = await runMigrations(env.sql);
    assert.equal(second.applied.length, 0);

    // Re-running raw 0028 statements directly must succeed idempotently
    const ddl0028 = readFileSync(new URL('../server/migrations/0028_assignments_archive.sql', import.meta.url), 'utf8');
    for (const stmt of splitSqlStatements(ddl0028)) {
      await env.sql.query(stmt, []);
    }

    // Re-running raw 0011 statements directly must also remain idempotent
    const ddl0011 = readFileSync(new URL('../server/migrations/0011_homework_uploads.sql', import.meta.url), 'utf8');
    for (const stmt of splitSqlStatements(ddl0011)) {
      await env.sql.query(stmt, []);
    }

    // Verify FK on submission_attachments.assignment_id uses ON DELETE SET NULL ('n')
    const fkRows = await env.sql<{ confdeltype: string }>`
      SELECT c.confdeltype
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_class ref ON ref.oid = c.confrelid
      WHERE t.relname = 'submission_attachments'
        AND ref.relname = 'assignments'
        AND c.contype = 'f'
    `;
    assert.equal(fkRows.length, 1);
    assert.equal(fkRows[0].confdeltype, 'n');

    // Unlinked attachment with all three target IDs NULL still fails CHECK constraint
    await assert.rejects(() => env.sql`
      INSERT INTO submission_attachments (id, submission_id, assignment_id, homework_id, question_id, storage_key, mime_type, size_bytes)
      VALUES ('bad-att', NULL, NULL, NULL, '', 'bad/key.png', 'image/png', 10)
    `);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('deleting an assignment with submissions archives it and preserves submissions, photos, PDFs, reviews, and annotations', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student, homeworkId, assignment } = await env.bootstrap();

    // Student uploads PNG + PDF drafts and submits attempt 1
    const pngFd = new FormData();
    pngFd.append('file', new File([VALID_PNG], 'page1.png', { type: 'image/png' }));
    pngFd.append('assignmentId', assignment.id);
    pngFd.append('questionId', 'q2');
    const pngUp = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: pngFd });
    assert.equal(pngUp.status, 201);
    const pngAttId = pngUp.json.attachment.id as string;

    const pdfFd = new FormData();
    pdfFd.append('file', new File([VALID_PDF], 'proof.pdf', { type: 'application/pdf' }));
    pdfFd.append('assignmentId', assignment.id);
    const pdfUp = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: pdfFd });
    assert.equal(pdfUp.status, 201);
    const pdfAttId = pdfUp.json.attachment.id as string;

    const submitRes = await env.req('POST', `/api/assignments/${assignment.id}/submit`, {
      cookie: student.cookie,
      body: {
        answers: { q1: 4, q2: 'Решение во вложении' },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [pngAttId, pdfAttId],
      },
    });
    assert.equal(submitRes.status, 201);
    const submissionId = submitRes.json.submission.id as string;

    // Teacher reviews q2 and adds an annotation on the submitted PNG
    const reviewRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/review`, {
      cookie: teacher.cookie,
      body: {
        questionId: 'q2',
        verdict: 'correct',
        points: 2,
        maxPoints: 2,
        commentMd: 'Отличное доказательство',
      },
    });
    assert.equal(reviewRes.status, 200);

    const annRes = await env.req('POST', `/api/attachments/${pngAttId}/annotations`, {
      cookie: teacher.cookie,
      body: {
        kind: 'pin',
        geometry: { x: 0.4, y: 0.6 },
        commentMd: 'Верный шаг',
        color: '#1f4fd8',
      },
    });
    assert.equal(annRes.status, 201);
    const annotationId = annRes.json.annotation.id as string;

    const finalizeRes = await env.req('POST', `/api/teacher/submissions/${submissionId}/finalize`, {
      cookie: teacher.cookie,
      body: { status: 'reviewed', summaryComment: 'Проверено' },
    });
    assert.equal(finalizeRes.status, 200);

    // Student starts a second-attempt draft and uploads an unsubmitted draft photo + QR token
    const draftSave = await env.req('PUT', `/api/assignments/${assignment.id}/draft`, {
      cookie: student.cookie,
      body: { answers: { q1: 4 } },
    });
    assert.equal(draftSave.status, 200);

    const draftFd = new FormData();
    draftFd.append('file', new File([VALID_JPEG], 'draft-attempt2.jpg', { type: 'image/jpeg' }));
    draftFd.append('assignmentId', assignment.id);
    const draftUp = await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: draftFd });
    assert.equal(draftUp.status, 201);
    const draftAttId = draftUp.json.attachment.id as string;

    const qrCreate = await env.req('POST', '/api/media/qr-token', {
      cookie: student.cookie,
      body: { assignmentId: assignment.id, questionId: '' },
    });
    assert.equal(qrCreate.status, 201);

    const submittedKeys = await env.sql<{ id: string; storage_key: string }>`
      SELECT id, storage_key FROM submission_attachments WHERE submission_id = ${submissionId}
    `;
    assert.equal(submittedKeys.length, 2);
    for (const row of submittedKeys) {
      assert.equal(existsSync(path.join(env.uploadDir, row.storage_key)), true);
    }

    const draftKeyRow = (
      await env.sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE id = ${draftAttId}`
    )[0];
    assert.equal(existsSync(path.join(env.uploadDir, draftKeyRow.storage_key)), true);

    // Teacher deletes the assignment -> soft-archived, NOT destroyed
    const delRes = await env.req('DELETE', `/api/teacher/assignments/${assignment.id}`, {
      cookie: teacher.cookie,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.ok, true);

    // Archived assignment is hidden from active lists & detail/draft/upload/QR endpoints
    const teacherList = await env.req('GET', '/api/teacher/assignments', { cookie: teacher.cookie });
    assert.equal(teacherList.status, 200);
    assert.equal(teacherList.json.assignments.some((a: { id: string }) => a.id === assignment.id), false);

    const studentList = await env.req('GET', '/api/me/assignments', { cookie: student.cookie });
    assert.equal(studentList.status, 200);
    assert.equal(studentList.json.assignments.some((a: { id: string }) => a.id === assignment.id), false);

    assert.equal((await env.req('GET', `/api/assignments/${assignment.id}`, { cookie: student.cookie })).status, 404);
    assert.equal(
      (
        await env.req('PUT', `/api/teacher/assignments/${assignment.id}`, {
          cookie: teacher.cookie,
          body: { titleOverride: 'Не должно обновиться' },
        })
      ).status,
      404,
    );
    assert.equal((await env.req('GET', `/api/assignments/${assignment.id}/draft`, { cookie: student.cookie })).status, 404);
    assert.equal(
      (await env.req('GET', `/api/media/draft?assignmentId=${assignment.id}`, { cookie: student.cookie })).status,
      404,
    );
    assert.equal((await env.req('GET', `/api/media/qr/${qrCreate.json.token}`)).status, 404);

    // Second delete attempt returns 404
    assert.equal(
      (await env.req('DELETE', `/api/teacher/assignments/${assignment.id}`, { cookie: teacher.cookie })).status,
      404,
    );

    // DB row still exists with archived_at set; unsubmitted drafts cleaned up
    const asgnRow = (await env.sql`SELECT archived_at FROM assignments WHERE id = ${assignment.id}`)[0];
    assert.ok(asgnRow?.archived_at);
    assert.equal((await env.sql`SELECT assignment_id FROM drafts WHERE assignment_id = ${assignment.id}`).length, 0);
    assert.equal((await env.sql`SELECT id FROM submission_attachments WHERE id = ${draftAttId}`).length, 0);
    assert.equal(existsSync(path.join(env.uploadDir, draftKeyRow.storage_key)), false);

    // Submitted work, attachments, reviews, annotations, and physical files are ALL preserved
    for (const row of submittedKeys) {
      assert.equal(existsSync(path.join(env.uploadDir, row.storage_key)), true);
    }

    const subDetail = await env.req('GET', `/api/submissions/${submissionId}`, { cookie: student.cookie });
    assert.equal(subDetail.status, 200);
    assert.equal(subDetail.json.submission.assignmentId, assignment.id);
    assert.equal(subDetail.json.reviews.length, 1);
    assert.equal(subDetail.json.reviews[0].commentMd, 'Отличное доказательство');
    assert.equal(subDetail.json.attachments.length, 2);

    const pngAttDetail = subDetail.json.attachments.find((a: { id: string }) => a.id === pngAttId);
    const pdfAttDetail = subDetail.json.attachments.find((a: { id: string }) => a.id === pdfAttId);
    assert.ok(pngAttDetail);
    assert.ok(pdfAttDetail);
    assert.equal(pngAttDetail.annotations.length, 1);
    assert.equal(pngAttDetail.annotations[0].id, annotationId);
    assert.equal(pngAttDetail.annotations[0].commentMd, 'Верный шаг');

    const pngFetch = await env.req('GET', pngAttDetail.url);
    assert.equal(pngFetch.status, 200);
    assert.deepEqual(pngFetch.buffer, VALID_PNG);

    const pdfFetch = await env.req('GET', pdfAttDetail.url);
    assert.equal(pdfFetch.status, 200);
    assert.deepEqual(pdfFetch.buffer, VALID_PDF);

    const teacherSubDetail = await env.req('GET', `/api/teacher/submissions/${submissionId}`, {
      cookie: teacher.cookie,
    });
    assert.equal(teacherSubDetail.status, 200);
    assert.equal(teacherSubDetail.json.submission.attachments.length, 2);
    assert.equal(teacherSubDetail.json.submission.reviews.length, 1);

    // An unsubmitted assignment with only a draft attachment is hard-deleted cleanly
    const unsubmittedRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.user.id, homeworkId },
    });
    assert.equal(unsubmittedRes.status, 201);
    const unsubId = unsubmittedRes.json.assignment.id as string;

    const unsubFd = new FormData();
    unsubFd.append('file', new File([VALID_PNG], 'unsub.png', { type: 'image/png' }));
    unsubFd.append('assignmentId', unsubId);
    const unsubAtt = (await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: unsubFd })).json
      .attachment;
    const unsubKey = (
      await env.sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE id = ${unsubAtt.id}`
    )[0].storage_key;
    assert.equal(existsSync(path.join(env.uploadDir, unsubKey)), true);

    const hardDel = await env.req('DELETE', `/api/teacher/assignments?id=${encodeURIComponent(unsubId)}`, {
      cookie: teacher.cookie,
    });
    assert.equal(hardDel.status, 200);
    assert.equal((await env.sql`SELECT id FROM assignments WHERE id = ${unsubId}`).length, 0);
    assert.equal((await env.sql`SELECT id FROM submission_attachments WHERE id = ${unsubAtt.id}`).length, 0);
    assert.equal(existsSync(path.join(env.uploadDir, unsubKey)), false);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('DELETE /api/media/:id atomically protects submitted files and queues retryable cleanup on storage failure', async () => {
  const env = await makeEnv();
  try {
    const { student, homeworkId } = await env.bootstrap();

    // Upload two draft files: one to submit, one to delete when storage.delete fails
    const subFd = new FormData();
    subFd.append('file', new File([VALID_PNG], 'submitted.png', { type: 'image/png' }));
    subFd.append('homeworkId', homeworkId);
    const subAtt = (await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: subFd })).json
      .attachment;

    const draftFd = new FormData();
    draftFd.append('file', new File([VALID_JPEG], 'draft-only.jpg', { type: 'image/jpeg' }));
    draftFd.append('homeworkId', homeworkId);
    const draftAtt = (await env.req('POST', '/api/media/upload', { cookie: student.cookie, formData: draftFd })).json
      .attachment;

    const subKey = (
      await env.sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE id = ${subAtt.id}`
    )[0].storage_key;
    const draftKey = (
      await env.sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE id = ${draftAtt.id}`
    )[0].storage_key;

    // Submit the first attachment
    const subRes = await env.req('POST', '/api/submit', {
      cookie: student.cookie,
      body: {
        homeworkId,
        answers: { q1: 4, q2: 'done' },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [subAtt.id],
      },
    });
    assert.equal(subRes.status, 201);

    // Deleting the already-submitted attachment must return 403 and leave DB row & storage file intact
    const delSubmitted = await env.req('DELETE', `/api/media/${subAtt.id}`, { cookie: student.cookie });
    assert.equal(delSubmitted.status, 403);
    assert.equal((await env.sql`SELECT id FROM submission_attachments WHERE id = ${subAtt.id}`).length, 1);
    assert.equal(existsSync(path.join(env.uploadDir, subKey)), true);

    // Simulate storage.delete throwing during draft deletion -> DB row deleted, retry job queued, submitted file untouched
    const originalDelete = env.app.deps.storage.delete.bind(env.app.deps.storage);
    env.app.deps.storage.delete = async () => {
      throw new Error('Temporary S3 failure');
    };

    const delDraft = await env.req('DELETE', `/api/media/${draftAtt.id}`, { cookie: student.cookie });
    assert.equal(delDraft.status, 200);
    assert.equal(delDraft.json.ok, true);
    assert.equal((await env.sql`SELECT id FROM submission_attachments WHERE id = ${draftAtt.id}`).length, 0);
    assert.equal(existsSync(path.join(env.uploadDir, draftKey)), true);
    assert.equal(existsSync(path.join(env.uploadDir, subKey)), true);

    const queuedJobs = await env.sql<{ id: string; queue: string; status: string; payload: { storageKey: string } }>`
      SELECT id, queue, status, payload
      FROM jobs
      WHERE queue = ${MEDIA_STORAGE_CLEANUP_QUEUE}
      ORDER BY created_at DESC
    `;
    assert.equal(queuedJobs.length, 1);
    assert.equal(queuedJobs[0].status, 'pending');
    assert.equal(queuedJobs[0].payload.storageKey, draftKey);

    // Make job due now and restore working storage.delete -> retryable cleanup deletes orphaned file cleanly
    env.app.deps.storage.delete = originalDelete;
    await env.sql`UPDATE jobs SET run_at = now() WHERE id = ${queuedJobs[0].id}`;

    const cleanupHandler = createMediaStorageCleanupHandler({
      sql: env.sql,
      storage: env.app.deps.storage,
    });
    const processedJobs = [];
    for (let i = 0; i < 10; i += 1) {
      const next = await env.app.deps.jobs.processNext({
        [MEDIA_STORAGE_CLEANUP_QUEUE]: cleanupHandler,
      });
      if (!next) break;
      processedJobs.push(next);
    }
    const cleanupJob = processedJobs.find((j) => j.id === queuedJobs[0].id);
    assert.ok(cleanupJob);
    assert.equal(cleanupJob.status, 'done');
    assert.equal(existsSync(path.join(env.uploadDir, draftKey)), false);
    assert.equal(existsSync(path.join(env.uploadDir, subKey)), true);

    // Safety guard: cleanup handler must never delete a storage_key still referenced in submission_attachments
    const guardHandler = createMediaStorageCleanupHandler({ sql: env.sql, storage: env.app.deps.storage });
    await guardHandler({ storageKey: subKey });
    assert.equal(existsSync(path.join(env.uploadDir, subKey)), true);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('QR signed attachment URLs are clamped to remaining QR session lifetime', async () => {
  const env = await makeEnv();
  try {
    const { student, assignment } = await env.bootstrap();

    const qrRes = await env.req('POST', '/api/media/qr-token', {
      cookie: student.cookie,
      body: { assignmentId: assignment.id, questionId: 'q2' },
    });
    assert.equal(qrRes.status, 201);
    const token = qrRes.json.token as string;

    // Shorten QR session lifetime to 45 seconds (well below the 900s default URL TTL)
    await env.sql`
      UPDATE qr_upload_tokens
      SET expires_at = now() + interval '45 seconds'
    `;
    const dbToken = (await env.sql<{ expires_at: string | Date }>`SELECT expires_at FROM qr_upload_tokens LIMIT 1`)[0];
    const maxAllowedExp = Math.floor(new Date(dbToken.expires_at).getTime() / 1000);

    // Upload via QR route and check signed URL exp
    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'qr-page.png', { type: 'image/png' }));
    const upRes = await env.req('POST', `/api/media/qr/${token}/upload`, { formData: fd });
    assert.equal(upRes.status, 201);

    const uploadUrl = upRes.json.attachment.url as string;
    const uploadExpMatch = /[?&]exp=(\d+)/.exec(uploadUrl);
    assert.ok(uploadExpMatch);
    const uploadExp = Number(uploadExpMatch[1]);
    assert.ok(uploadExp <= maxAllowedExp, `upload signed exp ${uploadExp} exceeded QR maxExp ${maxAllowedExp}`);
    assert.ok(uploadExp >= Math.floor(Date.now() / 1000));

    // Fetch QR session metadata and check signed URL exp
    const metaRes = await env.req('GET', `/api/media/qr/${token}`);
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.json.attachments.length, 1);

    const metaUrl = metaRes.json.attachments[0].url as string;
    const metaExpMatch = /[?&]exp=(\d+)/.exec(metaUrl);
    assert.ok(metaExpMatch);
    const metaExp = Number(metaExpMatch[1]);
    assert.ok(metaExp <= maxAllowedExp, `meta signed exp ${metaExp} exceeded QR maxExp ${maxAllowedExp}`);

    // Signed URL works before expiry
    const fileRes = await env.req('GET', metaUrl);
    assert.equal(fileRes.status, 200);
    assert.deepEqual(fileRes.buffer, VALID_PNG);
  } finally {
    await env.cleanup();
  }
}, 30_000);
