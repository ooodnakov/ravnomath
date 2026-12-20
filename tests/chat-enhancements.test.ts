import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import { splitSqlStatements } from '../server/migrate.ts';
import {
  authorizeChatWsRequest,
  matchChatWsPath,
  sanitizeChatContextRef,
  type ChatSocket,
} from '../server/modules/chat.ts';
import type { FetchLike } from '../server/types.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const TG_BOT_TOKEN = '123456:TEST-CHAT-ENHANCEMENTS-BOT-TOKEN';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');

interface TelegramCall {
  url: string;
  body: Record<string, unknown>;
}

interface MockWsClient {
  socket: ChatSocket;
  events: Array<Record<string, unknown>>;
  closed: boolean;
}

function createMockSocket(): MockWsClient {
  const client: MockWsClient = {
    events: [],
    closed: false,
    socket: {
      send(data: string) {
        client.events.push(JSON.parse(data) as Record<string, unknown>);
      },
      close() {
        client.closed = true;
      },
    },
  };
  return client;
}

async function makeEnv(options: { telegramMessageIdStart?: number } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-chat-enh-'));
  const tgCalls: TelegramCall[] = [];
  let nextTgMsgId = options.telegramMessageIdStart ?? 700;

  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('api.telegram.org')) {
      const parsedBody =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      tgCalls.push({ url, body: parsedBody });
      const messageId = nextTgMsgId++;
      return new Response(JSON.stringify({ ok: true, result: { message_id: messageId } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 201 });
  };

  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    telegramBotToken: TG_BOT_TOKEN,
    appUrl: 'https://anymath.example.com',
    fetchImpl,
    uploadDir,
    isDev: false,
  });

  async function req(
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
  ) {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (contentType.includes('application/json')) {
      json = await response.json().catch(() => null);
    }

    return {
      status: response.status,
      json,
      headers: response.headers,
      response,
      cookie: nextCookie,
    };
  }

  async function seedWorld() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@enh.test', password: 'password123', fullName: 'Админ Системы' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    const teacherA = await req('POST', '/api/auth/register', {
      body: {
        email: 'ta@enh.test',
        password: 'password123',
        fullName: 'Мария Петровна',
        inviteCode: tInv.json.code,
      },
    });
    const teacherB = await req('POST', '/api/auth/register', {
      body: {
        email: 'tb@enh.test',
        password: 'password123',
        fullName: 'Олег Сергеевич',
        inviteCode: tInv.json.code,
      },
    });

    const sInvA = await req('POST', '/api/teacher/invites', {
      cookie: teacherA.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    const student1 = await req('POST', '/api/auth/register', {
      body: {
        email: 's1@enh.test',
        password: 'password123',
        fullName: 'Борис Иванов',
        grade: '8 класс',
        inviteCode: sInvA.json.code,
      },
    });
    const student2 = await req('POST', '/api/auth/register', {
      body: {
        email: 's2@enh.test',
        password: 'password123',
        fullName: 'Анна Смирнова',
        grade: '8 класс',
        inviteCode: sInvA.json.code,
      },
    });

    const sInvB = await req('POST', '/api/teacher/invites', {
      cookie: teacherB.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const student3 = await req('POST', '/api/auth/register', {
      body: {
        email: 's3@enh.test',
        password: 'password123',
        fullName: 'Кирилл Новиков',
        grade: '9 класс',
        inviteCode: sInvB.json.code,
      },
    });

    // Create a group for teacherA with student1 and student2
    const grpRes = await req('POST', '/api/teacher/groups', {
      cookie: teacherA.cookie,
      body: {
        title: 'Алгебра 8А',
        description: 'Группа подготовки',
        studentIds: [student1.json.user.id, student2.json.user.id],
      },
    });
    assert.equal(grpRes.status, 201);

    return {
      admin: { id: adminReg.json.user.id as string, cookie: adminReg.cookie, fullName: 'Админ Системы' },
      teacherA: { id: teacherA.json.user.id as string, cookie: teacherA.cookie, fullName: 'Мария Петровна' },
      teacherB: { id: teacherB.json.user.id as string, cookie: teacherB.cookie, fullName: 'Олег Сергеевич' },
      student1: { id: student1.json.user.id as string, cookie: student1.cookie, fullName: 'Борис Иванов' },
      student2: { id: student2.json.user.id as string, cookie: student2.cookie, fullName: 'Анна Смирнова' },
      student3: { id: student3.json.user.id as string, cookie: student3.cookie, fullName: 'Кирилл Новиков' },
      groupId: grpRes.json.group.id as string,
    };
  }

  return {
    db,
    sql,
    app,
    tgCalls,
    req,
    seedWorld,
    cleanup: async () => {
      await app.chatHub.closeAll();
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('0032_chat_enhancements migration is idempotent, mirrored in schema.sql, and enforces scope CHECK', async () => {
  const env = await makeEnv();
  try {
    const { sql, seedWorld } = env;
    const users = await seedWorld();

    const migrationSql = readFileSync(
      path.join(process.cwd(), 'server', 'migrations', '0032_chat_enhancements.sql'),
      'utf8',
    );
    const schemaSql = readFileSync(path.join(process.cwd(), 'scripts', 'schema.sql'), 'utf8');

    for (const marker of [
      'chat_messages_scope_check',
      'idx_chat_messages_group_created_id',
      'chat_group_reads',
      'telegram_chat_message_links',
      'idx_telegram_chat_message_links_user_created',
    ]) {
      assert.ok(migrationSql.includes(marker), `0032 migration missing ${marker}`);
      assert.ok(schemaSql.includes(marker), `scripts/schema.sql missing ${marker}`);
    }

    // Re-running migration statements must remain idempotent
    for (const stmt of splitSqlStatements(migrationSql)) {
      await sql.query!(stmt);
    }

    // Scope CHECK constraint rejects group_id + student_id both set
    let failedBoth = false;
    try {
      await sql`
        INSERT INTO chat_messages (id, teacher_id, student_id, group_id, sender_id, body)
        VALUES ('bad-scope-1', ${users.teacherA.id}, ${users.student1.id}, ${users.groupId}, ${users.teacherA.id}, 'bad')
      `;
    } catch {
      failedBoth = true;
    }
    assert.equal(failedBoth, true);

    // Scope CHECK constraint rejects neither DM nor group
    let failedNeither = false;
    try {
      await sql`
        INSERT INTO chat_messages (id, teacher_id, student_id, group_id, sender_id, body)
        VALUES ('bad-scope-2', NULL, NULL, NULL, ${users.teacherA.id}, 'bad')
      `;
    } catch {
      failedNeither = true;
    }
    assert.equal(failedNeither, true);
  } finally {
    await env.cleanup();
  }
});

test('group chat RBAC, attachments with PDF CSP, context refs, mentions, and read-sync with notifications', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedWorld } = env;
    const u = await seedWorld();

    // Threads include groupThreads for members, owner, and admin — NOT outsiders
    const tAThreads = await req('GET', '/api/chat/threads', { cookie: u.teacherA.cookie });
    assert.equal(tAThreads.status, 200);
    assert.equal(tAThreads.json.groupThreads.length, 1);
    assert.equal(tAThreads.json.groupThreads[0].groupId, u.groupId);
    assert.equal(tAThreads.json.groupThreads[0].memberCount, 2);

    const s1Threads = await req('GET', '/api/chat/threads', { cookie: u.student1.cookie });
    assert.equal(s1Threads.json.groupThreads.length, 1);
    assert.equal(s1Threads.json.groupThreads[0].groupName, 'Алгебра 8А');

    const s3Threads = await req('GET', '/api/chat/threads', { cookie: u.student3.cookie });
    assert.equal(s3Threads.json.groupThreads.length, 0);

    const tBThreads = await req('GET', '/api/chat/threads', { cookie: u.teacherB.cookie });
    assert.equal(tBThreads.json.groupThreads.length, 0);

    const adminThreads = await req('GET', '/api/chat/threads', { cookie: u.admin.cookie });
    assert.equal(adminThreads.json.groupThreads.length, 1);

    // Outsiders blocked from reading or posting in group
    const s3Get = await req('GET', `/api/chat/messages?groupId=${encodeURIComponent(u.groupId)}`, {
      cookie: u.student3.cookie,
    });
    assert.equal(s3Get.status, 403);
    const tBPost = await req('POST', '/api/chat/messages', {
      cookie: u.teacherB.cookie,
      body: { groupId: u.groupId, body: 'Чужой преподаватель' },
    });
    assert.equal(tBPost.status, 403);

    // Unsafe contextRef URLs are rejected
    assert.equal(
      sanitizeChatContextRef({ type: 'lesson', id: 'l1', slug: 'l1', title: 'Урок', url: 'javascript:alert(1)' }).ok,
      false,
    );
    assert.equal(
      sanitizeChatContextRef({ type: 'lesson', id: 'l1', slug: 'l1', title: 'Урок', url: 'https://evil.test/x' }).ok,
      false,
    );
    assert.equal(
      sanitizeChatContextRef({ type: 'lesson', id: 'l1', slug: 'l1', title: 'Урок', url: '//evil.test/x' }).ok,
      false,
    );

    const badCtxRes = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: {
        groupId: u.groupId,
        body: '',
        contextRef: { type: 'whiteboard', id: 'b1', title: 'Доска', url: 'https://bad.example' },
      },
    });
    assert.equal(badCtxRes.status, 400);

    // ContextRef-only message (empty body) with mentions in group chat
    const ctxSend = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: {
        groupId: u.groupId,
        body: '',
        contextRef: {
          type: 'lesson',
          id: 'quad-eq',
          slug: 'quad-eq',
          title: 'Квадратные уравнения',
          topic: 'Алгебра',
          url: '/notes/quad-eq',
        },
        mentions: [
          { userId: u.student1.id, fullName: 'Поддельное имя' },
          { userId: u.student3.id, fullName: 'Чужой ученик' },
        ],
      },
    });
    assert.equal(ctxSend.status, 201);
    assert.equal(ctxSend.json.message.groupId, u.groupId);
    assert.equal(ctxSend.json.message.studentId, null);
    assert.equal(ctxSend.json.message.contextRef.type, 'lesson');
    assert.equal(ctxSend.json.message.contextRef.url, '/notes/quad-eq');
    // Canonical name from DB, and unlinked student3 filtered out!
    assert.deepEqual(ctxSend.json.message.mentions, [
      { userId: u.student1.id, fullName: 'Борис Иванов' },
    ]);

    // Student1 sends a group reply with a PDF attachment
    const form = new FormData();
    form.set('groupId', u.groupId);
    form.set('body', 'Вот решение в PDF');
    form.set('replyToId', ctxSend.json.message.id);
    form.append('files', new File([TINY_PDF], 'solution.pdf', { type: 'application/pdf' }));
    const pdfSend = await req('POST', '/api/chat/messages', {
      cookie: u.student1.cookie,
      formData: form,
    });
    assert.equal(pdfSend.status, 201);
    assert.equal(pdfSend.json.message.replyToId, ctxSend.json.message.id);
    assert.equal(pdfSend.json.message.attachments.length, 1);

    const attUrl = pdfSend.json.message.attachments[0].url as string;
    // Group member student2 can download PDF with strict CSP
    const s2File = await req('GET', attUrl, { cookie: u.student2.cookie });
    assert.equal(s2File.status, 200);
    assert.equal(s2File.headers.get('content-security-policy'), "default-src 'none'; sandbox");

    // Outsider student3 is forbidden from downloading group attachment
    const s3File = await req('GET', attUrl, { cookie: u.student3.cookie });
    assert.equal(s3File.status, 403);

    // Student2 has 2 unread group messages and 2 unread group_chat_message notifications
    const s2UnreadBefore = await req('GET', '/api/chat/unread', { cookie: u.student2.cookie });
    assert.equal(s2UnreadBefore.json.unreadTotal, 2);

    const s2NotifsBefore = await sql`
      SELECT id, kind, read_at FROM notifications
      WHERE user_id = ${u.student2.id} AND kind = 'group_chat_message'
    `;
    assert.equal(s2NotifsBefore.length, 2);
    assert.ok(s2NotifsBefore.every((n) => n.read_at === null));

    // Marking group read clears group unread AND marks matching notifications read
    const markRead = await req('POST', '/api/chat/read', {
      cookie: u.student2.cookie,
      body: { groupId: u.groupId },
    });
    assert.equal(markRead.status, 200);
    assert.equal(markRead.json.markedCount, 2);
    assert.equal(markRead.json.unreadTotal, 0);

    const s2NotifsAfter = await sql`
      SELECT id, read_at FROM notifications
      WHERE user_id = ${u.student2.id} AND kind = 'group_chat_message'
    `;
    assert.ok(s2NotifsAfter.every((n) => n.read_at !== null));

    // Group messages endpoint returns group metadata and messages
    const grpMsgs = await req('GET', `/api/chat/messages?groupId=${encodeURIComponent(u.groupId)}`, {
      cookie: u.student2.cookie,
    });
    assert.equal(grpMsgs.status, 200);
    assert.equal(grpMsgs.json.peer, null);
    assert.equal(grpMsgs.json.group.id, u.groupId);
    assert.equal(grpMsgs.json.group.members.length, 2);
    assert.equal(grpMsgs.json.messages.length, 2);
  } finally {
    await env.cleanup();
  }
});

