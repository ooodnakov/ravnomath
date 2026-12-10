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

interface MockTelegramButton {
  text: string;
  callback_data?: string;
  url?: string;
}

interface MockTelegramMessage {
  chat_id: string;
  message_id?: number;
  text: string;
  parse_mode?: string;
  reply_markup?: {
    inline_keyboard?: MockTelegramButton[][];
  };
  [key: string]: unknown;
}

interface MockCallbackAnswer {
  callback_query_id: string;
  text?: string;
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
  botHandle?: string;
  botMode?: string;
  appUrl?: string;
  filesById?: Record<string, MockTelegramFile>;
  sentEmails?: SendMailInput[];
  editMessageBehavior?: 'ok' | 'not_modified' | 'fail';
  draftBehavior?: 'ok' | 'unsupported';
  aiChunks?: string[];
  telegramAiBaseUrl?: string;
  telegramAiApiKey?: string;
  telegramAiModel?: string;
}

function assertCleanBotCopy(msg: MockTelegramMessage | undefined, context: string) {
  assert.ok(msg, `${context}: expected message`);
  assert.ok(!msg.text.includes('!'), `${context}: bot copy must not contain '!'`);
  assert.equal(/\p{Extended_Pictographic}/u.test(msg.text), false, `${context}: bot copy must not contain emoji`);
  for (const row of msg.reply_markup?.inline_keyboard || []) {
    for (const btn of row) {
      assert.ok(!btn.text.includes('!'), `${context}: button label must not contain '!'`);
      assert.equal(/\p{Extended_Pictographic}/u.test(btn.text), false, `${context}: button must not contain emoji`);
      if (btn.url !== undefined) {
        assert.ok(btn.url.startsWith('https://'), `${context}: inline url button must be https://, got ${btn.url}`);
      }
      if (btn.callback_data !== undefined) {
        assert.ok(
          Buffer.byteLength(btn.callback_data, 'utf8') <= 64,
          `${context}: callback_data exceeds 64 bytes: ${btn.callback_data}`,
        );
      }
    }
  }
}

