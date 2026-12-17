import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { splitSqlStatements } from '../server/migrate.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface ReqOptions {
  body?: unknown;
  rawBody?: string;
  cookie?: string;
  bearer?: string;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

interface SeededUsers {
  admin: { id: string; cookie: string; fullName: string };
  teacherA: { id: string; cookie: string; fullName: string };
  teacherB: { id: string; cookie: string; fullName: string };
  student1: { id: string; cookie: string; fullName: string };
  student2: { id: string; cookie: string; fullName: string };
  student3: { id: string; cookie: string; fullName: string };
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-chat-'));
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
    { body = undefined, rawBody = undefined, cookie = '', bearer = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    if (body !== undefined || rawBody !== undefined) {
      headers.set('Content-Type', 'application/json');
    }
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookieHeader);
    const nextCookie = sessionMatch ? sessionMatch[1] : cookie;

    const contentType = response.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null;
    if (contentType.includes('application/json')) {
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    }

    return {
      status: response.status,
      json,
      cookie: nextCookie,
    };
  }

  async function seedUsers(): Promise<SeededUsers> {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@chat.test', password: 'password123', fullName: 'Администратор Чата' },
    });
    assert.equal(adminReg.status, 201);

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(teacherInv.status, 201);

    const tAReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherA@chat.test',
        password: 'password123',
        fullName: 'Мария Петровна',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(tAReg.status, 201);

    const tBReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherB@chat.test',
        password: 'password123',
        fullName: 'Олег Сергеевич',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(tBReg.status, 201);

    const sInvA = await req('POST', '/api/teacher/invites', {
      cookie: tAReg.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(sInvA.status, 201);

    const s1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@chat.test',
        password: 'password123',
        fullName: 'Борис Иванов',
        grade: '8 класс',
        inviteCode: sInvA.json.code,
      },
    });
    assert.equal(s1Reg.status, 201);

    const s2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@chat.test',
        password: 'password123',
        fullName: 'Анна Смирнова',
        grade: '7 класс',
        inviteCode: sInvA.json.code,
      },
    });
    assert.equal(s2Reg.status, 201);

    const sInvB = await req('POST', '/api/teacher/invites', {
      cookie: tBReg.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(sInvB.status, 201);

    const s3Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student3@chat.test',
        password: 'password123',
        fullName: 'Виктор Петров',
        grade: '9 класс',
        inviteCode: sInvB.json.code,
      },
    });
    assert.equal(s3Reg.status, 201);

    return {
      admin: {
        id: adminReg.json.user.id,
        cookie: adminReg.cookie,
        fullName: adminReg.json.user.fullName,
      },
      teacherA: {
        id: tAReg.json.user.id,
        cookie: tAReg.cookie,
        fullName: tAReg.json.user.fullName,
      },
      teacherB: {
        id: tBReg.json.user.id,
        cookie: tBReg.cookie,
        fullName: tBReg.json.user.fullName,
      },
      student1: {
        id: s1Reg.json.user.id,
        cookie: s1Reg.cookie,
        fullName: s1Reg.json.user.fullName,
      },
      student2: {
        id: s2Reg.json.user.id,
        cookie: s2Reg.cookie,
        fullName: s2Reg.json.user.fullName,
      },
      student3: {
        id: s3Reg.json.user.id,
        cookie: s3Reg.cookie,
        fullName: s3Reg.json.user.fullName,
      },
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { app, sql, req, seedUsers, cleanup };
}

test('0024_direct_chat migration is idempotent and mirrored in scripts/schema.sql', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const migrationPath = path.resolve(import.meta.dir, '../server/migrations/0024_direct_chat.sql');
    const migrationSql = readFileSync(migrationPath, 'utf8');
    const statements = splitSqlStatements(migrationSql);
    assert.ok(statements.length >= 4);

    // Re-running every statement must be idempotent
    for (const stmt of statements) {
      await sql.query!(stmt, []);
    }

    const indexes = await sql<{ indexname: string }>`
      SELECT indexname
      FROM pg_indexes
      WHERE tablename = 'chat_messages'
    `;
    const indexNames = new Set(indexes.map((r) => r.indexname));
    assert.ok(indexNames.has('idx_chat_messages_pair_created'));
    assert.ok(indexNames.has('idx_chat_messages_unread_student'));
    assert.ok(indexNames.has('idx_chat_messages_unread_teacher'));

    const schemaSql = readFileSync(path.resolve(import.meta.dir, '../scripts/schema.sql'), 'utf8');
    assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS chat_messages'));
    assert.ok(schemaSql.includes('idx_chat_messages_pair_created'));
    assert.ok(schemaSql.includes('idx_chat_messages_unread_student'));
    assert.ok(schemaSql.includes('idx_chat_messages_unread_teacher'));
  } finally {
    await db.close();
  }
});

test('chat routes require authentication on all endpoints', async () => {
  const env = await makeEnv();
  try {
    const { req } = env;

    const r1 = await req('GET', '/api/chat/threads');
    assert.equal(r1.status, 401);

    const r2 = await req('GET', '/api/chat/unread');
    assert.equal(r2.status, 401);

    const r3 = await req('GET', '/api/chat/messages?peerId=some-id');
    assert.equal(r3.status, 401);

    const r4 = await req('POST', '/api/chat/messages', {
      body: { peerId: 'some-id', body: 'Привет' },
    });
    assert.equal(r4.status, 401);

    const r5 = await req('POST', '/api/chat/read', {
      body: { peerId: 'some-id' },
    });
    assert.equal(r5.status, 401);
  } finally {
    await env.cleanup();
  }
});

