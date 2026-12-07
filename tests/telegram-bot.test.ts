import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

import { createPgliteSql } from '../server/db.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';
import { createApp } from '../server/app-hono.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import { createJobQueue } from '../server/shared/jobs.ts';
import { createMailer } from '../server/shared/mailer.ts';
import { computeTelegramWebhookSecret } from '../server/modules/telegram-bot.ts';
import { enqueueDueReminders, formatIsoWeekRef } from '../server/modules/reminders.ts';
import type { FetchLike, SendMailInput } from '../server/types.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const BOT_TOKEN = '123456789:TEST_BOT_TOKEN_abcdefghijklmnopqrstuvwxyz';
const APP_URL = 'https://app.example.com';

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
const FAKE_HTML_BYTES = Buffer.from('<html><script>alert(1)</script></html>');

interface MockTelegramFile {
  filePath: string;
  bytes: Buffer;
  fileSize?: number;
}

interface MockTelegramMessage {
  chat_id: string;
  text: string;
  [key: string]: unknown;
}

interface ReqOptions {
  body?: unknown;
  headers?: Record<string, string>;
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

interface MakeEnvOptions {
  botToken?: string;
  filesById?: Record<string, MockTelegramFile>;
  sentEmails?: SendMailInput[];
}

function createMockTelegramFetch(filesById: Record<string, MockTelegramFile> = {}) {
  const sentMessages: MockTelegramMessage[] = [];
  const setWebhookCalls: Array<Record<string, unknown>> = [];
  const getFileCalls: string[] = [];
  const filePathToBytes = new Map<string, Buffer>();

  for (const [, entry] of Object.entries(filesById)) {
    filePathToBytes.set(entry.filePath, entry.bytes);
  }

  const fetchImpl: FetchLike = async (url, options = {}) => {
    const urlStr = String(url);
    const method = (options.method || 'GET').toUpperCase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jsonBody: any =
      typeof options.body === 'string' && options.body
        ? JSON.parse(options.body)
        : null;

    if (urlStr.endsWith('/sendMessage') && method === 'POST') {
      sentMessages.push(jsonBody);
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/setWebhook') && method === 'POST') {
      setWebhookCalls.push(jsonBody);
      return new Response(
        JSON.stringify({
          ok: true,
          result: true,
          description: `Webhook was set for ${BOT_TOKEN} with ${jsonBody?.secret_token || ''}`,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/getFile') && method === 'POST') {
      const fileId = String(jsonBody?.file_id ?? '');
      getFileCalls.push(fileId);
      const entry = filesById[fileId];
      if (!entry) {
        return new Response(JSON.stringify({ ok: false, description: 'file not found' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            file_id: fileId,
            file_path: entry.filePath,
            file_size: entry.fileSize ?? entry.bytes.length,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const filePrefix = `https://api.telegram.org/file/bot${BOT_TOKEN}/`;
    if (urlStr.startsWith(filePrefix) && method === 'GET') {
      const relPath = decodeURIComponent(urlStr.slice(filePrefix.length));
      const bytes = filePathToBytes.get(relPath);
      if (!bytes) {
        return new Response('Not found', { status: 404 });
      }
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.length),
        },
      });
    }

    throw new Error(`Unexpected mock fetch call: ${method} ${urlStr}`);
  };

  return { fetchImpl, sentMessages, setWebhookCalls, getFileCalls };
}

async function makeEnv({
  botToken = BOT_TOKEN,
  filesById = {},
  sentEmails = [],
}: MakeEnvOptions = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-tgbot-test-'));
  const fixtures = createTestContentFixtures('anymath-tgbot-fixtures-');
  const mock = createMockTelegramFetch(filesById);
  const mailer = createMailer({
    from: 'Математика <noreply@example.com>',
    sendRaw: async (msg) => {
      sentEmails.push(msg);
    },
  });
  const jobs = createJobQueue({
    sql,
    telegramBotToken: botToken,
    mailer,
    fetchImpl: mock.fetchImpl,
  });

  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    telegramBotToken: botToken,
    appUrl: APP_URL,
    fetchImpl: mock.fetchImpl,
    uploadDir,
    notesDir: fixtures.notesDir,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    starterBankPath: fixtures.starterBankPath,
    textbooksPath: fixtures.textbooksPath,
    jobs,
    mailer,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, headers: extra = {}, cookie = '', bearer = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers(extra);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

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
    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@tgbot.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(admin.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 5 },
    });
    assert.equal(teacherInv.status, 201);

    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@tgbot.local',
        password: 'password123',
        fullName: 'Мария Петровна',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    const studentInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 10 },
    });
    assert.equal(studentInv.status, 201);

    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'sofya@example.com',
        password: 'password123',
        fullName: 'Софья Орлова',
        inviteCode: studentInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    await sql`
      UPDATE users
      SET telegram_id = '555001',
          telegram_username = 'sofya_math',
          email_verified_at = now(),
          email_notifications = true,
          telegram_reminders = true
      WHERE id = ${student.json.user.id}
    `;