test('group broadcast sends isolated DMs with separate attachment keys and enforces RBAC', async () => {
  const env = await makeEnv();
  try {
    const { req, seedWorld } = env;
    const u = await seedWorld();

    // Student and other teacher cannot broadcast
    const s1Forbidden = await req('POST', `/api/chat/groups/${encodeURIComponent(u.groupId)}/broadcast`, {
      cookie: u.student1.cookie,
      body: { body: 'Попытка' },
    });
    assert.equal(s1Forbidden.status, 403);

    const tBForbidden = await req('POST', `/api/chat/groups/${encodeURIComponent(u.groupId)}/broadcast`, {
      cookie: u.teacherB.cookie,
      body: { body: 'Попытка' },
    });
    assert.equal(tBForbidden.status, 403);

    // Multipart broadcast with file + contextRef
    const form = new FormData();
    form.set('body', 'Повторите формулы к завтрашнему занятию');
    form.set(
      'contextRef',
      JSON.stringify({
        type: 'lesson',
        id: 'formulas',
        slug: 'formulas',
        title: 'Формулы сокращённого умножения',
        url: '/notes/formulas',
      }),
    );
    form.append('files', new File([TINY_PNG], 'sheet.png', { type: 'image/png' }));

    const bc = await req('POST', `/api/chat/groups/${encodeURIComponent(u.groupId)}/broadcast`, {
      cookie: u.teacherA.cookie,
      formData: form,
    });
    assert.equal(bc.status, 201);
    assert.equal(bc.json.ok, true);
    assert.equal(bc.json.groupId, u.groupId);
    assert.equal(bc.json.sentCount, 2);
    assert.equal(bc.json.messageIds.length, 2);

    // Both students got individual DM messages
    const s1Msgs = await req('GET', `/api/chat/messages?peerId=${encodeURIComponent(u.teacherA.id)}`, {
      cookie: u.student1.cookie,
    });
    const s2Msgs = await req('GET', `/api/chat/messages?peerId=${encodeURIComponent(u.teacherA.id)}`, {
      cookie: u.student2.cookie,
    });
    assert.equal(s1Msgs.json.messages.length, 1);
    assert.equal(s2Msgs.json.messages.length, 1);
    assert.equal(s1Msgs.json.messages[0].groupId, null);
    assert.equal(s1Msgs.json.messages[0].contextRef.title, 'Формулы сокращённого умножения');

    // Deleting student1's broadcast DM must NOT delete student2's stored attachment
    const delRes = await req('DELETE', `/api/chat/messages/${encodeURIComponent(s1Msgs.json.messages[0].id)}`, {
      cookie: u.teacherA.cookie,
    });
    assert.equal(delRes.status, 200);

    const s2AttUrl = s2Msgs.json.messages[0].attachments[0].url as string;
    const s2FileRes = await req('GET', s2AttUrl, { cookie: u.student2.cookie });
    assert.equal(s2FileRes.status, 200);
  } finally {
    await env.cleanup();
  }
});