test('threads include zero-message peers, sort by lastMessageAt DESC NULLS LAST then peerName ASC, and create notifications + telegram jobs', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedUsers } = env;
    const { teacherA, student1, student2 } = await seedUsers();

    // 1. Before any messages, Teacher A sees both linked students sorted alphabetically by peerName
    const initialTeacherThreads = await req('GET', '/api/chat/threads', { cookie: teacherA.cookie });
    assert.equal(initialTeacherThreads.status, 200);
    assert.equal(initialTeacherThreads.json.unreadTotal, 0);
    assert.equal(initialTeacherThreads.json.threads.length, 2);
    assert.deepEqual(
      initialTeacherThreads.json.threads.map((t: { peerId: string }) => t.peerId),
      [student2.id, student1.id], // Анна Смирнова < Борис Иванов
    );
    assert.deepEqual(initialTeacherThreads.json.threads[0], {
      peerId: student2.id,
      teacherId: teacherA.id,
      studentId: student2.id,
      peerName: 'Анна Смирнова',
      peerRole: 'student',
      peerGrade: '7 класс',
      lastMessageId: null,
      lastMessageBody: null,
      lastMessageSenderId: null,
      lastMessageAt: null,
      lastMessageAttachmentCount: 0,
      unreadCount: 0,
    });

    // Student 1 sees Teacher A with 0 messages
    const initialStudentThreads = await req('GET', '/api/chat/threads', { cookie: student1.cookie });
    assert.equal(initialStudentThreads.status, 200);
    assert.equal(initialStudentThreads.json.unreadTotal, 0);
    assert.equal(initialStudentThreads.json.threads.length, 1);
    assert.equal(initialStudentThreads.json.threads[0].peerId, teacherA.id);
    assert.equal(initialStudentThreads.json.threads[0].peerRole, 'teacher');
    assert.equal(initialStudentThreads.json.threads[0].lastMessageId, null);

    // Link Telegram on Student 1 so chat notification enqueues telegram_notify job
    await sql`UPDATE users SET telegram_id = '88001122' WHERE id = ${student1.id}`;

    // 2. Teacher A sends a message to Student 1 (Борис Иванов)
    const send1 = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: '  Реши задачу $2x + 3 = 7$ к завтрашнему уроку  ' },
    });
    assert.equal(send1.status, 201);
    assert.equal(send1.json.ok, true);
    const msg1 = send1.json.message;
    assert.equal(msg1.teacherId, teacherA.id);
    assert.equal(msg1.studentId, student1.id);
    assert.equal(msg1.senderId, teacherA.id);
    assert.equal(msg1.senderName, 'Мария Петровна');
    assert.equal(msg1.senderRole, 'teacher');
    assert.equal(msg1.body, 'Реши задачу $2x + 3 = 7$ к завтрашнему уроку');
    assert.equal(msg1.readAt, null);
    assert.equal(typeof msg1.createdAt, 'string');
    assert.ok(Number.isFinite(Date.parse(msg1.createdAt)));

    // Verify notification created for Student 1 and Telegram job enqueued
    const studentNotifs = await req('GET', '/api/notifications', { cookie: student1.cookie });
    assert.equal(studentNotifs.status, 200);
    const chatNotif = studentNotifs.json.notifications.find(
      (n: { kind: string }) => n.kind === 'chat_message',
    );
    assert.ok(chatNotif);
    assert.equal(chatNotif.title, 'Новое сообщение');
    assert.equal(chatNotif.body, 'Мария Петровна: Реши задачу $2x + 3 = 7$ к завтрашнему уроку');
    assert.equal(chatNotif.link, `/messages?peer=${encodeURIComponent(teacherA.id)}`);
    assert.ok(!chatNotif.title.includes('!'));

    const tgJobs = await sql`
      SELECT queue, payload
      FROM jobs
      WHERE queue = 'telegram_notify'
        AND payload->>'kind' = 'chat_message'
        AND payload->>'userId' = ${student1.id}
    `;
    assert.equal(tgJobs.length, 1);
    assert.equal(tgJobs[0].payload.link, `/messages?peer=${encodeURIComponent(teacherA.id)}`);

    // Teacher A's own sent message does NOT count as unread for Teacher A,
    // and Борис Иванов now sorts ahead of Анна Смирнова (who still has 0 messages)
    const teacherThreadsAfter1 = await req('GET', '/api/chat/threads', { cookie: teacherA.cookie });
    assert.equal(teacherThreadsAfter1.status, 200);
    assert.equal(teacherThreadsAfter1.json.unreadTotal, 0);
    assert.deepEqual(
      teacherThreadsAfter1.json.threads.map((t: { peerId: string }) => t.peerId),
      [student1.id, student2.id],
    );
    assert.equal(teacherThreadsAfter1.json.threads[0].lastMessageId, msg1.id);
    assert.equal(teacherThreadsAfter1.json.threads[0].lastMessageBody, msg1.body);
    assert.equal(teacherThreadsAfter1.json.threads[0].lastMessageSenderId, teacherA.id);
    assert.equal(teacherThreadsAfter1.json.threads[0].unreadCount, 0);

    // 3. Student 1 replies with a long message (> 140 chars) to check notification truncation & teacher link
    const longText = `Понял, сейчас решу задачу и пришлю решение. ${'Очень подробный разбор шага решения. '.repeat(6)}Конец.`;
    const send2 = await req('POST', '/api/chat/messages', {
      cookie: student1.cookie,
      body: { peerId: teacherA.id, body: longText },
    });
    assert.equal(send2.status, 201);
    assert.equal(send2.json.message.body, longText);

    const teacherNotifs = await req('GET', '/api/notifications', { cookie: teacherA.cookie });
    assert.equal(teacherNotifs.status, 200);
    const teacherChatNotif = teacherNotifs.json.notifications.find(
      (n: { kind: string }) => n.kind === 'chat_message',
    );
    assert.ok(teacherChatNotif);
    assert.equal(teacherChatNotif.title, 'Новое сообщение');
    assert.ok(teacherChatNotif.body.startsWith('Борис Иванов: '));
    assert.ok(teacherChatNotif.body.length <= 140);
    assert.equal(teacherChatNotif.link, `/teacher/messages?peer=${encodeURIComponent(student1.id)}`);

    // 4. Student 2 sends a message slightly later -> Анна Смирнова moves to top of Teacher A's list
    const send3 = await req('POST', '/api/chat/messages', {
      cookie: student2.cookie,
      body: { peerId: teacherA.id, body: 'Здравствуйте, можно вопрос по дробям' },
    });
    assert.equal(send3.status, 201);
    await sql`
      UPDATE chat_messages
      SET created_at = now() + interval '5 seconds'
      WHERE id = ${send3.json.message.id}
    `;

    const teacherThreadsAfter3 = await req('GET', '/api/chat/threads', { cookie: teacherA.cookie });
    assert.equal(teacherThreadsAfter3.status, 200);
    assert.equal(teacherThreadsAfter3.json.unreadTotal, 2);
    assert.deepEqual(
      teacherThreadsAfter3.json.threads.map((t: { peerId: string }) => t.peerId),
      [student2.id, student1.id],
    );
    assert.equal(teacherThreadsAfter3.json.threads[0].unreadCount, 1);
    assert.equal(teacherThreadsAfter3.json.threads[1].unreadCount, 1);
  } finally {
    await env.cleanup();
  }
});