    return { admin, teacher, student, studentInvCode: studentInv.json.code };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { app, sql, jobs, mailer, mock, req, bootstrap, cleanup, sentEmails };
}

test('0013_telegram_bot_reminders migration is idempotent and enforces unique reminder_log', async () => {
  const db = new PGlite();
  await db.waitReady;
  const sql = createPgliteSql(db);
  try {
    const first = await runMigrations(sql);
    assert.ok(first.applied.includes('0013_telegram_bot_reminders'));

    const second = await runMigrations(sql);
    assert.equal(second.applied.length, 0);

    const ddl = readFileSync(
      new URL('../server/migrations/0013_telegram_bot_reminders.sql', import.meta.url),
      'utf8',
    );
    for (const stmt of splitSqlStatements(ddl)) {
      await sql.query(stmt, []);
    }

    const uid = randomUUID();
    await sql`
      INSERT INTO users (id, email, password_hash, full_name, role)
      VALUES (${uid}, 'mig@example.com', 'hash', 'Тест', 'student')
    `;
    const userRow = (await sql`SELECT telegram_reminders FROM users WHERE id = ${uid}`)[0];
    assert.equal(userRow.telegram_reminders, true);

    const inserted1 = await sql`
      INSERT INTO reminder_log (id, user_id, kind, ref_id)
      VALUES (${randomUUID()}, ${uid}, 'deadline_24h', 'assign-1')
      ON CONFLICT (user_id, kind, ref_id) DO NOTHING
      RETURNING id
    `;
    const inserted2 = await sql`
      INSERT INTO reminder_log (id, user_id, kind, ref_id)
      VALUES (${randomUUID()}, ${uid}, 'deadline_24h', 'assign-1')
      ON CONFLICT (user_id, kind, ref_id) DO NOTHING
      RETURNING id
    `;
    assert.equal(inserted1.length, 1);
    assert.equal(inserted2.length, 0);
  } finally {
    await db.close();
  }
}, 30_000);

test('computeTelegramWebhookSecret is deterministic and Telegram-safe', () => {
  const s1 = computeTelegramWebhookSecret(BOT_TOKEN, '');
  const s2 = computeTelegramWebhookSecret(BOT_TOKEN, '');
  assert.equal(s1, s2);
  assert.ok(s1.length >= 32 && s1.length <= 256);
  assert.match(s1, /^[A-Za-z0-9_-]+$/);

  const custom = computeTelegramWebhookSecret(BOT_TOKEN, 'explicit-webhook-secret-value');
  assert.notEqual(custom, s1);
  assert.match(custom, /^[A-Za-z0-9_-]{32,256}$/);

  assert.equal(computeTelegramWebhookSecret('', ''), '');
});