function createMockTelegramFetch(
  filesById: Record<string, MockTelegramFile> = {},
  {
    editBehavior = 'ok',
    draftBehavior = 'ok',
    aiChunks = ['Шаг 1. ', '**Решаем** уравнение $x^2 = 4$, откуда $\\frac{x}{2} = \\pm 1$.'],
  }: {
    editBehavior?: 'ok' | 'not_modified' | 'fail';
    draftBehavior?: 'ok' | 'unsupported';
    aiChunks?: string[];
  } = {},
) {
  const sentMessages: MockTelegramMessage[] = [];
  const editedMessages: MockTelegramMessage[] = [];
  const draftMessages: Array<Record<string, unknown>> = [];
  const aiRequests: Array<Record<string, unknown>> = [];
  const callbackAnswers: MockCallbackAnswer[] = [];
  const setWebhookCalls: Array<Record<string, unknown>> = [];
  const deleteWebhookCalls: Array<Record<string, unknown>> = [];
  const setMyCommandsCalls: Array<Record<string, unknown>> = [];
  const getWebhookInfoCalls: number[] = [];
  const getUpdatesCalls: Array<Record<string, unknown>> = [];
  const queuedUpdates: Array<Record<string, unknown>> = [];
  const getFileCalls: string[] = [];
  const filePathToBytes = new Map<string, Buffer>();
  let currentEditBehavior = editBehavior;
  let currentDraftBehavior = draftBehavior;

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

    if (urlStr.endsWith('/chat/completions') && method === 'POST') {
      aiRequests.push(jsonBody);
      const ssePayload = [
        ...aiChunks.map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`),
        'data: [DONE]\n\n',
      ].join('');
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }

    if (urlStr.endsWith('/sendMessageDraft') && method === 'POST') {
      if (currentDraftBehavior === 'unsupported') {
        return new Response(
          JSON.stringify({ ok: false, error_code: 404, description: 'Not Found: method not available' }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        );
      }
      draftMessages.push(jsonBody);
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/sendMessage') && method === 'POST') {
      sentMessages.push(jsonBody);
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/editMessageText') && method === 'POST') {
      if (currentEditBehavior === 'not_modified') {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: message is not modified',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (currentEditBehavior === 'fail') {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: message cannot be edited',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      editedMessages.push(jsonBody);
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: jsonBody?.message_id || 1 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/answerCallbackQuery') && method === 'POST') {
      callbackAnswers.push(jsonBody);
      return new Response(
        JSON.stringify({ ok: true, result: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/setMyCommands') && method === 'POST') {
      setMyCommandsCalls.push(jsonBody);
      return new Response(
        JSON.stringify({ ok: true, result: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/getWebhookInfo') && (method === 'GET' || method === 'POST')) {
      getWebhookInfoCalls.push(Date.now());
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            url: `${APP_URL}/api/telegram/webhook`,
            has_custom_certificate: false,
            pending_update_count: 2,
            last_error_message: `Transient error with ${BOT_TOKEN}`,
            allowed_updates: ['message', 'callback_query'],
          },
        }),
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

    if (urlStr.endsWith('/deleteWebhook') && method === 'POST') {
      deleteWebhookCalls.push(jsonBody || {});
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/getUpdates') && method === 'POST') {
      getUpdatesCalls.push(jsonBody || {});
      if (queuedUpdates.length > 0) {
        const batch = queuedUpdates.splice(0);
        return new Response(JSON.stringify({ ok: true, result: batch }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (jsonBody?.limit === 1) {
        return new Response(JSON.stringify({ ok: true, result: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      await new Promise<void>((resolve, reject) => {
        const sig = options.signal;
        if (sig?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const timer = setTimeout(() => {
          sig?.removeEventListener('abort', onAbort);
          resolve();
        }, 15);
        function onAbort() {
          clearTimeout(timer);
          sig?.removeEventListener('abort', onAbort);
          reject(new DOMException('Aborted', 'AbortError'));
        }
        sig?.addEventListener('abort', onAbort);
      });
      const batch = queuedUpdates.splice(0);
      return new Response(JSON.stringify({ ok: true, result: batch }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/getMe') && method === 'POST') {
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            id: 123456,
            is_bot: true,
            first_name: 'Математика',
            username: 'anymath_test_bot',
          },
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

  return {
    fetchImpl,
    sentMessages,
    editedMessages,
    draftMessages,
    aiRequests,
    callbackAnswers,
    setWebhookCalls,
    deleteWebhookCalls,
    setMyCommandsCalls,
    getWebhookInfoCalls,
    getUpdatesCalls,
    getFileCalls,
    queueUpdate(update: Record<string, unknown>) {
      queuedUpdates.push(update);
    },
    setEditBehavior(next: 'ok' | 'not_modified' | 'fail') {
      currentEditBehavior = next;
    },
    setDraftBehavior(next: 'ok' | 'unsupported') {
      currentDraftBehavior = next;
    },
  };
}

async function makeEnv({
  botToken = BOT_TOKEN,
  botHandle = '@anymath_test_bot',
  botMode = undefined,
  appUrl = APP_URL,
  filesById = {},
  sentEmails = [],
  editMessageBehavior = 'ok',
  draftBehavior = 'ok',
  aiChunks = undefined,
  telegramAiBaseUrl = undefined,
  telegramAiApiKey = undefined,
  telegramAiModel = undefined,
}: MakeEnvOptions = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-tgbot-test-'));
  const fixtures = createTestContentFixtures('anymath-tgbot-fixtures-');
  const mock = createMockTelegramFetch(filesById, {
    editBehavior: editMessageBehavior,
    draftBehavior,
    ...(aiChunks ? { aiChunks } : {}),
  });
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
    appUrl,
    fetchImpl: mock.fetchImpl,
  });

  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    telegramBotToken: botToken,
    telegramBotHandle: botHandle,
    ...(botMode !== undefined ? { telegramBotMode: botMode } : {}),
    ...(telegramAiBaseUrl !== undefined ? { telegramAiBaseUrl } : {}),
    ...(telegramAiApiKey !== undefined ? { telegramAiApiKey } : {}),
    ...(telegramAiModel !== undefined ? { telegramAiModel } : {}),
    appUrl,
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
    assert.equal(okRes.json.commandsOk, true);
    assert.equal(env.mock.setWebhookCalls.length, 1);
    assert.deepEqual(env.mock.setWebhookCalls[0], {
      url: `${APP_URL}/api/telegram/webhook`,
      secret_token: expectedSecret,
      allowed_updates: ['message', 'callback_query'],
    });
    assert.equal(env.mock.setMyCommandsCalls.length, 1);
    const cmds = env.mock.setMyCommandsCalls[0].commands as Array<{ command: string; description: string }>;
    assert.ok(Array.isArray(cmds) && cmds.some((c) => c.command === 'plan'));
    assert.ok(cmds.some((c) => c.command === 'practice'));
    assert.ok(cmds.some((c) => c.command === 'upload'));

    const serialized = JSON.stringify(okRes.json);
    assert.ok(!serialized.includes(BOT_TOKEN), 'response must never leak bot token');
    assert.ok(!serialized.includes(expectedSecret), 'response must never leak webhook secret');

    // GET /api/admin/telegram/status requires admin and scrubs secrets from webhookInfo
    assert.equal((await env.req('GET', '/api/admin/telegram/status')).status, 401);
    assert.equal((await env.req('GET', '/api/admin/telegram/status', { cookie: student.cookie })).status, 403);
    const statusRes = await env.req('GET', '/api/admin/telegram/status', { cookie: admin.cookie });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.configured, true);
    assert.equal(statusRes.json.mode, 'webhook');
    assert.equal(statusRes.json.pollingActive, false);
    assert.equal(statusRes.json.botHandle, 'anymath_test_bot');
    assert.equal(statusRes.json.webhookInfo.pendingUpdateCount, 2);
    const statusJson = JSON.stringify(statusRes.json);
    assert.ok(!statusJson.includes(BOT_TOKEN), 'status must never leak bot token');
    assert.ok(!statusJson.includes(expectedSecret), 'status must never leak webhook secret');
    assert.ok(statusRes.json.webhookInfo.lastErrorMessage.includes('[redacted]'));
  } finally {
    await env.cleanup();
  }

  const unconfigured = await makeEnv({ botToken: '', botHandle: '@unconfigured_bot' });
  try {
    const { admin } = await unconfigured.bootstrap();
    const statusRes = await unconfigured.req('GET', '/api/admin/telegram/status', {
      cookie: admin.cookie,
    });
    assert.equal(statusRes.status, 200);
    assert.deepEqual(statusRes.json, {
      configured: false,
      mode: 'polling',
      pollingActive: false,
      botHandle: 'unconfigured_bot',
      webhookInfo: null,
    });
  } finally {
    await unconfigured.cleanup();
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
    assert.ok(env.mock.sentMessages.every((m) => m.parse_mode === 'HTML'));
    assert.ok(
      env.mock.sentMessages.some(
        (m) =>
          m.reply_markup?.inline_keyboard?.[0]?.[0]?.url ===
          `${APP_URL}/assignment/${a1.json.assignment.id}`,
      ),
    );
    assert.ok(
      env.mock.sentMessages.some(
        (m) => m.reply_markup?.inline_keyboard?.[0]?.[0]?.url === `${APP_URL}/mastery`,
      ),
    );
    for (const msg of env.mock.sentMessages) {
      assertCleanBotCopy(msg, 'reminder');
    }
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


test('0020_telegram_bot_state migration is idempotent and mirrored in scripts/schema.sql', async () => {
  const db = new PGlite();
  await db.waitReady;
  const sql = createPgliteSql(db);
  try {
    const first = await runMigrations(sql);
    assert.ok(first.applied.includes('0020_telegram_bot_state'));

    const second = await runMigrations(sql);
    assert.equal(second.applied.length, 0);

    const ddl = readFileSync(
      new URL('../server/migrations/0020_telegram_bot_state.sql', import.meta.url),
      'utf8',
    );
    for (const stmt of splitSqlStatements(ddl)) {
      await sql.query(stmt, []);
    }

    const schemaSql = readFileSync(new URL('../scripts/schema.sql', import.meta.url), 'utf8');
    for (const table of ['telegram_bot_sessions', 'telegram_link_tokens', 'telegram_processed_updates']) {
      assert.ok(schemaSql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `schema.sql must mirror ${table}`);
      const existsRows = await sql<{ reg: string | null }>`SELECT to_regclass(${table}) AS reg`;
      assert.ok(existsRows[0]?.reg, `table ${table} must exist after migrations`);
    }
  } finally {
    await db.close();
  }
}, 30_000);

test('webhook deduplicates update_id and handles 1-click deep-link binding lifecycle', async () => {
  const unconfigured = await makeEnv({ botToken: '' });
  try {
    const { student } = await unconfigured.bootstrap();
    const unconfRes = await unconfigured.req('POST', '/api/auth/telegram/link-code', {
      cookie: student.cookie,
    });
    assert.equal(unconfRes.status, 503);
  } finally {
    await unconfigured.cleanup();
  }

  const noHandleEnv = await makeEnv({ botHandle: '' });
  try {
    const { studentInvCode } = await noHandleEnv.bootstrap();
    const freshStu = await noHandleEnv.req('POST', '/api/auth/register', {
      body: {
        email: 'nohandle@example.com',
        password: 'password123',
        fullName: 'Ученик Без Ручки',
        inviteCode: studentInvCode,
      },
    });
    assert.equal(freshStu.status, 201);
    const codeRes = await noHandleEnv.req('POST', '/api/auth/telegram/link-code', {
      cookie: freshStu.cookie,
    });
    assert.equal(codeRes.status, 201);
    assert.equal(codeRes.json.botHandle, '');
    assert.equal(codeRes.json.deepLink, '');
    assert.ok(codeRes.json.code.length >= 16);
  } finally {
    await noHandleEnv.cleanup();
  }

  const env = await makeEnv();
  try {
    const { student, studentInvCode } = await env.bootstrap();
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    // Already linked student gets 409
    const dupLinkCode = await env.req('POST', '/api/auth/telegram/link-code', {
      cookie: student.cookie,
    });
    assert.equal(dupLinkCode.status, 409);

    // Register unlinked student + second unlinked student
    const freshStu = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'linkme@example.com',
        password: 'password123',
        fullName: 'Анна Смирнова',
        inviteCode: studentInvCode,
      },
    });
    assert.equal(freshStu.status, 201);
    const freshUserId = freshStu.json.user.id;

    const otherStu = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'otherlink@example.com',
        password: 'password123',
        fullName: 'Борис Никитин',
        inviteCode: studentInvCode,
      },
    });
    assert.equal(otherStu.status, 201);

    const linkRes = await env.req('POST', '/api/auth/telegram/link-code', {
      cookie: freshStu.cookie,
    });
    assert.equal(linkRes.status, 201);
    assert.equal(linkRes.json.ok, true);
    assert.equal(linkRes.json.botHandle, 'anymath_test_bot');
    assert.equal(
      linkRes.json.deepLink,
      `https://t.me/anymath_test_bot?start=link_${linkRes.json.code}`,
    );

    const postWebhook = (updateId: number, fromId: number, text: string, username = '') =>
      env.req('POST', '/api/telegram/webhook', {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: {
          update_id: updateId,
          message: {
            chat: { id: fromId, type: 'private' },
            from: { id: fromId, ...(username ? { username } : {}) },
            text,
          },
        },
      });

    // 1. Update deduplication
    const first = await postWebhook(7001, 555001, '/plan');
    assert.equal(first.status, 200);
    assert.equal(first.json.duplicate, undefined);
    const countAfterFirst = env.mock.sentMessages.length;
    const second = await postWebhook(7001, 555001, '/plan');
    assert.equal(second.status, 200);
    assert.equal(second.json.duplicate, true);
    assert.equal(env.mock.sentMessages.length, countAfterFirst);

    // 2. Invalid code rejected cleanly
    await postWebhook(7002, 777001, '/start link_bad_code_value');
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('не найдена'));
    assertCleanBotCopy(env.mock.sentMessages.at(-1), 'bad-link-code');

    // 3. Conflict: chat_id already bound to another user (555001) cannot hijack freshStu
    await postWebhook(7003, 555001, `/start link_${linkRes.json.code}`);
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('привязан к другому аккаунту'));
    const checkStillUnlinked = (
      await env.sql`SELECT telegram_id FROM users WHERE id = ${freshUserId}`
    )[0];
    assert.equal(checkStillUnlinked.telegram_id, null);

    // 4. Valid deep-link binds user + username + writes audit log + greets with menu
    await postWebhook(7004, 777001, `/start link_${linkRes.json.code}`, '@anna_math');
    const linkedUser = (
      await env.sql`SELECT telegram_id, telegram_username FROM users WHERE id = ${freshUserId}`
    )[0];
    assert.equal(linkedUser.telegram_id, '777001');
    assert.equal(linkedUser.telegram_username, 'anna_math');
    const welcome = env.mock.sentMessages.at(-1);
    assert.ok(welcome?.text.includes('успешно привязан'));
    assert.ok(welcome?.text.includes('Анна Смирнова'));
    assertCleanBotCopy(welcome, 'link-welcome');

    const auditRows = await env.sql`
      SELECT action FROM audit_log WHERE actor_id = ${freshUserId} AND action = 'telegram.bot_linked'
    `;
    assert.equal(auditRows.length, 1);

    // 5. Single-use enforcement: replay fails
    await postWebhook(7005, 777001, `/start link_${linkRes.json.code}`);
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('уже использована'));

    // 6. Expiry enforcement
    const expRes = await env.req('POST', '/api/auth/telegram/link-code', {
      cookie: otherStu.cookie,
    });
    assert.equal(expRes.status, 201);
    await env.sql`
      UPDATE telegram_link_tokens
      SET expires_at = now() - interval '1 minute'
      WHERE user_id = ${otherStu.json.user.id}
    `;
    await postWebhook(7006, 777002, `/start link_${expRes.json.code}`);
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('Срок действия'));
    const otherCheck = (
      await env.sql`SELECT telegram_id FROM users WHERE id = ${otherStu.json.user.id}`
    )[0];
    assert.equal(otherCheck.telegram_id, null);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('interactive callback_query screens: /practice, /grades (hiding needs_revision auto-verdicts), /lessons, /settings & non-HTTPS fallback', async () => {
  const env = await makeEnv();
  try {
    const { teacher, student } = await env.bootstrap();
    const studentId = student.json.user.id;
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    // Seed homework with secret answer/rubric + create 2 assignments & submissions (reviewed + needs_revision)
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Контрольная с секретным ключом',
        questions: [
          { id: 'q1', type: 'number', topic: 'Дроби', prompt: 'Найдите $2+2$', answer: 4, maxPoints: 2 },
          {
            id: 'q2',
            type: 'open',
            topic: 'Уравнения',
            prompt: 'Докажите тождество',
            rubric: 'СЕКРЕТНЫЙ_КРИТЕРИЙ_ОЦЕНКИ',
            modelAnswer: 'СЕКРЕТНЫЙ_ЭТАЛОННЫЙ_ОТВЕТ',
            maxPoints: 3,
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = hwRes.json.id;

    const aRevRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: hwId, titleOverride: 'Проверенная работа' },
    });
    const aNeedsRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: hwId, titleOverride: 'Работа на доработке' },
    });
    assert.equal(aRevRes.status, 201);
    assert.equal(aNeedsRes.status, 201);

    const subRev = await env.req('POST', `/api/assignments/${aRevRes.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 4, q2: 'Решение 1' }, skipped: [], selfChecks: {}, hintsOpened: [] },
    });
    assert.equal(subRev.status, 201);
    await env.req('POST', `/api/teacher/submissions/${subRev.json.submission.id}/review`, {
      cookie: teacher.cookie,
      body: { questionId: 'q2', verdict: 'correct', points: 3, maxPoints: 3, commentMd: 'Отлично' },
    });
    await env.req('POST', `/api/teacher/submissions/${subRev.json.submission.id}/finalize`, {
      cookie: teacher.cookie,
      body: {
        status: 'reviewed',
        summaryComment: 'Полный зачёт: **пункт 1** верный, проверьте $\\frac{x^2}{2}$.',
      },
    });

    const subNeeds = await env.req('POST', `/api/assignments/${aNeedsRes.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: { answers: { q1: 4, q2: 'Черновик' }, skipped: [], selfChecks: {}, hintsOpened: [] },
    });
    assert.equal(subNeeds.status, 201);
    // Notice q1 was auto_score = 2! Finalize as needs_revision WITHOUT manual_score override
    await env.sql`
      UPDATE submissions
      SET status = 'needs_revision',
          manual_score = NULL,
          summary_comment = 'Допишите шаг 2',
          reviewed_at = now()
      WHERE id = ${subNeeds.json.submission.id}
    `;

    // Seed gated lesson in a module (student not enrolled!) + public lesson with textbook
    const courseRes = await env.req('POST', '/api/courses', {
      cookie: teacher.cookie,
      body: { title: 'Закрытый курс', slug: 'closed-course' },
    });
    assert.equal(courseRes.status, 201);
    const modRes = await env.req('POST', `/api/courses/${courseRes.json.course.id}/modules`, {
      cookie: teacher.cookie,
      body: { title: 'Закрытый модуль', topic: 'Тайная тема' },
    });
    assert.equal(modRes.status, 201);
    await env.sql`
      INSERT INTO notes (id, title, topic, summary, content, module_id, sort_order)
      VALUES ('gated-note-1', 'Закрытый конспект', 'Тайная тема', 'Скрыто', 'Текст', ${modRes.json.module.id}, 1)
    `;

    let upd = 8000;
    const sendCb = (data: string, fromId = 555001) => {
      upd += 1;
      return env.req('POST', '/api/telegram/webhook', {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: {
          update_id: upd,
          callback_query: {
            id: `cbq-${upd}`,
            from: { id: fromId },
            message: { message_id: 42, chat: { id: fromId, type: 'private' } },
            data,
          },
        },
      });
    };

    // 1. cb:menu & cb:grades
    assert.equal((await sendCb('cb:menu')).status, 200);
    assertCleanBotCopy(env.mock.editedMessages.at(-1), 'cb:menu');

    assert.equal((await sendCb('cb:grades')).status, 200);
    const gradesMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(gradesMsg, 'cb:grades');
    assert.ok(gradesMsg!.text.includes('Проверенная работа'));
    assert.ok(gradesMsg!.text.includes('5 из 5'));
    assert.ok(gradesMsg!.text.includes('Полный зачёт: <b>пункт 1</b> верный'));
    assert.ok(gradesMsg!.text.includes('<code>x²/2</code>'));
    assert.ok(gradesMsg!.text.includes('Работа на доработке'));
    assert.ok(gradesMsg!.text.includes('Допишите шаг 2'));
    assert.ok(!gradesMsg!.text.includes('2 из 5'), 'must hide auto_score on needs_revision');
    assert.ok(!gradesMsg!.text.includes('СЕКРЕТНЫЙ_КРИТЕРИЙ_ОЦЕНКИ'));
    assert.ok(!gradesMsg!.text.includes('СЕКРЕТНЫЙ_ЭТАЛОННЫЙ_ОТВЕТ'));

    // 2. cb:practice creates real fsrs_practice assignment
    assert.equal((await sendCb('cb:practice')).status, 200);
    const pracMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(pracMsg, 'cb:practice');
    assert.ok(pracMsg!.text.includes(`${APP_URL}/assignment/`));
    const pracRows = await env.sql`
      SELECT id FROM assignments WHERE student_id = ${studentId} AND source_kind = 'fsrs_practice'
    `;
    assert.equal(pracRows.length, 1);

    // 3. cb:lessons + cb:ltopic:0 (hides gated module lesson & includes textbook citation)
    assert.equal((await sendCb('cb:lessons')).status, 200);
    const topicsMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(topicsMsg, 'cb:lessons');
    assert.ok(!topicsMsg!.text.includes('Тайная тема'), 'gated module lesson must not appear');

    assert.equal((await sendCb('cb:ltopic:0')).status, 200);
    const topicLessonsMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(topicLessonsMsg, 'cb:ltopic:0');
    assert.ok(topicLessonsMsg!.text.includes(`${APP_URL}/notes/`));
    assert.ok(topicLessonsMsg!.text.includes('Математика. 6 класс'));
    assert.ok(!topicLessonsMsg!.text.includes('Закрытый конспект'));
    assert.ok(env.mock.callbackAnswers.length >= 4);

    // 4. cb:settings + cb:toggle_rem flips telegram_reminders in DB
    assert.equal((await sendCb('cb:settings')).status, 200);
    assert.ok(env.mock.editedMessages.at(-1)!.text.includes('включены'));
    assert.equal((await sendCb('cb:toggle_rem')).status, 200);
    assert.ok(env.mock.editedMessages.at(-1)!.text.includes('выключены'));
    const remOff = (await env.sql`SELECT telegram_reminders FROM users WHERE id = ${studentId}`)[0];
    assert.equal(remOff.telegram_reminders, false);
    assert.equal((await sendCb('cb:toggle_rem')).status, 200);
    assert.ok(env.mock.editedMessages.at(-1)!.text.includes('включены'));

    // 5. editMessageText "message is not modified" is ignored cleanly; non-modifiable falls back to sendMessage
    env.mock.setEditBehavior('not_modified');
    const sentBefore = env.mock.sentMessages.length;
    assert.equal((await sendCb('cb:menu')).status, 200);
    assert.equal(env.mock.sentMessages.length, sentBefore, 'not_modified must not send duplicate message');

    env.mock.setEditBehavior('fail');
    assert.equal((await sendCb('cb:due')).status, 200);
    assert.equal(env.mock.sentMessages.length, sentBefore + 1, 'edit failure must fall back to sendMessage');
    assertCleanBotCopy(env.mock.sentMessages.at(-1), 'edit-fallback');
  } finally {
    await env.cleanup();
  }

  // Non-HTTPS appUrl fallback check (http://localhost:5173)
  const localEnv = await makeEnv({ appUrl: 'http://localhost:5173' });
  try {
    await localEnv.bootstrap();
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');
    await localEnv.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 8501,
        message: { chat: { id: 555001, type: 'private' }, from: { id: 555001 }, text: '/start' },
      },
    });
    const localMsg = localEnv.mock.sentMessages.at(-1);
    assert.ok(localMsg);
    assert.ok(localMsg.text.includes('http://localhost:5173/plan'));
    for (const row of localMsg.reply_markup?.inline_keyboard || []) {
      for (const btn of row) {
        assert.equal(btn.url, undefined, 'http://localhost must NEVER be attached as an inline URL button');
      }
    }
  } finally {
    await localEnv.cleanup();
  }
}, 30_000);