test('smart notifications: messages pref gating, delayed Telegram suppression, inline Reply button, and WS focus', async () => {
  const env = await makeEnv({ telegramMessageIdStart: 880 });
  const prevDelayEnv = process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC;
  try {
    const { req, sql, app, tgCalls, seedWorld } = env;
    const u = await seedWorld();

    // Link Telegram IDs to student1 and student2
    await sql`UPDATE users SET telegram_id = '111001' WHERE id = ${u.student1.id}`;
    await sql`UPDATE users SET telegram_id = '111002' WHERE id = ${u.student2.id}`;

    // 1. Delayed Telegram notification when TELEGRAM_CHAT_NOTIFY_DELAY_SEC=30
    process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC = '30';
    const dm1 = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Проверь задачу 5' },
    });
    assert.equal(dm1.status, 201);

    // Job is scheduled in the future -> processNext() does NOT claim it yet
    const claimedEarly = await app.deps.jobs.processNext();
    assert.equal(claimedEarly, null);
    assert.equal(tgCalls.length, 0);

    // Mark DM read BEFORE job runs -> then make job due -> Telegram is suppressed!
    await req('POST', '/api/chat/read', {
      cookie: u.student1.cookie,
      body: { peerId: u.teacherA.id },
    });
    await sql`UPDATE jobs SET run_at = now() - interval '1 second' WHERE queue = 'telegram_notify'`;
    await app.deps.jobs.processNext();
    assert.equal(tgCalls.length, 0, 'Already-read DM must suppress Telegram notification');

    // 2. Unread DM fires Telegram with inline Reply + URL buttons and stores telegram_chat_message_links
    process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC = '0';
    const dm2 = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Второе сообщение' },
    });
    assert.equal(dm2.status, 201);
    await app.deps.jobs.processNext();
    assert.equal(tgCalls.length, 1);

    const sentPayload = tgCalls[0].body;
    assert.equal(sentPayload.chat_id, '111001');
    const markup = sentPayload.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
    };
    assert.equal(markup.inline_keyboard[0].length, 2);
    assert.equal(markup.inline_keyboard[0][0].text, 'Ответить');
    assert.equal(markup.inline_keyboard[0][0].callback_data, `chat:reply:${u.teacherA.id}`);
    assert.equal(markup.inline_keyboard[0][1].text, 'Открыть диалог');
    assert.ok(markup.inline_keyboard[0][1].url?.includes(`/messages?peer=${encodeURIComponent(u.teacherA.id)}`));

    const links = await sql`
      SELECT telegram_chat_id, telegram_message_id, user_id, peer_id, group_id, chat_message_id
      FROM telegram_chat_message_links
    `;
    assert.equal(links.length, 1);
    assert.equal(links[0].telegram_chat_id, '111001');
    assert.equal(Number(links[0].telegram_message_id), 880);
    assert.equal(links[0].user_id, u.student1.id);
    assert.equal(links[0].peer_id, u.teacherA.id);
    assert.equal(links[0].group_id, null);
    assert.equal(links[0].chat_message_id, dm2.json.message.id);

    // 3. Group message Telegram notification uses chat:replyg:<groupId> and suppresses when group is read
    const gm1 = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { groupId: u.groupId, body: 'Объявление группе' },
    });
    assert.equal(gm1.status, 201);
    // student2 reads group before worker runs
    await req('POST', '/api/chat/read', {
      cookie: u.student2.cookie,
      body: { groupId: u.groupId },
    });
    while (await app.deps.jobs.processNext()) {
      // drain
    }
    // Only student1 should receive Telegram (student2 already read the group)
    assert.equal(tgCalls.length, 2);
    assert.equal(tgCalls[1].body.chat_id, '111001');
    const grpMarkup = tgCalls[1].body.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
    };
    assert.equal(grpMarkup.inline_keyboard[0][0].callback_data, `chat:replyg:${u.groupId}`);

    // 4. Active WS focus suppresses enqueueing Web Push & Telegram completely
    const s1Sock = createMockSocket();
    const s1Meta = app.chatHub.join(
      { id: u.student1.id, fullName: u.student1.fullName, role: 'student' },
      s1Sock.socket,
    );
    app.chatHub.handleMessage(s1Meta, JSON.stringify({ type: 'focus', scope: 'dm', id: u.teacherA.id }));
    assert.equal(app.chatHub.isUserViewingConversation(u.student1.id, 'dm', u.teacherA.id), true);

    const dm3 = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Читаешь прямо сейчас' },
    });
    assert.equal(dm3.status, 201);
    const queuedAfterFocus = await sql`
      SELECT id FROM jobs
      WHERE queue IN ('telegram_notify', 'web_push')
        AND status = 'pending'
    `;
    assert.equal(queuedAfterFocus.length, 0);

    // WS received chat:message and chat:unread
    assert.ok(s1Sock.events.some((e) => e.type === 'chat:message'));
    assert.ok(s1Sock.events.some((e) => e.type === 'chat:unread'));

    // Blur clears focus
    app.chatHub.handleMessage(s1Meta, JSON.stringify({ type: 'blur' }));
    assert.equal(app.chatHub.isUserViewingConversation(u.student1.id, 'dm', u.teacherA.id), false);

    // 5. Notification prefs `messages: false` blocks telegram_notify
    const patchPrefs = await req('PATCH', '/api/me/notification-prefs', {
      cookie: u.student1.cookie,
      body: { messages: false },
    });
    assert.equal(patchPrefs.status, 200);
    assert.equal(patchPrefs.json.notificationPrefs.messages, false);

    await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Без пуша и телеграма' },
    });
    while (await app.deps.jobs.processNext()) {
      // drain
    }
    assert.equal(tgCalls.length, 2, 'messages=false must block Telegram notification');
  } finally {
    if (prevDelayEnv === undefined) {
      delete process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC;
    } else {
      process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC = prevDelayEnv;
    }
    await env.cleanup();
  }
});

