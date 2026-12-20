import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import type { ChatSocket } from '../server/modules/chat.ts';
import { computeTelegramWebhookSecret } from '../server/modules/telegram-bot.ts';
import {
  getPendingChatReplyState,
  setPendingChatReplyState,
} from '../server/modules/telegram/chat.ts';
import type { FetchLike } from '../server/types.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const BOT_TOKEN = '123456789:TEST_CHAT_BRIDGE_TOKEN_abcdefghijklmnop';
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
  assigned_message_id?: number;
  text: string;
  parse_mode?: string;
  reply_markup?: {
    inline_keyboard?: MockTelegramButton[][];
  };
}

interface MockCallbackAnswer {
  callback_query_id: string;
  text?: string;
}

function createMockSocket() {
  const events: Array<Record<string, unknown>> = [];
  const socket: ChatSocket = {
    send(data: string) {
      events.push(JSON.parse(data) as Record<string, unknown>);
    },
    close() {},
  };
  return { socket, events };
}

function assertCleanBotCopy(
  msg: MockTelegramMessage | undefined,
  context: string,
  { allowExclamationInUserContent = false } = {},
) {
  assert.ok(msg, `${context}: expected message`);
  if (!allowExclamationInUserContent) {
    assert.ok(!msg.text.includes('!'), `${context}: bot copy must not contain '!' -> ${msg.text}`);
  }
  assert.equal(
    /\p{Extended_Pictographic}/u.test(msg.text),
    false,
    `${context}: bot copy must not contain emoji`,
  );
  for (const row of msg.reply_markup?.inline_keyboard || []) {
    for (const btn of row) {
      assert.ok(!btn.text.includes('!'), `${context}: button label must not contain '!'`);
      assert.equal(
        /\p{Extended_Pictographic}/u.test(btn.text),
        false,
        `${context}: button must not contain emoji`,
      );
      if (btn.url !== undefined) {
        assert.ok(btn.url.startsWith('https://'), `${context}: inline url button must be https://`);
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

function createMockTelegramFetch(filesById: Record<string, MockTelegramFile> = {}) {
  const sentMessages: MockTelegramMessage[] = [];
  const editedMessages: MockTelegramMessage[] = [];
  const callbackAnswers: MockCallbackAnswer[] = [];
  const filePathToBytes = new Map<string, Buffer>();
  let nextMessageId = 500;

  for (const entry of Object.values(filesById)) {
    filePathToBytes.set(entry.filePath, entry.bytes);
  }

  const fetchImpl: FetchLike = async (url, options = {}) => {
    const urlStr = String(url);
    const method = (options.method || 'GET').toUpperCase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jsonBody: any =
      typeof options.body === 'string' && options.body ? JSON.parse(options.body) : null;

    if (urlStr.endsWith('/sendMessage') && method === 'POST') {
      const assignedId = nextMessageId;
      nextMessageId += 1;
      sentMessages.push({ ...jsonBody, assigned_message_id: assignedId });
      return new Response(JSON.stringify({ ok: true, result: { message_id: assignedId } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/editMessageText') && method === 'POST') {
      editedMessages.push(jsonBody);
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: jsonBody?.message_id || 1 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.endsWith('/answerCallbackQuery') && method === 'POST') {
      callbackAnswers.push(jsonBody);
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/getFile') && method === 'POST') {
      const fileId = String(jsonBody?.file_id || '');
      const entry = filesById[fileId];
      if (!entry) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: invalid file_id' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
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
        headers: { 'Content-Length': String(bytes.length) },
      });
    }

    throw new Error(`Unexpected Telegram fetch call: ${method} ${urlStr}`);
  };

  return { fetchImpl, sentMessages, editedMessages, callbackAnswers };
}

async function makeEnv(filesById: Record<string, MockTelegramFile> = {}) {
  const prevDelay = process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC;
  process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC = '0';
  const db = await createMigratedTestDb();
  const sql = db.sql;
  const fixtures = createTestContentFixtures();
  const uploadsDir = mkdtempSync(path.join(tmpdir(), 'anymath-tg-chat-bridge-'));
  const mock = createMockTelegramFetch(filesById);
  const webhookSecret = computeTelegramWebhookSecret(BOT_TOKEN, '');
  let updateCounter = 1000;

  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    notesDir: fixtures.notesDir,
    uploadDir: uploadsDir,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    starterBankPath: fixtures.starterBankPath,
    telegramBotToken: BOT_TOKEN,
    telegramBotHandle: 'anymath_test_bot',
    telegramBotMode: 'webhook',
    appUrl: APP_URL,
    fetchImpl: mock.fetchImpl,
  });
  await app.ensureInitialized();

  async function req(
    method: string,
    urlPath: string,
    opts: { body?: unknown; headers?: Record<string, string>; cookie?: string } = {},
  ) {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    let body: string | undefined;
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await app.fetch(new Request(`http://localhost${urlPath}`, { method, headers, body }));
    const setCookie = res.headers.get('set-cookie') || '';
    const cookie = setCookie ? setCookie.split(';')[0] : '';
    const ct = res.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (ct.includes('application/json')) {
      json = await res.json();
    }
    return { status: res.status, headers: res.headers, json, cookie };
  }

  async function sendWebhook(update: Record<string, unknown>) {
    updateCounter += 1;
    return req('POST', '/api/telegram/webhook', {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': webhookSecret },
      body: { update_id: updateCounter, ...update },
    });
  }

  async function sendText(telegramId: number, text: string, extra: Record<string, unknown> = {}) {
    return sendWebhook({
      message: {
        message_id: updateCounter + 10,
        chat: { id: telegramId, type: 'private' },
        from: { id: telegramId, username: `user_${telegramId}` },
        text,
        ...extra,
      },
    });
  }

  async function sendCallback(telegramId: number, data: string, messageId = 42) {
    return sendWebhook({
      callback_query: {
        id: `cb-${updateCounter + 1}`,
        from: { id: telegramId, username: `user_${telegramId}` },
        message: {
          message_id: messageId,
          chat: { id: telegramId, type: 'private' },
        },
        data,
      },
    });
  }

  async function seedUsers() {
    const admin = await req('POST', '/api/auth/register', {
      body: {
        email: 'admin@bridge.test',
        password: 'password123',
        fullName: 'Администратор Тест',
        adminSecret: ADMIN_SECRET,
      },
    });

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(teacherInv.status, 201);
    const teacherA = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher-a@bridge.test',
        password: 'password123',
        fullName: 'Иван Петрович',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherA.status, 201);

    const teacherB = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher-b@bridge.test',
        password: 'password123',
        fullName: 'Ольга Сергеевна',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherB.status, 201);

    const sInvA = await req('POST', '/api/teacher/invites', {
      cookie: teacherA.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(sInvA.status, 201);
    const student1 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@bridge.test',
        password: 'password123',
        fullName: 'Анна Ученица',
        inviteCode: sInvA.json.code,
      },
    });
    assert.equal(student1.status, 201);

    const student2 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@bridge.test',
        password: 'password123',
        fullName: 'Борис Ученик',
        inviteCode: sInvA.json.code,
      },
    });
    assert.equal(student2.status, 201);

    const sInvB = await req('POST', '/api/teacher/invites', {
      cookie: teacherB.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(sInvB.status, 201);
    const student3 = await req('POST', '/api/auth/register', {
      body: {
        email: 'student3@bridge.test',
        password: 'password123',
        fullName: 'Виктор Чужой',
        inviteCode: sInvB.json.code,
      },
    });
    assert.equal(student3.status, 201);

    const groupARes = await req('POST', '/api/teacher/groups', {
      cookie: teacherA.cookie,
      body: {
        title: 'Алгебра 9А',
        description: 'Основная группа',
        studentIds: [student1.json.user.id, student2.json.user.id],
      },
    });
    assert.equal(groupARes.status, 201);
    const groupAId = groupARes.json.group.id as string;

    const groupBRes = await req('POST', '/api/teacher/groups', {
      cookie: teacherB.cookie,
      body: {
        title: 'Геометрия 10Б',
        description: 'Чужая группа',
        studentIds: [student3.json.user.id],
      },
    });
    assert.equal(groupBRes.status, 201);
    const groupBId = groupBRes.json.group.id as string;

    // Link Telegram IDs
    await sql`UPDATE users SET telegram_id = '700101', telegram_username = 'teacher_a' WHERE id = ${teacherA.json.user.id}`;
    await sql`UPDATE users SET telegram_id = '700201', telegram_username = 'student_1' WHERE id = ${student1.json.user.id}`;
    await sql`UPDATE users SET telegram_id = '700202', telegram_username = 'student_2' WHERE id = ${student2.json.user.id}`;
    await sql`UPDATE users SET telegram_id = '700301', telegram_username = 'student_3' WHERE id = ${student3.json.user.id}`;

    return {
      admin: { id: admin.json.user.id as string, cookie: admin.cookie },
      teacherA: { id: teacherA.json.user.id as string, cookie: teacherA.cookie, tgId: 700101 },
      teacherB: { id: teacherB.json.user.id as string, cookie: teacherB.cookie },
      student1: { id: student1.json.user.id as string, cookie: student1.cookie, tgId: 700201 },
      student2: { id: student2.json.user.id as string, cookie: student2.cookie, tgId: 700202 },
      student3: { id: student3.json.user.id as string, cookie: student3.cookie, tgId: 700301 },
      groupAId,
      groupBId,
    };
  }

  return {
    app,
    sql,
    mock,
    req,
    sendWebhook,
    sendText,
    sendCallback,
    seedUsers,
    async cleanup() {
      if (prevDelay === undefined) delete process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC;
      else process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC = prevDelay;
      await sql.end();
      fixtures.cleanup();
      rmSync(uploadsDir, { recursive: true, force: true });
    },
  };
}