test('upload target switching, /start upload_a_*, and draft attachment deletion with strict RBAC', async () => {
  const filesById = {
    'photo-1': { filePath: 'photos/p1.jpg', bytes: VALID_JPEG },
  };
  const env = await makeEnv({ filesById });
  try {
    const { teacher, student, studentInvCode } = await env.bootstrap();
    const studentId = student.json.user.id;
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    const student2 = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'stu2@example.com',
        password: 'password123',
        fullName: 'Другой Ученик',
        inviteCode: studentInvCode,
      },
    });
    assert.equal(student2.status, 201);
    const student2Id = student2.json.user.id;
    await env.sql`UPDATE users SET telegram_id = '555099' WHERE id = ${student2Id}`;

    const a1 = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Первая работа' },
    });
    const a2 = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: 'initial-homework-01', titleOverride: 'Вторая работа' },
    });
    const aOther = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student2Id, homeworkId: 'initial-homework-01', titleOverride: 'Чужая работа' },
    });
    assert.equal(a1.status, 201);
    assert.equal(a2.status, 201);
    assert.equal(aOther.status, 201);

    // Save draft on a1 so default priority would pick a1
    await env.req('PUT', `/api/assignments/${a1.json.assignment.id}/draft`, {
      cookie: student.cookie,
      body: { payload: { answers: { q1: 1 } } },
    });

    // Switch target to a2 via callback cb:pick:a:<id>
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9001,
        callback_query: {
          id: 'cbq-pick-1',
          from: { id: 555001 },
          message: { message_id: 10, chat: { id: 555001, type: 'private' } },
          data: `cb:pick:a:${a2.json.assignment.id}`,
        },
      },
    });
    assert.ok(env.mock.editedMessages.at(-1)?.text.includes('Вторая работа'));

    // Upload photo -> must attach to a2 (saved session target)
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9002,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          photo: [{ file_id: 'photo-1', width: 800, height: 600, file_size: VALID_JPEG.length }],
        },
      },
    });
    const uploadMsg = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(uploadMsg, 'upload-switched');
    assert.ok(uploadMsg!.text.includes('Вторая работа'));

    const draft2 = await env.req('GET', `/api/media/draft?assignmentId=${a2.json.assignment.id}`, {
      cookie: student.cookie,
    });
    assert.equal(draft2.json.attachments.length, 1);
    const attId = draft2.json.attachments[0].id;

    // Cross-user delete attempt via cb:delatt:<attId> by student2 MUST fail
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9003,
        callback_query: {
          id: 'cbq-del-cross',
          from: { id: 555099 },
          message: { message_id: 11, chat: { id: 555099, type: 'private' } },
          data: `cb:delatt:${attId}`,
        },
      },
    });
    assert.ok(env.mock.editedMessages.at(-1)?.text.includes('собственные черновые'));
    const stillExists = await env.req('GET', `/api/media/draft?assignmentId=${a2.json.assignment.id}`, {
      cookie: student.cookie,
    });
    assert.equal(stillExists.json.attachments.length, 1);

    // Owner delete via cb:delatt:<attId> succeeds & cleans DB + storage + audits
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9004,
        callback_query: {
          id: 'cbq-del-owner',
          from: { id: 555001 },
          message: { message_id: 12, chat: { id: 555001, type: 'private' } },
          data: `cb:delatt:${attId}`,
        },
      },
    });
    assert.ok(env.mock.editedMessages.at(-1)?.text.includes('удалён'));
    const afterDel = await env.req('GET', `/api/media/draft?assignmentId=${a2.json.assignment.id}`, {
      cookie: student.cookie,
    });
    assert.equal(afterDel.json.attachments.length, 0);

    // /start upload_a_<otherStudentAssignment> rejected cleanly
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9005,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          text: `/start upload_a_${aOther.json.assignment.id}`,
        },
      },
    });
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('не найдена или недоступна'));

    // /start upload_a_<ownAssignment> switches back to a1
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9006,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          text: `/start upload_a_${a1.json.assignment.id}`,
        },
      },
    });
    assert.ok(env.mock.sentMessages.at(-1)?.text.includes('Первая работа'));

    // Submitted attachment cannot be deleted via cb:delatt:<id>
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9007,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          photo: [{ file_id: 'photo-1', width: 800, height: 600, file_size: VALID_JPEG.length }],
        },
      },
    });
    const draft1 = await env.req('GET', `/api/media/draft?assignmentId=${a1.json.assignment.id}`, {
      cookie: student.cookie,
    });
    const submittedAttId = draft1.json.attachments[0].id;
    const subRes = await env.req('POST', `/api/assignments/${a1.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: {
        answers: { q1: '$\\frac{3}{4}$', q2: 3, q3: { numerator: 2, denominator: 3 } },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
        attachmentIds: [submittedAttId],
      },
    });
    assert.equal(subRes.status, 201);
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9008,
        callback_query: {
          id: 'cbq-del-submitted',
          from: { id: 555001 },
          message: { message_id: 14, chat: { id: 555001, type: 'private' } },
          data: `cb:delatt:${submittedAttId}`,
        },
      },
    });
    assert.ok(env.mock.editedMessages.at(-1)?.text.includes('уже отправленной'));
    const attRow = (await env.sql`SELECT submission_id FROM submission_attachments WHERE id = ${submittedAttId}`)[0];
    assert.ok(attRow?.submission_id, 'submitted attachment must remain intact');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('teacher and admin screens (/queue, /students, /ocr) enforce strict teacher_students RBAC and block students', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacher, student } = await env.bootstrap();
    const studentId = student.json.user.id;
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    // Create teacher2 & unlinked studentB (linked ONLY to teacher2, NOT teacher1)
    const t2Inv = await env.req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const teacher2 = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@tgbot.local',
        password: 'password123',
        fullName: 'Другой Преподаватель',
        inviteCode: t2Inv.json.code,
      },
    });
    const sBInv = await env.req('POST', '/api/teacher/invites', {
      cookie: teacher2.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const studentB = await env.req('POST', '/api/auth/register', {
      body: {
        email: 'hidden-student@example.com',
        password: 'password123',
        fullName: 'Скрытый Ученик',
        inviteCode: sBInv.json.code,
      },
    });
    const studentBId = studentB.json.user.id;

    // Bind Telegram IDs to teacher1 & admin
    await env.sql`UPDATE users SET telegram_id = '666001' WHERE id = ${teacher.json.user.id}`;
    await env.sql`UPDATE users SET telegram_id = '666000' WHERE id = ${admin.json.user.id}`;

    // Create manual-review homework & submissions for studentA and studentB
    const manualHw = await env.req('POST', '/api/teacher/homework', {
      cookie: admin.cookie,
      body: {
        title: 'Контрольная с решением',
        gradingMode: 'manual',
        allowAttachments: true,
        questions: [
          { id: 'q1', type: 'open', topic: 'Дроби', prompt: 'Объясните решение $\\frac{3}{4}$', maxPoints: 2 },
        ],
      },
    });
    assert.equal(manualHw.status, 201);
    const manualHwId: string = manualHw.json.id;

    const aA = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId, homeworkId: manualHwId, titleOverride: 'Работа Софьи' },
    });
    const aB = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher2.cookie,
      body: { studentId: studentBId, homeworkId: manualHwId, titleOverride: 'Работа Скрытого' },
    });
    const subA = await env.req('POST', `/api/assignments/${aA.json.assignment.id}/submit`, {
      cookie: student.cookie,
      body: {
        answers: { q1: 'Развёрнутое решение Софьи' },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
      },
    });
    const subB = await env.req('POST', `/api/assignments/${aB.json.assignment.id}/submit`, {
      cookie: studentB.cookie,
      body: {
        answers: { q1: 'Развёрнутое решение Скрытого' },
        skipped: [],
        selfChecks: {},
        hintsOpened: [],
      },
    });
    assert.equal(subA.status, 201);
    assert.equal(subB.status, 201);

    // Seed online OCR worker heartbeat & queued OCR job
    await env.sql`
      INSERT INTO app_settings (key, value_json, updated_at)
      VALUES (
        'ocr_workers_registry',
        ${JSON.stringify({
          'gpu-home-1': {
            workerId: 'gpu-home-1',
            seenAt: new Date().toISOString(),
            model: 'Qwen3-VL-30B',
            state: 'idle',
            gpuFreeMb: 21500,
            gpuTotalMb: 24576,
            currentJobId: null,
            currentSubmissionId: null,
            currentHomeworkTitle: null,
          },
        })}::jsonb,
        now()
      )
      ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()
    `;
    const job = await env.jobs.enqueueJob({
      queue: 'ocr_homework',
      payload: { submissionId: subB.json.submission.id },
    });
    await env.sql`
      INSERT INTO submission_ocr_runs (id, submission_id, job_id, status)
      VALUES (${randomUUID()}, ${subB.json.submission.id}, ${job.id}, 'queued')
    `;

    let upd = 9500;
    const sendCmd = (fromId: number, text: string) => {
      upd += 1;
      return env.req('POST', '/api/telegram/webhook', {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: {
          update_id: upd,
          message: { chat: { id: fromId, type: 'private' }, from: { id: fromId }, text },
        },
      });
    };

    // 1. Student MUST be denied on /queue, /students, /ocr and cb:t_*
    for (const cmd of ['/queue', '/students', '/ocr']) {
      await sendCmd(555001, cmd);
      const msg = env.mock.sentMessages.at(-1);
      assertCleanBotCopy(msg, `student-deny-${cmd}`);
      assert.ok(msg!.text.includes('только преподавателям'));
      assert.ok(!msg!.text.includes('Работа Софьи'));
      assert.ok(!msg!.text.includes('Скрытый Ученик'));
    }

    upd += 1;
    await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: upd,
        callback_query: {
          id: `cbq-${upd}`,
          from: { id: 555001 },
          message: { message_id: 99, chat: { id: 555001, type: 'private' } },
          data: 'cb:t_queue',
        },
      },
    });
    assert.ok(env.mock.editedMessages.at(-1)?.text.includes('только преподавателям'));

    // 2. Teacher sees teacher menu on /start, and strictly scoped /queue, /students, /ocr
    await sendCmd(666001, '/start');
    const tMenu = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(tMenu, 'teacher-menu');
    assert.ok(tMenu!.text.includes('Очередь проверки') || tMenu!.text.includes('/queue'));
    assert.ok(tMenu!.text.includes('Работ в очереди проверки: <b>1</b>'));

    await sendCmd(666001, '/queue');
    const tQueue = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(tQueue, 'teacher-queue');
    assert.ok(tQueue!.text.includes('Работа Софьи'));
    assert.ok(tQueue!.text.includes(`${APP_URL}/teacher/submissions/${subA.json.submission.id}`));
    assert.ok(!tQueue!.text.includes('Работа Скрытого'), 'teacher must not see unlinked student submissions');

    await sendCmd(666001, '/students');
    const tStudents = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(tStudents, 'teacher-students');
    assert.ok(tStudents!.text.includes('Софья Орлова'));
    assert.ok(!tStudents!.text.includes('Скрытый Ученик'), 'teacher must not see unlinked students');

    await sendCmd(666001, '/ocr');
    const tOcr = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(tOcr, 'teacher-ocr');
    assert.ok(tOcr!.text.includes('gpu-home-1'));
    assert.ok(tOcr!.text.includes('ожидают <b>1</b>'));
    assert.ok(!tOcr!.text.includes('Работа Скрытого'), 'teacher must not see unlinked student OCR runs');

    // Callback variants cb:t_students and cb:t_ocr work for teacher
    for (const cbData of ['cb:t_students', 'cb:t_ocr'] as const) {
      upd += 1;
      await env.req('POST', '/api/telegram/webhook', {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: {
          update_id: upd,
          callback_query: {
            id: `cbq-${upd}`,
            from: { id: 666001 },
            message: { message_id: 101, chat: { id: 666001, type: 'private' } },
            data: cbData,
          },
        },
      });
      assertCleanBotCopy(env.mock.editedMessages.at(-1), cbData);
    }

    // 3. Admin sees all students & queue items
    await sendCmd(666000, '/queue');
    const aQueue = env.mock.sentMessages.at(-1);
    assert.ok(aQueue!.text.includes('Работа Софьи'));
    assert.ok(aQueue!.text.includes('Работа Скрытого'));

    await sendCmd(666000, '/students');
    const aStudents = env.mock.sentMessages.at(-1);
    assert.ok(aStudents!.text.includes('Софья Орлова'));
    assert.ok(aStudents!.text.includes('Скрытый Ученик'));
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('handleTelegramNotify escapes HTML and attaches HTTPS inline button vs non-HTTPS text fallback', async () => {
  const httpsEnv = await makeEnv({ appUrl: 'https://app.example.com' });
  try {
    const { student } = await httpsEnv.bootstrap();
    while (await httpsEnv.jobs.processNext()) {}
    httpsEnv.mock.sentMessages.length = 0;

    await httpsEnv.jobs.enqueueJob({
      queue: 'telegram_notify',
      payload: {
        userId: student.json.user.id,
        title: 'Проверка <script> & ответа',
        body: 'Комментарий: x < y & z > 0',
        url: 'https://app.example.com/submission/sub-1',
        ctaLabel: 'Открыть разбор',
      },
    });
    while (await httpsEnv.jobs.processNext()) {}
    const msg = httpsEnv.mock.sentMessages.at(-1);
    assert.ok(msg);
    assert.equal(msg.parse_mode, 'HTML');
    assert.ok(msg.text.includes('<b>Проверка &lt;script&gt; &amp; ответа</b>'));
    assert.ok(msg.text.includes('Комментарий: x &lt; y &amp; z &gt; 0'));
    assert.ok(!msg.text.includes('https://app.example.com/submission/sub-1'));
    assert.deepEqual(msg.reply_markup, {
      inline_keyboard: [[{ text: 'Открыть разбор', url: 'https://app.example.com/submission/sub-1' }]],
    });
  } finally {
    await httpsEnv.cleanup();
  }

  const httpEnv = await makeEnv({ appUrl: 'http://localhost:5173' });
  try {
    const { student } = await httpEnv.bootstrap();
    while (await httpEnv.jobs.processNext()) {}
    httpEnv.mock.sentMessages.length = 0;

    await httpEnv.jobs.enqueueJob({
      queue: 'telegram_notify',
      payload: {
        userId: student.json.user.id,
        title: 'Новое задание',
        body: 'Решите тест',
        url: 'http://localhost:5173/assignment/a-1',
        ctaLabel: 'Открыть',
      },
    });
    while (await httpEnv.jobs.processNext()) {}
    const msg = httpEnv.mock.sentMessages.at(-1);
    assert.ok(msg);
    assert.equal(msg.parse_mode, 'HTML');
    assert.equal(msg.reply_markup, undefined);
    assert.ok(msg.text.includes('http://localhost:5173/assignment/a-1'));
  } finally {
    await httpEnv.cleanup();
  }
}, 30_000);

test('polling mode lifecycle: startPolling deletes webhook, sets commands, processes getUpdates, and stops cleanly', async () => {
  const unconfigured = await makeEnv({ botToken: '' });
  try {
    assert.equal(unconfigured.app.telegramBot.mode, 'polling');
    assert.equal(unconfigured.app.telegramBot.isPolling(), false);
    await unconfigured.app.telegramBot.startPolling();
    assert.equal(unconfigured.app.telegramBot.isPolling(), false);
  } finally {
    await unconfigured.cleanup();
  }

  const env = await makeEnv();
  try {
    const { admin } = await env.bootstrap();
    assert.equal(env.app.telegramBot.mode, 'polling');
    assert.equal(env.app.telegramBot.isPolling(), false);
    assert.equal(env.mock.getUpdatesCalls.length, 0);

    env.mock.queueUpdate({
      update_id: 99001,
      message: {
        message_id: 1,
        chat: { id: 555001, type: 'private' },
        from: { id: 555001 },
        text: '/plan',
      },
    });

    await env.app.telegramBot.startPolling();
    assert.equal(env.app.telegramBot.isPolling(), true);
    assert.ok(env.mock.deleteWebhookCalls.length >= 1);
    assert.deepEqual(env.mock.deleteWebhookCalls[0], { drop_pending_updates: false });
    assert.ok(env.mock.setMyCommandsCalls.length >= 1);

    const statusDuring = await env.req('GET', '/api/admin/telegram/status', {
      cookie: admin.cookie,
    });
    assert.equal(statusDuring.status, 200);
    assert.equal(statusDuring.json.mode, 'polling');
    assert.equal(statusDuring.json.pollingActive, true);

    const deadline = Date.now() + 2000;
    while (env.mock.sentMessages.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.ok(env.mock.getUpdatesCalls.length >= 1);
    const planMsg = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(planMsg, 'polling-plan');
    assert.equal(planMsg!.chat_id, '555001');
    assert.ok(planMsg!.text.includes('Учебный план') || planMsg!.text.includes('план'));

    await env.app.telegramBot.stopPolling();
    assert.equal(env.app.telegramBot.isPolling(), false);

    const statusAfter = await env.req('GET', '/api/admin/telegram/status', {
      cookie: admin.cookie,
    });
    assert.equal(statusAfter.status, 200);
    assert.equal(statusAfter.json.pollingActive, false);
  } finally {
    await env.app.telegramBot.stopPolling();
    await env.cleanup();
  }
}, 30_000);

test('TELEGRAM_BOT_MODE=webhook does not start polling on startPolling()', async () => {
  const env = await makeEnv({ botMode: 'webhook' });
  try {
    const { admin } = await env.bootstrap();
    assert.equal(env.app.telegramBot.mode, 'webhook');
    await env.app.telegramBot.startPolling();
    assert.equal(env.app.telegramBot.isPolling(), false);
    assert.equal(env.mock.deleteWebhookCalls.length, 0);
    assert.equal(env.mock.getUpdatesCalls.length, 0);

    const statusRes = await env.req('GET', '/api/admin/telegram/status', {
      cookie: admin.cookie,
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.configured, true);
    assert.equal(statusRes.json.mode, 'webhook');
    assert.equal(statusRes.json.pollingActive, false);
  } finally {
    await env.app.telegramBot.stopPolling();
    await env.cleanup();
  }
}, 30_000);

test('POST /api/admin/telegram/start-polling requires admin and switches cleanly between webhook and polling', async () => {
  const unconfigured = await makeEnv({ botToken: '' });
  try {
    const { admin } = await unconfigured.bootstrap();
    const res = await unconfigured.req('POST', '/api/admin/telegram/start-polling', {
      cookie: admin.cookie,
    });
    assert.equal(res.status, 503);
  } finally {
    await unconfigured.cleanup();
  }

  const env = await makeEnv({ botMode: 'webhook' });
  try {
    const { admin, student } = await env.bootstrap();

    assert.equal((await env.req('POST', '/api/admin/telegram/start-polling')).status, 401);
    assert.equal(
      (await env.req('POST', '/api/admin/telegram/start-polling', { cookie: student.cookie })).status,
      403,
    );

    const startRes = await env.req('POST', '/api/admin/telegram/start-polling', {
      cookie: admin.cookie,
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.ok, true);
    assert.equal(startRes.json.configured, true);
    assert.equal(startRes.json.mode, 'polling');
    assert.equal(startRes.json.pollingActive, true);
    assert.equal(startRes.json.commandsOk, true);
    assert.ok(env.mock.deleteWebhookCalls.length >= 1);
    assert.ok(env.mock.setMyCommandsCalls.length >= 1);

    const startSerialized = JSON.stringify(startRes.json);
    assert.ok(!startSerialized.includes(BOT_TOKEN), 'start-polling must never leak bot token');

    // Switching back to webhook via set-webhook stops active polling cleanly
    const webhookRes = await env.req('POST', '/api/admin/telegram/set-webhook', {
      cookie: admin.cookie,
    });
    assert.equal(webhookRes.status, 200);
    assert.equal(webhookRes.json.ok, true);
    assert.equal(webhookRes.json.mode, 'webhook');
    assert.equal(webhookRes.json.pollingActive, false);
    assert.equal(env.app.telegramBot.isPolling(), false);
  } finally {
    await env.app.telegramBot.stopPolling();
    await env.cleanup();
  }
}, 30_000);

test('in-chat paginated lesson reader (cb:lread / cb:lr) renders Markdown+LaTeX and enforces checkAccess', async () => {
  const env = await makeEnv();
  try {
    const { teacher } = await env.bootstrap();
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    // Seed a gated module lesson that the student is NOT enrolled in
    const courseRes = await env.req('POST', '/api/courses', {
      cookie: teacher.cookie,
      body: { title: 'Скрытый курс', slug: 'secret-reader-course' },
    });
    assert.equal(courseRes.status, 201);
    const modRes = await env.req('POST', `/api/courses/${courseRes.json.course.id}/modules`, {
      cookie: teacher.cookie,
      body: { title: 'Скрытый модуль', topic: 'Закрытая тема' },
    });
    assert.equal(modRes.status, 201);
    await env.sql`
      INSERT INTO notes (id, title, topic, summary, content, module_id, sort_order)
      VALUES (
        'gated-reader-note',
        'Закрытый конспект',
        'Закрытая тема',
        'Скрыто',
        '## Секрет\n\nСекретное содержимое $x^2$.',
        ${modRes.json.module.id},
        1
      )
    `;

    // Seed a multi-page public lesson and a long-ID lesson (> 52 chars) to exercise cb:lr fallback
    const longBody = Array.from({ length: 45 }, (_, idx) => {
      return `## Раздел ${idx + 1}\n\nПусть $a_${idx % 9} + b_${idx % 9} = \\frac{${idx + 1}}{2}$. Повторите **основное правило** для шага ${idx + 1}.`;
    }).join('\n\n');
    await env.sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order)
      VALUES (
        'long-reader-note',
        'Длинный конспект',
        'Дроби',
        'Многостраничный разбор.',
        ${longBody},
        99
      )
    `;

    const compactId = 'compact-note-id-01234567890123456789012345678901234567'; // 54 chars: cb:lread: exceeds 64B, cb:lr: fits!
    await env.sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order)
      VALUES (
        ${compactId},
        'Урок с длинным ID',
        'Дроби',
        'Проверка компактного callback.',
        '## Компактный ID\n\nФормула $a^2 + b^2 = c^2$.',
        100
      )
    `;

    let upd = 9700;
    const sendCb = (data: string, fromId = 555001) => {
      upd += 1;
      return env.req('POST', '/api/telegram/webhook', {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
        body: {
          update_id: upd,
          callback_query: {
            id: `cbq-reader-${upd}`,
            from: { id: fromId },
            message: { message_id: 55, chat: { id: fromId, type: 'private' } },
            data,
          },
        },
      });
    };

    // 1. Topic list exposes cb:lread: and compact cb:lr: buttons all <= 64 bytes
    assert.equal((await sendCb('cb:ltopic:0')).status, 200);
    const topicScreen = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(topicScreen, 'topic-reader-buttons');
    const allButtons = (topicScreen!.reply_markup?.inline_keyboard || []).flat();
    assert.ok(allButtons.some((btn) => btn.callback_data === 'cb:lread:initial-note-01:0'));
    assert.ok(allButtons.some((btn) => btn.callback_data === `cb:lr:${compactId}:0`));

    // 2. Opening initial-note-01 renders Markdown+LaTeX HTML, blockquote, textbook citation, HTTPS button, and К темам
    assert.equal((await sendCb('cb:lread:initial-note-01:0')).status, 200);
    const noteMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(noteMsg, 'reader-initial-note');
    assert.ok(noteMsg!.text.includes('<b>Дроби и проценты</b>'));
    assert.ok(noteMsg!.text.includes('<b>Основное свойство</b>'));
    assert.ok(noteMsg!.text.includes('<blockquote><b>Правило.</b> Знаменатель дроби не равен нулю.</blockquote>'));
    assert.ok(noteMsg!.text.includes('<code>1/100</code>'));
    assert.ok(noteMsg!.text.includes('Математика. 6 класс'));
    const noteBtns = (noteMsg!.reply_markup?.inline_keyboard || []).flat();
    assert.ok(noteBtns.some((b) => b.text === 'Стр. 1 из 1' && b.callback_data === 'cb:noop'));
    assert.ok(noteBtns.some((b) => b.text === 'Открыть на сайте' && b.url === `${APP_URL}/notes/initial-note-01`));
    assert.ok(noteBtns.some((b) => b.text === 'К темам' && b.callback_data === 'cb:lessons'));

    // 3. Multi-page lesson pagination: page 0 -> Далее -> page 1 -> Назад
    assert.equal((await sendCb('cb:lread:long-reader-note:0')).status, 200);
    const page0 = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(page0, 'reader-page-0');
    assert.ok(page0!.text.length <= 4096);
    assert.ok(page0!.text.includes('Страница 1 из '));
    const p0Btns = (page0!.reply_markup?.inline_keyboard || []).flat();
    assert.ok(!p0Btns.some((b) => b.text === 'Назад'), 'page 0 must not show Назад');
    const nextBtn = p0Btns.find((b) => b.text === 'Далее');
    assert.ok(nextBtn?.callback_data === 'cb:lread:long-reader-note:1');

    assert.equal((await sendCb(nextBtn!.callback_data!)).status, 200);
    const page1 = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(page1, 'reader-page-1');
    assert.ok(page1!.text.length <= 4096);
    assert.ok(page1!.text.includes('Страница 2 из '));
    const p1Btns = (page1!.reply_markup?.inline_keyboard || []).flat();
    assert.ok(p1Btns.some((b) => b.text === 'Назад' && b.callback_data === 'cb:lread:long-reader-note:0'));

    // 4. Compact cb:lr:<id>:0 works seamlessly
    assert.equal((await sendCb(`cb:lr:${compactId}:0`)).status, 200);
    const compactMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(compactMsg, 'reader-compact-cb');
    assert.ok(compactMsg!.text.includes('<b>Урок с длинным ID</b>'));
    assert.ok(compactMsg!.text.includes('<code>a² + b² = c²</code>'));

    // 5. checkAccess denial blocks student from reading gated note directly by callback
    assert.equal((await sendCb('cb:lread:gated-reader-note:0')).status, 200);
    const deniedMsg = env.mock.editedMessages.at(-1);
    assertCleanBotCopy(deniedMsg, 'reader-denied');
    assert.ok(deniedMsg!.text.includes('Доступ ограничен'));
    assert.ok(!deniedMsg!.text.includes('Закрытый конспект'));
    assert.ok(!deniedMsg!.text.includes('Секретное содержимое'));
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('/ask handles unconfigured AI calmly and streams responses via sendMessageDraft + edit fallback without leaking homework keys', async () => {
  // 1. Unconfigured AI tutor -> calm refusal
  const unconfigured = await makeEnv({
    telegramAiBaseUrl: '',
    telegramAiModel: '',
  });
  try {
    await unconfigured.bootstrap();
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');
    const res = await unconfigured.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9801,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          text: '/ask Что такое дробь?',
        },
      },
    });
    assert.equal(res.status, 200);
    const msg = unconfigured.mock.sentMessages.at(-1);
    assertCleanBotCopy(msg, 'ask-unconfigured');
    assert.ok(msg!.text.includes('не подключён'));
  } finally {
    await unconfigured.cleanup();
  }

  // 2. Configured AI tutor -> sendMessageDraft + final sendMessage, zero leaked homework keys
  const aiApiKey = 'sk-secret-tutor-token-999999';
  const env = await makeEnv({
    telegramAiBaseUrl: 'https://ai.example.test/v1',
    telegramAiApiKey: aiApiKey,
    telegramAiModel: 'math-tutor-v1',
  });
  try {
    const { teacher, student } = await env.bootstrap();
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');

    // Seed an unreviewed homework with a secret answer key — /ask must NEVER send it to the AI model
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher.cookie,
      body: {
        title: 'Закрытый тест',
        questions: [
          {
            id: 'q1',
            type: 'number',
            topic: 'Алгебра',
            prompt: 'Найдите x',
            answer: 42,
            rubric: 'СЕКРЕТНЫЙ_КЛЮЧ_ДЛЯ_ПРОВЕРКИ',
            modelAnswer: 'СЕКРЕТНОЕ_РЕШЕНИЕ_42',
          },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher.cookie,
      body: { studentId: student.json.user.id, homeworkId: hwRes.json.id },
    });
    while (await env.jobs.processNext()) {}
    env.mock.sentMessages.length = 0;

    const askRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9802,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          text: '/ask Как решить уравнение x^2 = 4?',
        },
      },
    });
    assert.equal(askRes.status, 200);
    assert.equal(env.mock.aiRequests.length, 1);
    const aiPayload = JSON.stringify(env.mock.aiRequests[0]);
    assert.ok(aiPayload.includes('русском языке'));
    assert.ok(!aiPayload.includes('СЕКРЕТНЫЙ_КЛЮЧ_ДЛЯ_ПРОВЕРКИ'));
    assert.ok(!aiPayload.includes('СЕКРЕТНОЕ_РЕШЕНИЕ_42'));

    assert.ok(env.mock.draftMessages.length >= 1, 'expected sendMessageDraft calls during stream');
    assert.equal(env.mock.draftMessages[0].parse_mode, 'HTML');
    assert.ok(Number(env.mock.draftMessages[0].draft_id) > 0);

    const finalMsg = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(finalMsg, 'ask-stream-final');
    assert.equal(finalMsg!.parse_mode, 'HTML');
    assert.ok(finalMsg!.text.includes('<b>Решаем</b>'), `got: ${finalMsg!.text}`);
    assert.ok(finalMsg!.text.includes('<code>x² = 4</code>'), `got: ${finalMsg!.text}`);
    assert.ok(finalMsg!.text.includes('<code>x/2 = ± 1</code>'), `got: ${finalMsg!.text}`);

    // 3. Fallback when sendMessageDraft returns 404 -> uses sendMessage + editMessageText
    env.mock.setDraftBehavior('unsupported');
    const sentBeforeFallback = env.mock.sentMessages.length;
    const editedBeforeFallback = env.mock.editedMessages.length;
    const fallbackRes = await env.req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: {
        update_id: 9803,
        message: {
          chat: { id: 555001, type: 'private' },
          from: { id: 555001 },
          text: '/ask Что такое квадратный корень?',
        },
      },
    });
    assert.equal(fallbackRes.status, 200);
    assert.ok(env.mock.sentMessages.length > sentBeforeFallback, 'fallback must send initial message');
    assert.ok(
      env.mock.editedMessages.length > editedBeforeFallback ||
        env.mock.sentMessages.at(-1)!.text.includes('<b>Решаем</b>'),
      'fallback must deliver formatted answer via edit or send',
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('webhook retries same update_id after transient handler error and deduplicates concurrent/completed updates', async () => {
  const { db, sql: baseSql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-tgbot-retry-'));
  const fixtures = createTestContentFixtures('anymath-tgbot-retry-fix-');
  const mock = createMockTelegramFetch();

  let failNextPlanQuery = false;
  let holdNextPlanQuery: (() => void) | null = null;
  let holdPlanGate: Promise<void> | null = null;
  let notifyPlanReached: (() => void) | null = null;

  const wrappedSql = new Proxy(baseSql, {
    apply(target, thisArg, argArray) {
      const strings = argArray[0] as TemplateStringsArray;
      const text = Array.isArray(strings) ? strings.join(' ') : '';
      if (text.includes('JOIN study_plans')) {
        if (failNextPlanQuery) {
          failNextPlanQuery = false;
          return Promise.reject(new Error('Transient database glitch'));
        }
        if (holdPlanGate) {
          const gate = holdPlanGate;
          holdPlanGate = null;
          notifyPlanReached?.();
          notifyPlanReached = null;
          return gate.then(() => Reflect.apply(target, thisArg, argArray));
        }
      }
      return Reflect.apply(target, thisArg, argArray);
    },
  });

  const jobs = createJobQueue({
    sql: wrappedSql,
    telegramBotToken: BOT_TOKEN,
    appUrl: APP_URL,
    fetchImpl: mock.fetchImpl,
  });

  const app = createApp({
    sql: wrappedSql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    telegramBotToken: BOT_TOKEN,
    telegramBotHandle: '@anymath_test_bot',
    appUrl: APP_URL,
    fetchImpl: mock.fetchImpl,
    uploadDir,
    notesDir: fixtures.notesDir,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    starterBankPath: fixtures.starterBankPath,
    textbooksPath: fixtures.textbooksPath,
    jobs,
    isDev: false,
  });

  const postUpdate = async (updateId: number, text = '/plan') => {
    const secret = computeTelegramWebhookSecret(BOT_TOKEN, '');
    const res = await app.fetch(
      new Request('http://localhost/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': secret,
        },
        body: JSON.stringify({
          update_id: updateId,
          message: {
            chat: { id: 555099, type: 'private' },
            from: { id: 555099 },
            text,
          },
        }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json };
  };

  try {
    await baseSql`
      INSERT INTO users (id, email, password_hash, full_name, role, telegram_id, active)
      VALUES ('stu-retry-1', 'retry@tgbot.local', 'hash', 'Анна Повтор', 'student', '555099', true)
    `;

    // 1. Transient error during /plan update -> returns 500 and MUST NOT mark update_id=9901 processed
    failNextPlanQuery = true;
    const failedAttempt = await postUpdate(9901, '/plan');
    assert.equal(failedAttempt.status, 500);
    assert.equal(mock.sentMessages.length, 0);

    const processedAfterFail = await baseSql`
      SELECT update_id FROM telegram_processed_updates WHERE update_id = 9901
    `;
    assert.equal(processedAfterFail.length, 0, 'failed update must not be marked processed');

    // 2. Telegram retries update_id=9901 -> succeeds and delivers /plan response
    const retryAttempt = await postUpdate(9901, '/plan');
    assert.equal(retryAttempt.status, 200);
    assert.equal(retryAttempt.json.ok, true);
    assert.equal(retryAttempt.json.duplicate, undefined);
    assert.equal(mock.sentMessages.length, 1);

    const processedAfterSuccess = await baseSql`
      SELECT update_id FROM telegram_processed_updates WHERE update_id = 9901
    `;
    assert.equal(processedAfterSuccess.length, 1, 'successful update must be recorded');

    // 3. Subsequent duplicate delivery of update_id=9901 -> deduplicated
    const dupAfterSuccess = await postUpdate(9901, '/plan');
    assert.equal(dupAfterSuccess.status, 200);
    assert.equal(dupAfterSuccess.json.duplicate, true);
    assert.equal(mock.sentMessages.length, 1);

    // 4. Concurrent in-flight duplicate delivery of update_id=9902 -> only one executes
    const planStarted = new Promise<void>((res) => {
      notifyPlanReached = res;
    });
    holdPlanGate = new Promise<void>((res) => {
      holdNextPlanQuery = res;
    });

    const sentBeforeConcurrent = mock.sentMessages.length;
    const firstConcurrent = postUpdate(9902, '/plan');
    await planStarted;
    const secondConcurrent = await postUpdate(9902, '/plan');
    assert.equal(secondConcurrent.status, 200);
    assert.equal(secondConcurrent.json.duplicate, true);

    holdNextPlanQuery!();
    const firstResult = await firstConcurrent;
    assert.equal(firstResult.status, 200);
    assert.equal(firstResult.json.duplicate, undefined);
    assert.equal(mock.sentMessages.length, sentBeforeConcurrent + 1);
  } finally {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }
}, 30_000);