test('WebSocket hub handles auth, ping/pong, RBAC typing, and emits edited/deleted/reaction/read events', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, app, seedWorld } = env;
    const u = await seedWorld();

    assert.equal(matchChatWsPath('/api/chat/ws'), true);
    assert.equal(matchChatWsPath('/api/whiteboards/123/ws'), false);

    const anonAuth = await authorizeChatWsRequest(sql, null);
    assert.equal(anonAuth.ok, false);
    const validAuth = await authorizeChatWsRequest(sql, u.student1.cookie);
    assert.equal(validAuth.ok, true);
    if (validAuth.ok) assert.equal(validAuth.user.id, u.student1.id);

    const tSock = createMockSocket();
    const s1Sock = createMockSocket();
    const s3Sock = createMockSocket();

    const tMeta = app.chatHub.join(
      { id: u.teacherA.id, fullName: u.teacherA.fullName, role: 'teacher' },
      tSock.socket,
    );
    const s1Meta = app.chatHub.join(
      { id: u.student1.id, fullName: u.student1.fullName, role: 'student' },
      s1Sock.socket,
    );
    const s3Meta = app.chatHub.join(
      { id: u.student3.id, fullName: u.student3.fullName, role: 'student' },
      s3Sock.socket,
    );

    // Ping -> pong
    app.chatHub.handleMessage(tMeta, JSON.stringify({ type: 'ping' }));
    assert.ok(tSock.events.some((e) => e.type === 'pong'));

    // Typing from student1 to teacherA delivers chat:typing to teacherA
    app.chatHub.handleMessage(s1Meta, JSON.stringify({ type: 'typing', scope: 'dm', id: u.teacherA.id }));
    // Typing from unlinked student3 to teacherA is blocked
    app.chatHub.handleMessage(s3Meta, JSON.stringify({ type: 'typing', scope: 'dm', id: u.teacherA.id }));
    await new Promise((r) => setTimeout(r, 40));

    const typingEvents = tSock.events.filter((e) => e.type === 'chat:typing');
    assert.equal(typingEvents.length, 1);
    assert.equal(typingEvents[0].userId, u.student1.id);

    // Send, react, edit, read, delete emit corresponding WS events
    const sent = await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Исходный текст' },
    });
    const msgId = sent.json.message.id as string;

    await req('POST', `/api/chat/messages/${encodeURIComponent(msgId)}/reactions`, {
      cookie: u.student1.cookie,
      body: { reaction: 'like' },
    });
    await req('PATCH', `/api/chat/messages/${encodeURIComponent(msgId)}`, {
      cookie: u.teacherA.cookie,
      body: { body: 'Обновлённый текст' },
    });
    await req('POST', '/api/chat/read', {
      cookie: u.student1.cookie,
      body: { peerId: u.teacherA.id },
    });
    await req('DELETE', `/api/chat/messages/${encodeURIComponent(msgId)}`, {
      cookie: u.teacherA.cookie,
    });

    const s1EditedEv = s1Sock.events.find((e) => e.type === 'chat:edited') as {
      message: { reactions: Array<{ reaction: string; reactedByMe: boolean }> };
    };
    const tEditedEv = tSock.events.find((e) => e.type === 'chat:edited') as {
      message: { reactions: Array<{ reaction: string; reactedByMe: boolean }> };
    };
    assert.ok(s1EditedEv);
    assert.ok(tEditedEv);
    assert.equal(s1EditedEv.message.reactions[0].reactedByMe, true);
    assert.equal(tEditedEv.message.reactions[0].reactedByMe, false);
    assert.ok(s1Sock.events.some((e) => e.type === 'chat:deleted'));
    assert.ok(tSock.events.some((e) => e.type === 'chat:read'));

    // Reaction event carries accurate reactedByMe per recipient!
    const s1ReactEv = s1Sock.events.find((e) => e.type === 'chat:reaction') as {
      reactions: Array<{ reaction: string; reactedByMe: boolean }>;
    };
    const tReactEv = tSock.events.find((e) => e.type === 'chat:reaction') as {
      reactions: Array<{ reaction: string; reactedByMe: boolean }>;
    };
    assert.equal(s1ReactEv.reactions[0].reactedByMe, true);
    assert.equal(tReactEv.reactions[0].reactedByMe, false);

    app.chatHub.leave(tMeta);
    app.chatHub.leave(s1Meta);
    app.chatHub.leave(s3Meta);
    assert.equal(app.chatHub.getConnectedUserCount(), 0);
  } finally {
    await env.cleanup();
  }
});