test('webhook enforces 503 when unconfigured, 401 on missing/bad secret, and ignores non-private chats', async () => {
  // Unconfigured bot token -> 503
  const unconfigured = await makeEnv({ botToken: '' });
  try {
    const res = await unconfigured.req('POST', '/api/telegram/webhook', {
      body: { update_id: 1 },
    });
    assert.equal(res.status, 503);
  } finally {
    await unconfigured.cleanup();
  }

  const env = await makeEnv();
  try {
    await env.bootstrap();
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    const missingSecret = await env.req('POST', '/api/telegram/webhook', {
      body: { update_id: 1, message: { chat: { id: 1, type: 'private' }, from: { id: 1 }, text: '/start' } },
    });
    assert.equal(missingSecret.status, 401);

    const badSecret = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret-token' },
      body: { update_id: 2, message: { chat: { id: 1, type: 'private' }, from: { id: 1 }, text: '/start' } },
    });
    assert.equal(badSecret.status, 401);

    // Group chat ignored silently
    const groupRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 3,
        message: { chat: { id: -1001, type: 'group' }, from: { id: 555001 }, text: '/plan' },
      },
    });
    assert.equal(groupRes.status, 200);
    assert.deepEqual(groupRes.json, { ok: true });
    assert.equal(env.mock.sentMessages.length, 0);

    // Missing from.id ignored silently
    const noFromRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: { update_id: 4, message: { chat: { id: 555001, type: 'private' }, text: '/start' } },
    });
    assert.equal(noFromRes.status, 200);
    assert.equal(env.mock.sentMessages.length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('webhook handles unlinked users and /start, /help, /plan, /due commands for linked students', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();
    const studentId = student.json.user.id;
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    // Create an assignment + active study plan + topic_mastery rows
    const dueSoon = new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString();
    const assignRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: {
        studentId,
        homeworkId: 'initial-homework-01',
        titleOverride: 'Дроби и уравнения',
        dueAt: dueSoon,
      },
    });
    assert.equal(assignRes.status, 201);
    const assignmentId = assignRes.json.assignment.id;

    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher.cookie,
      body: {
        studentId,
        title: 'Октябрьский план',
        items: [
          { kind: 'assignment', assignmentId, title: 'Дроби и уравнения', status: 'todo' },
          { kind: 'milestone', title: 'Разобрать текстовые задачи', status: 'todo' },
          { kind: 'milestone', title: 'Пройденный этап', status: 'done' },
        ],
      },
    });
    assert.equal(planRes.status, 201);

    const pastIso = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const futureIso = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    await env.sql`
      INSERT INTO topic_mastery (user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at)
      VALUES
        (${studentId}, 'Дроби', 5, 2, 1.0, 6.5, 42.5, ${pastIso}::timestamptz, ${pastIso}::timestamptz),
        (${studentId}, 'Проценты', 8, 7, 30.0, 3.0, 88.0, now(), ${futureIso}::timestamptz)
    `;

    const postUpdate = (fromId: number, text: string) =>
      env.req('POST', '/api/telegram/webhook', {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: {
          update_id: Math.floor(Math.random() * 100000),
          message: {
            chat: { id: fromId, type: 'private' },
            from: { id: fromId },
            text,
          },
        },
      });

    // 1. Unlinked user
    const unlinkedRes = await postUpdate(999999, '/start');
    assert.equal(unlinkedRes.status, 200);
    const unlinkedMsg = env.mock.sentMessages.at(-1);
    assert.ok(unlinkedMsg);
    assert.equal(unlinkedMsg.chat_id, '999999');
    assert.ok(unlinkedMsg.text.includes(`${APP_URL}/profile`));
    assert.ok(!unlinkedMsg.text.includes('!'));

    // 2. /start for linked student
    const startRes = await postUpdate(555001, '/start@anymath_bot');
    assert.equal(startRes.status, 200);
    const startMsg = env.mock.sentMessages.at(-1);
    assert.ok(startMsg);
    assert.ok(startMsg.text.includes('Софья Орлова'));
    assert.ok(startMsg.text.includes('/plan'));
    assert.ok(startMsg.text.includes('/due'));
    assert.ok(startMsg.text.includes('фото или PDF тетради'));
    assert.ok(!startMsg.text.includes('!'));

    // 3. /plan
    const planCmdRes = await postUpdate(555001, '/plan');
    assert.equal(planCmdRes.status, 200);
    const planMsg = env.mock.sentMessages.at(-1);
    assert.ok(planMsg);
    assert.ok(planMsg.text.includes('Дроби и уравнения'));
    assert.ok(planMsg.text.includes(`${APP_URL}/assignment/${assignmentId}`));
    assert.ok(planMsg.text.includes('Разобрать текстовые задачи'));
    assert.ok(!planMsg.text.includes('Пройденный этап'));
    assert.ok(planMsg.text.includes(`${APP_URL}/plan`));

    // 4. /due
    const dueCmdRes = await postUpdate(555001, '/due@anymath_bot');
    assert.equal(dueCmdRes.status, 200);
    const dueMsg = env.mock.sentMessages.at(-1);
    assert.ok(dueMsg);
    assert.ok(dueMsg.text.includes('Дроби'));
    assert.ok(dueMsg.text.includes('43%'));
    assert.ok(!dueMsg.text.includes('Проценты'));
    assert.ok(dueMsg.text.includes(`${APP_URL}/mastery`));
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('webhook uploads Telegram photos & PDFs to active assignment draft and rejects spoofed/oversized files', async () => {
  const filesById = {
    'photo-small': { filePath: 'photos/small.jpg', bytes: VALID_JPEG },
    'photo-hd': { filePath: 'photos/hd.jpg', bytes: VALID_JPEG },
    'doc-pdf': { filePath: 'docs/solution.pdf', bytes: VALID_PDF },
    'doc-spoof': { filePath: 'docs/spoof.jpg', bytes: FAKE_HTML_BYTES },
  };
  const env = await makeEnv({ filesById });
  try {
    const { teacher, student } = await env.bootstrap();
    const studentId = student.json.user.id;
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    const assignRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Линейные уравнения' },
    });
    assert.equal(assignRes.status, 201);
    const assignmentId = assignRes.json.assignment.id;

    // Create a second newer assignment, then save a draft on the FIRST one -> webhook must pick the drafted assignment!
    const assign2Res = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Вторая работа без черновика' },
    });
    assert.equal(assign2Res.status, 201);
    const draftSave = await env.req('PUT', `/api/assignments/${assignmentId}/draft`, {
      cookie: student.cookie,
      body: { payload: { answers: { q1: '$\\frac{3}{4}$' } } },
    });
    assert.equal(draftSave.status, 200);

    // 1. Send photo array (must pick highest resolution, last element: photo-hd)
    const photoRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 101,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          photo: [
            { file_id: 'photo-small', width: 320, height: 240, file_size: 1200 },
            { file_id: 'photo-hd', width: 1280, height: 960, file_size: VALID_JPEG.length },
          ],
        },
      },
    });
    assert.equal(photoRes.status, 200);
    assert.equal(env.mock.getFileCalls.at(-1), 'photo-hd');
    const confirmPhoto = env.mock.sentMessages.at(-1);
    assert.ok(confirmPhoto);
    assert.ok(confirmPhoto.text.includes('Линейные уравнения'));
    assert.ok(confirmPhoto.text.includes('1 файл'));
    assert.ok(confirmPhoto.text.includes(`${APP_URL}/assignment/${assignmentId}`));

    // Appears in GET /api/media/draft for that student and downloads exact bytes
    const draftRes = await env.req('GET', `/api/media/draft?assignmentId=${assignmentId}`, {
      cookie: student.cookie,
    });
    assert.equal(draftRes.status, 200);
    assert.equal(draftRes.json.attachments.length, 1);
    const att = draftRes.json.attachments[0];
    assert.equal(att.mimeType, 'image/jpeg');
    assert.equal(att.questionId, '');

    const downloadRes = await env.req('GET', att.url);
    assert.equal(downloadRes.status, 200);
    assert.deepEqual(downloadRes.buffer, VALID_JPEG);

    // Verify storage key prefix
    const dbRow = (await env.sql`SELECT storage_key FROM submission_attachments WHERE id = ${att.id}`)[0];
    assert.ok(dbRow.storage_key.startsWith('submissions/') && dbRow.storage_key.endsWith('.jpg'));

    // 2. Send valid PDF document
    const pdfRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 102,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          document: {
            file_id: 'doc-pdf',
            file_name: 'tetrad.pdf',
            mime_type: 'application/pdf',
            file_size: VALID_PDF.length,
          },
        },
      },
    });
    assert.equal(pdfRes.status, 200);
    const confirmPdf = env.mock.sentMessages.at(-1);
    assert.ok(confirmPdf);
    assert.ok(confirmPdf.text.includes('2 файла'));

    // 3. Spoofed non-image bytes claiming image/jpeg -> rejected by magic-byte validation!
    const spoofRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 103,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          document: {
            file_id: 'doc-spoof',
            file_name: 'evil.jpg',
            mime_type: 'image/jpeg',
            file_size: FAKE_HTML_BYTES.length,
          },
        },
      },
    });
    assert.equal(spoofRes.status, 200);
    const spoofMsg = env.mock.sentMessages.at(-1);
    assert.ok(spoofMsg);
    assert.ok(spoofMsg.text.includes('JPEG, PNG, WebP'));

    const draftAfterSpoof = await env.req('GET', `/api/media/draft?assignmentId=${assignmentId}`, {
      cookie: student.cookie,
    });
    assert.equal(draftAfterSpoof.json.attachments.length, 2);

    // 4. Oversized file (> 10 MB) -> rejected before getFile
    const getFileCountBefore = env.mock.getFileCalls.length;
    const bigRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 104,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          document: {
            file_id: 'doc-huge',
            file_name: 'huge.pdf',
            mime_type: 'application/pdf',
            file_size: 11 * 1024 * 1024,
          },
        },
      },
    });
    assert.equal(bigRes.status, 200);
    assert.equal(env.mock.getFileCalls.length, getFileCountBefore);
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('10 МБ'));

    // 5. Fallback to general homework when no open assignments exist
    await env.sql`UPDATE assignments SET status = 'submitted' WHERE student_id = ${studentId}`;
    const hwFallbackRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 105,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          photo: [{ file_id: 'photo-hd', width: 1280, height: 960, file_size: VALID_JPEG.length }],
        },
      },
    });
    assert.equal(hwFallbackRes.status, 200);
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes(`${APP_URL}/homework/initial-homework-01`));
    const hwDraftRes = await env.req('GET', '/api/media/draft?homeworkId=initial-homework-01', {
      cookie: student.cookie,
    });
    assert.equal(hwDraftRes.status, 200);
    assert.equal(hwDraftRes.json.attachments.length, 1);

    // 6. Enforce 20 draft attachment cap
    for (let i = 1; i < 20; i += 1) {
      await env.sql`
        INSERT INTO submission_attachments (
          id, submission_id, assignment_id, homework_id, question_id, uploader_id,
          storage_key, original_name, mime_type, size_bytes, page_order
        )
        VALUES (
          ${randomUUID()}, NULL, NULL, 'initial-homework-01', '', ${studentId},
          ${`submissions/filler-${i}.jpg`}, 'filler.jpg', 'image/jpeg', 12, ${i}
        )
      `;
    }
    const capRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 106,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          photo: [{ file_id: 'photo-hd', width: 1280, height: 960, file_size: VALID_JPEG.length }],
        },
      },
    });
    assert.equal(capRes.status, 200);
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('20'));
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('POST /api/admin/telegram/set-webhook requires admin and never leaks token or secret', async () => {
  const env = await makeEnv();
  try {
    const { admin, student } = await env.bootstrap();
    const expectedSecret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    const unauth = await env.req('POST', '/api/admin/telegram/set-webhook');
    assert.equal(unauth.status, 401);

    const forbidden = await env.req('POST', '/api/admin/telegram/set-webhook', {
      cookie: student.cookie,
    });
    assert.equal(forbidden.status, 403);

    const okRes = await env.req('POST', '/api/admin/telegram/set-webhook', {
      cookie: admin.cookie,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.ok, true);
    assert.equal(env.mock.setWebhookCalls.length, 1);
    assert.deepEqual(env.mock.setWebhookCalls[0], {
      url: `${APP_URL}/api/telegram/webhook`,
      secret_token: expectedSecret,
      allowed_updates: ['message'],
    });

    const serialized = JSON.stringify(okRes.json);
    assert.ok(!serialized.includes(BOT_TOKEN), 'response must never leak bot token');
    assert.ok(!serialized.includes(expectedSecret), 'response must never leak webhook secret');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('enqueueDueReminders dispatches 24h deadline & weekly FSRS reminders once and deduplicates cleanly', async () => {
  const sentEmails: SendMailInput[] = [];
  const env = await makeEnv({ sentEmails });
  try {
    const { teacher, student, studentInvCode } = await env.bootstrap();
    const studentId = student.json.user.id;

    // Second student with telegram_reminders = false and only 1 due topic (should NOT get FSRS reminder or Telegram)
    const student2 = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'ivan@example.com',
        password: 'password123',
        fullName: 'Иван Кузнецов',
        inviteCode: studentInvCode,
      },
    });
    assert.equal(student2.status, 201);
    const student2Id = student2.json.user.id;
    await env.sql`
      UPDATE users
      SET telegram_id = '555002',
          telegram_reminders = false,
          email_verified_at = NULL
      WHERE id = ${student2Id}
    `;

    const now = new Date('2026-12-06T10:00:00.000Z');
    const dueIn6h = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString();
    const dueIn48h = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
    const duePast = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();

    // Student 1: one open assignment due in 6h (SHOULD remind), one due in 48h (NO), one overdue (NO), one submitted due in 6h (NO)
    const a1 = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Срочная работа', dueAt: dueIn6h },
    });
    const aFar = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Несрочная работа', dueAt: dueIn48h },
    });
    const aOverdue = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Просроченная', dueAt: duePast },
    });
    const aSubmitted = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Сданная', dueAt: dueIn6h },
    });
    await env.sql`UPDATE assignments SET status = 'submitted' WHERE id = ${aSubmitted.json.assignment.id}`;
    assert.equal(a1.status, 201);
    assert.equal(aFar.status, 201);
    assert.equal(aOverdue.status, 201);

    // Student 2: one needs_revision assignment due in 6h (SHOULD create in-app notification only; telegram_reminders=false & unverified email)
    const a2 = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student2Id, homeworkId: 'initial-homework-01', titleOverride: 'Доработка', dueAt: dueIn6h },
    });
    await env.sql`UPDATE assignments SET status = 'needs_revision' WHERE id = ${a2.json.assignment.id}`;

    // FSRS topic_mastery: student 1 has 2 due topics, student 2 has only 1 due topic
    const reviewDue = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    await env.sql`
      INSERT INTO topic_mastery (user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at)
      VALUES
        (${studentId}, 'Дроби', 4, 2, 1.0, 6.0, 48.0, ${reviewDue}::timestamptz, ${reviewDue}::timestamptz),
        (${studentId}, 'Уравнения', 4, 2, 1.0, 6.0, 52.0, ${reviewDue}::timestamptz, ${reviewDue}::timestamptz),
        (${student2Id}, 'Дроби', 4, 2, 1.0, 6.0, 48.0, ${reviewDue}::timestamptz, ${reviewDue}::timestamptz)
    `;

    // Drain setup jobs (e.g. assignment_created notifications) so we measure reminder jobs cleanly
    while (await env.jobs.processNext()) {
      // drain setup jobs
    }
    env.mock.sentMessages.length = 0;
    sentEmails.length = 0;

    // First run
    const run1 = await enqueueDueReminders({
      sql: env.sql,
      jobs: env.jobs,
      mailer: env.mailer,
      appUrl: APP_URL,
      now,
    });
    assert.equal(run1.weekRef, formatIsoWeekRef(now));
    assert.equal(run1.deadlineCount, 2); // student 1 + student 2
    assert.equal(run1.fsrsCount, 1); // only student 1 has >= 2 due topics
    assert.equal(run1.telegramEnqueued, 2); // student 1 deadline + student 1 fsrs (student 2 has telegram_reminders=false)
    assert.equal(run1.emailEnqueued, 2); // student 1 deadline + student 1 fsrs (student 2 email unverified)

    // Drain jobs via createJobQueue and verify delivered Telegram messages & emails
    while (await env.jobs.processNext()) {
      // drain
    }
    assert.equal(env.mock.sentMessages.length, 2);
    assert.ok(
      env.mock.sentMessages.some((m) => m.text.includes(`${APP_URL}/assignment/${a1.json.assignment.id}`)),
    );
    assert.ok(env.mock.sentMessages.some((m) => m.text.includes(`${APP_URL}/mastery`)));
    assert.equal(sentEmails.length, 2);
    assert.ok(sentEmails.every((e) => e.to === 'sofya@example.com'));

    // Verify in-app notifications exist for both students
    const s1Notifs = await env.sql`
      SELECT kind, link FROM notifications WHERE user_id = ${studentId} AND kind IN ('deadline_24h', 'fsrs_weekly')
    `;
    assert.equal(s1Notifs.length, 2);
    const s2Notifs = await env.sql`
      SELECT kind, link FROM notifications WHERE user_id = ${student2Id} AND kind IN ('deadline_24h', 'fsrs_weekly')
    `;
    assert.equal(s2Notifs.length, 1);
    assert.equal(s2Notifs[0].kind, 'deadline_24h');

    // Second run with same timestamp -> 100% deduplicated!
    const run2 = await enqueueDueReminders({
      sql: env.sql,
      jobs: env.jobs,
      mailer: env.mailer,
      appUrl: APP_URL,
      now,
    });
    assert.equal(run2.deadlineCount, 0);
    assert.equal(run2.fsrsCount, 0);
    assert.equal(run2.telegramEnqueued, 0);
    assert.equal(run2.emailEnqueued, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);