test('unread counts and POST /api/chat/read are isolated per pair and idempotent', async () => {
  const env = await makeEnv();
  try {
    const { req, seedUsers } = env;
    const { teacherA, student1, student2 } = await seedUsers();

    // Student 1 sends 2 messages; Student 2 sends 1 message; Teacher A sends 1 message to Student 1
    assert.equal(
      (await req('POST', '/api/chat/messages', { cookie: student1.cookie, body: { peerId: teacherA.id, body: 'Первый' } })).status,
      201,
    );
    assert.equal(
      (await req('POST', '/api/chat/messages', { cookie: student1.cookie, body: { peerId: teacherA.id, body: 'Второй' } })).status,
      201,
    );
    assert.equal(
      (await req('POST', '/api/chat/messages', { cookie: student2.cookie, body: { peerId: teacherA.id, body: 'От Анны' } })).status,
      201,
    );
    assert.equal(
      (await req('POST', '/api/chat/messages', { cookie: teacherA.cookie, body: { peerId: student1.id, body: 'Ответ учителя' } })).status,
      201,
    );

    // Teacher A has 3 unread (2 from S1 + 1 from S2)
    const uTeacherBefore = await req('GET', '/api/chat/unread', { cookie: teacherA.cookie });
    assert.equal(uTeacherBefore.status, 200);
    assert.equal(uTeacherBefore.json.unreadTotal, 3);

    // Student 1 has 1 unread (from Teacher A); Student 2 has 0 unread
    assert.equal((await req('GET', '/api/chat/unread', { cookie: student1.cookie })).json.unreadTotal, 1);
    assert.equal((await req('GET', '/api/chat/unread', { cookie: student2.cookie })).json.unreadTotal, 0);

    // Teacher A marks Student 1 thread as read
    const readS1 = await req('POST', '/api/chat/read', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id },
    });
    assert.equal(readS1.status, 200);
    assert.deepEqual(readS1.json, { ok: true, markedCount: 2, unreadTotal: 1 });

    // Repeating mark-as-read is idempotent
    const readS1Again = await req('POST', '/api/chat/read', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id },
    });
    assert.equal(readS1Again.status, 200);
    assert.deepEqual(readS1Again.json, { ok: true, markedCount: 0, unreadTotal: 1 });

    // Verify readAt is set ONLY on Student 1's messages, NOT on Teacher A's own message
    const msgs = await req('GET', `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}`, {
      cookie: teacherA.cookie,
    });
    assert.equal(msgs.status, 200);
    assert.equal(msgs.json.messages.length, 3);
    const fromStudent = msgs.json.messages.filter((m: { senderId: string }) => m.senderId === student1.id);
    const fromTeacher = msgs.json.messages.filter((m: { senderId: string }) => m.senderId === teacherA.id);
    assert.equal(fromStudent.length, 2);
    assert.ok(fromStudent.every((m: { readAt: string | null }) => typeof m.readAt === 'string'));
    assert.equal(fromTeacher.length, 1);
    assert.equal(fromTeacher[0].readAt, null);

    // Student 1 still has 1 unread until Student 1 calls POST /api/chat/read
    assert.equal((await req('GET', '/api/chat/unread', { cookie: student1.cookie })).json.unreadTotal, 1);
    const studentRead = await req('POST', '/api/chat/read', {
      cookie: student1.cookie,
      body: { peerId: teacherA.id },
    });
    assert.equal(studentRead.status, 200);
    assert.deepEqual(studentRead.json, { ok: true, markedCount: 1, unreadTotal: 0 });
  } finally {
    await env.cleanup();
  }
});

