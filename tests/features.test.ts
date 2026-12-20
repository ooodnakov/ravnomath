import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';
import { createApp } from '../server/app-hono.ts';
import { createMailer, type SendRawEmailPayload } from '../server/shared/mailer.ts';
import { detectAllowedMedia } from '../server/modules/media.ts';
import type { FetchLike } from '../server/types.ts';

interface MasteryTopicRow {
  topic: string;
  attempts: number;
  correct: number;
  accuracy: number;
  stability: number;
  masteryScore: number;
  dueForReview: boolean;
  retrievability: number;
}

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

// Minimal valid magic-byte payloads
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
const FAKE_HTML_AS_JPG = Buffer.from('<html><script>alert(1)</script></html>');
const FAKE_TXT_AS_JPG = Buffer.from('just plain text pretending to be a jpeg');

interface ReqOptions {
  body?: unknown;
  formData?: FormData;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}

interface ReqResult {
  status: number;
  headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  buffer: Buffer | null;
  cookie: string;
}

async function makeEnv(appOptions: Record<string, unknown> = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-features-uploads-'));
  const fixtures = createTestContentFixtures('anymath-features-fixtures-');
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    notesDir: fixtures.notesDir,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    starterBankPath: fixtures.starterBankPath,
    textbooksPath: fixtures.textbooksPath,
    isDev: false,
    ...appOptions,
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
    }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers(extraHeaders);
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
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    } else {
      buffer = Buffer.from(await response.arrayBuffer());
    }

    return { status: response.status, headers: response.headers, json, buffer, cookie: nextCookie };
  }

  async function mcpCall(token: string, method: string, params: Record<string, unknown> = {}) {
    const response = await app.fetch(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params,
        }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await response.json().catch(() => null);
    return { status: response.status, json };
  }

  async function bootstrapUsers() {
    // 1. First user -> Admin
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@test.local', password: 'password123', fullName: 'Главный Админ' },
    });
    assert.equal(adminReg.status, 201);
    const adminCookie = adminReg.cookie;

    // 2. Teacher 1 and Teacher 2 via admin invites
    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminCookie,
      body: { role: 'teacher', maxUses: 5 },
    });
    assert.equal(tInv.status, 201);

    const t1Reg = await req('POST', '/api/auth/register', {
      body: { email: 'teacher1@test.local', password: 'password123', fullName: 'Учитель Первый', inviteCode: tInv.json.code },
    });
    assert.equal(t1Reg.status, 201);

    const t2Reg = await req('POST', '/api/auth/register', {
      body: { email: 'teacher2@test.local', password: 'password123', fullName: 'Учитель Второй', inviteCode: tInv.json.code },
    });
    assert.equal(t2Reg.status, 201);

    // 3. Student A invited by Teacher 1
    const s1Inv = await req('POST', '/api/teacher/invites', {
      cookie: t1Reg.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(s1Inv.status, 201);

    const sAReg = await req('POST', '/api/auth/register', {
      body: { email: 'studentA@test.local', password: 'password123', fullName: 'Ученик Софья', inviteCode: s1Inv.json.code },
    });
    assert.equal(sAReg.status, 201);

    // 4. Student B invited by Teacher 2
    const s2Inv = await req('POST', '/api/teacher/invites', {
      cookie: t2Reg.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(s2Inv.status, 201);

    const sBReg = await req('POST', '/api/auth/register', {
      body: { email: 'studentB@test.local', password: 'password123', fullName: 'Ученик Борис', inviteCode: s2Inv.json.code },
    });
    assert.equal(sBReg.status, 201);

    // 5. Publish a mixed homework (auto + open)
    const hwRes = await req('POST', '/api/admin/homework', {
      bearer: ADMIN_SECRET,
      body: {
        title: 'Смешанная контрольная',
        description: 'Уравнения и развёрнутое решение с фото',
        questions: [
          {
            id: 'q1',
            type: 'number',
            topic: 'Уравнения',
            prompt: 'Решите $2x = 8$',
            answer: 4,
            maxPoints: 1,
          },
          {
            id: 'q2',
            type: 'open',
            topic: 'Геометрия',
            prompt: 'Докажите равенство треугольников и приложите фото решения',
            answer: 'По двум сторонам и углу между ними',
            rubric: '1 балл за чертёж, 1 балл за доказательство',
            maxPoints: 2,
          },
          {
            id: 'q3',
            type: 'fraction',
            topic: 'Дроби',
            prompt: 'Сложите $\\frac{1}{2} + \\frac{1}{3}$',
            answer: '5/6',
            maxPoints: 1,
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id;

    // 6. Assign homework to Student A (by Teacher 1) and Student B (by Teacher 2)
    const assignARes = await req('POST', '/api/teacher/assignments', {
      cookie: t1Reg.cookie,
      body: { studentId: sAReg.json.user.id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(assignARes.status, 201);

    const assignBRes = await req('POST', '/api/teacher/assignments', {
      cookie: t2Reg.cookie,
      body: { studentId: sBReg.json.user.id, homeworkId, maxAttempts: 3 },
    });
    assert.equal(assignBRes.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminCookie },
      teacher1: { user: t1Reg.json.user, cookie: t1Reg.cookie },
      teacher2: { user: t2Reg.json.user, cookie: t2Reg.cookie },
      studentA: { user: sAReg.json.user, cookie: sAReg.cookie },
      studentB: { user: sBReg.json.user, cookie: sBReg.cookie },
      homeworkId,
      assignmentA: assignARes.json.assignment,
      assignmentB: assignBRes.json.assignment,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { db, sql, app, uploadDir, req, mcpCall, bootstrapUsers, cleanup };
}

test('detectAllowedMedia enforces strict magic bytes for JPEG, PNG, WebP, and PDF only', () => {
  assert.deepEqual(detectAllowedMedia(VALID_JPEG), { mimeType: 'image/jpeg', ext: 'jpg' });
  assert.deepEqual(detectAllowedMedia(VALID_PNG), { mimeType: 'image/png', ext: 'png' });
  assert.deepEqual(detectAllowedMedia(VALID_WEBP), { mimeType: 'image/webp', ext: 'webp' });
  assert.deepEqual(detectAllowedMedia(VALID_PDF), { mimeType: 'application/pdf', ext: 'pdf' });
  assert.equal(detectAllowedMedia(FAKE_HTML_AS_JPG), null);
  assert.equal(detectAllowedMedia(FAKE_TXT_AS_JPG), null);
  assert.equal(detectAllowedMedia(Buffer.from('<svg></svg>')), null);
  assert.equal(detectAllowedMedia(Buffer.from('GIF89a')), null);
  assert.equal(detectAllowedMedia(Buffer.alloc(0)), null);
});

test('Media uploads reject spoofed magic bytes, enforce limits, serve signed URLs, and enforce RBAC isolation', async () => {
  const env = await makeEnv();
  try {
    const { studentA, studentB, teacher1, teacher2, assignmentA } = await env.bootstrapUsers();

    // 1. Reject HTML disguised as .jpg
    const badHtml = new FormData();
    badHtml.append('file', new File([FAKE_HTML_AS_JPG], 'photo.jpg', { type: 'image/jpeg' }));
    badHtml.append('assignmentId', assignmentA.id);
    badHtml.append('questionId', 'q2');
    const htmlRes = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: badHtml });
    assert.equal(htmlRes.status, 400);

    // 2. Reject plain .txt disguised as .jpg
    const badTxt = new FormData();
    badTxt.append('file', new File([FAKE_TXT_AS_JPG], 'notes.jpg', { type: 'image/jpeg' }));
    badTxt.append('assignmentId', assignmentA.id);
    badTxt.append('questionId', 'q2');
    const txtRes = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: badTxt });
    assert.equal(txtRes.status, 400);

    // 3. Reject Student B uploading to Student A's assignment
    const crossForm = new FormData();
    crossForm.append('file', new File([VALID_PNG], 'solution.png', { type: 'image/png' }));
    crossForm.append('assignmentId', assignmentA.id);
    crossForm.append('questionId', 'q2');
    const crossRes = await env.req('POST', '/api/media/upload', { cookie: studentB.cookie, formData: crossForm });
    assert.equal(crossRes.status, 403);

    // 4. Upload valid PNG, JPEG, WebP, and PDF as Student A
    const uploaded = [];
    const uploadSamples: ReadonlyArray<[Buffer, string, string]> = [
      [VALID_PNG, 'page1.png', 'image/png'],
      [VALID_JPEG, 'page2.jpg', 'image/jpeg'],
      [VALID_WEBP, 'page3.webp', 'image/webp'],
      [VALID_PDF, 'scan.pdf', 'application/pdf'],
    ];
    for (const [buf, name, expectedMime] of uploadSamples) {
      const fd = new FormData();
      // Deliberately send wrong client MIME to verify server trusts magic bytes, not client header
      fd.append('file', new File([buf], name, { type: 'application/octet-stream' }));
      fd.append('assignmentId', assignmentA.id);
      fd.append('questionId', 'q2');
      const res = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd });
      assert.equal(res.status, 201);
      assert.equal(res.json.attachment.mimeType, expectedMime);
      assert.equal(res.json.attachment.submissionId, null);
      assert.equal(res.json.attachment.assignmentId, assignmentA.id);
      assert.equal(res.json.attachment.questionId, 'q2');
      assert.deepEqual(res.json.attachment.annotations, []);
      assert.ok(res.json.attachment.url.startsWith(`/api/media/${res.json.attachment.id}/file?exp=`));
      uploaded.push(res.json.attachment);
    }

    // 5. GET /api/media/draft returns all 4 attachments for Student A, 403 for Student B
    const draftA = await env.req('GET', `/api/media/draft?assignmentId=${assignmentA.id}`, { cookie: studentA.cookie });
    assert.equal(draftA.status, 200);
    assert.equal(draftA.json.attachments.length, 4);

    const draftB = await env.req('GET', `/api/media/draft?assignmentId=${assignmentA.id}`, { cookie: studentB.cookie });
    assert.equal(draftB.status, 403);

    // 6. Fetch file via signed URL (no cookie!) -> 200 + strict security headers
    const firstAtt = uploaded[0];
    const signedFetch = await env.req('GET', firstAtt.url);
    assert.equal(signedFetch.status, 200);
    assert.deepEqual(signedFetch.buffer, VALID_PNG);
    assert.equal(signedFetch.headers.get('content-type'), 'image/png');
    assert.equal(signedFetch.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(signedFetch.headers.get('content-disposition'), 'inline');
    assert.equal(signedFetch.headers.get('cache-control'), 'private, max-age=300');

    // 7. RBAC isolation on unsigned file endpoint
    const unsignedPath = `/api/media/${firstAtt.id}/file`;
    assert.equal((await env.req('GET', unsignedPath)).status, 403);
    assert.equal((await env.req('GET', `${unsignedPath}?exp=9999999999&sig=${'0'.repeat(64)}`)).status, 403);
    assert.equal((await env.req('GET', unsignedPath, { cookie: studentB.cookie })).status, 403);
    assert.equal((await env.req('GET', unsignedPath, { cookie: teacher2.cookie })).status, 403);
    assert.equal((await env.req('GET', unsignedPath, { cookie: studentA.cookie })).status, 200);
    assert.equal((await env.req('GET', unsignedPath, { cookie: teacher1.cookie })).status, 200);

    // 8. Enforce max 10 attachments per (assignmentId, questionId)
    for (let i = 4; i < 10; i += 1) {
      const fd = new FormData();
      fd.append('file', new File([VALID_PNG], `extra-${i}.png`, { type: 'image/png' }));
      fd.append('assignmentId', assignmentA.id);
      fd.append('questionId', 'q2');
      const r = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd });
      assert.equal(r.status, 201);
    }
    const eleventh = new FormData();
    eleventh.append('file', new File([VALID_PNG], 'eleventh.png', { type: 'image/png' }));
    eleventh.append('assignmentId', assignmentA.id);
    eleventh.append('questionId', 'q2');
    const eleventhRes = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: eleventh });
    assert.equal(eleventhRes.status, 400);

    // 9. DELETE /api/media/:id — Student B forbidden, Student A succeeds
    assert.equal((await env.req('DELETE', `/api/media/${firstAtt.id}`, { cookie: studentB.cookie })).status, 403);
    const delRes = await env.req('DELETE', `/api/media/${firstAtt.id}`, { cookie: studentA.cookie });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.ok, true);
    assert.equal((await env.req('GET', unsignedPath, { cookie: studentA.cookie })).status, 404);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('QR mobile upload flow: generate token, phone upload without cookie, appears in draft, expired token returns 404', async () => {
  const env = await makeEnv();
  try {
    const { sql } = env;
    const { studentA, studentB, assignmentA } = await env.bootstrapUsers();

    // Student B cannot mint QR token for Student A's assignment
    const crossQr = await env.req('POST', '/api/media/qr-token', {
      cookie: studentB.cookie,
      body: { assignmentId: assignmentA.id, questionId: 'q2' },
    });
    assert.equal(crossQr.status, 403);

    // Student A mints QR token
    const qrRes = await env.req('POST', '/api/media/qr-token', {
      cookie: studentA.cookie,
      body: { assignmentId: assignmentA.id, questionId: 'q2' },
    });
    assert.equal(qrRes.status, 201);
    const { token, expiresAt, uploadPath } = qrRes.json;
    assert.ok(typeof token === 'string' && token.length === 48);
    assert.equal(uploadPath, `/upload/${token}`);
    assert.ok(new Date(expiresAt).getTime() > Date.now());

    // Phone (no cookie!) inspects QR upload metadata
    const metaRes = await env.req('GET', `/api/media/qr/${token}`);
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.json.assignmentId, assignmentA.id);
    assert.equal(metaRes.json.assignmentTitle, 'Смешанная контрольная');
    assert.equal(metaRes.json.questionId, 'q2');
    assert.ok(metaRes.json.questionPrompt.includes('треугольников'));
    assert.deepEqual(metaRes.json.attachments, []);

    // Phone rejects spoofed HTML file
    const badPhoneFd = new FormData();
    badPhoneFd.append('file', new File([FAKE_HTML_AS_JPG], 'cam.jpg', { type: 'image/jpeg' }));
    const badPhoneUpload = await env.req('POST', `/api/media/qr/${token}/upload`, { formData: badPhoneFd });
    assert.equal(badPhoneUpload.status, 400);

    // Phone (no cookie!) uploads valid PNG
    const phoneFd = new FormData();
    phoneFd.append('file', new File([VALID_PNG], 'notebook-photo.png', { type: 'image/png' }));
    const phoneUpload = await env.req('POST', `/api/media/qr/${token}/upload`, { formData: phoneFd });
    assert.equal(phoneUpload.status, 201);
    const phoneAtt = phoneUpload.json.attachment;
    assert.equal(phoneAtt.mimeType, 'image/png');
    assert.equal(phoneAtt.questionId, 'q2');

    // Photo appears in Student A's draft AND in QR metadata
    const draftA = await env.req('GET', `/api/media/draft?assignmentId=${assignmentA.id}`, { cookie: studentA.cookie });
    assert.equal(draftA.status, 200);
    assert.equal(draftA.json.attachments.length, 1);
    assert.equal(draftA.json.attachments[0].id, phoneAtt.id);

    const metaAfter = await env.req('GET', `/api/media/qr/${token}`);
    assert.equal(metaAfter.status, 200);
    assert.equal(metaAfter.json.attachments.length, 1);

    // Expire token -> both GET and POST return 404
    await sql`UPDATE qr_upload_tokens SET expires_at = now() - interval '2 minutes'`;
    const expiredGet = await env.req('GET', `/api/media/qr/${token}`);
    assert.equal(expiredGet.status, 404);

    const expiredFd = new FormData();
    expiredFd.append('file', new File([VALID_PNG], 'late.png', { type: 'image/png' }));
    const expiredPost = await env.req('POST', `/api/media/qr/${token}/upload`, { formData: expiredFd });
    assert.equal(expiredPost.status, 404);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Full teacher review queue, SVG annotations, revision loop, notifications, and mastery updates', async () => {
  const env = await makeEnv();
  try {
    const { sql } = env;
    const { teacher1, teacher2, studentA, studentB, assignmentA } = await env.bootstrapUsers();

    // Create a study plan item linked to assignmentA to verify plan_items sync
    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: {
        studentId: studentA.user.id,
        title: 'План на неделю',
        items: [{ kind: 'assignment', assignmentId: assignmentA.id, title: 'Смешанная контрольная' }],
      },
    });
    assert.equal(planRes.status, 201);
    const planItemId = planRes.json.plan.items[0].id;

    // Student A uploads a solution photo for open question q2
    const fd1 = new FormData();
    fd1.append('file', new File([VALID_PNG], 'attempt1.png', { type: 'image/png' }));
    fd1.append('assignmentId', assignmentA.id);
    fd1.append('questionId', 'q2');
    const att1Res = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd1 });
    assert.equal(att1Res.status, 201);
    const att1 = att1Res.json.attachment;

    // Student A submits attempt #1 (q1 correct alone, q2 open with photo, q3 wrong & stuck)
    const sub1Res = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: {
          q1: 4,
          q2: 'Рассмотрим два треугольника',
          q3: { numerator: 1, denominator: 5 },
        },
        selfChecks: { q1: 'alone', q2: 'hint', q3: 'stuck' },
        hintsOpened: ['q2'],
        attachmentIds: [att1.id],
      },
    });
    assert.equal(sub1Res.status, 201);
    const sub1Id = sub1Res.json.submission.id;

    // Student A cannot delete submitted attachment anymore
    assert.equal((await env.req('DELETE', `/api/media/${att1.id}`, { cookie: studentA.cookie })).status, 403);

    // RBAC isolation: Teacher 2 (unlinked) cannot see Student A in review queue, submission, review, finalize, or annotations
    const qT2 = await env.req('GET', '/api/teacher/review-queue', { cookie: teacher2.cookie });
    assert.equal(qT2.status, 200);
    assert.equal(qT2.json.items.length, 0);
    assert.equal((await env.req('GET', `/api/teacher/submissions/${sub1Id}`, { cookie: teacher2.cookie })).status, 403);
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/review`, {
        cookie: teacher2.cookie,
        body: { questionId: 'q2', verdict: 'correct', points: 2 },
      })).status,
      403,
    );
    assert.equal(
      (await env.req('POST', `/api/attachments/${att1.id}/annotations`, {
        cookie: teacher2.cookie,
        body: { kind: 'pin', geometry: { x: 0.5, y: 0.5 }, commentMd: 'Чужое' },
      })).status,
      403,
    );

    // Teacher 1 sees submission in review queue (with filters)
    const qT1 = await env.req('GET', '/api/teacher/review-queue?status=submitted&topic=Геометрия', {
      cookie: teacher1.cookie,
    });
    assert.equal(qT1.status, 200);
    assert.equal(qT1.json.items.length, 1);
    assert.equal(qT1.json.items[0].id, sub1Id);
    assert.equal(qT1.json.items[0].attachmentCount, 1);
    assert.equal(qT1.json.items[0].studentName, 'Ученик Софья');

    // Teacher 1 opens detailed submission
    const detail1 = await env.req('GET', `/api/teacher/submissions/${sub1Id}`, { cookie: teacher1.cookie });
    assert.equal(detail1.status, 200);
    assert.equal(detail1.json.submission.questions.length, 3);
    assert.equal(detail1.json.submission.questions[1].rubric, '1 балл за чертёж, 1 балл за доказательство');
    assert.equal(detail1.json.submission.attachments.length, 1);

    // Annotation geometry validation rejects out-of-range coordinates
    assert.equal(
      (await env.req('POST', `/api/attachments/${att1.id}/annotations`, {
        cookie: teacher1.cookie,
        body: { kind: 'pin', geometry: { x: 1.2, y: 0.5 }, commentMd: 'Out of bounds' },
      })).status,
      400,
    );
    assert.equal(
      (await env.req('POST', `/api/attachments/${att1.id}/annotations`, {
        cookie: teacher1.cookie,
        body: { kind: 'rect', geometry: { x: 0.2, y: 0.2, w: 0, h: 0.3 }, commentMd: 'Zero width' },
      })).status,
      400,
    );

    // Teacher 1 places pin + rect annotations (and deletes a temp annotation)
    const pinRes = await env.req('POST', `/api/attachments/${att1.id}/annotations`, {
      cookie: teacher1.cookie,
      body: { kind: 'pin', geometry: { x: 0.35, y: 0.45 }, commentMd: 'Проверьте угол $\\angle ABC$', color: '#d64545' },
    });
    assert.equal(pinRes.status, 201);
    assert.equal(pinRes.json.annotation.kind, 'pin');

    const rectRes = await env.req('POST', `/api/attachments/${att1.id}/annotations`, {
      cookie: teacher1.cookie,
      body: { kind: 'rect', geometry: { x: 0.1, y: 0.2, w: 0.4, h: 0.25 }, commentMd: 'Не хватает обоснования', color: '#1f4fd8' },
    });
    assert.equal(rectRes.status, 201);

    const tempPin = await env.req('POST', `/api/attachments/${att1.id}/annotations`, {
      cookie: teacher1.cookie,
      body: { kind: 'pin', geometry: { x: 0.8, y: 0.8 }, commentMd: 'Удалить' },
    });
    assert.equal(tempPin.status, 201);
    const delAnn = await env.req('DELETE', `/api/attachments/${att1.id}/annotations/${tempPin.json.annotation.id}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(delAnn.status, 200);

    // Teacher 1 reviews q2 with verdict: 'revision' -> transitions submission to in_review
    const rev1 = await env.req('POST', `/api/teacher/submissions/${sub1Id}/review`, {
      cookie: teacher1.cookie,
      body: {
        questionId: 'q2',
        verdict: 'revision',
        points: 1,
        maxPoints: 2,
        commentMd: 'Допишите второй признак равенства.',
      },
    });
    assert.equal(rev1.status, 200);
    assert.equal(rev1.json.review.verdict, 'revision');

    const subStatusCheck = await sql`SELECT status FROM submissions WHERE id = ${sub1Id}`;
    assert.equal(subStatusCheck[0].status, 'in_review');

    // Link Telegram on studentA so review finalization enqueues a telegram_notify job
    await sql`UPDATE users SET telegram_id = '99001122' WHERE id = ${studentA.user.id}`;

    // Teacher 1 finalizes as needs_revision
    const fin1 = await env.req('POST', `/api/teacher/submissions/${sub1Id}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'needs_revision', summaryComment: 'Исправьте доказательство и отправьте снова.' },
    });
    assert.equal(fin1.status, 200);
    assert.equal(fin1.json.submission.status, 'needs_revision');
    // Score: q1 auto true (1) + q2 manual (1) + q3 auto false (0) = 2 out of 4
    assert.equal(fin1.json.submission.manualScore, 2);
    assert.equal(fin1.json.submission.maxScore, 4);
    assert.ok(fin1.json.submission.reviewedAt);

    // Assignment & linked plan_item updated to needs_revision
    const aRow1 = await sql`SELECT status FROM assignments WHERE id = ${assignmentA.id}`;
    assert.equal(aRow1[0].status, 'needs_revision');
    const piRow1 = await sql`SELECT status FROM plan_items WHERE id = ${planItemId}`;
    assert.equal(piRow1[0].status, 'needs_revision');

    // Telegram notification job enqueued in jobs table
    const jobRows = await sql`SELECT * FROM jobs WHERE queue = 'telegram_notify'`;
    assert.ok(jobRows.length >= 1);

    // Student A receives notification & sees annotations on GET /api/submissions/:id
    const notifA = await env.req('GET', '/api/notifications', { cookie: studentA.cookie });
    assert.equal(notifA.status, 200);
    const revNotif = notifA.json.notifications.find((n: { kind: string }) => n.kind === 'submission_needs_revision');
    assert.ok(revNotif);
    assert.ok(notifA.json.unreadCount >= 1);

    // Student B cannot mark Student A's notification read
    await env.req('POST', '/api/notifications/read', { cookie: studentB.cookie, body: { id: revNotif.id } });
    const notifStillUnread = await env.req('GET', '/api/notifications?unreadOnly=1', { cookie: studentA.cookie });
    assert.ok(notifStillUnread.json.notifications.some((n: { id: string }) => n.id === revNotif.id));

    // Student A marks one notification read, then marks all read
    const readOne = await env.req('POST', '/api/notifications/read', {
      cookie: studentA.cookie,
      body: { id: revNotif.id },
    });
    assert.equal(readOne.status, 200);
    assert.equal(readOne.json.unreadCount, notifA.json.unreadCount - 1);

    const readAll = await env.req('POST', '/api/notifications/read', {
      cookie: studentA.cookie,
      body: { all: true },
    });
    assert.equal(readAll.status, 200);
    assert.equal(readAll.json.unreadCount, 0);

    // Student A sees teacher reviews & both SVG annotations
    const studentView1 = await env.req('GET', `/api/submissions/${sub1Id}`, { cookie: studentA.cookie });
    assert.equal(studentView1.status, 200);
    assert.equal(studentView1.json.reviews.length, 1);
    assert.equal(studentView1.json.attachments.length, 1);
    assert.equal(studentView1.json.attachments[0].annotations.length, 2);

    // Student A uploads updated photo and submits attempt #2
    const fd2 = new FormData();
    fd2.append('file', new File([VALID_JPEG], 'attempt2.jpg', { type: 'image/jpeg' }));
    fd2.append('assignmentId', assignmentA.id);
    fd2.append('questionId', 'q2');
    const att2Res = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd2 });
    assert.equal(att2Res.status, 201);

    const sub2Res = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: {
          q1: 4,
          q2: 'Исправленное полное доказательство',
          q3: { numerator: 5, denominator: 6 },
        },
        selfChecks: { q1: 'alone', q2: 'alone', q3: 'alone' },
        attachmentIds: [att2Res.json.attachment.id],
      },
    });
    assert.equal(sub2Res.status, 201);
    assert.equal(sub2Res.json.submission.attemptNo, 2);
    const sub2Id = sub2Res.json.submission.id;

    // Teacher 1 inspects attempt #2 and sees previousAttempts
    const detail2 = await env.req('GET', `/api/teacher/submissions/${sub2Id}`, { cookie: teacher1.cookie });
    assert.equal(detail2.status, 200);
    assert.equal(detail2.json.submission.previousAttempts.length, 1);
    assert.equal(detail2.json.submission.previousAttempts[0].id, sub1Id);

    // Teacher 1 marks q2 correct and finalizes as reviewed
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub2Id}/review`, {
        cookie: teacher1.cookie,
        body: { questionId: 'q2', verdict: 'correct', points: 2, maxPoints: 2, commentMd: 'Отличное доказательство.' },
      })).status,
      200,
    );

    const fin2 = await env.req('POST', `/api/teacher/submissions/${sub2Id}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'reviewed', summaryComment: 'Работа зачтена.' },
    });
    assert.equal(fin2.status, 200);
    assert.equal(fin2.json.submission.status, 'reviewed');
    assert.equal(fin2.json.submission.manualScore, 4);
    assert.equal(fin2.json.submission.maxScore, 4);

    // Assignment & plan_item are now reviewed / done
    assert.equal((await sql`SELECT status FROM assignments WHERE id = ${assignmentA.id}`)[0].status, 'reviewed');
    assert.equal((await sql`SELECT status FROM plan_items WHERE id = ${planItemId}`)[0].status, 'done');

    // FSRS Mastery checks: Уравнения (2/2 alone -> high stability, not dueForReview)
    const masteryRes = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    assert.equal(masteryRes.status, 200);
    const byTopic = new Map<string, MasteryTopicRow>(
      (masteryRes.json.topics as MasteryTopicRow[]).map((t) => [t.topic, t]),
    );
    assert.ok(byTopic.has('Уравнения'));
    assert.ok(byTopic.has('Геометрия'));
    assert.ok(byTopic.has('Дроби'));

    const eqTopic = byTopic.get('Уравнения');
    assert.ok(eqTopic);
    assert.equal(eqTopic.attempts, 2);
    assert.equal(eqTopic.correct, 2);
    assert.equal(eqTopic.accuracy, 1);
    assert.ok(eqTopic.stability > 2);
    assert.ok(eqTopic.masteryScore >= 65);
    assert.equal(eqTopic.dueForReview, false);

    // Teacher 1 can read Student A's mastery; Teacher 2 gets 403
    assert.equal(
      (await env.req('GET', `/api/teacher/students/${studentA.user.id}/mastery`, { cookie: teacher1.cookie })).status,
      200,
    );
    assert.equal(
      (await env.req('GET', `/api/teacher/students/${studentA.user.id}/mastery`, { cookie: teacher2.cookie })).status,
      403,
    );

    // Simulate forgetting: age last_practiced_at & next_review_at by 30 days -> retrievability drops & dueForReview = true
    await sql`
      UPDATE topic_mastery
      SET last_practiced_at = now() - interval '30 days',
          next_review_at = now() - interval '10 days'
      WHERE user_id = ${studentA.user.id} AND topic = 'Уравнения'
    `;
    const agedMastery = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    const agedEq = (agedMastery.json.topics as MasteryTopicRow[]).find((t) => t.topic === 'Уравнения');
    assert.ok(agedEq);
    assert.ok(agedEq.retrievability < 0.7);
    assert.equal(agedEq.dueForReview, true);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Question bank CRUD and teacher-scoped personal MCP tokens enforce strict isolation', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, teacher2, studentA, studentB, homeworkId, assignmentA, assignmentB } = await env.bootstrapUsers();

    // Student cannot access question bank or MCP token management
    assert.equal((await env.req('GET', '/api/bank', { cookie: studentA.cookie })).status, 403);
    assert.equal((await env.req('GET', '/api/teacher/mcp-tokens', { cookie: studentA.cookie })).status, 403);

    // Question bank validation rejects invalid question
    assert.equal(
      (await env.req('POST', '/api/bank', {
        cookie: teacher1.cookie,
        body: { topic: 'Алгебра', difficulty: 2, question: { type: 'number', prompt: 'Плохо', answer: 'not-a-number' } },
      })).status,
      400,
    );

    // Teacher 1 creates 2 bank items (open + choice)
    const bank1 = await env.req('POST', '/api/bank', {
      cookie: teacher1.cookie,
      body: {
        topic: 'Уравнения',
        difficulty: 3,
        question: {
          type: 'open',
          prompt: 'Решите уравнение $x^2 - 5x + 6 = 0$ с подробным разбором',
          answer: '$x_1 = 2, x_2 = 3$',
          rubric: '1 балл за дискриминант, 1 балл за корни',
          maxPoints: 2,
        },
      },
    });
    assert.equal(bank1.status, 201);
    const bankItemId = bank1.json.item.id;

    const bank2 = await env.req('POST', '/api/bank', {
      cookie: teacher1.cookie,
      body: {
        topic: 'Дроби',
        difficulty: 1,
        question: {
          type: 'choice',
          prompt: 'Сократите $\\frac{4}{8}$',
          options: ['$\\frac{1}{2}$', '$\\frac{1}{4}$', '$\\frac{2}{3}$'],
          answer: '$\\frac{1}{2}$',
        },
      },
    });
    assert.equal(bank2.status, 201);

    // Search/filter bank
    const filteredBank = await env.req('GET', '/api/bank?topic=Уравнения&difficulty=3&q=дискриминант', {
      cookie: teacher1.cookie,
    });
    assert.equal(filteredBank.status, 200);
    assert.equal(filteredBank.json.items.length, 1);
    assert.equal(filteredBank.json.items[0].id, bankItemId);

    // Teacher 2 cannot modify or delete Teacher 1's bank item
    assert.equal(
      (await env.req('PUT', `/api/bank/${bankItemId}`, {
        cookie: teacher2.cookie,
        body: { difficulty: 5 },
      })).status,
      403,
    );
    assert.equal((await env.req('DELETE', `/api/bank/${bankItemId}`, { cookie: teacher2.cookie })).status, 403);

    // Teacher 1 updates bank item
    const updatedBank = await env.req('PUT', `/api/bank/${bankItemId}`, {
      cookie: teacher1.cookie,
      body: { difficulty: 4 },
    });
    assert.equal(updatedBank.status, 200);
    assert.equal(updatedBank.json.item.difficulty, 4);

    // Create submissions for Student A and Student B so we can test MCP scoping
    await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 4, q2: 'Ответ Софьи', q3: { numerator: 5, denominator: 6 } } },
    });
    await env.req('POST', `/api/assignments/${assignmentB.id}/submit`, {
      cookie: studentB.cookie,
      body: { answers: { q1: 4, q2: 'Ответ Бориса', q3: { numerator: 5, denominator: 6 } } },
    });

    // Teacher 1 creates a personal MCP token
    const tokRes = await env.req('POST', '/api/teacher/mcp-tokens', {
      cookie: teacher1.cookie,
      body: { label: 'Рабочий агент' },
    });
    assert.equal(tokRes.status, 201);
    const teacher1Token = tokRes.json.token;
    const tokenItemId = tokRes.json.item.id;
    assert.ok(typeof teacher1Token === 'string' && teacher1Token.length === 64);

    // Listing tokens never returns raw token
    const tokList = await env.req('GET', '/api/teacher/mcp-tokens', { cookie: teacher1.cookie });
    assert.equal(tokList.status, 200);
    assert.equal(tokList.json.tokens.length, 1);
    assert.equal('token' in tokList.json.tokens[0], false);

    // MCP tools/list exposes all 17 tools (11 original + 6 new)
    const toolsRes = await env.mcpCall(teacher1Token, 'tools/list');
    assert.equal(toolsRes.status, 200);
    const toolNames = toolsRes.json.result.tools.map((t: { name: string }) => t.name);
    for (const requiredTool of [
      'list_students',
      'get_student_mastery',
      'list_review_queue',
      'list_assignments',
      'create_assignment',
      'manage_study_plan',
      'list_question_bank',
    ]) {
      assert.ok(toolNames.includes(requiredTool), `Missing MCP tool: ${requiredTool}`);
    }

    // Teacher 1's MCP token sees ONLY Student A in list_students
    const t1Students = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'list_students',
      arguments: {},
    });
    assert.equal(t1Students.status, 200);
    assert.equal(t1Students.json.result.isError, undefined);
    const t1StudentIds = t1Students.json.result.structuredContent.students.map((s: { id: string }) => s.id);
    assert.deepEqual(t1StudentIds, [studentA.user.id]);

    // Global TUTOR_SECRET sees BOTH Student A and Student B
    const adminStudents = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'list_students',
      arguments: {},
    });
    assert.equal(adminStudents.json.result.structuredContent.students.length, 2);

    // Teacher 1 MCP can read Student A's mastery, CANNOT read unlinked Student B's mastery
    const masteryA = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'get_student_mastery',
      arguments: { student_id: studentA.user.id },
    });
    assert.equal(masteryA.json.result.isError, undefined);
    assert.ok(masteryA.json.result.structuredContent.topics.length >= 2);

    const masteryB = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'get_student_mastery',
      arguments: { student_id: studentB.user.id },
    });
    assert.equal(masteryB.json.result.isError, true);

    // Teacher 1 MCP list_review_queue sees ONLY Student A's submission
    const queueMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'list_review_queue',
      arguments: {},
    });
    assert.equal(queueMcp.json.result.isError, undefined);
    assert.equal(queueMcp.json.result.structuredContent.items.length, 1);
    assert.equal(queueMcp.json.result.structuredContent.items[0].student_id, studentA.user.id);

    // Teacher 1 MCP create_assignment succeeds for Student A, fails for Student B
    const createAssignOk = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'create_assignment',
      arguments: { student_id: studentA.user.id, homework_id: homeworkId, title_override: 'Доп. практика' },
    });
    assert.equal(createAssignOk.json.result.isError, undefined);
    assert.equal(createAssignOk.json.result.structuredContent.assignment.title, 'Доп. практика');

    const createAssignDenied = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'create_assignment',
      arguments: { student_id: studentB.user.id, homework_id: homeworkId },
    });
    assert.equal(createAssignDenied.json.result.isError, true);

    // Teacher 1 MCP list_assignments returns Student A's assignments (with id), denies Student B
    const listAssignMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'list_assignments',
      arguments: { student_id: studentA.user.id },
    });
    assert.equal(listAssignMcp.json.result.isError, undefined);
    const listedAssignments = listAssignMcp.json.result.structuredContent.assignments as Array<{ id: string; student_id: string }>;
    const createdAssignId = String(createAssignOk.json.result.structuredContent.assignment.id);
    assert.ok(listedAssignments.some((a) => a.id === createdAssignId));
    assert.ok(listedAssignments.every((a) => a.student_id === studentA.user.id));

    const listAssignDenied = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'list_assignments',
      arguments: { student_id: studentB.user.id },
    });
    assert.equal(listAssignDenied.json.result.isError, true);

    // Teacher 1 MCP manage_study_plan works for Student A, denied for Student B
    const planCreateMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'manage_study_plan',
      arguments: { action: 'create_plan', student_id: studentA.user.id, title: 'План через MCP' },
    });
    assert.equal(planCreateMcp.json.result.isError, undefined);
    const mcpPlanId = planCreateMcp.json.result.structuredContent.plan.id;

    const itemAddMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'manage_study_plan',
      arguments: { action: 'add_item', plan_id: mcpPlanId, kind: 'milestone', title: 'Контрольная точка' },
    });
    assert.equal(itemAddMcp.json.result.isError, undefined);
    const mcpItemId = itemAddMcp.json.result.structuredContent.item.id;

    // Can link an existing assignment_id onto an existing plan item via update_item
    const itemUpdateMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'manage_study_plan',
      arguments: {
        action: 'update_item',
        plan_id: mcpPlanId,
        item_id: mcpItemId,
        kind: 'assignment',
        assignment_id: createdAssignId,
        status: 'done',
      },
    });
    assert.equal(itemUpdateMcp.json.result.isError, undefined);
    assert.equal(itemUpdateMcp.json.result.structuredContent.item.status, 'done');
    assert.equal(itemUpdateMcp.json.result.structuredContent.item.kind, 'assignment');
    assert.equal(itemUpdateMcp.json.result.structuredContent.item.assignment_id, createdAssignId);

    // Linking a nonexistent/foreign assignment_id is rejected
    const itemBadAssign = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'manage_study_plan',
      arguments: {
        action: 'update_item',
        plan_id: mcpPlanId,
        item_id: mcpItemId,
        assignment_id: 'nonexistent-assignment-id',
      },
    });
    assert.equal(itemBadAssign.json.result.isError, true);

    const planDeniedMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'manage_study_plan',
      arguments: { action: 'create_plan', student_id: studentB.user.id, title: 'Чужой план' },
    });
    assert.equal(planDeniedMcp.json.result.isError, true);

    // Teacher 1 MCP list_question_bank returns matching items
    const bankMcp = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'list_question_bank',
      arguments: { topic: 'Уравнения' },
    });
    assert.equal(bankMcp.json.result.isError, undefined);
    assert.equal(bankMcp.json.result.structuredContent.items.length, 1);

    // Teacher 1 MCP cannot wipe all submissions
    const wipeDenied = await env.mcpCall(teacher1Token, 'tools/call', {
      name: 'delete_all_submissions',
      arguments: { confirm: 'DELETE' },
    });
    assert.equal(wipeDenied.json.result.isError, true);

    // Revoke MCP token -> immediate 401
    assert.equal((await env.req('DELETE', `/api/teacher/mcp-tokens/${tokenItemId}`, { cookie: teacher1.cookie })).status, 200);
    const afterRevoke = await env.mcpCall(teacher1Token, 'tools/list');
    assert.equal(afterRevoke.status, 401);

    // Delete bank item
    assert.equal((await env.req('DELETE', `/api/bank/${bankItemId}`, { cookie: teacher1.cookie })).status, 200);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Finalizing reviewed auto-graded questions and re-finalizing never double-counts topic_mastery', async () => {
  const env = await makeEnv();
  try {
    const { teacher1, studentA, assignmentA } = await env.bootstrapUsers();

    // 1. Student submits mixed assignment: q1 (number, Уравнения) & q3 (fraction, Дроби) auto-graded; q2 (open, Геометрия) pending manual review
    const subRes = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: {
          q1: 4,
          q2: 'Полное доказательство',
          q3: { numerator: 5, denominator: 6 },
        },
        selfChecks: { q1: 'alone', q2: 'alone', q3: 'alone' },
      },
    });
    assert.equal(subRes.status, 201);
    const subId = subRes.json.submission.id;

    const afterSubmit = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    assert.equal(afterSubmit.status, 200);
    const submitMap = new Map<string, MasteryTopicRow>(
      (afterSubmit.json.topics as MasteryTopicRow[]).map((t) => [t.topic, t]),
    );
    assert.equal(submitMap.get('Уравнения')?.attempts, 1);
    assert.equal(submitMap.get('Дроби')?.attempts, 1);
    assert.equal(submitMap.has('Геометрия'), false);

    // 2. Teacher leaves a comment/review on already auto-graded q1 AND grades open q2
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${subId}/review`, {
        cookie: teacher1.cookie,
        body: { questionId: 'q1', verdict: 'correct', points: 1, maxPoints: 1, commentMd: 'Отличное оформление.' },
      })).status,
      200,
    );
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${subId}/review`, {
        cookie: teacher1.cookie,
        body: { questionId: 'q2', verdict: 'correct', points: 2, maxPoints: 2, commentMd: 'Верное доказательство.' },
      })).status,
      200,
    );

    // 3. First finalize: open q2 counted once, auto-graded q1 NOT double-counted
    const fin1 = await env.req('POST', `/api/teacher/submissions/${subId}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'reviewed', summaryComment: 'Всё верно.' },
    });
    assert.equal(fin1.status, 200);
    assert.equal(fin1.json.submission.manualScore, 4);

    const afterFin1 = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    assert.equal(afterFin1.status, 200);
    const fin1Map = new Map<string, MasteryTopicRow>(
      (afterFin1.json.topics as MasteryTopicRow[]).map((t) => [t.topic, t]),
    );
    assert.equal(fin1Map.get('Уравнения')?.attempts, 1);
    assert.equal(fin1Map.get('Уравнения')?.correct, 1);
    assert.equal(fin1Map.get('Дроби')?.attempts, 1);
    assert.equal(fin1Map.get('Геометрия')?.attempts, 1);
    assert.equal(fin1Map.get('Геометрия')?.correct, 1);

    // 4. Re-finalizing an already-reviewed submission must NOT increment any topic_mastery.attempts
    const fin2 = await env.req('POST', `/api/teacher/submissions/${subId}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'reviewed', summaryComment: 'Обновлённый итоговый комментарий.' },
    });
    assert.equal(fin2.status, 200);

    const afterFin2 = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    assert.equal(afterFin2.status, 200);
    const fin2Map = new Map<string, MasteryTopicRow>(
      (afterFin2.json.topics as MasteryTopicRow[]).map((t) => [t.topic, t]),
    );
    assert.equal(fin2Map.get('Уравнения')?.attempts, 1);
    assert.equal(fin2Map.get('Дроби')?.attempts, 1);
    assert.equal(fin2Map.get('Геометрия')?.attempts, 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Personal lesson notes CRUD, /api/me/lesson-notes, and cross-student RBAC isolation', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, studentA, studentB } = await env.bootstrapUsers();

    // Unauthenticated requests rejected
    assert.equal((await env.req('GET', '/api/me/lesson-notes')).status, 401);
    assert.equal((await env.req('GET', '/api/lessons/initial-note-01/notes')).status, 401);

    // Missing lesson -> 404
    assert.equal((await env.req('GET', '/api/lessons/nonexistent-lesson/notes', { cookie: studentA.cookie })).status, 404);
    assert.equal(
      (await env.req('POST', '/api/lessons/nonexistent-lesson/notes', {
        cookie: studentA.cookie,
        body: { content: 'Заметка' },
      })).status,
      404,
    );

    // Content validation (empty & >5000 chars rejected)
    assert.equal(
      (await env.req('POST', '/api/lessons/initial-note-01/notes', {
        cookie: studentA.cookie,
        body: { content: '   ' },
      })).status,
      400,
    );
    assert.equal(
      (await env.req('POST', '/api/lessons/initial-note-01/notes', {
        cookie: studentA.cookie,
        body: { content: 'a'.repeat(5001) },
      })).status,
      400,
    );

    // Student A creates an anchored note and a plain note on initial-note-01
    const c1 = await env.req('POST', '/api/lessons/initial-note-01/notes', {
      cookie: studentA.cookie,
      body: {
        content: '  Запомнить правило $\\frac{a}{b} = \\frac{ak}{bk}$  ',
        quote: 'Основное свойство дроби',
        prefix: 'Раздел 1. ',
        suffix: ' позволяет сокращать',
      },
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.note.noteId, 'initial-note-01');
    assert.equal(c1.json.note.content, 'Запомнить правило $\\frac{a}{b} = \\frac{ak}{bk}$');
    assert.equal(c1.json.note.quote, 'Основное свойство дроби');
    assert.equal(c1.json.note.prefix, 'Раздел 1. ');
    assert.equal(c1.json.note.suffix, ' позволяет сокращать');
    const note1Id = c1.json.note.id;

    const c2 = await env.req('POST', '/api/lessons/initial-note-01/notes', {
      cookie: studentA.cookie,
      body: { content: 'Повторить сокращение дробей перед контрольной' },
    });
    assert.equal(c2.status, 201);
    assert.equal(c2.json.note.quote, '');
    assert.equal(c2.json.note.prefix, '');
    assert.equal(c2.json.note.suffix, '');

    // Student A lists notes on lesson and across all lessons
    const listA = await env.req('GET', '/api/lessons/initial-note-01/notes', { cookie: studentA.cookie });
    assert.equal(listA.status, 200);
    assert.equal(listA.json.notes.length, 2);
    const anchoredInList = listA.json.notes.find((n: { id: string }) => n.id === note1Id);
    assert.equal(anchoredInList.quote, 'Основное свойство дроби');

    const allA = await env.req('GET', '/api/me/lesson-notes', { cookie: studentA.cookie });
    assert.equal(allA.status, 200);
    assert.equal(allA.json.notes.length, 2);
    assert.ok(allA.json.notes[0].lessonTitle.length > 0);
    assert.equal(typeof allA.json.notes[0].lessonTopic, 'string');
    assert.equal(allA.json.notes.find((n: { id: string }) => n.id === note1Id).quote, 'Основное свойство дроби');

    // Cross-student RBAC isolation: Student B cannot see, edit, or delete Student A's notes
    const listB = await env.req('GET', '/api/lessons/initial-note-01/notes', { cookie: studentB.cookie });
    assert.equal(listB.status, 200);
    assert.equal(listB.json.notes.length, 0);

    const allB = await env.req('GET', '/api/me/lesson-notes', { cookie: studentB.cookie });
    assert.equal(allB.status, 200);
    assert.equal(allB.json.notes.length, 0);

    assert.equal(
      (await env.req('PATCH', `/api/lesson-notes/${note1Id}`, {
        cookie: studentB.cookie,
        body: { content: 'Чужое изменение' },
      })).status,
      404,
    );
    assert.equal((await env.req('DELETE', `/api/lesson-notes/${note1Id}`, { cookie: studentB.cookie })).status, 404);

    // Gated course lesson blocks unenrolled Student B via checkAccess (403)
    const courseRes = await env.req('POST', '/api/courses', {
      cookie: teacher1.cookie,
      body: { title: 'Закрытый курс' },
    });
    assert.equal(courseRes.status, 201);
    const modRes = await env.req('POST', `/api/courses/${courseRes.json.course.id}/modules`, {
      cookie: teacher1.cookie,
      body: { title: 'Модуль 1', topic: 'Дроби' },
    });
    assert.equal(modRes.status, 201);
    await env.sql`
      INSERT INTO notes (id, title, topic, summary, content, module_id)
      VALUES ('gated-lesson-1', 'Закрытый урок', 'Дроби', '', 'Текст урока', ${modRes.json.module.id})
    `;
    assert.equal((await env.req('GET', '/api/lessons/gated-lesson-1/notes', { cookie: studentB.cookie })).status, 403);
    assert.equal(
      (await env.req('POST', '/api/lessons/gated-lesson-1/notes', {
        cookie: studentB.cookie,
        body: { content: 'Нельзя' },
      })).status,
      403,
    );
    // Admin always has access to gated lessons
    assert.equal((await env.req('GET', '/api/lessons/gated-lesson-1/notes', { cookie: admin.cookie })).status, 200);

    // Student A updates and deletes own note (anchor metadata stays intact)
    const patched = await env.req('PATCH', `/api/lesson-notes/${note1Id}`, {
      cookie: studentA.cookie,
      body: { content: 'Обновлённая заметка по дробям' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.note.content, 'Обновлённая заметка по дробям');
    assert.equal(patched.json.note.quote, 'Основное свойство дроби');

    const deleted = await env.req('DELETE', `/api/lesson-notes/${note1Id}`, { cookie: studentA.cookie });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.ok, true);

    const afterDel = await env.req('GET', '/api/lessons/initial-note-01/notes', { cookie: studentA.cookie });
    assert.equal(afterDel.json.notes.length, 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Student and user deletion cleans up storage media & submissions, protects multi-teacher students, self-delete, and last admin', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2, studentA, studentB, assignmentA } = await env.bootstrapUsers();

    // Set gender & grade on Student A and verify GET /api/teacher/submissions/:id exposes them
    assert.equal(
      (await env.req('PATCH', '/api/me/profile', {
        cookie: studentA.cookie,
        body: { grammaticalGender: 'female', grade: '6 класс' },
      })).status,
      200,
    );

    // Student A uploads a PNG attachment, creates a personal lesson note, and submits assignment
    const fd1 = new FormData();
    fd1.set('assignmentId', assignmentA.id);
    fd1.set('questionId', 'q2');
    fd1.set('file', new Blob([VALID_PNG], { type: 'image/png' }), 'page1.png');
    const up1 = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd1 });
    assert.equal(up1.status, 201);
    const att1Id = up1.json.attachment.id;

    const subRes = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 4, q2: 'Моё решение', q3: { numerator: 5, denominator: 6 } },
        attachmentIds: [att1Id],
      },
    });
    assert.equal(subRes.status, 201);
    const subId = subRes.json.submission.id;

    // Also upload a draft attachment (unattached to submission) to ensure assignment-level attachments are removed too
    const fd2 = new FormData();
    fd2.set('assignmentId', assignmentA.id);
    fd2.set('questionId', 'q2');
    fd2.set('file', new Blob([VALID_PNG], { type: 'image/png' }), 'draft2.png');
    const up2 = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: fd2 });
    assert.equal(up2.status, 201);
    const att2Id = up2.json.attachment.id;

    const attKeys = await env.sql`SELECT id, storage_key FROM submission_attachments WHERE id IN (${att1Id}, ${att2Id})`;
    assert.equal(attKeys.length, 2);
    for (const row of attKeys) {
      assert.equal(existsSync(path.join(env.uploadDir, row.storage_key)), true);
    }

    assert.equal(
      (await env.req('POST', '/api/lessons/initial-note-01/notes', {
        cookie: studentA.cookie,
        body: { content: 'Заметка перед удалением' },
      })).status,
      201,
    );

    // Verify GET /api/teacher/submissions/:id includes student grammaticalGender & grade
    const subDetail = await env.req('GET', `/api/teacher/submissions/${subId}`, { cookie: teacher1.cookie });
    assert.equal(subDetail.status, 200);
    assert.equal(subDetail.json.submission.studentGrammaticalGender, 'female');
    assert.equal(subDetail.json.submission.studentGrade, '6 класс');
    assert.equal(subDetail.json.submission.student.grammaticalGender, 'female');
    assert.equal(subDetail.json.submission.student.grade, '6 класс');

    // Unlinked Teacher 2 cannot delete Student A (403)
    assert.equal((await env.req('DELETE', `/api/teacher/students/${studentA.user.id}`, { cookie: teacher2.cookie })).status, 403);

    // Multi-teacher safety: link Teacher 2 to Student A; Teacher 1 DELETE only unlinks (never wipes user!)
    assert.equal(
      (await env.req('POST', '/api/admin/teacher-students', {
        cookie: admin.cookie,
        body: { teacherId: teacher2.user.id, studentId: studentA.user.id },
      })).status,
      201,
    );

    const unlinkShared = await env.req('DELETE', `/api/teacher/students/${studentA.user.id}`, { cookie: teacher1.cookie });
    assert.equal(unlinkShared.status, 200);
    assert.equal(unlinkShared.json.mode, 'unlinked');
    assert.equal(unlinkShared.json.studentId, studentA.user.id);

    // Student A still exists and Teacher 2 still sees Student A
    assert.equal((await env.req('GET', `/api/teacher/students/${studentA.user.id}`, { cookie: teacher2.cookie })).status, 200);
    assert.equal((await env.req('GET', `/api/teacher/students/${studentA.user.id}`, { cookie: teacher1.cookie })).status, 403);

    // Explicit ?mode=unlink when single teacher is linked unlinks without deleting user
    const explicitUnlink = await env.req('DELETE', `/api/teacher/students/${studentA.user.id}?mode=unlink`, {
      cookie: teacher2.cookie,
    });
    assert.equal(explicitUnlink.status, 200);
    assert.equal(explicitUnlink.json.mode, 'unlinked');
    assert.equal((await env.sql`SELECT id FROM users WHERE id = ${studentA.user.id}`).length, 1);

    // Re-link only Teacher 1 -> DELETE /api/teacher/students/:id performs full deletion + storage cleanup
    assert.equal(
      (await env.req('POST', '/api/admin/teacher-students', {
        cookie: admin.cookie,
        body: { teacherId: teacher1.user.id, studentId: studentA.user.id },
      })).status,
      201,
    );

    const fullDelete = await env.req('DELETE', `/api/teacher/students/${studentA.user.id}`, { cookie: teacher1.cookie });
    assert.equal(fullDelete.status, 200);
    assert.equal(fullDelete.json.ok, true);
    assert.equal(fullDelete.json.mode, 'deleted');
    assert.equal(fullDelete.json.deletedUserId, studentA.user.id);

    assert.equal((await env.sql`SELECT id FROM users WHERE id = ${studentA.user.id}`).length, 0);
    assert.equal((await env.sql`SELECT id FROM submissions WHERE student_id = ${studentA.user.id}`).length, 0);
    assert.equal((await env.sql`SELECT id FROM submission_attachments WHERE id IN (${att1Id}, ${att2Id})`).length, 0);
    assert.equal((await env.sql`SELECT id FROM lesson_notes WHERE user_id = ${studentA.user.id}`).length, 0);
    assert.equal((await env.sql`SELECT topic FROM topic_mastery WHERE user_id = ${studentA.user.id}`).length, 0);
    for (const row of attKeys) {
      assert.equal(existsSync(path.join(env.uploadDir, row.storage_key)), false);
    }
    const delAudit = await env.sql`SELECT action FROM audit_log WHERE entity_id = ${studentA.user.id} AND action = 'user.delete'`;
    assert.equal(delAudit.length, 1);

    // Admin DELETE /api/admin/users/:id safeguards
    assert.equal((await env.req('DELETE', `/api/admin/users/${studentB.user.id}`, { cookie: teacher1.cookie })).status, 403);

    const selfDel = await env.req('DELETE', `/api/admin/users/${admin.user.id}`, { cookie: admin.cookie });
    assert.equal(selfDel.status, 400);
    assert.equal(selfDel.json.error, 'Нельзя удалить собственную учётную запись');

    // Last active admin cannot be deleted even with ADMIN_SECRET bearer
    const lastAdminDel = await env.req('DELETE', `/api/admin/users/${admin.user.id}`, { bearer: ADMIN_SECRET });
    assert.equal(lastAdminDel.status, 400);
    assert.equal(lastAdminDel.json.error, 'Нельзя удалить последнего администратора');

    // Promote teacher2 to admin, then admin CAN delete teacher2 (now second admin)
    assert.equal(
      (await env.req('PATCH', `/api/admin/users/${teacher2.user.id}`, {
        cookie: admin.cookie,
        body: { role: 'admin' },
      })).status,
      200,
    );
    const delSecondAdmin = await env.req('DELETE', `/api/admin/users/${teacher2.user.id}`, { cookie: admin.cookie });
    assert.equal(delSecondAdmin.status, 200);
    assert.equal(delSecondAdmin.json.deletedUserId, teacher2.user.id);

    // Admin deletes Student B cleanly
    const delStuB = await env.req('DELETE', `/api/admin/users/${studentB.user.id}`, { cookie: admin.cookie });
    assert.equal(delStuB.status, 200);
    assert.equal(delStuB.json.deletedUserId, studentB.user.id);
    assert.equal((await env.sql`SELECT id FROM users WHERE id = ${studentB.user.id}`).length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('P0/P1 platform hardening: needs_revision hides answers, MCP note RBAC & limits, NULL-owner RBAC, PDF CSP, media cleanup, and submit/review races', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher1, teacher2, studentA, studentB, homeworkId, assignmentA, assignmentB } = await env.bootstrapUsers();

    // 1. PDF upload serves with CSP sandbox + nosniff
    const pdfFd = new FormData();
    pdfFd.set('assignmentId', assignmentA.id);
    pdfFd.set('questionId', 'q2');
    pdfFd.set('file', new Blob([VALID_PDF], { type: 'application/pdf' }), 'work.pdf');
    const pdfUp = await env.req('POST', '/api/media/upload', { cookie: studentA.cookie, formData: pdfFd });
    assert.equal(pdfUp.status, 201);
    const pdfFileRes = await env.req('GET', pdfUp.json.attachment.url);
    assert.equal(pdfFileRes.status, 200);
    assert.equal(pdfFileRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfFileRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pdfFileRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");

    // 2. Submit attempt #1, reject points > maxPoints, finalize as needs_revision -> answers MUST NOT leak!
    const sub1Res = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 4, q2: 'Черновое решение', q3: { numerator: 1, denominator: 2 } },
        attachmentIds: [pdfUp.json.attachment.id],
      },
    });
    assert.equal(sub1Res.status, 201);
    const sub1Id = sub1Res.json.submission.id;

    // Review rejects points > maxPoints
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/review`, {
        cookie: teacher1.cookie,
        body: { questionId: 'q2', verdict: 'correct', points: 5, maxPoints: 2 },
      })).status,
      400,
    );

    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/review`, {
        cookie: teacher1.cookie,
        body: { questionId: 'q2', verdict: 'revision', points: 1, maxPoints: 2, commentMd: 'Допишите шаги' },
      })).status,
      200,
    );
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/finalize`, {
        cookie: teacher1.cookie,
        body: { status: 'needs_revision', summaryComment: 'Нужна доработка' },
      })).status,
      200,
    );

    // Student view during needs_revision: feedback visible, answers & auto results HIDDEN!
    const revView = await env.req('GET', `/api/submissions/${sub1Id}`, { cookie: studentA.cookie });
    assert.equal(revView.status, 200);
    assert.equal(revView.json.submission.answersVisible, false);
    assert.equal(revView.json.submission.results, null);
    assert.equal(revView.json.submission.autoScore, null);
    assert.equal(revView.json.submission.summaryComment, 'Нужна доработка');
    assert.equal(revView.json.reviews.length, 1);
    assert.equal(revView.json.homework.questions.every((q: Record<string, unknown>) => !('answer' in q)), true);

    // Open-question topic ('Геометрия') NOT finalized into mastery yet on needs_revision
    const masteryBeforeRev = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    assert.equal(masteryBeforeRev.json.topics.some((t: { topic: string }) => t.topic === 'Геометрия'), false);

    // Transitioning needs_revision -> reviewed reveals answers AND updates open-question mastery ONCE
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/review`, {
        cookie: teacher1.cookie,
        body: { questionId: 'q2', verdict: 'correct', points: 2, maxPoints: 2, commentMd: 'Зачтено' },
      })).status,
      200,
    );
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/finalize`, {
        cookie: teacher1.cookie,
        body: { status: 'reviewed', summaryComment: 'Отлично' },
      })).status,
      200,
    );

    const doneView = await env.req('GET', `/api/submissions/${sub1Id}`, { cookie: studentA.cookie });
    assert.equal(doneView.json.submission.answersVisible, true);
    assert.ok(doneView.json.submission.results);
    assert.equal(doneView.json.homework.questions[0].answer, 4);

    const masteryAfterRev = await env.req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    const geo = masteryAfterRev.json.topics.find((t: { topic: string }) => t.topic === 'Геометрия');
    assert.ok(geo);
    assert.equal(geo.attempts, 1);
    assert.equal(geo.correct, 1);

    // 3. Finalizing an older attempt does not overwrite newer assignment status
    const sub2Res = await env.req('POST', `/api/assignments/${assignmentA.id}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 4, q2: 'Попытка 2', q3: { numerator: 5, denominator: 6 } } },
    });
    assert.equal(sub2Res.status, 201);
    assert.equal((await env.sql`SELECT status FROM assignments WHERE id = ${assignmentA.id}`)[0].status, 'submitted');
    assert.equal(
      (await env.req('POST', `/api/teacher/submissions/${sub1Id}/finalize`, {
        cookie: teacher1.cookie,
        body: { status: 'needs_revision', summaryComment: 'Старая попытка' },
      })).status,
      200,
    );
    assert.equal((await env.sql`SELECT status FROM assignments WHERE id = ${assignmentA.id}`)[0].status, 'submitted');

    // 4. Concurrent submit max_attempts race: maxAttempts=1 allows strictly ONE submission
    const oneTryRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId, maxAttempts: 1 },
    });
    assert.equal(oneTryRes.status, 201);
    const oneTryId = oneTryRes.json.assignment.id;

    // Verify assignment notification uses /assignment/:id (singular) and enqueues telegram job
    const assignNotifs = await env.sql`SELECT link FROM notifications WHERE user_id = ${studentA.user.id} AND kind = 'assignment_assigned' ORDER BY created_at DESC LIMIT 1`;
    assert.equal(assignNotifs[0].link, `/assignment/${oneTryId}`);

    const [cSub1, cSub2] = await Promise.all([
      env.req('POST', `/api/assignments/${oneTryId}/submit`, {
        cookie: studentA.cookie,
        body: { answers: { q1: 4, q2: 'A', q3: { numerator: 5, denominator: 6 } } },
      }),
      env.req('POST', `/api/assignments/${oneTryId}/submit`, {
        cookie: studentA.cookie,
        body: { answers: { q1: 4, q2: 'B', q3: { numerator: 5, denominator: 6 } } },
      }),
    ]);
    assert.deepEqual([cSub1.status, cSub2.status].sort((a, b) => a - b), [201, 400]);

    // 5. NULL-owner RBAC on courses & question_bank: non-admin teacher gets 403, admin gets 200
    const sysCourse = await env.req('POST', '/api/courses', {
      bearer: ADMIN_SECRET,
      body: { title: 'Системный курс' },
    });
    assert.equal(sysCourse.status, 201);
    assert.equal(
      (await env.req('PUT', `/api/courses/${sysCourse.json.course.id}`, { cookie: teacher1.cookie, body: { title: 'Взлом' } })).status,
      403,
    );
    assert.equal(
      (await env.req('DELETE', `/api/courses/${sysCourse.json.course.id}`, { cookie: teacher1.cookie })).status,
      403,
    );

    const sysBank = await env.req('POST', '/api/bank', {
      bearer: ADMIN_SECRET,
      body: { topic: 'Дроби', difficulty: 2, question: { id: 'bq1', type: 'number', prompt: '1+1', answer: 2 } },
    });
    assert.equal(sysBank.status, 201);
    assert.equal(
      (await env.req('PUT', `/api/bank/${sysBank.json.item.id}`, { cookie: teacher1.cookie, body: { difficulty: 5 } })).status,
      403,
    );
    assert.equal(
      (await env.req('DELETE', `/api/bank/${sysBank.json.item.id}`, { cookie: teacher1.cookie })).status,
      403,
    );
    assert.equal((await env.req('DELETE', `/api/bank/${sysBank.json.item.id}`, { cookie: admin.cookie })).status, 200);

    // 6. MCP teacher note RBAC, homework grading_mode, oversized body 413, and storage cleanup on delete_submission
    const tokRes = await env.req('POST', '/api/teacher/mcp-tokens', { cookie: teacher1.cookie, body: { label: 't1' } });
    const t1Token = tokRes.json.token;

    const pubDenied = await env.mcpCall(t1Token, 'tools/call', {
      name: 'publish_note',
      arguments: { title: 'Несанкционированный урок', content: 'Текст' },
    });
    assert.equal(pubDenied.json.result.isError, true);

    const updDenied = await env.mcpCall(t1Token, 'tools/call', {
      name: 'update_note',
      arguments: { id: 'initial-note-01', title: 'Перезапись', content: 'Текст' },
    });
    assert.equal(updDenied.json.result.isError, true);

    const delDenied = await env.mcpCall(t1Token, 'tools/call', {
      name: 'delete_note',
      arguments: { id: 'initial-note-01' },
    });
    assert.equal(delDenied.json.result.isError, true);

    // MCP publish_homework sets grading_mode='mixed' for open+number homework
    const mcpHw = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'publish_homework',
      arguments: {
        homework: {
          title: 'MCP смешанная',
          questions: [
            { id: 'm1', type: 'number', prompt: '2+2', answer: 4 },
            { id: 'm2', type: 'open', prompt: 'Докажите' },
          ],
        },
      },
    });
    assert.equal(mcpHw.json.result.isError, undefined);
    const mcpHwId = mcpHw.json.result.structuredContent.id;
    assert.equal((await env.sql`SELECT grading_mode FROM homework WHERE id = ${mcpHwId}`)[0].grading_mode, 'mixed');

    // MCP oversized body above the 24 MB cap rejected with 413
    const hugeMcp = await env.app.fetch(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TUTOR_SECRET}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(25 * 1024 * 1024) } }),
      }),
    );
    assert.equal(hugeMcp.status, 413);

    // MCP delete_submission cleans up storage file on disk
    const pdfKey = (await env.sql`SELECT storage_key FROM submission_attachments WHERE id = ${pdfUp.json.attachment.id}`)[0].storage_key;
    assert.equal(existsSync(path.join(env.uploadDir, pdfKey)), true);
    const mcpDelSub = await env.mcpCall(t1Token, 'tools/call', {
      name: 'delete_submission',
      arguments: { id: sub1Id },
    });
    assert.equal(mcpDelSub.json.result.isError, undefined);
    assert.equal(existsSync(path.join(env.uploadDir, pdfKey)), false);

    // 7. Deleting an assignment cleans up attached media files on disk
    const pngFd = new FormData();
    pngFd.set('assignmentId', assignmentB.id);
    pngFd.set('questionId', 'q2');
    pngFd.set('file', new Blob([VALID_PNG], { type: 'image/png' }), 'cleanme.png');
    const pngUp = await env.req('POST', '/api/media/upload', { cookie: studentB.cookie, formData: pngFd });
    assert.equal(pngUp.status, 201);
    const pngKey = (await env.sql`SELECT storage_key FROM submission_attachments WHERE id = ${pngUp.json.attachment.id}`)[0].storage_key;
    assert.equal(existsSync(path.join(env.uploadDir, pngKey)), true);
    assert.equal((await env.req('DELETE', `/api/teacher/assignments/${assignmentB.id}`, { cookie: teacher2.cookie })).status, 200);
    assert.equal(existsSync(path.join(env.uploadDir, pngKey)), false);

    // 8. Plan items validate lesson_id existence, assignment_id ownership, and accept needs_revision
    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, title: 'План валидации' },
    });
    assert.equal(planRes.status, 201);
    const planId = planRes.json.plan.id;

    assert.equal(
      (await env.req('POST', `/api/teacher/plans/${planId}/items`, {
        cookie: teacher1.cookie,
        body: { kind: 'lesson', lessonId: 'missing-lesson', title: 'Нет урока' },
      })).status,
      400,
    );
    assert.equal(
      (await env.req('POST', `/api/teacher/plans/${planId}/items`, {
        cookie: teacher1.cookie,
        body: { kind: 'assignment', assignmentId: assignmentB.id, title: 'Чужое задание' },
      })).status,
      400,
    );
    const revPlanItem = await env.req('POST', `/api/teacher/plans/${planId}/items`, {
      cookie: teacher1.cookie,
      body: { kind: 'assignment', assignmentId: assignmentA.id, title: 'Свой шаг', status: 'needs_revision' },
    });
    assert.equal(revPlanItem.status, 201);
    assert.equal(revPlanItem.json.item.status, 'needs_revision');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Telegram OIDC (PKCE + RS256 JWKS): link, login, invite register, replay/CSRF protection, test message, and unlink', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-rsa-1', alg: 'RS256', use: 'sig' };
  const clientId = '123456789';
  const clientSecret = 'tg-oidc-test-secret-0123456789abcdef0123456789abcdef';
  const botToken = '123456789:TEST_BOT_TOKEN_0123456789abcdef';

  function signIdToken(claims: Record<string, unknown>) {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-rsa-1' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({
      iss: 'https://oauth.telegram.org',
      aud: clientId,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      ...claims,
    })).toString('base64url');
    const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${body}`, 'utf8'), privateKey).toString('base64url');
    return `${header}.${body}.${sig}`;
  }

  let nextClaims: Record<string, unknown> | null = null;
  const captured: { tokenBody: URLSearchParams | null } = { tokenBody: null };
  const sentMessages: Array<{ chat_id: string; [key: string]: unknown }> = [];

  const mockFetch: FetchLike = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/.well-known/jwks.json')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.endsWith('/token')) {
      captured.tokenBody = new URLSearchParams(String(opts.body || ''));
      const expectedAuth = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
      assert.equal(new Headers(opts.headers).get('authorization'), expectedAuth);
      assert.ok(nextClaims);
      const idToken = signIdToken(nextClaims);
      return new Response(JSON.stringify({ id_token: idToken, token_type: 'Bearer' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('/sendMessage')) {
      sentMessages.push(JSON.parse(String(opts.body || '{}')));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${u}`);
  };

  const env = await makeEnv({
    telegramBotToken: botToken,
    telegramLoginClientId: clientId,
    telegramLoginClientSecret: clientSecret,
    appUrl: 'https://app.example.com',
    fetchImpl: mockFetch,
  });

  function extractCookie(headers: Headers, name: string): string {
    const raw = headers.get('set-cookie') || '';
    const m = new RegExp(`(${name}=[^;]+)`).exec(raw);
    return m ? m[1] : '';
  }

  try {
    const { teacher1, studentA, studentB } = await env.bootstrapUsers();

    // 1. Config endpoint reports Telegram OIDC enabled
    const cfg = await env.req('GET', '/api/auth/telegram/config');
    assert.equal(cfg.status, 200);
    assert.deepEqual(cfg.json, { enabled: true, botNotificationsEnabled: true });

    // 2. Link Telegram to Student A
    const startLink = await env.req('POST', '/api/auth/telegram/start', {
      cookie: studentA.cookie,
      body: { purpose: 'link' },
    });
    assert.equal(startLink.status, 200);
    const linkAuthUrl = new URL(startLink.json.authorizeUrl);
    assert.equal(linkAuthUrl.origin, 'https://oauth.telegram.org');
    assert.equal(linkAuthUrl.searchParams.get('redirect_uri'), 'https://app.example.com/api/auth/telegram/callback');
    assert.equal(linkAuthUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(linkAuthUrl.searchParams.get('scope')?.includes('telegram:bot_access'));
    const linkState = linkAuthUrl.searchParams.get('state');
    assert.ok(linkState);
    const linkChallenge = linkAuthUrl.searchParams.get('code_challenge');
    const linkStateCookie = extractCookie(startLink.headers, 'tg_oidc_state');
    assert.ok(linkStateCookie.startsWith('tg_oidc_state='));

    // Missing CSRF cookie rejected
    const badCsrf = await env.req('GET', `/api/auth/telegram/callback?code=abc&state=${encodeURIComponent(linkState)}`, {
      cookie: studentA.cookie,
    });
    assert.equal(badCsrf.status, 302);
    assert.equal(badCsrf.headers.get('location'), '/profile?tg_error=state_invalid');

    // Start again and complete link cleanly
    const startLink2 = await env.req('POST', '/api/auth/telegram/start', {
      cookie: studentA.cookie,
      body: { purpose: 'link' },
    });
    const linkUrl2 = new URL(startLink2.json.authorizeUrl);
    const linkState2 = linkUrl2.searchParams.get('state');
    assert.ok(linkState2);
    const linkNonce2 = linkUrl2.searchParams.get('nonce');
    const linkChallenge2 = linkUrl2.searchParams.get('code_challenge');
    const linkCookie2 = extractCookie(startLink2.headers, 'tg_oidc_state');
    assert.ok(linkChallenge && linkChallenge2);

    nextClaims = { sub: '555111222', id: 555111222, name: 'Софья ТГ', preferred_username: 'sofya_tg', nonce: linkNonce2 };
    const linkCb = await env.req('GET', `/api/auth/telegram/callback?code=code-link&state=${encodeURIComponent(linkState2)}`, {
      cookie: `${studentA.cookie}; ${linkCookie2}`,
    });
    assert.equal(linkCb.status, 302);
    assert.equal(linkCb.headers.get('location'), '/profile?tg_linked=1');
    // PKCE code_verifier hashes back to code_challenge
    assert.ok(captured.tokenBody);
    const verifier = captured.tokenBody.get('code_verifier');
    assert.ok(verifier);
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), linkChallenge2);

    const profA = await env.req('GET', '/api/me/profile', { cookie: studentA.cookie });
    assert.equal(profA.json.user.telegramId, '555111222');
    assert.equal(profA.json.user.telegramUsername, 'sofya_tg');

    // Replay of consumed state fails
    const replay = await env.req('GET', `/api/auth/telegram/callback?code=code-link&state=${encodeURIComponent(linkState2)}`, {
      cookie: `${studentA.cookie}; ${linkCookie2}`,
    });
    assert.equal(replay.status, 302);
    assert.equal(replay.headers.get('location'), '/login?tg_error=state_invalid');

    // 3. Duplicate link by Student B is rejected
    const startLinkB = await env.req('POST', '/api/auth/telegram/start', {
      cookie: studentB.cookie,
      body: { purpose: 'link' },
    });
    const uB = new URL(startLinkB.json.authorizeUrl);
    const cB = extractCookie(startLinkB.headers, 'tg_oidc_state');
    nextClaims = { sub: '555111222', id: 555111222, name: 'Другой', nonce: uB.searchParams.get('nonce') };
    const dupState = uB.searchParams.get('state') ?? '';
    const dupCb = await env.req('GET', `/api/auth/telegram/callback?code=code-dup&state=${encodeURIComponent(dupState)}`, {
      cookie: `${studentB.cookie}; ${cB}`,
    });
    assert.equal(dupCb.status, 302);
    assert.equal(dupCb.headers.get('location'), '/profile?tg_error=already_linked');

    // 4. Login via Telegram creates a valid session cookie for Student A
    const startLogin = await env.req('POST', '/api/auth/telegram/start', {
      body: { purpose: 'login', next: '/mastery' },
    });
    assert.equal(startLogin.status, 200);
    const loginUrl = new URL(startLogin.json.authorizeUrl);
    const loginStateCookie = extractCookie(startLogin.headers, 'tg_oidc_state');
    nextClaims = { sub: '555111222', id: 555111222, name: 'Софья Орлова', preferred_username: 'sofya_new', nonce: loginUrl.searchParams.get('nonce') };
    const loginState = loginUrl.searchParams.get('state') ?? '';
    const loginCb = await env.req('GET', `/api/auth/telegram/callback?code=code-login&state=${encodeURIComponent(loginState)}`, {
      cookie: loginStateCookie,
    });
    assert.equal(loginCb.status, 302);
    assert.equal(loginCb.headers.get('location'), '/mastery');
    const tgSessionCookie = extractCookie(loginCb.headers, 'math_session');
    assert.ok(tgSessionCookie.startsWith('math_session='));

    const meAfterLogin = await env.req('GET', '/api/auth/me', { cookie: tgSessionCookie });
    assert.equal(meAfterLogin.json.user.id, studentA.user.id);
    assert.equal(meAfterLogin.json.user.telegramUsername, 'sofya_new');

    // 5. Test message & unlink for Student A
    const testMsg = await env.req('POST', '/api/auth/telegram/test', { cookie: tgSessionCookie });
    assert.equal(testMsg.status, 200);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].chat_id, '555111222');

    const unlinked = await env.req('POST', '/api/auth/telegram/unlink', { cookie: tgSessionCookie });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.json.user.telegramId, null);

    // 6. Invite registration via Telegram creates a student linked to teacher1 and blocks unlink
    const invRes = await env.req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(invRes.status, 201);
    const inviteCode = invRes.json.code;

    const startReg = await env.req('POST', '/api/auth/telegram/start', {
      body: { purpose: 'register', inviteCode, grammaticalGender: 'male' },
    });
    assert.equal(startReg.status, 200);
    const regUrl = new URL(startReg.json.authorizeUrl);
    const regStateCookie = extractCookie(startReg.headers, 'tg_oidc_state');
    nextClaims = { sub: '777888999', id: 777888999, name: 'Дмитрий ТГ', preferred_username: 'dmitry_math', nonce: regUrl.searchParams.get('nonce') };
    const regState = regUrl.searchParams.get('state') ?? '';
    const regCb = await env.req('GET', `/api/auth/telegram/callback?code=code-reg&state=${encodeURIComponent(regState)}`, {
      cookie: regStateCookie,
    });
    assert.equal(regCb.status, 302);
    assert.equal(regCb.headers.get('location'), '/plan');
    const regSessionCookie = extractCookie(regCb.headers, 'math_session');
    assert.ok(regSessionCookie.startsWith('math_session='));

    const meReg = await env.req('GET', '/api/auth/me', { cookie: regSessionCookie });
    assert.equal(meReg.json.user.fullName, 'Дмитрий ТГ');
    assert.equal(meReg.json.user.role, 'student');
    assert.equal(meReg.json.user.grammaticalGender, 'male');
    assert.equal(meReg.json.user.telegramId, '777888999');

    // Pure Telegram account cannot unlink (would lose access)
    const blockUnlink = await env.req('POST', '/api/auth/telegram/unlink', { cookie: regSessionCookie });
    assert.equal(blockUnlink.status, 400);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('SMTP email confirmation: register dispatches verification email, cooldown, verify link, replay block, and resend', async () => {
  const sentEmails: SendRawEmailPayload[] = [];
  const mockMailer = createMailer({
    user: 'noreply@example.com',
    from: 'Математика <noreply@example.com>',
    sendRaw: async (msg) => {
      sentEmails.push(msg);
    },
  });

  const env = await makeEnv({
    mailer: mockMailer,
    appUrl: 'https://app.example.com',
  });

  try {
    const { teacher1 } = await env.bootstrapUsers();
    while (await env.app.deps.jobs.processNext()) {
      // drain bootstrap registration emails
    }
    sentEmails.length = 0;

    // Teacher creates an invite for a new email student
    const invRes = await env.req('POST', '/api/teacher/invites', {
      cookie: teacher1.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(invRes.status, 201);

    const reg = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'newstudent@example.ru',
        password: 'password123',
        fullName: 'Ольга Смирнова',
        inviteCode: invRes.json.code,
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.emailVerified, false);
    assert.equal(reg.json.verificationEmailSent, true);

    // Drain any queued send_email job (also kicked automatically)
    await env.app.deps.jobs.processNext();
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].from, 'noreply@example.com');
    assert.equal(sentEmails[0].to, 'newstudent@example.ru');
    assert.ok(sentEmails[0].rawMessage.includes('Content-Type: multipart/alternative'));

    const tokenMatch = /https:\/\/app\.example\.com\/api\/auth\/verify-email\?token=([A-Za-z0-9_-]+)/.exec(
      sentEmails[0].text,
    );
    assert.ok(tokenMatch, 'Verification email must include verify-email link');
    const firstToken = decodeURIComponent(tokenMatch[1]);

    // Immediate resend hits 60s cooldown (429)
    const cooldownRes = await env.req('POST', '/api/auth/email/resend', { cookie: reg.cookie });
    assert.equal(cooldownRes.status, 429);

    // Backdate token creation to test explicit resend invalidating old token
    await env.sql`UPDATE email_verification_tokens SET created_at = now() - interval '2 minutes'`;
    const resendRes = await env.req('POST', '/api/auth/email/resend', { cookie: reg.cookie });
    assert.equal(resendRes.status, 200);
    assert.equal(sentEmails.length, 2);

    const token2Match = /token=([A-Za-z0-9_-]+)/.exec(sentEmails[1].text);
    assert.ok(token2Match);
    const secondToken = decodeURIComponent(token2Match[1]);
    assert.notEqual(secondToken, firstToken);

    // Old invalidated token fails
    const oldVerify = await env.req('GET', `/api/auth/verify-email?token=${encodeURIComponent(firstToken)}`, {
      cookie: reg.cookie,
    });
    assert.equal(oldVerify.status, 302);
    assert.equal(oldVerify.headers.get('location'), '/profile?email_error=invalid');

    // Fresh token verifies email and redirects signed-in user to /profile?email_verified=1
    const okVerify = await env.req('GET', `/api/auth/verify-email?token=${encodeURIComponent(secondToken)}`, {
      cookie: reg.cookie,
    });
    assert.equal(okVerify.status, 302);
    assert.equal(okVerify.headers.get('location'), '/profile?email_verified=1');

    const profAfter = await env.req('GET', '/api/me/profile', { cookie: reg.cookie });
    assert.equal(profAfter.json.user.emailVerified, true);
    assert.equal(profAfter.json.emailVerificationEnabled, true);

    // Replay of consumed token fails cleanly
    const replayVerify = await env.req('POST', '/api/auth/verify-email', { body: { token: secondToken } });
    assert.equal(replayVerify.status, 400);

    // Resend after already verified returns 400
    const resendAfter = await env.req('POST', '/api/auth/email/resend', { cookie: reg.cookie });
    assert.equal(resendAfter.status, 400);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Password reset via SMTP: no enumeration, token replacement, >=8 char rule, session revocation, replay & expiry block', async () => {
  const sentEmails: SendRawEmailPayload[] = [];
  const mockMailer = createMailer({
    user: 'noreply@example.com',
    from: 'Математика <noreply@example.com>',
    sendRaw: async (msg) => {
      sentEmails.push(msg);
    },
  });

  const env = await makeEnv({
    mailer: mockMailer,
    appUrl: 'https://app.example.com',
  });

  try {
    const { studentA } = await env.bootstrapUsers();
    while (await env.app.deps.jobs.processNext()) {
      // drain registration emails
    }
    sentEmails.length = 0;

    // Create a second active session for studentA to verify ALL sessions are revoked
    const secondLogin = await env.req('POST', '/api/auth/login', {
      body: { email: 'studentA@test.local', password: 'password123' },
    });
    assert.equal(secondLogin.status, 200);
    const session1 = studentA.cookie;
    const session2 = secondLogin.cookie;
    assert.notEqual(session1, session2);

    // Non-existent account returns 200 { ok: true } with zero email sent (no enumeration)
    const missingRes = await env.req('POST', '/api/auth/forgot-password', {
      body: { email: 'nobody@example.ru' },
    });
    assert.equal(missingRes.status, 200);
    assert.deepEqual(missingRes.json, { ok: true });
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 0);

    // Synthetic @telegram.local user returns 200 { ok: true } with zero email sent
    await env.sql`
      INSERT INTO users (id, email, password_hash, full_name, role)
      VALUES ('tg-only-user', 'tg_777001@telegram.local', 'unused', 'ТГ Ученик', 'student')
    `;
    const tgForgot = await env.req('POST', '/api/auth/forgot-password', {
      body: { email: 'tg_777001@telegram.local' },
    });
    assert.equal(tgForgot.status, 200);
    assert.deepEqual(tgForgot.json, { ok: true });
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 0);

    // Real user forgot-password dispatches email via send_email job with exact two-bar = brand header
    const forgot1 = await env.req('POST', '/api/auth/forgot-password', {
      body: { email: 'studentA@test.local' },
    });
    assert.equal(forgot1.status, 200);
    assert.deepEqual(forgot1.json, { ok: true });
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'studenta@test.local');
    assert.ok(sentEmails[0].html?.includes('background:#1f4fd8;border-radius:7px'));
    assert.ok(!sentEmails[0].text.includes('!'));
    assert.ok(!(sentEmails[0].html ?? '').replace(/<[^>]+>/g, '').includes('!'));

    const tok1Match = /https:\/\/app\.example\.com\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(
      sentEmails[0].text,
    );
    assert.ok(tok1Match, 'Reset email must contain reset-password link');
    const token1 = decodeURIComponent(tok1Match[1]);

    // Second request replaces prior unconsumed token
    const forgot2 = await env.req('POST', '/api/auth/forgot-password', {
      body: { email: 'studentA@test.local' },
    });
    assert.equal(forgot2.status, 200);
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 2);

    const tok2Match = /https:\/\/app\.example\.com\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(
      sentEmails[1].text,
    );
    assert.ok(tok2Match);
    const token2 = decodeURIComponent(tok2Match[1]);
    assert.notEqual(token2, token1);

    // Replaced first token is rejected
    const oldTokReset = await env.req('POST', '/api/auth/reset-password', {
      body: { token: token1, password: 'NewPassword2026' },
    });
    assert.equal(oldTokReset.status, 400);

    // Password shorter than 8 characters is rejected (token stays unconsumed)
    const shortPassReset = await env.req('POST', '/api/auth/reset-password', {
      body: { token: token2, password: 'short77' },
    });
    assert.equal(shortPassReset.status, 400);

    // Valid reset succeeds and revokes ALL existing sessions
    const okReset = await env.req('POST', '/api/auth/reset-password', {
      body: { token: token2, password: 'NewPassword2026' },
    });
    assert.equal(okReset.status, 200);
    assert.deepEqual(okReset.json, { ok: true });

    // Both prior sessions are now revoked
    const prof1 = await env.req('GET', '/api/me/profile', { cookie: session1 });
    assert.equal(prof1.status, 401);
    const prof2 = await env.req('GET', '/api/me/profile', { cookie: session2 });
    assert.equal(prof2.status, 401);

    // Token replay is blocked
    const replayReset = await env.req('POST', '/api/auth/reset-password', {
      body: { token: token2, password: 'AnotherPassword99' },
    });
    assert.equal(replayReset.status, 400);

    // Old password fails, new password works
    const oldLogin = await env.req('POST', '/api/auth/login', {
      body: { email: 'studentA@test.local', password: 'password123' },
    });
    assert.equal(oldLogin.status, 401);
    const newLogin = await env.req('POST', '/api/auth/login', {
      body: { email: 'studentA@test.local', password: 'NewPassword2026' },
    });
    assert.equal(newLogin.status, 200);

    // Expired token fails
    const forgot3 = await env.req('POST', '/api/auth/forgot-password', {
      body: { email: 'studentA@test.local' },
    });
    assert.equal(forgot3.status, 200);
    while (await env.app.deps.jobs.processNext()) {}
    const tok3Match = /token=([A-Za-z0-9_-]+)/.exec(sentEmails[2].text);
    assert.ok(tok3Match);
    const token3 = decodeURIComponent(tok3Match[1]);
    await env.sql`UPDATE password_reset_tokens SET expires_at = now() - interval '5 minutes'`;
    const expiredReset = await env.req('POST', '/api/auth/reset-password', {
      body: { token: token3, password: 'ExpiredTry2026' },
    });
    assert.equal(expiredReset.status, 400);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Email binding/change (/api/me/email) resets verification and notification dispatch respects emailVerified & emailNotifications', async () => {
  const sentEmails: SendRawEmailPayload[] = [];
  const mockMailer = createMailer({
    user: 'noreply@example.com',
    from: 'Математика <noreply@example.com>',
    sendRaw: async (msg) => {
      sentEmails.push(msg);
    },
  });

  const env = await makeEnv({
    mailer: mockMailer,
    appUrl: 'https://app.example.com',
  });

  try {
    const { teacher1, studentA } = await env.bootstrapUsers();
    while (await env.app.deps.jobs.processNext()) {}
    sentEmails.length = 0;

    // Reject @telegram.local and duplicate emails
    const badTgEmail = await env.req('POST', '/api/me/email', {
      cookie: studentA.cookie,
      body: { email: 'fake@telegram.local' },
    });
    assert.equal(badTgEmail.status, 400);

    const dupEmail = await env.req('POST', '/api/me/email', {
      cookie: studentA.cookie,
      body: { email: 'teacher1@test.local' },
    });
    assert.equal(dupEmail.status, 409);

    // Mark studentA verified first, then change email -> resets email_verified_at & sends verification email immediately
    await env.sql`UPDATE users SET email_verified_at = now() WHERE id = ${studentA.user.id}`;
    const changeRes = await env.req('POST', '/api/me/email', {
      cookie: studentA.cookie,
      body: { email: 'updated-student@example.ru' },
    });
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.json.user.email, 'updated-student@example.ru');
    assert.equal(changeRes.json.user.emailVerified, false);
    assert.equal(changeRes.json.user.emailNotifications, true);
    assert.equal(changeRes.json.verificationEmailSent, true);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'updated-student@example.ru');

    const verifyMatch = /verify-email\?token=([A-Za-z0-9_-]+)/.exec(sentEmails[0].text);
    assert.ok(verifyMatch);
    const verifyToken = decodeURIComponent(verifyMatch[1]);
    sentEmails.length = 0;

    // Create a homework for assignment + review notification checks
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Проверка уведомлений',
        gradingMode: 'hybrid',
        questions: [
          { id: 'q1', type: 'number', prompt: '$2+2$', answer: 4, topic: 'Сложение' },
          { id: 'q2', type: 'open', prompt: 'Поясните решение', maxPoints: 2, rubric: 'Полный вывод' },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id;

    // 1. While email is UNVERIFIED, assignment_assigned creates in-app notification but sends NO email
    const assignUnverified = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId, titleOverride: 'Первая работа' },
    });
    assert.equal(assignUnverified.status, 201);
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 0, 'Unverified email must not receive notification emails');

    // 2. Verify studentA's new email
    const verifyRes = await env.req('POST', '/api/auth/verify-email', {
      body: { token: verifyToken },
    });
    assert.equal(verifyRes.status, 200);

    // 3. Verified + emailNotifications=true -> assignment_assigned dispatches notification email
    const assignVerified = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId, titleOverride: 'Вторая работа' },
    });
    assert.equal(assignVerified.status, 201);
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'updated-student@example.ru');
    assert.ok(sentEmails[0].text.includes('Вторая работа'));
    assert.ok(sentEmails[0].text.includes(`https://app.example.com/assignment/${assignVerified.json.assignment.id}`));
    assert.ok(sentEmails[0].html?.includes('background:#1f4fd8;border-radius:7px'));
    assert.ok(!sentEmails[0].text.includes('!'));
    sentEmails.length = 0;

    // 4. Student submits and teacher returns needs_revision -> sends email; then reviewed -> sends email
    const submitRes = await env.req('POST', `/api/assignments/${assignVerified.json.assignment.id}/submit`, {
      cookie: studentA.cookie,
      body: { answers: { q1: 4, q2: 'Моё решение' }, skipped: [], selfChecks: {}, hintsOpened: [], attachmentIds: [] },
    });
    assert.equal(submitRes.status, 201);
    const subId = submitRes.json.submission.id;
    while (await env.app.deps.jobs.processNext()) {}
    sentEmails.length = 0;

    const revRes = await env.req('POST', `/api/teacher/submissions/${subId}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'needs_revision', summaryComment: 'Допишите шаг 2' },
    });
    assert.equal(revRes.status, 200);
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'updated-student@example.ru');
    assert.ok(sentEmails[0].text.includes(`https://app.example.com/submission/${subId}`));
    sentEmails.length = 0;

    const doneRes = await env.req('POST', `/api/teacher/submissions/${subId}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'reviewed', summaryComment: 'Отлично' },
    });
    assert.equal(doneRes.status, 200);
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'updated-student@example.ru');
    assert.ok(sentEmails[0].text.includes('Работа проверена'));
    sentEmails.length = 0;

    // 5. Disabling emailNotifications stops notification emails cleanly
    const prefRes = await env.req('PATCH', '/api/me/profile', {
      cookie: studentA.cookie,
      body: { emailNotifications: false },
    });
    assert.equal(prefRes.status, 200);
    assert.equal(prefRes.json.user.emailNotifications, false);

    const assignMuted = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId, titleOverride: 'Тихая работа' },
    });
    assert.equal(assignMuted.status, 201);
    while (await env.app.deps.jobs.processNext()) {}
    assert.equal(sentEmails.length, 0, 'Muted emailNotifications must suppress emails');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Universal personal MCP tokens (/api/me/mcp-tokens) and strict student-scoped MCP tools prevent answer leaks and cross-student access', async () => {
  const env = await makeEnv({ appUrl: 'https://app.example.com' });

  try {
    const { admin, teacher1, teacher2, studentA, studentB } = await env.bootstrapUsers();

    // Create homework with secret answers, rubric, and modelAnswer
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Секретная контрольная',
        gradingMode: 'hybrid',
        questions: [
          {
            id: 'q1',
            type: 'number',
            prompt: 'Решите $3x = 21$',
            answer: 7,
            topic: 'Уравнения',
            hint: 'Разделите на 3',
          },
          {
            id: 'q2',
            type: 'open',
            prompt: 'Докажите свойство',
            answer: 'Эталонный секретный ответ',
            rubric: 'Секретные критерии учителя',
            maxPoints: 3,
            topic: 'Доказательства',
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const homeworkId = hwRes.json.id;

    // Assign homework to both studentA (by teacher1) and studentB (by teacher2)
    const assign1Res = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, homeworkId, titleOverride: 'Работа Софьи' },
    });
    assert.equal(assign1Res.status, 201);
    const assign1Id = assign1Res.json.assignment.id;

    const assign2Res = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher2.cookie,
      body: { studentId: studentB.user.id, homeworkId, titleOverride: 'Работа Бориса' },
    });
    assert.equal(assign2Res.status, 201);
    const assign2Id = assign2Res.json.assignment.id;

    // Create study plan for studentA
    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: { studentId: studentA.user.id, title: 'План на неделю', active: true },
    });
    assert.equal(planRes.status, 201);
    await env.req('POST', `/api/teacher/plans/${planRes.json.plan.id}/items`, {
      cookie: teacher1.cookie,
      body: { kind: 'assignment', assignmentId: assign1Id, title: 'Решить контрольную' },
    });

    // Both students submit; studentA gets returned needs_revision with teacher review comment
    const sub1Res = await env.req('POST', `/api/assignments/${assign1Id}/submit`, {
      cookie: studentA.cookie,
      body: {
        answers: { q1: 6, q2: 'Черновое доказательство' },
        skipped: [],
        selfChecks: { q1: 'alone' },
        hintsOpened: [],
        attachmentIds: [],
      },
    });
    assert.equal(sub1Res.status, 201);
    const sub1Id = sub1Res.json.submission.id;

    const sub2Res = await env.req('POST', `/api/assignments/${assign2Id}/submit`, {
      cookie: studentB.cookie,
      body: {
        answers: { q1: 7, q2: 'Ответ Бориса' },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [],
      },
    });
    assert.equal(sub2Res.status, 201);
    const sub2Id = sub2Res.json.submission.id;

    await env.req('POST', `/api/teacher/submissions/${sub1Id}/review`, {
      cookie: teacher1.cookie,
      body: { questionId: 'q2', verdict: 'revision', points: 1, maxPoints: 3, commentMd: 'Уточните переход' },
    });
    await env.req('POST', `/api/teacher/submissions/${sub1Id}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'needs_revision', summaryComment: 'Исправьте второе задание' },
    });

    // Create a lesson and a personal lesson note owned by studentB
    const lessonRes = await env.req('POST', '/api/admin/notes', {
      cookie: admin.cookie,
      body: {
        title: 'Линейные уравнения',
        topic: 'Уравнения',
        summary: 'Базовые приёмы',
        content: 'Чтобы решить $ax = b$, разделите обе части на $a$.',
      },
    });
    assert.equal(lessonRes.status, 201);
    const lessonId = lessonRes.json.note.id;

    const student2Note = await env.req('POST', `/api/lessons/${lessonId}/notes`, {
      cookie: studentB.cookie,
      body: { content: 'Личная заметка Бориса' },
    });
    assert.equal(student2Note.status, 201);
    const student2NoteId = student2Note.json.note.id;

    // StudentA creates a personal MCP token via /api/me/mcp-tokens
    const createTok = await env.req('POST', '/api/me/mcp-tokens', {
      cookie: studentA.cookie,
      body: { label: 'Мой Claude' },
    });
    assert.equal(createTok.status, 201);
    assert.equal(createTok.json.role, 'student');
    assert.equal(createTok.json.endpoint, 'https://app.example.com/api/mcp');
    const studentToken = createTok.json.token;
    const studentTokenId = createTok.json.item.id;
    assert.ok(studentToken && studentToken.length >= 32);

    // Listing /api/me/mcp-tokens returns student's token + role + endpoint
    const listTok = await env.req('GET', '/api/me/mcp-tokens', { cookie: studentA.cookie });
    assert.equal(listTok.status, 200);
    assert.equal(listTok.json.role, 'student');
    assert.equal(listTok.json.endpoint, 'https://app.example.com/api/mcp');
    assert.equal(listTok.json.tokens.length, 1);

    // StudentB cannot delete studentA's token
    const crossDelTok = await env.req('DELETE', `/api/me/mcp-tokens/${studentTokenId}`, {
      cookie: studentB.cookie,
    });
    assert.equal(crossDelTok.status, 404);

    // 1. tools/list for student exposes ONLY the 21 student + self-scoped chat tools (zero teacher/admin tools)
    const toolsList = await env.mcpCall(studentToken, 'tools/list', {});
    assert.equal(toolsList.status, 200);
    const exposedNames = (toolsList.json?.result?.tools || []).map((t: { name: string }) => t.name).sort();
    assert.deepEqual(exposedNames, [
      'delete_chat_message',
      'delete_my_lesson_note',
      'edit_chat_message',
      'get_chat_attachment',
      'get_chat_messages',
      'get_lesson',
      'get_my_assignment',
      'get_my_mastery',
      'get_my_profile_and_plan',
      'get_my_submission',
      'get_my_submission_photo',
      'list_chat_threads',
      'list_lessons',
      'list_my_assignments',
      'list_my_lesson_notes',
      'list_my_submissions',
      'mark_chat_read',
      'save_my_lesson_note',
      'search_chat_messages',
      'send_chat_message',
      'submit_my_assignment',
      'toggle_chat_reaction',
    ]);

    // 2. Teacher/admin tools are blocked when called with student token
    for (const forbiddenTool of ['list_students', 'get_homework', 'list_submissions', 'list_question_bank']) {
      const call = await env.mcpCall(studentToken, 'tools/call', {
        name: forbiddenTool,
        arguments: {},
      });
      assert.ok(
        call.json?.error || call.json?.result?.isError,
        `Student token must not invoke teacher tool ${forbiddenTool}`,
      );
    }

    // 3. get_my_profile_and_plan returns own profile & plan without password_hash
    const profPlan = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_profile_and_plan',
      arguments: {},
    });
    assert.equal(profPlan.json?.result?.isError, undefined);
    const profStructured = profPlan.json?.result?.structuredContent;
    assert.equal(profStructured.profile.id, studentA.user.id);
    assert.equal(profStructured.profile.password_hash, undefined);
    assert.equal(profStructured.active_plan.title, 'План на неделю');
    assert.equal(profStructured.active_plan.items.length, 1);

    // 4. list_my_assignments returns ONLY studentA's assignments (never studentB's)
    const myAssigns = await env.mcpCall(studentToken, 'tools/call', {
      name: 'list_my_assignments',
      arguments: {},
    });
    const assignList = myAssigns.json?.result?.structuredContent?.assignments || [];
    assert.ok(assignList.some((a: { id: string }) => a.id === assign1Id));
    assert.ok(!assignList.some((a: { id: string }) => a.id === assign2Id));

    // 5. get_my_assignment sanitizes homework (NO answer, NO rubric, NO modelAnswer)
    const getAssign1 = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_assignment',
      arguments: { assignment_id: assign1Id },
    });
    const assignPayload = getAssign1.json?.result?.structuredContent;
    assert.equal(assignPayload.assignment.id, assign1Id);
    const serializedAssign = JSON.stringify(assignPayload);
    assert.ok(!serializedAssign.includes('Эталонный секретный ответ'));
    assert.ok(!serializedAssign.includes('Секретные критерии учителя'));
    for (const q of assignPayload.homework.questions) {
      assert.equal(q.answer, undefined);
      assert.equal(q.rubric, undefined);
      assert.equal(q.modelAnswer, undefined);
    }

    // Cross-student get_my_assignment is blocked
    const getAssign2 = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_assignment',
      arguments: { assignment_id: assign2Id },
    });
    assert.equal(getAssign2.json?.result?.isError, true);

    // 6. get_my_submission on needs_revision shows teacher feedback but HIDES answers & auto-grade results
    const getSub1 = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_submission',
      arguments: { submission_id: sub1Id },
    });
    const sub1Payload = getSub1.json?.result?.structuredContent;
    assert.equal(sub1Payload.submission.status, 'needs_revision');
    assert.equal(sub1Payload.submission.answers_visible, false);
    assert.equal(sub1Payload.submission.results, null);
    assert.equal(sub1Payload.submission.auto_score, null);
    assert.equal(sub1Payload.submission.summary_comment, 'Исправьте второе задание');
    assert.equal(sub1Payload.reviews.length, 1);
    assert.equal(sub1Payload.reviews[0].comment_md, 'Уточните переход');
    const serializedSub1 = JSON.stringify(sub1Payload);
    assert.ok(!serializedSub1.includes('Эталонный секретный ответ'));
    assert.ok(!serializedSub1.includes('Секретные критерии учителя'));

    // Cross-student get_my_submission is blocked
    const getSub2 = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_submission',
      arguments: { submission_id: sub2Id },
    });
    assert.equal(getSub2.json?.result?.isError, true);

    // 6b. After teacher finalizes submission as reviewed, answers & results become visible while rubric stays hidden
    await env.req('POST', `/api/teacher/submissions/${sub1Id}/finalize`, {
      cookie: teacher1.cookie,
      body: { status: 'reviewed', summaryComment: 'Проверено полностью' },
    });
    const getSub1Reviewed = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_submission',
      arguments: { submission_id: sub1Id },
    });
    const reviewedPayload = getSub1Reviewed.json?.result?.structuredContent;
    assert.equal(reviewedPayload.submission.status, 'reviewed');
    assert.equal(reviewedPayload.submission.answers_visible, true);
    assert.ok(reviewedPayload.submission.results && reviewedPayload.submission.results.q1 === false);
    assert.ok(!JSON.stringify(reviewedPayload).includes('Секретные критерии учителя'));

    // list_my_submissions returns only studentA's own submission
    const mySubs = await env.mcpCall(studentToken, 'tools/call', {
      name: 'list_my_submissions',
      arguments: { assignment_id: assign1Id },
    });
    const subList = mySubs.json?.result?.structuredContent?.submissions || [];
    assert.equal(subList.length, 1);
    assert.equal(subList[0].id, sub1Id);

    // 7. get_my_mastery, list_lessons, get_lesson, and self-scoped lesson note CRUD
    const masteryCall = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_my_mastery',
      arguments: {},
    });
    assert.ok(Array.isArray(masteryCall.json?.result?.structuredContent?.topics));

    const lessonsCall = await env.mcpCall(studentToken, 'tools/call', {
      name: 'list_lessons',
      arguments: { topic: 'Уравнения' },
    });
    assert.ok(lessonsCall.json?.result?.structuredContent?.lessons.some((l: { id: string }) => l.id === lessonId));

    const getLessonCall = await env.mcpCall(studentToken, 'tools/call', {
      name: 'get_lesson',
      arguments: { id: lessonId },
    });
    assert.equal(getLessonCall.json?.result?.structuredContent?.lesson.id, lessonId);

    const saveNote = await env.mcpCall(studentToken, 'tools/call', {
      name: 'save_my_lesson_note',
      arguments: { lesson_id: lessonId, content: 'Заметка Софьи', quote: 'разделите обе части' },
    });
    const createdNoteId = saveNote.json?.result?.structuredContent?.note?.id;
    assert.ok(createdNoteId);

    // Update own note works; updating or deleting studentB's note is blocked
    const updateOwn = await env.mcpCall(studentToken, 'tools/call', {
      name: 'save_my_lesson_note',
      arguments: { note_id: createdNoteId, content: 'Обновлённая заметка Софьи' },
    });
    assert.equal(updateOwn.json?.result?.structuredContent?.note?.content, 'Обновлённая заметка Софьи');

    const updateOther = await env.mcpCall(studentToken, 'tools/call', {
      name: 'save_my_lesson_note',
      arguments: { note_id: student2NoteId, content: 'Взлом' },
    });
    assert.equal(updateOther.json?.result?.isError, true);

    const deleteOther = await env.mcpCall(studentToken, 'tools/call', {
      name: 'delete_my_lesson_note',
      arguments: { id: student2NoteId },
    });
    assert.equal(deleteOther.json?.result?.isError, true);

    const listNotes = await env.mcpCall(studentToken, 'tools/call', {
      name: 'list_my_lesson_notes',
      arguments: {},
    });
    const student1Notes = listNotes.json?.result?.structuredContent?.notes || [];
    assert.equal(student1Notes.length, 1);
    assert.equal(student1Notes[0].id, createdNoteId);

    const deleteOwn = await env.mcpCall(studentToken, 'tools/call', {
      name: 'delete_my_lesson_note',
      arguments: { id: createdNoteId },
    });
    assert.equal(deleteOwn.json?.result?.structuredContent?.ok, true);

    // 8. Deleting token immediately revokes MCP access; teacher also works via /api/me/mcp-tokens with all 19 tools
    const delTok = await env.req('DELETE', `/api/me/mcp-tokens/${studentTokenId}`, {
      cookie: studentA.cookie,
    });
    assert.equal(delTok.status, 200);
    const afterRevoke = await env.mcpCall(studentToken, 'tools/list', {});
    assert.equal(afterRevoke.status, 401);

    const teacherTokRes = await env.req('POST', '/api/me/mcp-tokens', {
      cookie: teacher1.cookie,
      body: { label: 'Ключ преподавателя' },
    });
    assert.equal(teacherTokRes.status, 201);
    assert.equal(teacherTokRes.json.role, 'teacher');
    const teacherTools = await env.mcpCall(teacherTokRes.json.token, 'tools/list', {});
    assert.equal(teacherTools.status, 200);
    assert.equal((teacherTools.json?.result?.tools || []).length, 43);
  } finally {
    await env.cleanup();
  }
}, 30_000);