test('composer-entities, mention-candidates, and chat search enforce strict RBAC', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedWorld } = env;
    const u = await seedWorld();

    // Seed lesson, regular assignment, exam variant assignment, and whiteboard
    await sql`
      INSERT INTO notes (id, title, topic, summary, content, is_public, created_by)
      VALUES ('lesson-quad', 'Квадратные уравнения', 'Алгебра', 'Кратко', 'Текст урока', true, ${u.teacherA.id})
    `;
    await sql`
      INSERT INTO homework (id, title, data, created_by)
      VALUES (
        'hw-1',
        'Домашняя работа 1',
        ${JSON.stringify({ title: 'Домашняя работа 1', questions: [] })}::jsonb,
        ${u.teacherA.id}
      )
    `;
    await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, status)
      VALUES ('asgn-s1', ${u.student1.id}, 'hw-1', ${u.teacherA.id}, 'todo')
    `;
    await sql`
      INSERT INTO homework (id, title, data, created_by)
      VALUES (
        'prac-exam-abc123',
        'ОГЭ по математике · Вариант 1',
        ${JSON.stringify({ title: 'ОГЭ по математике · Вариант 1', questions: [], examMeta: { exam: 'oge' } })}::jsonb,
        ${u.student1.id}
      )
    `;
    await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, status)
      VALUES ('exam-s1', ${u.student1.id}, 'prac-exam-abc123', NULL, 'todo')
    `;
    await sql`
      INSERT INTO whiteboards (id, title, owner_id, teacher_id, student_id)
      VALUES ('wb-s1', 'Разбор параболы', ${u.teacherA.id}, ${u.teacherA.id}, ${u.student1.id})
    `;
    const groupBoardId = `group-${u.groupId}`;
    await sql`
      INSERT INTO whiteboards (id, title, owner_id, teacher_id, student_id)
      VALUES (${groupBoardId}, 'Общая доска 8А', ${u.teacherA.id}, ${u.teacherA.id}, NULL)
    `;

    // Student1 sees all 4 entity types including group whiteboard
    const s1Entities = await req('GET', '/api/chat/composer-entities?type=all&limit=20', {
      cookie: u.student1.cookie,
    });
    assert.equal(s1Entities.status, 200);
    const types = new Set((s1Entities.json.items as Array<{ type: string }>).map((i) => i.type));
    assert.ok(types.has('lesson'));
    assert.ok(types.has('assignment'));
    assert.ok(types.has('exam_variant'));
    assert.ok(types.has('whiteboard'));

    // Student2 sees shared group whiteboard, NOT student1's private assignment/exam/whiteboard
    const s2Entities = await req('GET', '/api/chat/composer-entities?type=all&limit=20', {
      cookie: u.student2.cookie,
    });
    const s2Ids = new Set((s2Entities.json.items as Array<{ id: string }>).map((i) => i.id));
    assert.ok(s2Ids.has('lesson-quad'));
    assert.ok(s2Ids.has(groupBoardId));
    assert.equal(s2Ids.has('asgn-s1'), false);
    assert.equal(s2Ids.has('exam-s1'), false);
    assert.equal(s2Ids.has('wb-s1'), false);

    // Student3 (not in group) does NOT see group whiteboard
    const s3Boards = await req('GET', '/api/chat/composer-entities?type=whiteboard&limit=20', {
      cookie: u.student3.cookie,
    });
    const s3BoardIds = new Set((s3Boards.json.items as Array<{ id: string }>).map((i) => i.id));
    assert.equal(s3BoardIds.has(groupBoardId), false);

    // Mention candidates in group chat mark group members inCurrentChat: true
    const candidates = await req(
      'GET',
      `/api/chat/mention-candidates?groupId=${encodeURIComponent(u.groupId)}`,
      { cookie: u.teacherA.cookie },
    );
    assert.equal(candidates.status, 200);
    assert.equal(candidates.json.people.length, 2);
    assert.ok(candidates.json.people.every((p: { inCurrentChat: boolean }) => p.inCurrentChat));

    // Student3 mention candidates only contain teacherB
    const s3Candidates = await req('GET', '/api/chat/mention-candidates', {
      cookie: u.student3.cookie,
    });
    assert.equal(s3Candidates.json.people.length, 1);
    assert.equal(s3Candidates.json.people[0].id, u.teacherB.id);

    // Chat search across DM + group with RBAC
    await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { peerId: u.student1.id, body: 'Дискриминант равен нулю' },
    });
    await req('POST', '/api/chat/messages', {
      cookie: u.teacherA.cookie,
      body: { groupId: u.groupId, body: 'Теорема Виета для всех' },
    });

    const s1Search = await req('GET', '/api/chat/search?q=Виета', { cookie: u.student1.cookie });
    assert.equal(s1Search.status, 200);
    assert.equal(s1Search.json.messages.length, 1);
    assert.equal(s1Search.json.messages[0].groupId, u.groupId);

    const s3Search = await req('GET', '/api/chat/search?q=Виета', { cookie: u.student3.cookie });
    assert.equal(s3Search.status, 200);
    assert.equal(s3Search.json.messages.length, 0);

    const s2SearchDm = await req('GET', '/api/chat/search?q=Дискриминант', { cookie: u.student2.cookie });
    assert.equal(s2SearchDm.json.messages.length, 0);
  } finally {
    await env.cleanup();
  }
});