test('strict RBAC blocks unlinked teachers, students, self-chat, and missing peers', async () => {
  const env = await makeEnv();
  try {
    const { req, seedUsers } = env;
    const { admin, teacherA, teacherB, student1, student2, student3 } = await seedUsers();

    // Teacher A -> Student 3 (linked only to Teacher B): 403 on all pair routes
    for (const call of [
      () => req('GET', `/api/chat/messages?peerId=${encodeURIComponent(student3.id)}`, { cookie: teacherA.cookie }),
      () => req('POST', '/api/chat/messages', { cookie: teacherA.cookie, body: { peerId: student3.id, body: 'Привет' } }),
      () => req('POST', '/api/chat/read', { cookie: teacherA.cookie, body: { peerId: student3.id } }),
    ]) {
      const res = await call();
      assert.equal(res.status, 403);
      assert.equal(res.json.error, 'Нет доступа к этому диалогу');
    }

    // Student 1 -> Teacher B (unlinked): 403
    for (const call of [
      () => req('GET', `/api/chat/messages?peerId=${encodeURIComponent(teacherB.id)}`, { cookie: student1.cookie }),
      () => req('POST', '/api/chat/messages', { cookie: student1.cookie, body: { peerId: teacherB.id, body: 'Привет' } }),
      () => req('POST', '/api/chat/read', { cookie: student1.cookie, body: { peerId: teacherB.id } }),
    ]) {
      const res = await call();
      assert.equal(res.status, 403);
      assert.equal(res.json.error, 'Нет доступа к этому диалогу');
    }

    // Student 1 -> Student 2: 403
    const sToS = await req('POST', '/api/chat/messages', {
      cookie: student1.cookie,
      body: { peerId: student2.id, body: 'Привет' },
    });
    assert.equal(sToS.status, 403);
    assert.equal(sToS.json.error, 'Нет доступа к этому диалогу');

    // Teacher A -> Teacher B: 403
    const tToT = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: teacherB.id, body: 'Привет' },
    });
    assert.equal(tToT.status, 403);
    assert.equal(tToT.json.error, 'Нет доступа к этому диалогу');

    // Self-chat: 403
    const selfChat = await req('POST', '/api/chat/messages', {
      cookie: student1.cookie,
      body: { peerId: student1.id, body: 'Сам себе' },
    });
    assert.equal(selfChat.status, 403);
    assert.equal(selfChat.json.error, 'Нет доступа к этому диалогу');

    // Student 1 -> unlinked Admin (before admin messages them): 403
    const sToAdminBefore = await req('POST', '/api/chat/messages', {
      cookie: student1.cookie,
      body: { peerId: admin.id, body: 'Привет админ' },
    });
    assert.equal(sToAdminBefore.status, 403);
    assert.equal(sToAdminBefore.json.error, 'Нет доступа к этому диалогу');

    // Missing peer: 404
    const missingGet = await req('GET', '/api/chat/messages?peerId=nonexistent-user-id', {
      cookie: teacherA.cookie,
    });
    assert.equal(missingGet.status, 404);
    assert.equal(missingGet.json.error, 'Собеседник не найден');

    const missingPost = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: 'nonexistent-user-id', body: 'Привет' },
    });
    assert.equal(missingPost.status, 404);
    assert.equal(missingPost.json.error, 'Собеседник не найден');

    const missingRead = await req('POST', '/api/chat/read', {
      cookie: teacherA.cookie,
      body: { peerId: 'nonexistent-user-id' },
    });
    assert.equal(missingRead.status, 404);
    assert.equal(missingRead.json.error, 'Собеседник не найден');
  } finally {
    await env.cleanup();
  }
});

test('admin can list and chat with any active student, student can reply, and inactive unlinked students or teachers are blocked', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedUsers } = env;
    const { admin, teacherA, student1, student2, student3 } = await seedUsers();

    // Deactivate student3 (not linked to admin)
    await sql`UPDATE users SET active = false WHERE id = ${student3.id}`;

    // Admin sees all active students (student1, student2), NOT inactive unlinked student3
    const adminThreads = await req('GET', '/api/chat/threads', { cookie: admin.cookie });
    assert.equal(adminThreads.status, 200);
    assert.deepEqual(
      adminThreads.json.threads.map((t: { peerId: string }) => t.peerId),
      [student2.id, student1.id],
    );

    // Admin cannot chat with teacherA or inactive unlinked student3
    const adminToTeacher = await req('POST', '/api/chat/messages', {
      cookie: admin.cookie,
      body: { peerId: teacherA.id, body: 'Привет' },
    });
    assert.equal(adminToTeacher.status, 403);
    assert.equal(adminToTeacher.json.error, 'Нет доступа к этому диалогу');

    const adminToInactive = await req('POST', '/api/chat/messages', {
      cookie: admin.cookie,
      body: { peerId: student3.id, body: 'Привет' },
    });
    assert.equal(adminToInactive.status, 403);
    assert.equal(adminToInactive.json.error, 'Нет доступа к этому диалогу');

    // Admin initiates a chat with active student1 (not in teacher_students for admin)
    const adminSend = await req('POST', '/api/chat/messages', {
      cookie: admin.cookie,
      body: { peerId: student1.id, body: 'Здравствуйте, напоминаю про расписание' },
    });
    assert.equal(adminSend.status, 201);
    assert.equal(adminSend.json.message.teacherId, admin.id);
    assert.equal(adminSend.json.message.studentId, student1.id);
    assert.equal(adminSend.json.message.senderRole, 'admin');

    // Student 1 now sees Admin's thread + unread count, can read, mark read, and reply
    const s1Threads = await req('GET', '/api/chat/threads', { cookie: student1.cookie });
    assert.equal(s1Threads.status, 200);
    assert.equal(s1Threads.json.unreadTotal, 1);
    const adminThread = s1Threads.json.threads.find((t: { peerId: string }) => t.peerId === admin.id);
    assert.ok(adminThread);
    assert.equal(adminThread.unreadCount, 1);
    assert.equal(adminThread.peerRole, 'admin');

    assert.equal((await req('GET', '/api/chat/unread', { cookie: student1.cookie })).json.unreadTotal, 1);

    const s1Msgs = await req('GET', `/api/chat/messages?peerId=${encodeURIComponent(admin.id)}`, {
      cookie: student1.cookie,
    });
    assert.equal(s1Msgs.status, 200);
    assert.equal(s1Msgs.json.peer.id, admin.id);
    assert.equal(s1Msgs.json.peer.role, 'admin');
    assert.equal(s1Msgs.json.messages.length, 1);

    const s1Read = await req('POST', '/api/chat/read', {
      cookie: student1.cookie,
      body: { peerId: admin.id },
    });
    assert.equal(s1Read.status, 200);
    assert.deepEqual(s1Read.json, { ok: true, markedCount: 1, unreadTotal: 0 });

    const s1Reply = await req('POST', '/api/chat/messages', {
      cookie: student1.cookie,
      body: { peerId: admin.id, body: 'Спасибо, получил сообщение' },
    });
    assert.equal(s1Reply.status, 201);
    assert.equal((await req('GET', '/api/chat/unread', { cookie: admin.cookie })).json.unreadTotal, 1);
  } finally {
    await env.cleanup();
  }
});