test('inline chat:reply:<peerId> and chat:replyg:<groupId> persist pending state, send messages, trigger WS & notifications, and clear state', async () => {
  const env = await makeEnv();
  try {
    const u = await env.seedUsers();

    // Teacher sends a DM to student1 -> Telegram notification arrives with chat:reply:<teacherAId>
    const dm1 = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Проверь задачу номер 4' },
    });
    assert.equal(dm1.status, 201);
    while (await env.app.deps.jobs.processNext()) {
      // drain
    }
    const notifMsg = env.mock.sentMessages.at(-1);
    assert.ok(notifMsg);
    const notifMsgId = notifMsg.assigned_message_id!;
    assert.equal(
      notifMsg.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data,
      `chat:reply:${u.teacherA.id}`,
    );

    // Attach WS listener for teacherA to verify real-time push on Telegram reply
    const teacherSock = createMockSocket();
    env.app.chatHub.join(
      { id: u.teacherA.id, fullName: 'Иван Петрович', role: 'teacher' },
      teacherSock.socket,
    );

    // 1. Student clicks inline "Ответить" button on the notification message
    const cbRes = await env.sendCallback(u.student1.tgId, `chat:reply:${u.teacherA.id}`, notifMsgId);
    assert.equal(cbRes.status, 200);

    const promptMsg = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(promptMsg, 'chat:reply prompt');
    assert.ok(promptMsg!.text.includes('Иван Петрович'));
    assert.equal(promptMsg!.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data, 'chat:cancel');

    const pending = await getPendingChatReplyState(env.sql, u.student1.id);
    assert.ok(pending);
    assert.equal(pending.mode, 'chat_reply');
    assert.equal(pending.scope, 'dm');
    assert.equal(pending.peerId, u.teacherA.id);
    assert.equal(pending.replyToId, dm1.json.message.id);

    // 2. Student sends text reply in Telegram
    const replyRes = await env.sendText(u.student1.tgId, 'Решил задачу, сейчас пришлю фото');
    assert.equal(replyRes.status, 200);

    const confirmMsg = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(confirmMsg, 'dm reply confirmation');
    assert.ok(confirmMsg!.text.includes('Отправлено в чат с'));
    assert.ok(confirmMsg!.text.includes('Иван Петрович'));

    // Verify saved in chat_messages with reply_to_id preserved
    const savedRows = await env.sql`
      SELECT id, sender_id, teacher_id, student_id, group_id, body, reply_to_id
      FROM chat_messages
      WHERE sender_id = ${u.student1.id} AND group_id IS NULL
      ORDER BY created_at DESC
      LIMIT 1
    `;
    assert.equal(savedRows.length, 1);
    assert.equal(savedRows[0].body, 'Решил задачу, сейчас пришлю фото');
    assert.equal(savedRows[0].teacher_id, u.teacherA.id);
    assert.equal(savedRows[0].student_id, u.student1.id);
    assert.equal(savedRows[0].reply_to_id, dm1.json.message.id);

    // Verify WS chat:message & chat:unread emitted to teacherA
    assert.ok(
      teacherSock.events.some(
        (ev) => ev.type === 'chat:message' && (ev.message as { id?: string })?.id === savedRows[0].id,
      ),
      'WS chat:message must fire on Telegram reply',
    );
    assert.ok(
      teacherSock.events.some((ev) => ev.type === 'chat:unread'),
      'WS chat:unread must fire on Telegram reply',
    );

    // Verify notification created for teacherA
    const notifRows = await env.sql`
      SELECT id, kind, body FROM notifications
      WHERE user_id = ${u.teacherA.id} AND kind = 'chat_message'
    `;
    assert.ok(notifRows.length >= 1);

    // Pending state is cleared after successful send
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);

    // Subsequent unrelated text falls through to bot hint (not sent to chat)
    const countBefore = Number((await env.sql`SELECT COUNT(*)::int AS cnt FROM chat_messages`)[0].cnt);
    await env.sendText(u.student1.tgId, 'Случайный текст без режима ответа');
    const countAfter = Number((await env.sql`SELECT COUNT(*)::int AS cnt FROM chat_messages`)[0].cnt);
    assert.equal(countAfter, countBefore);
    assert.ok(env.mock.sentMessages.at(-1)!.text.includes('Используйте команды'));

    // 3. Group reply via chat:replyg:<groupId>
    const grpCb = await env.sendCallback(u.student1.tgId, `chat:replyg:${u.groupAId}`, 77);
    assert.equal(grpCb.status, 200);
    const grpPrompt = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(grpPrompt, 'chat:replyg prompt');
    assert.ok(grpPrompt!.text.includes('Алгебра 9А'));

    const grpReply = await env.sendText(u.student1.tgId, 'Всем привет, встречаемся в 18:00');
    assert.equal(grpReply.status, 200);
    const grpConfirm = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(grpConfirm, 'group reply confirmation');
    assert.ok(grpConfirm!.text.includes('Отправлено в группу'));
    assert.ok(grpConfirm!.text.includes('Алгебра 9А'));

    const grpRows = await env.sql`
      SELECT id, group_id, student_id, sender_id, body
      FROM chat_messages
      WHERE group_id = ${u.groupAId} AND sender_id = ${u.student1.id}
    `;
    assert.equal(grpRows.length, 1);
    assert.equal(grpRows[0].body, 'Всем привет, встречаемся в 18:00');
    assert.equal(grpRows[0].student_id, null);
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('native Telegram reply_to_message routes DM and group replies preserving reply_to_id and enforces user_id scoping', async () => {
  const env = await makeEnv();
  try {
    const u = await env.seedUsers();

    // 1. DM notification populates telegram_chat_message_links
    const dmRes = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Какой ответ в пункте Б?' },
    });
    assert.equal(dmRes.status, 201);
    while (await env.app.deps.jobs.processNext()) {
      // drain
    }
    const dmNotif = env.mock.sentMessages.at(-1)!;
    const dmTgMsgId = dmNotif.assigned_message_id!;

    // Student replies natively in Telegram without clicking any button
    const nativeDmRes = await env.sendText(u.student1.tgId, 'Получилось 42', {
      reply_to_message: { message_id: dmTgMsgId },
    });
    assert.equal(nativeDmRes.status, 200);
    const confirmDm = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(confirmDm, 'native DM reply confirm');
    assert.ok(confirmDm!.text.includes('Отправлено в чат с'));

    const dmSaved = await env.sql`
      SELECT id, body, reply_to_id, teacher_id, student_id
      FROM chat_messages
      WHERE sender_id = ${u.student1.id} AND group_id IS NULL
      ORDER BY created_at DESC
      LIMIT 1
    `;
    assert.equal(dmSaved.length, 1);
    assert.equal(dmSaved[0].body, 'Получилось 42');
    assert.equal(dmSaved[0].reply_to_id, dmRes.json.message.id);

    // 2. Group notification populates telegram_chat_message_links
    const grpMsgRes = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { groupId: u.groupAId, body: 'Домашняя контрольная в пятницу' },
    });
    assert.equal(grpMsgRes.status, 201);
    while (await env.app.deps.jobs.processNext()) {
      // drain
    }
    const student1GrpNotif = env.mock.sentMessages.find(
      (m) => String(m.chat_id) === String(u.student1.tgId) && m.text.includes('Домашняя контрольная'),
    );
    assert.ok(student1GrpNotif);
    const grpTgMsgId = student1GrpNotif.assigned_message_id!;

    const nativeGrpRes = await env.sendText(u.student1.tgId, 'Принял, подготовлюсь', {
      reply_to_message: { message_id: grpTgMsgId },
    });
    assert.equal(nativeGrpRes.status, 200);
    const confirmGrp = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(confirmGrp, 'native group reply confirm');
    assert.ok(confirmGrp!.text.includes('Отправлено в группу'));

    const grpSaved = await env.sql`
      SELECT id, body, reply_to_id, group_id
      FROM chat_messages
      WHERE sender_id = ${u.student1.id} AND group_id = ${u.groupAId}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    assert.equal(grpSaved.length, 1);
    assert.equal(grpSaved[0].body, 'Принял, подготовлюсь');
    assert.equal(grpSaved[0].reply_to_id, grpMsgRes.json.message.id);

    // 3. Another user replying with student1's message_id cannot hijack student1's link
    const totalBefore = Number((await env.sql`SELECT COUNT(*)::int AS cnt FROM chat_messages`)[0].cnt);
    await env.sendText(u.student3.tgId, 'Попытка перехвата', {
      reply_to_message: { message_id: dmTgMsgId },
    });
    const totalAfter = Number((await env.sql`SELECT COUNT(*)::int AS cnt FROM chat_messages`)[0].cnt);
    assert.equal(totalAfter, totalBefore);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Telegram photo & PDF replies store verified chat_attachments without breaking homework media upload flow', async () => {
  const filesById: Record<string, MockTelegramFile> = {
    'hw-photo': { filePath: 'photos/hw1.jpg', bytes: VALID_JPEG },
    'chat-photo': { filePath: 'photos/chat1.jpg', bytes: VALID_JPEG },
    'chat-pdf': { filePath: 'docs/solution.pdf', bytes: VALID_PDF },
    'spoof-pdf': { filePath: 'docs/evil.pdf', bytes: FAKE_HTML_BYTES },
  };
  const env = await makeEnv(filesById);
  try {
    const u = await env.seedUsers();

    // 1. Normal photo upload (no chat reply active) still goes to homework submission_attachments!
    const hwPhotoRes = await env.sendWebhook({
      message: {
        message_id: 201,
        chat: { id: u.student1.tgId, type: 'private' },
        from: { id: u.student1.tgId },
        photo: [{ file_id: 'hw-photo', file_size: VALID_JPEG.length, width: 640, height: 480 }],
      },
    });
    assert.equal(hwPhotoRes.status, 200);
    const hwAtts = await env.sql`SELECT id FROM submission_attachments WHERE uploader_id = ${u.student1.id}`;
    assert.equal(hwAtts.length, 1, 'Normal Telegram photo must still upload to homework draft');

    // 2. Click chat:reply:<teacherA> -> send JPEG photo with caption -> stored in chat_attachments
    await env.sendCallback(u.student1.tgId, `chat:reply:${u.teacherA.id}`, 88);
    const chatPhotoRes = await env.sendWebhook({
      message: {
        message_id: 202,
        chat: { id: u.student1.tgId, type: 'private' },
        from: { id: u.student1.tgId },
        caption: 'Фото решения номера 5',
        photo: [{ file_id: 'chat-photo', file_size: VALID_JPEG.length, width: 800, height: 600 }],
      },
    });
    assert.equal(chatPhotoRes.status, 200);
    assertCleanBotCopy(env.mock.sentMessages.at(-1), 'chat photo confirm');

    const chatAttRows = await env.sql`
      SELECT ca.id, ca.mime_type, ca.storage_key, ca.size_bytes, cm.body
      FROM chat_attachments ca
      JOIN chat_messages cm ON cm.id = ca.message_id
      WHERE cm.sender_id = ${u.student1.id}
      ORDER BY ca.created_at ASC
    `;
    assert.equal(chatAttRows.length, 1);
    assert.equal(chatAttRows[0].mime_type, 'image/jpeg');
    assert.equal(Number(chatAttRows[0].size_bytes), VALID_JPEG.length);
    assert.equal(chatAttRows[0].body, 'Фото решения номера 5');
    assert.ok(String(chatAttRows[0].storage_key).startsWith('chat/'));

    // Teacher can download the attachment via chat API
    const dlRes = await env.req('GET', `/api/chat/attachments/${chatAttRows[0].id}/file`, {
      cookie: u.teacherA.cookie,
    });
    assert.equal(dlRes.status, 200);

    // Homework draft attachment count must remain untouched (still 1)
    const hwAttsAfter = await env.sql`SELECT id FROM submission_attachments WHERE uploader_id = ${u.student1.id}`;
    assert.equal(hwAttsAfter.length, 1);

    // 3. Native reply with PDF document -> stored in chat_attachments with reply_to_id preserved
    const teacherDm = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Пришли конспект в PDF' },
    });
    while (await env.app.deps.jobs.processNext()) {
      // drain
    }
    const notifMsgId = env.mock.sentMessages.at(-1)!.assigned_message_id!;

    const pdfReplyRes = await env.sendWebhook({
      message: {
        message_id: 203,
        chat: { id: u.student1.tgId, type: 'private' },
        from: { id: u.student1.tgId },
        reply_to_message: { message_id: notifMsgId },
        document: {
          file_id: 'chat-pdf',
          file_name: 'conspect.pdf',
          mime_type: 'application/pdf',
          file_size: VALID_PDF.length,
        },
      },
    });
    assert.equal(pdfReplyRes.status, 200);

    const pdfRows = await env.sql`
      SELECT ca.id, ca.original_name, ca.mime_type, cm.reply_to_id, cm.body
      FROM chat_attachments ca
      JOIN chat_messages cm ON cm.id = ca.message_id
      WHERE ca.mime_type = 'application/pdf'
    `;
    assert.equal(pdfRows.length, 1);
    assert.equal(pdfRows[0].original_name, 'conspect.pdf');
    assert.equal(pdfRows[0].reply_to_id, teacherDm.json.message.id);
    assert.equal(pdfRows[0].body, '');

    // 4. Spoofed HTML file masquerading as PDF in chat_reply mode is rejected & does NOT upload to homework
    await env.sendCallback(u.student1.tgId, `chat:reply:${u.teacherA.id}`, 89);
    await env.sendWebhook({
      message: {
        message_id: 204,
        chat: { id: u.student1.tgId, type: 'private' },
        from: { id: u.student1.tgId },
        document: {
          file_id: 'spoof-pdf',
          file_name: 'evil.pdf',
          mime_type: 'application/pdf',
          file_size: FAKE_HTML_BYTES.length,
        },
      },
    });
    const spoofErr = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(spoofErr, 'spoofed pdf error');
    assert.ok(spoofErr!.text.includes('JPEG, PNG, WebP или PDF'));
    // Pending state kept for retry; homework draft untouched
    assert.ok(await getPendingChatReplyState(env.sql, u.student1.id));
    assert.equal(
      (await env.sql`SELECT id FROM submission_attachments WHERE uploader_id = ${u.student1.id}`).length,
      1,
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('chat:menu, /messages, unread badges in student & teacher menus, and chat:open / chat:openg mark messages read', async () => {
  const env = await makeEnv();
  try {
    const u = await env.seedUsers();

    // Seed DM (with HTML injection attempt & contextRef) plus cross-role whiteboard/submission cards
    const dm1 = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: {
        peerId: u.student1.id,
        body: 'Смотри формулу <script>alert(1)</script> & x < y',
        contextRef: {
          type: 'lesson',
          id: 'note-1',
          slug: 'note-1',
          title: 'Квадратные уравнения',
          url: '/notes/note-1',
        },
      },
    });
    assert.equal(dm1.status, 201);

    const wbMsg = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: {
        peerId: u.student1.id,
        body: 'Снимок доски',
        contextRef: {
          type: 'whiteboard',
          id: 'board-99',
          title: 'Разбор геометрии',
          url: '/teacher/boards/board-99',
        },
      },
    });
    assert.equal(wbMsg.status, 201);

    const subMsg = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: {
        peerId: u.student1.id,
        body: 'Проверил работу',
        contextRef: {
          type: 'submission',
          id: 'sub-42',
          title: 'Домашняя №3',
          url: '/submission/sub-42',
        },
      },
    });
    assert.equal(subMsg.status, 201);

    const gm1 = await env.req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { groupId: u.groupAId, body: 'Занятие переносится на четверг' },
    });
    assert.equal(gm1.status, 201);

    // Student also sends 1 message to teacherA so teacher has unread badge too
    const studentDm = await env.req('POST', '/api/chat/messages', {
      cookie: u.student2.cookie,
      body: { peerId: u.teacherA.id, body: 'Вопрос по домашней работе' },
    });
    assert.equal(studentDm.status, 201);

    // 1. Student /start menu shows "Сообщения (4)" badge (3 DM + 1 Group unread)
    await env.sendText(u.student1.tgId, '/start');
    const studentMenu = env.mock.sentMessages.at(-1)!;
    assertCleanBotCopy(studentMenu, 'student menu with unread');
    const studentMenuBtns = (studentMenu.reply_markup?.inline_keyboard || []).flat();
    const studentMsgBtn = studentMenuBtns.find((b) => b.callback_data === 'chat:menu');
    assert.ok(studentMsgBtn, 'student menu must contain chat:menu button');
    assert.equal(studentMsgBtn.text, 'Сообщения (4)');

    // 2. Teacher /start menu shows "Сообщения (1)" badge
    await env.sendText(u.teacherA.tgId, '/start');
    const teacherMenu = env.mock.sentMessages.at(-1)!;
    assertCleanBotCopy(teacherMenu, 'teacher menu with unread');
    const teacherMenuBtns = (teacherMenu.reply_markup?.inline_keyboard || []).flat();
    const teacherMsgBtn = teacherMenuBtns.find((b) => b.callback_data === 'chat:menu');
    assert.ok(teacherMsgBtn, 'teacher menu must contain chat:menu button');
    assert.equal(teacherMsgBtn.text, 'Сообщения (1)');

    // 3. Student runs /messages -> sees DM + Group threads with chat:open and chat:openg buttons
    await env.sendText(u.student1.tgId, '/messages');
    const chatMenuMsg = env.mock.sentMessages.at(-1)!;
    assertCleanBotCopy(chatMenuMsg, '/messages screen');
    assert.ok(chatMenuMsg.text.includes('Иван Петрович'));
    assert.ok(chatMenuMsg.text.includes('Алгебра 9А'));
    const menuBtns = (chatMenuMsg.reply_markup?.inline_keyboard || []).flat();
    assert.ok(menuBtns.some((b) => b.callback_data === `chat:open:${u.teacherA.id}`));
    assert.ok(menuBtns.some((b) => b.callback_data === `chat:openg:${u.groupAId}`));

    // Attach WS socket for teacherA to verify chat:read fires on chat:open
    const teacherSock = createMockSocket();
    env.app.chatHub.join(
      { id: u.teacherA.id, fullName: 'Иван Петрович', role: 'teacher' },
      teacherSock.socket,
    );

    // 4. Student opens DM via chat:open:<teacherAId>
    await env.sendCallback(u.student1.tgId, `chat:open:${u.teacherA.id}`, 55);
    const dmOpenMsg = env.mock.editedMessages.at(-1)!;
    assertCleanBotCopy(dmOpenMsg, 'chat:open screen');
    assert.ok(dmOpenMsg.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!dmOpenMsg.text.includes('<script>'));
    assert.ok(dmOpenMsg.text.includes('Квадратные уравнения'));
    assert.ok(
      dmOpenMsg.text.includes(`${APP_URL}/boards/board-99`),
      'student view must normalize teacher whiteboard link to /boards/<id>',
    );
    assert.ok(
      !dmOpenMsg.text.includes('/teacher/boards/board-99'),
      'student view must never link to /teacher/boards/<id>',
    );
    assert.ok(dmOpenMsg.text.includes(`${APP_URL}/submission/sub-42`));

    // Teacher opening the same DM gets /teacher/boards/<id> and /teacher/submissions/<id>
    await env.sendCallback(u.teacherA.tgId, `chat:open:${u.student1.id}`, 58);
    const teacherDmOpenMsg = env.mock.editedMessages.at(-1)!;
    assertCleanBotCopy(teacherDmOpenMsg, 'teacher chat:open screen');
    assert.ok(
      teacherDmOpenMsg.text.includes(`${APP_URL}/teacher/boards/board-99`),
      'teacher view must normalize whiteboard link to /teacher/boards/<id>',
    );
    assert.ok(
      teacherDmOpenMsg.text.includes(`${APP_URL}/teacher/submissions/sub-42`),
      'teacher view must normalize submission link to /teacher/submissions/<id>',
    );
    const openBtns = (dmOpenMsg.reply_markup?.inline_keyboard || []).flat();
    assert.ok(openBtns.some((b) => b.text === 'Ответить' && b.callback_data === `chat:reply:${u.teacherA.id}`));
    assert.ok(openBtns.some((b) => b.text === 'Обновить' && b.callback_data === `chat:open:${u.teacherA.id}`));
    assert.ok(openBtns.some((b) => b.text === 'Назад к диалогам' && b.callback_data === 'chat:menu'));

    // DM message is now marked read in DB, notifications read, and WS chat:read emitted
    const dmReadRow = (
      await env.sql`SELECT read_at FROM chat_messages WHERE id = ${dm1.json.message.id}`
    )[0];
    assert.ok(dmReadRow.read_at, 'chat:open must mark DM read_at');
    const dmNotifUnread = await env.sql`
      SELECT id FROM notifications
      WHERE user_id = ${u.student1.id} AND kind = 'chat_message' AND read_at IS NULL
    `;
    assert.equal(dmNotifUnread.length, 0, 'chat:open must mark DM notifications read');
    assert.ok(
      teacherSock.events.some((ev) => ev.type === 'chat:read' && ev.scope === 'dm'),
      'chat:open must emit WS chat:read',
    );

    // 5. Student opens Group via chat:openg:<groupAId>
    await env.sendCallback(u.student1.tgId, `chat:openg:${u.groupAId}`, 56);
    const grpOpenMsg = env.mock.editedMessages.at(-1)!;
    assertCleanBotCopy(grpOpenMsg, 'chat:openg screen');
    assert.ok(grpOpenMsg.text.includes('Алгебра 9А'));
    assert.ok(grpOpenMsg.text.includes('Занятие переносится на четверг'));
    const grpOpenBtns = (grpOpenMsg.reply_markup?.inline_keyboard || []).flat();
    assert.ok(
      grpOpenBtns.some((b) => b.text === 'Ответить' && b.callback_data === `chat:replyg:${u.groupAId}`),
    );
    assert.ok(
      grpOpenBtns.some((b) => b.text === 'Обновить' && b.callback_data === `chat:openg:${u.groupAId}`),
    );
    assert.ok(grpOpenBtns.some((b) => b.text === 'Назад к диалогам' && b.callback_data === 'chat:menu'));

    const grpReadRows = await env.sql`
      SELECT last_read_at FROM chat_group_reads
      WHERE group_id = ${u.groupAId} AND user_id = ${u.student1.id}
    `;
    assert.equal(grpReadRows.length, 1, 'chat:openg must update chat_group_reads');

    // Now student /start menu shows plain "Сообщения" with no unread count
    await env.sendText(u.student1.tgId, '/start');
    const studentMenuAfter = env.mock.sentMessages.at(-1)!;
    const msgBtnAfter = (studentMenuAfter.reply_markup?.inline_keyboard || [])
      .flat()
      .find((b) => b.callback_data === 'chat:menu');
    assert.equal(msgBtnAfter?.text, 'Сообщения');
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('RBAC blocks unlinked users and unauthorized DM/group access; /cancel, chat:cancel, and TTL clear pending state', async () => {
  const env = await makeEnv();
  try {
    const u = await env.seedUsers();

    // 1. Unlinked Telegram user cannot trigger chat:reply, chat:replyg, or chat:menu
    await env.sendCallback(999888, `chat:reply:${u.teacherA.id}`, 10);
    assert.equal(env.mock.callbackAnswers.at(-1)?.text, 'Аккаунт не привязан');
    assert.ok(env.mock.sentMessages.at(-1)!.text.includes('не привязан'));

    await env.sendCallback(999888, `chat:menu`, 11);
    assert.equal(env.mock.callbackAnswers.at(-1)?.text, 'Аккаунт не привязан');

    // 2. Unauthorized DM (student1 -> unlinked teacherB) and unauthorized Group (student1 -> groupB) rejected
    await env.sendCallback(u.student1.tgId, `chat:reply:${u.teacherB.id}`, 12);
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);
    assert.ok(env.mock.sentMessages.at(-1)!.text.includes('Нет доступа'));

    await env.sendCallback(u.student1.tgId, `chat:replyg:${u.groupBId}`, 13);
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);
    assert.ok(env.mock.sentMessages.at(-1)!.text.includes('Нет доступа'));

    await env.sendCallback(u.student1.tgId, `chat:openg:${u.groupBId}`, 14);
    assert.ok(env.mock.editedMessages.at(-1)!.text.includes('Чат недоступен'));

    // 3. /cancel clears active pending reply state
    await env.sendCallback(u.student1.tgId, `chat:reply:${u.teacherA.id}`, 15);
    assert.ok(await getPendingChatReplyState(env.sql, u.student1.id));

    await env.sendText(u.student1.tgId, '/cancel');
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);
    const cancelMsg = env.mock.sentMessages.at(-1);
    assertCleanBotCopy(cancelMsg, '/cancel response');
    assert.ok(cancelMsg!.text.includes('отменён'));

    // 4. chat:cancel inline button clears pending state
    await env.sendCallback(u.student1.tgId, `chat:reply:${u.teacherA.id}`, 16);
    assert.ok(await getPendingChatReplyState(env.sql, u.student1.id));
    await env.sendCallback(u.student1.tgId, 'chat:cancel', 17);
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);
    assertCleanBotCopy(env.mock.editedMessages.at(-1), 'chat:cancel response');

    // 5. Expired TTL pending state is ignored and auto-cleaned
    await setPendingChatReplyState(env.sql, u.student1.id, {
      scope: 'dm',
      peerId: u.teacherA.id,
      groupId: null,
      targetName: 'Иван Петрович',
      ttlMs: 1,
    });
    // Force expiresAt into the past deterministically
    await env.sql`
      UPDATE app_settings
      SET value_json = jsonb_set(value_json, '{expiresAt}', to_jsonb('2020-01-01T00:00:00.000Z'::text))
      WHERE key = ${`telegram_chat_reply:${u.student1.id}`}
    `;
    const msgCountBefore = Number((await env.sql`SELECT COUNT(*)::int AS cnt FROM chat_messages`)[0].cnt);
    await env.sendText(u.student1.tgId, 'Это не должно уйти в чат');
    const msgCountAfter = Number((await env.sql`SELECT COUNT(*)::int AS cnt FROM chat_messages`)[0].cnt);
    assert.equal(msgCountAfter, msgCountBefore);
    assert.equal(await getPendingChatReplyState(env.sql, u.student1.id), null);
  } finally {
    await env.cleanup();
  }
}, 30_000);
