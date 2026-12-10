import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createPgliteSql } from '../server/db.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
const FAKE_HTML_AS_JPG = Buffer.from('<html><script>alert(1)</script></html>');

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
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-uploads-test-'));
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
      body: { email: 'admin@uploads.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 5 },
    });
    assert.equal(teacherInv.status, 201);

    const teacher1 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@uploads.local',
        password: 'password123',
        fullName: 'Учитель Первый',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacher1.status, 201);

    const teacher2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@uploads.local',
        password: 'password123',
        fullName: 'Учитель Второй',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacher2.status, 201);

    const studentInv1 = await req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(studentInv1.status, 201);

    const studentA = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentA@uploads.local',
        password: 'password123',
        fullName: 'Ученик Альфа',
        inviteCode: studentInv1.json.code,
      },
    });
    assert.equal(studentA.status, 201);

    const studentInv2 = await req('POST', '/api/teacher/invites', {
      cookie: teacher2.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(studentInv2.status, 201);

    const studentB = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentB@uploads.local',
        password: 'password123',
        fullName: 'Ученик Бета',
        inviteCode: studentInv2.json.code,
      },
    });
    assert.equal(studentB.status, 201);

    const hwRes = await req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Работа с фото решений',
        description: 'Проверка загрузки фото на странице домашней работы',
        isPublic: true,
        questions: [
          { id: 'q1', type: 'number', prompt: 'Вычислите $2 + 3$', answer: 5, topic: 'Сложение' },
          { id: 'q2', type: 'open', prompt: 'Запишите решение уравнения $x^2 - 4 = 0$', maxPoints: 2, topic: 'Уравнения' },
          { id: 'q3', type: 'fraction', prompt: 'Сократите $\\frac{4}{8}$', answer: '1/2', topic: 'Дроби' },
        ],
      },
    });
    assert.equal(hwRes.status, 201);

    const asgnRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: studentA.json.user.id,
        homeworkId: hwRes.json.id,
        titleOverride: 'Персональная работа с общими фото',
      },
    });
    assert.equal(asgnRes.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: teacher1.json.user, cookie: teacher1.cookie },
      teacher2: { user: teacher2.json.user, cookie: teacher2.cookie },
      studentA: { user: studentA.json.user, cookie: studentA.cookie },
      studentB: { user: studentB.json.user, cookie: studentB.cookie },
      homeworkId: hwRes.json.id,
      assignmentA: asgnRes.json.assignment,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, uploadDir, req, bootstrap, cleanup };
}