test('GET /api/chat/messages paginates chronologically with before cursor and clamps limit 1..100', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedUsers } = env;
    const { teacherA, student1 } = await seedUsers();

    // Insert 5 messages with distinct strictly increasing timestamps
    const baseMs = Date.UTC(2026, 5, 1, 10, 0, 0);
    for (let i = 1; i <= 5; i += 1) {
      const ts = new Date(baseMs + i * 60_000).toISOString();
      const senderId = i % 2 === 1 ? teacherA.id : student1.id;
      await sql`
        INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body, created_at)
        VALUES (${`msg-${i}`}, ${teacherA.id}, ${student1.id}, ${senderId}, ${`Сообщение ${i}`}, ${ts}::timestamptz)
      `;
    }

    // Page 1: newest 2 messages, sorted oldest -> newest ([msg-4, msg-5])
    const page1 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2`,
      { cookie: teacherA.cookie },
    );
    assert.equal(page1.status, 200);
    assert.equal(page1.json.teacherId, teacherA.id);
    assert.equal(page1.json.studentId, student1.id);
    assert.deepEqual(page1.json.peer, {
      id: student1.id,
      fullName: 'Борис Иванов',
      role: 'student',
      grade: '8 класс',
    });
    assert.equal(page1.json.hasMore, true);
    assert.deepEqual(
      page1.json.messages.map((m: { id: string }) => m.id),
      ['msg-4', 'msg-5'],
    );

    // Page 2: before msg-4.createdAt -> [msg-2, msg-3], hasMore: true
    const page2 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2&before=${encodeURIComponent(page1.json.messages[0].createdAt)}`,
      { cookie: teacherA.cookie },
    );
    assert.equal(page2.status, 200);
    assert.equal(page2.json.hasMore, true);
    assert.deepEqual(
      page2.json.messages.map((m: { id: string }) => m.id),
      ['msg-2', 'msg-3'],
    );

    // Page 3: before msg-2.createdAt -> [msg-1], hasMore: false
    const page3 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2&before=${encodeURIComponent(page2.json.messages[0].createdAt)}`,
      { cookie: teacherA.cookie },
    );
    assert.equal(page3.status, 200);
    assert.equal(page3.json.hasMore, false);
    assert.deepEqual(
      page3.json.messages.map((m: { id: string }) => m.id),
      ['msg-1'],
    );

    // Clamping: limit=0 -> 1 message; limit=999 -> all 5 messages
    const clampedMin = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=0`,
      { cookie: teacherA.cookie },
    );
    assert.equal(clampedMin.status, 200);
    assert.equal(clampedMin.json.messages.length, 1);
    assert.equal(clampedMin.json.messages[0].id, 'msg-5');
    assert.equal(clampedMin.json.hasMore, true);

    const clampedMax = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=999`,
      { cookie: teacherA.cookie },
    );
    assert.equal(clampedMax.status, 200);
    assert.equal(clampedMax.json.messages.length, 5);
    assert.equal(clampedMax.json.hasMore, false);

    // Invalid before timestamps do not throw 500
    for (const badBefore of ['not-a-date', '12345', '2026-02-31T00:00:00Z', 'bad|cursor', 'not_base64!']) {
      const res = await req(
        'GET',
        `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&before=${encodeURIComponent(badBefore)}`,
        { cookie: teacherA.cookie },
      );
      assert.equal(res.status, 200);
      assert.equal(res.json.messages.length, 5);
    }
  } finally {
    await env.cleanup();
  }
});

test('GET /api/chat/messages keyset pagination preserves all messages sharing identical timestamps', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedUsers } = env;
    const { teacherA, student1 } = await seedUsers();

    // Insert 5 messages with the exact same sub-millisecond created_at and strictly ordered IDs
    const sharedTs = '2026-06-01T12:00:00.123456Z';
    const ids = ['m-01', 'm-02', 'm-03', 'm-04', 'm-05'];
    for (let i = 0; i < ids.length; i += 1) {
      await sql`
        INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body, created_at)
        VALUES (${ids[i]}, ${teacherA.id}, ${student1.id}, ${teacherA.id}, ${`Одновременно ${i + 1}`}, ${sharedTs}::timestamptz)
      `;
    }

    // Page 1: [m-04, m-05]
    const page1 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2`,
      { cookie: teacherA.cookie },
    );
    assert.equal(page1.status, 200);
    assert.equal(page1.json.hasMore, true);
    assert.equal(typeof page1.json.nextCursor, 'string');
    assert.deepEqual(
      page1.json.messages.map((m: { id: string }) => m.id),
      ['m-04', 'm-05'],
    );

    // Page 2 using keyset nextCursor: [m-02, m-03] (must NOT skip m-02/m-03 despite identical timestamp)
    const page2 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2&before=${encodeURIComponent(page1.json.nextCursor)}`,
      { cookie: teacherA.cookie },
    );
    assert.equal(page2.status, 200);
    assert.equal(page2.json.hasMore, true);
    assert.equal(typeof page2.json.nextCursor, 'string');
    assert.deepEqual(
      page2.json.messages.map((m: { id: string }) => m.id),
      ['m-02', 'm-03'],
    );

    // Page 3 using keyset nextCursor: [m-01], hasMore: false, nextCursor: null
    const page3 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2&before=${encodeURIComponent(page2.json.nextCursor)}`,
      { cookie: teacherA.cookie },
    );
    assert.equal(page3.status, 200);
    assert.equal(page3.json.hasMore, false);
    assert.equal(page3.json.nextCursor, null);
    assert.deepEqual(
      page3.json.messages.map((m: { id: string }) => m.id),
      ['m-01'],
    );

    // Backward-compatible pipe cursor and beforeId query parameter also work
    const pipePage2 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2&before=${encodeURIComponent(`${sharedTs}|m-04`)}`,
      { cookie: teacherA.cookie },
    );
    assert.equal(pipePage2.status, 200);
    assert.deepEqual(
      pipePage2.json.messages.map((m: { id: string }) => m.id),
      ['m-02', 'm-03'],
    );

    const splitParamPage2 = await req(
      'GET',
      `/api/chat/messages?peerId=${encodeURIComponent(student1.id)}&limit=2&before=${encodeURIComponent(sharedTs)}&beforeId=m-04`,
      { cookie: teacherA.cookie },
    );
    assert.equal(splitParamPage2.status, 200);
    assert.deepEqual(
      splitParamPage2.json.messages.map((m: { id: string }) => m.id),
      ['m-02', 'm-03'],
    );
  } finally {
    await env.cleanup();
  }
});

test('input validation rejects invalid bodies and missing peerId with clean Russian errors without exclamation marks', async () => {
  const env = await makeEnv();
  try {
    const { req, seedUsers } = env;
    const { teacherA, student1 } = await seedUsers();

    const errors: string[] = [];

    const missingPeerGet = await req('GET', '/api/chat/messages', { cookie: teacherA.cookie });
    assert.equal(missingPeerGet.status, 400);
    errors.push(missingPeerGet.json.error);

    const malformedPost = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      rawBody: '{not valid json',
    });
    assert.equal(malformedPost.status, 400);
    errors.push(malformedPost.json.error);

    const emptyBody = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: '   \n\t  ' },
    });
    assert.equal(emptyBody.status, 400);
    errors.push(emptyBody.json.error);

    const tooLong = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: 'а'.repeat(4001) },
    });
    assert.equal(tooLong.status, 400);
    errors.push(tooLong.json.error);

    // Exact boundary: trimmed length 4000 with surrounding whitespace succeeds
    const exactBoundary = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: `  ${'а'.repeat(4000)}  ` },
    });
    assert.equal(exactBoundary.status, 201);
    assert.equal(exactBoundary.json.message.body.length, 4000);

    const missingPeerRead = await req('POST', '/api/chat/read', {
      cookie: teacherA.cookie,
      body: {},
    });
    assert.equal(missingPeerRead.status, 400);
    errors.push(missingPeerRead.json.error);

    for (const msg of errors) {
      assert.equal(typeof msg, 'string');
      assert.ok(msg.length > 0);
      assert.ok(!msg.includes('!'), `Error string must not contain exclamation mark: ${msg}`);
    }
  } finally {
    await env.cleanup();
  }
});

test('rich chat: multipart image/PDF upload with CSP, cross-thread attachment RBAC, replies, edits, reactions, and soft-delete', async () => {
  const env = await makeEnv();
  try {
    const { app, req, seedUsers } = env;
    const { teacherA, teacherB, student1 } = await seedUsers();

    // 1. Send image-only + PDF message via multipart/form-data
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

    const form = new FormData();
    form.set('peerId', teacherA.id);
    form.set('body', '');
    form.append('files', new File([pngBytes], 'solution.png', { type: 'image/png' }));
    form.append('files', new File([pdfBytes], 'notes.pdf', { type: 'application/pdf' }));

    const uploadRes = await app.fetch(
      new Request('http://localhost/api/chat/messages', {
        method: 'POST',
        headers: { Cookie: student1.cookie },
        body: form,
      }),
    );
    assert.equal(uploadRes.status, 201);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const uploadJson: any = await uploadRes.json();
    assert.equal(uploadJson.ok, true);
    assert.equal(uploadJson.message.attachments.length, 2);
    const pngAtt = uploadJson.message.attachments[0];
    const pdfAtt = uploadJson.message.attachments[1];
    assert.equal(pngAtt.mimeType, 'image/png');
    assert.equal(pdfAtt.mimeType, 'application/pdf');

    // Participant teacherA can fetch both; PDF enforces sandbox CSP
    const pdfFetch = await app.fetch(
      new Request(`http://localhost${pdfAtt.url}`, { headers: { Cookie: teacherA.cookie } }),
    );
    assert.equal(pdfFetch.status, 200);
    assert.equal(pdfFetch.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfFetch.headers.get('content-security-policy'), "default-src 'none'; sandbox");

    // Unlinked teacherB is denied access to chat attachment
    const forbiddenFetch = await app.fetch(
      new Request(`http://localhost${pngAtt.url}`, { headers: { Cookie: teacherB.cookie } }),
    );
    assert.equal(forbiddenFetch.status, 403);

    // 2. Teacher replies to student1's message
    const replyRes = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: 'Отличное фото, проверим шаг 2', replyToId: uploadJson.message.id },
    });
    assert.equal(replyRes.status, 201);
    assert.equal(replyRes.json.message.replyToId, uploadJson.message.id);
    assert.equal(replyRes.json.message.replyTo.attachmentCount, 2);

    // 3. Reactions toggle & allowlist
    const badReact = await req('POST', `/api/chat/messages/${replyRes.json.message.id}/reactions`, {
      cookie: student1.cookie,
      body: { reaction: 'invalid_emoji' },
    });
    assert.equal(badReact.status, 400);

    const addReact = await req('POST', `/api/chat/messages/${replyRes.json.message.id}/reactions`, {
      cookie: student1.cookie,
      body: { reaction: 'like' },
    });
    assert.equal(addReact.status, 200);
    assert.deepEqual(addReact.json.reactions, [{ reaction: 'like', count: 1, reactedByMe: true }]);

    const addReactTeacher = await req('POST', `/api/chat/messages/${replyRes.json.message.id}/reactions`, {
      cookie: teacherA.cookie,
      body: { reaction: 'like' },
    });
    assert.equal(addReactTeacher.status, 200);
    assert.deepEqual(addReactTeacher.json.reactions, [{ reaction: 'like', count: 2, reactedByMe: true }]);

    // Toggle off
    const removeReact = await req('POST', `/api/chat/messages/${replyRes.json.message.id}/reactions`, {
      cookie: student1.cookie,
      body: { reaction: 'like' },
    });
    assert.equal(removeReact.status, 200);
    assert.deepEqual(removeReact.json.reactions, [{ reaction: 'like', count: 1, reactedByMe: false }]);

    // 4. Edit own message succeeds; editing peer's message fails 403
    const forbiddenEdit = await req('PATCH', `/api/chat/messages/${replyRes.json.message.id}`, {
      cookie: student1.cookie,
      body: { body: 'Попытка подмены' },
    });
    assert.equal(forbiddenEdit.status, 403);

    const editOwn = await req('PATCH', `/api/chat/messages/${replyRes.json.message.id}`, {
      cookie: teacherA.cookie,
      body: { body: 'Отличное фото, проверим $x^2 = 4$' },
    });
    assert.equal(editOwn.status, 200);
    assert.equal(editOwn.json.message.body, 'Отличное фото, проверим $x^2 = 4$');
    assert.ok(editOwn.json.message.editedAt);

    // 5. Soft-delete own message removes attachments and clears unread/reactions
    const delForbidden = await req('DELETE', `/api/chat/messages/${uploadJson.message.id}`, {
      cookie: teacherA.cookie,
    });
    assert.equal(delForbidden.status, 403);

    const delOwn = await req('DELETE', `/api/chat/messages/${uploadJson.message.id}`, {
      cookie: student1.cookie,
    });
    assert.equal(delOwn.status, 200);
    assert.ok(delOwn.json.message.deletedAt);
    assert.equal(delOwn.json.message.body, '');
    assert.equal(delOwn.json.message.attachments.length, 0);

    // Deleted attachment is no longer downloadable
    const deletedFetch = await app.fetch(
      new Request(`http://localhost${pngAtt.url}`, { headers: { Cookie: teacherA.cookie } }),
    );
    assert.equal(deletedFetch.status, 404);
  } finally {
    await env.cleanup();
  }
});