test('refactored MCP chat tools support group_id, photo-only send, nextCursor, search_chat_messages, notifications & WS', async () => {
  const env = await makeEnv();
  try {
    const { sql, app, seedWorld } = env;
    const u = await seedWorld();

    const s1Sock = createMockSocket();
    app.chatHub.join(
      { id: u.student1.id, fullName: u.student1.fullName, role: 'student' },
      s1Sock.socket,
    );

    const teacherServer = createMcpServer({
      sql,
      key: TUTOR_SECRET,
      storage: app.deps.storage,
      jobs: app.deps.jobs,
      mcpActor: { role: 'teacher', userId: u.teacherA.id, authType: 'mcp_token' },
    });
    const studentServer = createMcpServer({
      sql,
      key: TUTOR_SECRET,
      storage: app.deps.storage,
      jobs: app.deps.jobs,
      mcpActor: { role: 'student', userId: u.student1.id, authType: 'mcp_token' },
    });

    const [tClientTx, tServerTx] = InMemoryTransport.createLinkedPair();
    const [sClientTx, sServerTx] = InMemoryTransport.createLinkedPair();
    await teacherServer.connect(tServerTx);
    await studentServer.connect(sServerTx);
    const tClient = new Client({ name: 't-test', version: '1.0.0' });
    const sClient = new Client({ name: 's-test', version: '1.0.0' });
    await tClient.connect(tClientTx);
    await sClient.connect(sClientTx);

    try {
      // 1. Photo-only send to group chat via MCP
      const sendPhotoOnly = await tClient.callTool({
        name: 'send_chat_message',
        arguments: {
          group_id: u.groupId,
          photos: [{ data_base64: TINY_PNG.toString('base64'), name: 'diagram.png' }],
        },
      });
      assert.equal(sendPhotoOnly.isError, undefined);
      const sentMsg = (sendPhotoOnly.structuredContent as { message: { id: string; groupId: string; attachments: Array<{ id: string }> } }).message;
      assert.equal(sentMsg.groupId, u.groupId);
      assert.equal(sentMsg.attachments.length, 1);

      // WS received MCP message!
      assert.ok(s1Sock.events.some((e) => e.type === 'chat:message'));

      // Notification was created for student1!
      const notifs = await sql`
        SELECT id FROM notifications WHERE user_id = ${u.student1.id} AND kind = 'group_chat_message'
      `;
      assert.equal(notifs.length, 1);

      // 2. Student reads group attachment via MCP
      const attRes = await sClient.callTool({
        name: 'get_chat_attachment',
        arguments: { attachment_id: sentMsg.attachments[0].id },
      });
      assert.equal(attRes.isError, undefined);
      assert.equal((attRes.structuredContent as { imageIncluded: boolean }).imageIncluded, true);

      // 3. Send second group message & paginate with nextCursor
      await tClient.callTool({
        name: 'send_chat_message',
        arguments: { group_id: u.groupId, body: 'Интеграл по отрезку' },
      });

      const page1 = await sClient.callTool({
        name: 'get_chat_messages',
        arguments: { group_id: u.groupId, limit: 1 },
      });
      const p1Data = page1.structuredContent as {
        messages: Array<{ body: string }>;
        hasMore: boolean;
        nextCursor: string | null;
      };
      assert.equal(p1Data.messages.length, 1);
      assert.equal(p1Data.messages[0].body, 'Интеграл по отрезку');
      assert.equal(p1Data.hasMore, true);
      assert.ok(p1Data.nextCursor);

      const page2 = await sClient.callTool({
        name: 'get_chat_messages',
        arguments: { group_id: u.groupId, before: p1Data.nextCursor!, limit: 1 },
      });
      const p2Data = page2.structuredContent as { messages: Array<{ id: string }>; hasMore: boolean };
      assert.equal(p2Data.messages.length, 1);
      assert.equal(p2Data.messages[0].id, sentMsg.id);
      assert.equal(p2Data.hasMore, false);

      // 4. search_chat_messages via MCP
      const searchRes = await sClient.callTool({
        name: 'search_chat_messages',
        arguments: { query: 'Интеграл' },
      });
      assert.equal(searchRes.isError, undefined);
      assert.equal((searchRes.structuredContent as { count: number }).count, 1);

      // 5. mark_chat_read with group_id marks unread = 0 and notifications read
      const markRes = await sClient.callTool({
        name: 'mark_chat_read',
        arguments: { group_id: u.groupId },
      });
      assert.equal(markRes.isError, undefined);
      assert.equal((markRes.structuredContent as { unreadTotal: number }).unreadTotal, 0);

      const unreadNotifs = await sql`
        SELECT id FROM notifications
        WHERE user_id = ${u.student1.id} AND kind = 'group_chat_message' AND read_at IS NULL
      `;
      assert.equal(unreadNotifs.length, 0);
    } finally {
      await tClient.close();
      await sClient.close();
    }
  } finally {
    await env.cleanup();
  }
});