test('0011_homework_uploads migration is idempotent and enforces target CHECK constraints', async () => {
  const env = await makeEnv({ freshDb: true });
  try {
    const first = await runMigrations(env.sql);
    assert.ok(first.applied.includes('0011_homework_uploads'));

    const second = await runMigrations(env.sql);
    assert.equal(second.applied.length, 0);

    // Re-running raw 0011 statements directly must succeed idempotently
    const ddl = readFileSync(new URL('../server/migrations/0011_homework_uploads.sql', import.meta.url), 'utf8');
    for (const stmt of splitSqlStatements(ddl)) {
      await env.sql.query(stmt, []);
    }

    // Inserting attachment with both assignment_id and homework_id NULL must fail CHECK constraint
    await assert.rejects(() => env.sql`
      INSERT INTO submission_attachments (id, assignment_id, homework_id, question_id, storage_key, mime_type, size_bytes)
      VALUES ('bad-att', NULL, NULL, '', 'bad/key.png', 'image/png', 10)
    `);

    const { studentA } = await env.bootstrap();
    // Inserting qr token with both assignment_id and homework_id NULL must fail CHECK constraint
    await assert.rejects(() => env.sql`
      INSERT INTO qr_upload_tokens (token_hash, assignment_id, homework_id, question_id, student_id, expires_at)
      VALUES ('bad-token-hash', NULL, NULL, '', ${studentA.user.id}, now() + interval '10 minutes')
    `);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('homeworkId uploads support whole-work and per-question files with strict user RBAC isolation', async () => {
  const env = await makeEnv();
  try {
    const { studentA, studentB, teacher1, teacher2, homeworkId, assignmentA } = await env.bootstrap();

    // Unauthenticated upload rejected
    const anonFd = new FormData();
    anonFd.append('file', new File([VALID_PNG], 'page.png', { type: 'image/png' }));
    anonFd.append('homeworkId', homeworkId);
    assert.equal((await env.req('POST', '/api/media/upload', { formData: anonFd })).status, 401);

    // Missing both assignmentId and homeworkId -> 400
    const neitherFd = new FormData();
    neitherFd.append('file', new File([VALID_PNG], 'page.png', { type: 'image/png' }));
    assert.equal((await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: neitherFd })).status, 400);

    // Providing both assignmentId and homeworkId -> 400
    const bothFd = new FormData();
    bothFd.append('file', new File([VALID_PNG], 'page.png', { type: 'image/png' }));
    bothFd.append('assignmentId', assignmentA.id);
    bothFd.append('homeworkId', homeworkId);
    assert.equal((await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: bothFd })).status, 400);

    // Non-existent homeworkId -> 404
    const missingHwFd = new FormData();
    missingHwFd.append('file', new File([VALID_PNG], 'page.png', { type: 'image/png' }));
    missingHwFd.append('homeworkId', 'no-such-homework');
    assert.equal((await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: missingHwFd })).status, 404);

    // Unknown questionId -> 400
    const badQFd = new FormData();
    badQFd.append('file', new File([VALID_PNG], 'page.png', { type: 'image/png' }));
    badQFd.append('homeworkId', homeworkId);
    badQFd.append('questionId', 'unknown-q');
    assert.equal((await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: badQFd })).status, 400);

    // Spoofed magic bytes rejected -> 400
    const spoofFd = new FormData();
    spoofFd.append('file', new File([FAKE_HTML_AS_JPG], 'evil.jpg', { type: 'image/jpeg' }));
    spoofFd.append('homeworkId', homeworkId);
    assert.equal((await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: spoofFd })).status, 400);

    // Student A uploads whole-work PNG (questionId omitted) + per-question WebP (q1) + PDF (q2)
    const wholeFd = new FormData();
    wholeFd.append('file', new File([VALID_PNG], 'sheet-1.png', { type: 'image/png' }));
    wholeFd.append('homeworkId', homeworkId);
    const wholeRes = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: wholeFd });
    assert.equal(wholeRes.status, 201);
    assert.equal(wholeRes.json.attachment.homeworkId, homeworkId);
    assert.equal(wholeRes.json.attachment.assignmentId, null);
    assert.equal(wholeRes.json.attachment.questionId, '');
    assert.equal(wholeRes.json.attachment.mimeType, 'image/png');
    assert.ok(wholeRes.json.attachment.url.startsWith(`/api/media/${wholeRes.json.attachment.id}/file?exp=`));

    const q1Fd = new FormData();
    q1Fd.append('file', new File([VALID_WEBP], 'q1-work.webp', { type: 'image/webp' }));
    q1Fd.append('homeworkId', homeworkId);
    q1Fd.append('questionId', 'q1');
    const q1Res = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: q1Fd });
    assert.equal(q1Res.status, 201);
    assert.equal(q1Res.json.attachment.questionId, 'q1');

    const pdfFd = new FormData();
    pdfFd.append('file', new File([VALID_PDF], 'solution.pdf', { type: 'application/pdf' }));
    pdfFd.append('homeworkId', homeworkId);
    pdfFd.append('questionId', 'q2');
    const pdfRes = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: pdfFd });
    assert.equal(pdfRes.status, 201);
    assert.equal(pdfRes.json.attachment.mimeType, 'application/pdf');

    // Verify PDF download has strict sandbox CSP header
    const pdfFetch = await env.req('GET', pdfRes.json.attachment.url);
    assert.equal(pdfFetch.status, 200);
    assert.equal(pdfFetch.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(pdfFetch.headers.get('x-content-type-options'), 'nosniff');

    // Student B uploads JPEG to the SAME homeworkId
    const bFd = new FormData();
    bFd.append('file', new File([VALID_JPEG], 'student-b.jpg', { type: 'image/jpeg' }));
    bFd.append('homeworkId', homeworkId);
    const bRes = await env.req('POST', '/api/media/upload', { cookie: studentB.cookie, formData: bFd });
    assert.equal(bRes.status, 201);

    // Draft list isolation: Student A sees ONLY their 3 files, Student B sees ONLY their 1 file
    const draftA = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentA.cookie });
    assert.equal(draftA.status, 200);
    assert.equal(draftA.json.attachments.length, 3);
    assert.ok(draftA.json.attachments.every((a: { id: string }) => a.id !== bRes.json.attachment.id));

    const draftB = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentB.cookie });
    assert.equal(draftB.status, 200);
    assert.equal(draftB.json.attachments.length, 1);
    assert.equal(draftB.json.attachments[0].id, bRes.json.attachment.id);

    // RBAC on unsigned file endpoint for homework-scoped draft
    const unsignedA = `/api/media/${wholeRes.json.attachment.id}/file`;
    assert.equal((await env.req('GET', unsignedA)).status, 403);
    assert.equal((await env.req('GET', unsignedA, { cookie: studentB.cookie })).status, 403);
    assert.equal((await env.req('GET', unsignedA, { cookie: teacher2.cookie })).status, 403);
    assert.equal((await env.req('GET', unsignedA, { cookie: studentA.cookie })).status, 200);
    assert.equal((await env.req('GET', unsignedA, { cookie: teacher1.cookie })).status, 200);

    // Student B cannot delete Student A's draft; Student A can
    assert.equal((await env.req('DELETE', `/api/media/${q1Res.json.attachment.id}`, { cookie: studentB.cookie })).status, 403);
    assert.equal((await env.req('DELETE', `/api/media/${q1Res.json.attachment.id}`, { cookie: studentA.cookie })).status, 200);

    const draftAAfterDel = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentA.cookie });
    assert.equal(draftAAfterDel.json.attachments.length, 2);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('QR token flow works for homeworkId (whole-work and per-question) with draft isolation and expiry', async () => {
  const env = await makeEnv();
  try {
    const { studentA, studentB, homeworkId } = await env.bootstrap();

    // Unauthenticated QR token request rejected
    assert.equal(
      (await env.req('POST', '/api/media/qr-token', { body: { homeworkId, questionId: '' } })).status,
      401,
    );

    // Student A creates whole-work QR token for homeworkId
    const qrRes = await env.req('POST', '/api/media/qr-token', {
      cookie: studentA.cookie,
      body: { homeworkId, questionId: '' },
    });
    assert.equal(qrRes.status, 201);
    const { token, uploadPath } = qrRes.json;
    assert.equal(uploadPath, `/upload/${token}`);

    // Phone inspects session without cookie
    const metaRes = await env.req('GET', `/api/media/qr/${token}`);
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.json.assignmentId, null);
    assert.equal(metaRes.json.homeworkId, homeworkId);
    assert.equal(metaRes.json.assignmentTitle, 'Работа с фото решений');
    assert.equal(metaRes.json.questionId, '');
    assert.equal(metaRes.json.questionPrompt, '');
    assert.deepEqual(metaRes.json.attachments, []);

    // Phone rejects invalid file
    const badFd = new FormData();
    badFd.append('file', new File([FAKE_HTML_AS_JPG], 'cam.jpg', { type: 'image/jpeg' }));
    assert.equal((await env.req('POST', `/api/media/qr/${token}/upload`, { formData: badFd })).status, 400);

    // Phone uploads valid JPEG without auth cookie
    const camFd = new FormData();
    camFd.append('file', new File([VALID_JPEG], 'notebook-page.jpg', { type: 'image/jpeg' }));
    const upRes = await env.req('POST', `/api/media/qr/${token}/upload`, { formData: camFd });
    assert.equal(upRes.status, 201);
    assert.equal(upRes.json.attachment.homeworkId, homeworkId);
    assert.equal(upRes.json.attachment.questionId, '');

    // Appears in Student A's draft and QR metadata, NOT in Student B's draft
    const draftA = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentA.cookie });
    assert.equal(draftA.json.attachments.length, 1);
    assert.equal(draftA.json.attachments[0].id, upRes.json.attachment.id);

    const draftB = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentB.cookie });
    assert.equal(draftB.json.attachments.length, 0);

    const metaAfter = await env.req('GET', `/api/media/qr/${token}`);
    assert.equal(metaAfter.status, 200);
    assert.equal(metaAfter.json.attachments.length, 1);

    // Also verify per-question QR token for homeworkId returns matching questionPrompt
    const qQrRes = await env.req('POST', '/api/media/qr-token', {
      cookie: studentA.cookie,
      body: { homeworkId, questionId: 'q2' },
    });
    assert.equal(qQrRes.status, 201);
    const qMeta = await env.req('GET', `/api/media/qr/${qQrRes.json.token}`);
    assert.equal(qMeta.status, 200);
    assert.equal(qMeta.json.homeworkId, homeworkId);
    assert.equal(qMeta.json.questionId, 'q2');
    assert.ok(qMeta.json.questionPrompt.includes('x^2 - 4 = 0'));

    // Expire token -> 404 for both GET and POST
    await env.sql`UPDATE qr_upload_tokens SET expires_at = now() - interval '1 minute'`;
    assert.equal((await env.req('GET', `/api/media/qr/${token}`)).status, 404);
    const lateFd = new FormData();
    lateFd.append('file', new File([VALID_PNG], 'late.png', { type: 'image/png' }));
    assert.equal((await env.req('POST', `/api/media/qr/${token}/upload`, { formData: lateFd })).status, 404);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('POST /api/submit links verified user draft attachments, prevents cross-user hijacking, and exposes signed URLs in admin results', async () => {
  const env = await makeEnv();
  try {
    const { studentA, studentB, homeworkId, assignmentA } = await env.bootstrap();

    // Student A uploads whole-work PNG + q1 PDF for homeworkId
    const fdWhole = new FormData();
    fdWhole.append('file', new File([VALID_PNG], 'whole-solution.png', { type: 'image/png' }));
    fdWhole.append('homeworkId', homeworkId);
    const attWhole = (await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fdWhole })).json.attachment;

    const fdQ1 = new FormData();
    fdQ1.append('file', new File([VALID_PDF], 'q1-proof.pdf', { type: 'application/pdf' }));
    fdQ1.append('homeworkId', homeworkId);
    fdQ1.append('questionId', 'q1');
    const attQ1 = (await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fdQ1 })).json.attachment;

    // Student A also uploads an assignment-scoped whole-work photo (must NOT be linkable via legacy /api/submit)
    const fdAsgn = new FormData();
    fdAsgn.append('file', new File([VALID_WEBP], 'asgn-whole.webp', { type: 'image/webp' }));
    fdAsgn.append('assignmentId', assignmentA.id);
    const attAsgnRes = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fdAsgn });
    assert.equal(attAsgnRes.status, 201);
    assert.equal(attAsgnRes.json.attachment.questionId, '');
    const attAsgn = attAsgnRes.json.attachment;

    // 1. Anonymous submit cannot link Student A's attachments
    const anonSub = await env.req('POST', '/api/submit', {
      body: {
        homeworkId,
        answers: { q1: 5, q2: 'x = 2', q3: { numerator: 1, denominator: 2 } },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [attWhole.id, attQ1.id],
      },
    });
    assert.equal(anonSub.status, 201);
    assert.equal(anonSub.json.attachedCount, 0);

    // 2. Student B cannot hijack Student A's attachments
    const hijackSub = await env.req('POST', '/api/submit', {
      cookie: studentB.cookie,
      body: {
        homeworkId,
        answers: { q1: 5, q2: 'x = 2', q3: { numerator: 1, denominator: 2 } },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [attWhole.id, attQ1.id],
      },
    });
    assert.equal(hijackSub.status, 201);
    assert.equal(hijackSub.json.attachedCount, 0);

    // Student A's drafts are still intact
    const draftsBefore = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentA.cookie });
    assert.equal(draftsBefore.json.attachments.length, 2);

    // 3. Student A submits with open question omitted (satisfied by whole-work photo) + passes assignment att ID (must be ignored)
    const subA = await env.req('POST', '/api/submit', {
      cookie: studentA.cookie,
      body: {
        homeworkId,
        answers: { q1: 5, q3: { numerator: 1, denominator: 2 } },
        skipped: [],
        selfChecks: { q1: 'alone' },
        hintsOpened: [],
        attachmentIds: [attWhole.id, attQ1.id, attAsgn.id],
      },
    });
    assert.equal(subA.status, 201);
    assert.equal(subA.json.ok, true);
    assert.ok(typeof subA.json.submissionId === 'string' && subA.json.submissionId.length > 0);
    assert.equal(subA.json.attachedCount, 2);

    // Draft list for homeworkId is now empty
    const draftsAfter = await env.req('GET', `/api/media/draft?homeworkId=${homeworkId}`, { cookie: studentA.cookie });
    assert.equal(draftsAfter.json.attachments.length, 0);

    // Linked attachments can no longer be deleted by student
    assert.equal((await env.req('DELETE', `/api/media/${attWhole.id}`, { cookie: studentA.cookie })).status, 403);

    // 4. GET /api/admin/results includes attachments metadata with signed URLs
    const adminResults = await env.req('GET', '/api/admin/results', { bearer: ADMIN_SECRET });
    assert.equal(adminResults.status, 200);
    const foundSub = adminResults.json.submissions.find((s: { id: string }) => s.id === subA.json.submissionId);
    assert.ok(foundSub);
    assert.equal(foundSub.student_id, studentA.user.id);
    assert.equal(foundSub.attachments.length, 2);
    const wholeMeta = foundSub.attachments.find((a: { id: string }) => a.id === attWhole.id);
    assert.ok(wholeMeta);
    assert.equal(wholeMeta.questionId, '');
    assert.ok(wholeMeta.url.startsWith(`/api/media/${attWhole.id}/file?exp=`));
    const dl = await env.req('GET', wholeMeta.url);
    assert.equal(dl.status, 200);
    assert.deepEqual(dl.buffer, VALID_PNG);

    // 5. All-skipped submission WITH a valid attached photo succeeds; WITHOUT photos still fails (400)
    const noPhotoAllSkip = await env.req('POST', '/api/submit', {
      cookie: studentA.cookie,
      body: {
        homeworkId,
        answers: {},
        skipped: ['q1', 'q2', 'q3'],
        selfChecks: {},
        hintsOpened: [],
      },
    });
    assert.equal(noPhotoAllSkip.status, 400);

    const fdOnlyPhoto = new FormData();
    fdOnlyPhoto.append('file', new File([VALID_JPEG], 'paper-only.jpg', { type: 'image/jpeg' }));
    fdOnlyPhoto.append('homeworkId', homeworkId);
    const onlyPhotoAtt = (await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fdOnlyPhoto })).json.attachment;

    const withPhotoAllSkip = await env.req('POST', '/api/submit', {
      cookie: studentA.cookie,
      body: {
        homeworkId,
        answers: {},
        skipped: ['q1', 'q2', 'q3'],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [onlyPhotoAtt.id],
      },
    });
    assert.equal(withPhotoAllSkip.status, 201);
    assert.equal(withPhotoAllSkip.json.attachedCount, 1);

    // 6. Assignment submit links whole-work (questionId = '') attachment cleanly
    const asgnSubmit = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 5, q2: '', q3: { numerator: 1, denominator: 2 } },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [attAsgn.id],
      },
    });
    assert.equal(asgnSubmit.status, 201);
    const asgnSubDetail = await env.req('GET', `/api/submissions/${asgnSubmit.json.submission.id}`, {
      cookie: studentA.cookie,
    });
    assert.equal(asgnSubDetail.status, 200);
    assert.equal(asgnSubDetail.json.attachments.length, 1);
    assert.equal(asgnSubDetail.json.attachments[0].id, attAsgn.id);
    assert.equal(asgnSubDetail.json.attachments[0].questionId, '');

    // 7. Deleting submission via /api/admin/delete cleans up storage files
    const keyRows = await env.sql`SELECT storage_key FROM submission_attachments WHERE submission_id = ${subA.json.submissionId}`;
    assert.equal(keyRows.length, 2);
    const filePath = path.join(env.uploadDir, keyRows[0].storage_key);
    assert.equal(existsSync(filePath), true);

    const delRes = await env.req('POST', '/api/admin/delete', {
      bearer: ADMIN_SECRET,
      body: { id: subA.json.submissionId },
    });
    assert.equal(delRes.status, 200);
    assert.equal(existsSync(filePath), false);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('homeworkId uploads enforce max 20 attachments total per work across questions', async () => {
  const env = await makeEnv();
  try {
    const { studentA, homeworkId } = await env.bootstrap();

    // 10 on whole-work (''), 10 on 'q1' -> 20 total succeeds; 21st on 'q2' -> 400
    for (let i = 0; i < 10; i += 1) {
      const fd = new FormData();
      fd.append('file', new File([VALID_PNG], `w-${i}.png`, { type: 'image/png' }));
      fd.append('homeworkId', homeworkId);
      const res = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd });
      assert.equal(res.status, 201);
    }
    for (let i = 0; i < 10; i += 1) {
      const fd = new FormData();
      fd.append('file', new File([VALID_PNG], `q1-${i}.png`, { type: 'image/png' }));
      fd.append('homeworkId', homeworkId);
      fd.append('questionId', 'q1');
      const res = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd });
      assert.equal(res.status, 201);
    }
    const twentyFirst = new FormData();
    twentyFirst.append('file', new File([VALID_PNG], 'q2-overflow.png', { type: 'image/png' }));
    twentyFirst.append('homeworkId', homeworkId);
    twentyFirst.append('questionId', 'q2');
    const overflowRes = await env.req('POST', '/api/media/upload', {
      cookie: studentA.cookie,
      formData: twentyFirst,
    });
    assert.equal(overflowRes.status, 400);
  } finally {
    await env.cleanup();
  }
}, 30_000);