test('chat body limits enforce POST multipart total 20 MB cap and block spoofed content-type or non-POST oversized bodies (SEC-3)', async () => {
  const env = await makeEnv();
  try {
    const { app, sql, seedUsers } = env;
    const { teacherA, student1 } = await seedUsers();

    // 1. Spoofed Content-Type containing "multipart/form-data" as a parameter must NOT bypass 512 KB JSON limit
    const oversizedJson = JSON.stringify({
      peerId: teacherA.id,
      body: 'а'.repeat(600 * 1024),
    });
    const spoofedRes = await app.fetch(
      new Request('http://localhost/api/chat/messages', {
        method: 'POST',
        headers: {
          Cookie: student1.cookie,
          'Content-Type': 'application/json; comment=multipart/form-data',
        },
        body: oversizedJson,
      }),
    );
    assert.equal(spoofedRes.status, 413);

    // 2. Non-POST request with multipart/form-data header must NOT get the upload body limit
    const nonPostRes = await app.fetch(
      new Request('http://localhost/api/chat/messages', {
        method: 'PUT',
        headers: {
          Cookie: student1.cookie,
          'Content-Type': 'multipart/form-data; boundary=test',
        },
        body: 'x'.repeat(600 * 1024),
      }),
    );
    assert.equal(nonPostRes.status, 413);

    const makePng = (sizeBytes: number) => {
      const buf = new Uint8Array(sizeBytes);
      buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
      return buf;
    };

    // 3. Two 9 MB valid PNGs (18 MB total <= 20 MB) succeed despite exceeding the 16 MB single-file upload limit
    const okForm = new FormData();
    okForm.set('peerId', teacherA.id);
    okForm.set('body', 'Два фото по 9 МБ');
    okForm.append('files', new File([makePng(9 * 1024 * 1024)], 'page1.png', { type: 'image/png' }));
    okForm.append('files', new File([makePng(9 * 1024 * 1024)], 'page2.png', { type: 'image/png' }));
    const okRes = await app.fetch(
      new Request('http://localhost/api/chat/messages', {
        method: 'POST',
        headers: { Cookie: student1.cookie },
        body: okForm,
      }),
    );
    assert.equal(okRes.status, 201);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const okJson: any = await okRes.json();
    assert.equal(okJson.message.attachments.length, 2);

    // 4. Two 10.5 MB valid PNGs (21 MB total > 20 MB cap, under 22 MB HTTP limit) -> 413 with Russian error
    const tooBigForm = new FormData();
    tooBigForm.set('peerId', teacherA.id);
    tooBigForm.set('body', '');
    tooBigForm.append('files', new File([makePng(10.5 * 1024 * 1024)], 'big1.png', { type: 'image/png' }));
    tooBigForm.append('files', new File([makePng(10.5 * 1024 * 1024)], 'big2.png', { type: 'image/png' }));
    const tooBigRes = await app.fetch(
      new Request('http://localhost/api/chat/messages', {
        method: 'POST',
        headers: { Cookie: student1.cookie },
        body: tooBigForm,
      }),
    );
    assert.equal(tooBigRes.status, 413);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tooBigJson: any = await tooBigRes.json();
    assert.equal(tooBigJson.error, 'Общий размер вложений не должен превышать 20 МБ');
    assert.ok(!tooBigJson.error.includes('!'));

    // 5. Multipart body exceeding 22 MB HTTP limit is cut off by chatUploadBodyLimit with Russian 413
    const hugeForm = new FormData();
    hugeForm.set('peerId', teacherA.id);
    hugeForm.set('body', '');
    hugeForm.append('files', new File([makePng(12 * 1024 * 1024)], 'huge1.png', { type: 'image/png' }));
    hugeForm.append('files', new File([makePng(12 * 1024 * 1024)], 'huge2.png', { type: 'image/png' }));
    const hugeRes = await app.fetch(
      new Request('http://localhost/api/chat/messages', {
        method: 'POST',
        headers: { Cookie: student1.cookie },
        body: hugeForm,
      }),
    );
    assert.equal(hugeRes.status, 413);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hugeJson: any = await hugeRes.json();
    assert.equal(hugeJson.error, 'Общий размер вложений не должен превышать 20 МБ');

    // Ensure no extra attachments were persisted from the rejected requests
    const attRows = await sql`SELECT id FROM chat_attachments`;
    assert.equal(attRows.length, 2);
  } finally {
    await env.cleanup();
  }
});

test('concurrent PATCH, POST reactions, and DELETE keep soft-deleted messages clean in DB (SEC-5)', async () => {
  const env = await makeEnv();
  try {
    const { req, sql, seedUsers } = env;
    const { teacherA, student1 } = await seedUsers();

    // 1. Sequential: after DELETE, PATCH and POST reactions fail with 400 and DB remains wiped
    const send1 = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: 'Исходный текст' },
    });
    assert.equal(send1.status, 201);
    const id1 = send1.json.message.id as string;

    const del1 = await req('DELETE', `/api/chat/messages/${id1}`, { cookie: teacherA.cookie });
    assert.equal(del1.status, 200);
    assert.ok(del1.json.message.deletedAt);

    const patchAfterDel = await req('PATCH', `/api/chat/messages/${id1}`, {
      cookie: teacherA.cookie,
      body: { body: 'Попытка редактирования после удаления' },
    });
    assert.equal(patchAfterDel.status, 400);
    assert.equal(patchAfterDel.json.error, 'Нельзя редактировать удалённое сообщение');

    const reactAfterDel = await req('POST', `/api/chat/messages/${id1}/reactions`, {
      cookie: student1.cookie,
      body: { reaction: 'like' },
    });
    assert.equal(reactAfterDel.status, 400);
    assert.equal(reactAfterDel.json.error, 'Нельзя поставить реакцию на удалённое сообщение');

    // 2. Concurrent PATCH + POST reactions + DELETE on the same message
    const send2 = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: 'Гонка мутаций' },
    });
    assert.equal(send2.status, 201);
    const id2 = send2.json.message.id as string;

    const [patchRes, reactRes, delRes] = await Promise.all([
      req('PATCH', `/api/chat/messages/${id2}`, {
        cookie: teacherA.cookie,
        body: { body: 'Новый текст в гонке' },
      }),
      req('POST', `/api/chat/messages/${id2}/reactions`, {
        cookie: student1.cookie,
        body: { reaction: 'heart' },
      }),
      req('DELETE', `/api/chat/messages/${id2}`, { cookie: teacherA.cookie }),
    ]);

    assert.equal(delRes.status, 200);
    assert.ok(patchRes.status === 200 || patchRes.status === 400);
    assert.ok(reactRes.status === 200 || reactRes.status === 400);

    // Final DB state must be completely clean: deleted_at set, body empty, edited_at null, 0 reactions
    const [row2] = await sql`
      SELECT body, edited_at, deleted_at FROM chat_messages WHERE id = ${id2}
    `;
    assert.ok(row2.deleted_at);
    assert.equal(row2.body, '');
    assert.equal(row2.edited_at, null);

    const reactions2 = await sql`
      SELECT reaction FROM chat_reactions WHERE message_id = ${id2}
    `;
    assert.equal(reactions2.length, 0);

    // 3. Reverse concurrency order: DELETE starts first while PATCH & POST reactions race right behind it
    const send3 = await req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, body: 'Гонка в обратном порядке' },
    });
    assert.equal(send3.status, 201);
    const id3 = send3.json.message.id as string;

    const [delRes3, patchRes3, reactRes3] = await Promise.all([
      req('DELETE', `/api/chat/messages/${id3}`, { cookie: teacherA.cookie }),
      req('PATCH', `/api/chat/messages/${id3}`, {
        cookie: teacherA.cookie,
        body: { body: 'Позднее редактирование' },
      }),
      req('POST', `/api/chat/messages/${id3}/reactions`, {
        cookie: student1.cookie,
        body: { reaction: 'like' },
      }),
    ]);

    assert.equal(delRes3.status, 200);
    assert.equal(patchRes3.status, 400);
    assert.equal(reactRes3.status, 400);

    const [row3] = await sql`
      SELECT body, edited_at, deleted_at FROM chat_messages WHERE id = ${id3}
    `;
    assert.ok(row3.deleted_at);
    assert.equal(row3.body, '');
    assert.equal(row3.edited_at, null);

    const reactions3 = await sql`
      SELECT reaction FROM chat_reactions WHERE message_id = ${id3}
    `;
    assert.equal(reactions3.length, 0);
  } finally {
    await env.cleanup();
  }
});
