import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app-hono.ts';
import { createMcpServer } from '../server/mcp.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

async function setupEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-analytics-'));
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
    opts: { body?: unknown; cookie?: string; bearer?: string } = {},
  ) {
    const headers = new Headers();
    if (opts.body !== undefined) headers.set('Content-Type', 'application/json');
    if (opts.cookie) headers.set('Cookie', opts.cookie);
    if (opts.bearer) headers.set('Authorization', `Bearer ${opts.bearer}`);
    const res = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      }),
    );
    const sc = res.headers.get('set-cookie') || '';
    const m = /(math_session=[^;]+)/.exec(sc);
    const cookie = m ? m[1] : opts.cookie || '';
    const ct = res.headers.get('content-type') || '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = ct.includes('application/json') ? await res.json() : null;
    return { status: res.status, json, cookie };
  }

  return {
    db,
    sql,
    app,
    req,
    cleanup: async () => {
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('student dashboard & teacher/admin analytics endpoints enforce RBAC and return real series', async () => {
  const env = await setupEnv();
  try {
    const { req } = env;

    // Unauthenticated rejected
    assert.equal((await req('GET', '/api/me/dashboard')).status, 401);
    assert.equal((await req('GET', '/api/teacher/analytics')).status, 401);

    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@an.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@an.test',
        password: 'password123',
        fullName: 'Учитель',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacher.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@an.test',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(student.status, 201);

    // Student cannot access teacher analytics
    const studentForbidden = await req('GET', '/api/teacher/analytics', { cookie: student.cookie });
    assert.equal(studentForbidden.status, 403);

    // Student dashboard returns 14-day activity series and valid summary
    const studentDash = await req('GET', '/api/me/dashboard', { cookie: student.cookie });
    assert.equal(studentDash.status, 200);
    assert.equal(studentDash.json.activitySeries.length, 14);
    assert.equal(typeof studentDash.json.summary.streakDays, 'number');

    // Teacher analytics is teacher-scoped; admin analytics is platform-scoped
    const teacherAnalytics = await req('GET', '/api/teacher/analytics?days=7', {
      cookie: teacher.cookie,
    });
    assert.equal(teacherAnalytics.status, 200);
    assert.equal(teacherAnalytics.json.scope, 'teacher');
    assert.equal(teacherAnalytics.json.days, 7);
    assert.equal(teacherAnalytics.json.dailyActivity.length, 7);
    assert.equal(teacherAnalytics.json.kpis.totalStudents, 1);

    const adminAnalytics = await req('GET', '/api/teacher/analytics?days=90', {
      cookie: admin.cookie,
    });
    assert.equal(adminAnalytics.status, 200);
    assert.equal(adminAnalytics.json.scope, 'platform');
    assert.equal(adminAnalytics.json.days, 90);
    assert.equal(adminAnalytics.json.dailyActivity.length, 90);
    assert.equal(adminAnalytics.json.contentByGrade.length, 7);
  } finally {
    await env.cleanup();
  }
});

test('MCP chat tools support threads, send/reply, edit, reactions, mark read, and delete with strict RBAC', async () => {
  const env = await setupEnv();
  try {
    const { sql, app, req } = env;

    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@mcpc.test', password: 'password123', fullName: 'Админ' },
    });
    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@mcpc.test',
        password: 'password123',
        fullName: 'Преподаватель',
        inviteCode: tInv.json.code,
      },
    });
    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@mcpc.test',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      },
    });

    const teacherServer = createMcpServer({
      sql,
      storage: app.deps.storage,
      mcpActor: { isTutorSecret: false, role: 'teacher', userId: teacher.json.user.id },
    });
    const studentServer = createMcpServer({
      sql,
      storage: app.deps.storage,
      mcpActor: { isTutorSecret: false, role: 'student', userId: student.json.user.id },
    });

    const [t1, t2] = InMemoryTransport.createLinkedPair();
    const [s1, s2] = InMemoryTransport.createLinkedPair();
    const teacherClient = new Client({ name: 't-test', version: '1.0.0' });
    const studentClient = new Client({ name: 's-test', version: '1.0.0' });
    await Promise.all([
      teacherServer.connect(t1),
      teacherClient.connect(t2),
      studentServer.connect(s1),
      studentClient.connect(s2),
    ]);

    // Teacher sends message via MCP
    const sent = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: { peer_id: student.json.user.id, body: 'Привет, разберём $x^2 = 9$' },
    });
    assert.equal(sent.isError, undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const msgId = (sent.structuredContent as any).message.id as string;
    assert.ok(msgId);

    // Student lists threads, reacts, replies, and marks read via MCP
    const threads = await studentClient.callTool({ name: 'list_chat_threads', arguments: {} });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.equal((threads.structuredContent as any).unreadTotal, 1);

    const react = await studentClient.callTool({
      name: 'toggle_chat_reaction',
      arguments: { message_id: msgId, reaction: 'like' },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.equal((react.structuredContent as any).reactions[0].count, 1);

    // Student cannot edit teacher's message
    const badEdit = await studentClient.callTool({
      name: 'edit_chat_message',
      arguments: { message_id: msgId, body: 'Подмена' },
    });
    assert.equal(badEdit.isError, true);

    const mark = await studentClient.callTool({
      name: 'mark_chat_read',
      arguments: { peer_id: teacher.json.user.id },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.equal((mark.structuredContent as any).unreadTotal, 0);

    // Teacher edits and deletes own message via MCP
    const edited = await teacherClient.callTool({
      name: 'edit_chat_message',
      arguments: { message_id: msgId, body: 'Обновлено: $x = \\pm 3$' },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.equal((edited.structuredContent as any).message.body, 'Обновлено: $x = \\pm 3$');

    const deleted = await teacherClient.callTool({
      name: 'delete_chat_message',
      arguments: { message_id: msgId },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.ok((deleted.structuredContent as any).message.deletedAt);

    await Promise.all([teacherClient.close(), studentClient.close()]);
  } finally {
    await env.cleanup();
  }
});

test('teacher analytics scopes totalEnrollments and unreadMessages to linked students and supports ADMIN_SECRET (SEC-1, SEC-2, SEC-4)', async () => {
  const env = await setupEnv();
  try {
    const { sql, req } = env;

    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@sec.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(admin.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 3 },
    });
    assert.equal(tInv.status, 201);

    const teacherA = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherA@sec.test',
        password: 'password123',
        fullName: 'Учитель А',
        inviteCode: tInv.json.code,
      },
    });
    const teacherB = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherB@sec.test',
        password: 'password123',
        fullName: 'Учитель Б',
        inviteCode: tInv.json.code,
      },
    });
    const teacherEmpty = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherEmpty@sec.test',
        password: 'password123',
        fullName: 'Учитель без учеников',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(teacherA.status, 201);
    assert.equal(teacherB.status, 201);
    assert.equal(teacherEmpty.status, 201);

    const sInvA = await req('POST', '/api/teacher/invites', {
      cookie: teacherA.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const studentA = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentA@sec.test',
        password: 'password123',
        fullName: 'Ученик А',
        inviteCode: sInvA.json.code,
      },
    });

    const sInvB = await req('POST', '/api/teacher/invites', {
      cookie: teacherB.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const studentB = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentB@sec.test',
        password: 'password123',
        fullName: 'Ученик Б',
        inviteCode: sInvB.json.code,
      },
    });
    assert.equal(studentA.status, 201);
    assert.equal(studentB.status, 201);

    // Seed a course and active enrollments for both students
    await sql`
      INSERT INTO courses (id, title, slug, status)
      VALUES ('course-sec-1', 'Алгебра 8', 'algebra-8-sec', 'active')
    `;
    await sql`
      INSERT INTO enrollments (id, user_id, course_id, status)
      VALUES
        ('enr-sec-a', ${studentA.json.user.id}, 'course-sec-1', 'active'),
        ('enr-sec-b', ${studentB.json.user.id}, 'course-sec-1', 'active')
    `;

    // SEC-1: each teacher only sees enrollments of their linked students; unlinked teacher sees 0
    const anA = await req('GET', '/api/teacher/analytics?days=30', { cookie: teacherA.cookie });
    assert.equal(anA.status, 200);
    assert.equal(anA.json.kpis.totalEnrollments, 1);

    const anB = await req('GET', '/api/teacher/analytics?days=30', { cookie: teacherB.cookie });
    assert.equal(anB.status, 200);
    assert.equal(anB.json.kpis.totalEnrollments, 1);

    const anEmpty = await req('GET', '/api/teacher/analytics?days=30', {
      cookie: teacherEmpty.cookie,
    });
    assert.equal(anEmpty.status, 200);
    assert.equal(anEmpty.json.kpis.totalEnrollments, 0);

    const anAdmin = await req('GET', '/api/teacher/analytics?days=30', { cookie: admin.cookie });
    assert.equal(anAdmin.status, 200);
    assert.equal(anAdmin.json.kpis.totalEnrollments, 2);

    // SEC-2: ADMIN_SECRET bearer auth without session cookie succeeds with platform scope and 0 unread
    const anSecret = await req('GET', '/api/teacher/analytics?days=30', { bearer: ADMIN_SECRET });
    assert.equal(anSecret.status, 200);
    assert.equal(anSecret.json.scope, 'platform');
    assert.equal(anSecret.json.kpis.totalStudents, 2);
    assert.equal(anSecret.json.kpis.totalEnrollments, 2);
    assert.equal(anSecret.json.kpis.unreadMessages, 0);

    // SEC-4: unreadMessages excludes students after they are unlinked from teacher_students
    const sendRes = await req('POST', '/api/chat/messages', {
      cookie: studentA.cookie,
      body: { peerId: teacherA.json.user.id, body: 'Вопрос по домашней работе' },
    });
    assert.equal(sendRes.status, 201);

    const anABeforeUnlink = await req('GET', '/api/teacher/analytics?days=30', {
      cookie: teacherA.cookie,
    });
    assert.equal(anABeforeUnlink.status, 200);
    assert.equal(anABeforeUnlink.json.kpis.unreadMessages, 1);

    await sql`
      DELETE FROM teacher_students
      WHERE teacher_id = ${teacherA.json.user.id} AND student_id = ${studentA.json.user.id}
    `;

    const unreadAfterUnlink = await req('GET', '/api/chat/unread', { cookie: teacherA.cookie });
    assert.equal(unreadAfterUnlink.status, 200);
    assert.equal(unreadAfterUnlink.json.unreadTotal, 0);

    const anAAfterUnlink = await req('GET', '/api/teacher/analytics?days=30', {
      cookie: teacherA.cookie,
    });
    assert.equal(anAAfterUnlink.status, 200);
    assert.equal(anAAfterUnlink.json.kpis.unreadMessages, 0);
    assert.equal(anAAfterUnlink.json.kpis.totalEnrollments, 0);
  } finally {
    await env.cleanup();
  }
});

test('MCP chat tools validate before timestamps safely and guard edit/react/delete races (SEC-5, SEC-6)', async () => {
  const env = await setupEnv();
  try {
    const { sql, app, req } = env;

    const admin = await req('POST', '/api/auth/register', {
      body: { email: 'admin@mcpsec.test', password: 'password123', fullName: 'Админ' },
    });
    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const teacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher@mcpsec.test',
        password: 'password123',
        fullName: 'Преподаватель',
        inviteCode: tInv.json.code,
      },
    });
    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: teacher.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    const student = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@mcpsec.test',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: sInv.json.code,
      },
    });

    const teacherServer = createMcpServer({
      sql,
      storage: app.deps.storage,
      mcpActor: { isTutorSecret: false, role: 'teacher', userId: teacher.json.user.id },
    });
    const studentServer = createMcpServer({
      sql,
      storage: app.deps.storage,
      mcpActor: { isTutorSecret: false, role: 'student', userId: student.json.user.id },
    });

    const [t1, t2] = InMemoryTransport.createLinkedPair();
    const [s1, s2] = InMemoryTransport.createLinkedPair();
    const teacherClient = new Client({ name: 't-sec', version: '1.0.0' });
    const studentClient = new Client({ name: 's-sec', version: '1.0.0' });
    await Promise.all([
      teacherServer.connect(t1),
      teacherClient.connect(t2),
      studentServer.connect(s1),
      studentClient.connect(s2),
    ]);

    const sent1 = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: { peer_id: student.json.user.id, body: 'Сообщение 1' },
    });
    assert.equal(sent1.isError, undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const msg1Id = (sent1.structuredContent as any).message.id as string;

    // SEC-6: extreme / invalid ISO timestamps must not crash Postgres/PGlite
    for (const badBefore of [
      '+275760-01-01',
      '-000001-01-01',
      '0000-01-01T00:00:00Z',
      '2026-02-31T00:00:00Z',
      'not-a-timestamp',
    ]) {
      const res = await teacherClient.callTool({
        name: 'get_chat_messages',
        arguments: { peer_id: student.json.user.id, before: badBefore },
      });
      assert.equal(res.isError, undefined, `before=${badBefore} should not error`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      assert.equal((res.structuredContent as any).messages.length, 1);
    }

    // SEC-5: MCP delete is idempotent and blocks subsequent edit & reactions
    const del1 = await teacherClient.callTool({
      name: 'delete_chat_message',
      arguments: { message_id: msg1Id },
    });
    assert.equal(del1.isError, undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const firstDeletedAt = (del1.structuredContent as any).message.deletedAt as string;
    assert.ok(firstDeletedAt);

    const del1Again = await teacherClient.callTool({
      name: 'delete_chat_message',
      arguments: { message_id: msg1Id },
    });
    assert.equal(del1Again.isError, undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.equal((del1Again.structuredContent as any).message.deletedAt, firstDeletedAt);

    const editDeleted = await teacherClient.callTool({
      name: 'edit_chat_message',
      arguments: { message_id: msg1Id, body: 'Не должно сохраниться' },
    });
    assert.equal(editDeleted.isError, true);

    const reactDeleted = await studentClient.callTool({
      name: 'toggle_chat_reaction',
      arguments: { message_id: msg1Id, reaction: 'like' },
    });
    assert.equal(reactDeleted.isError, true);

    // Concurrent edit/react vs delete leaves deleted row clean in DB
    const sent2 = await teacherClient.callTool({
      name: 'send_chat_message',
      arguments: { peer_id: student.json.user.id, body: 'Сообщение 2' },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const msg2Id = (sent2.structuredContent as any).message.id as string;

    await Promise.all([
      teacherClient.callTool({
        name: 'edit_chat_message',
        arguments: { message_id: msg2Id, body: 'Гонка редактирования' },
      }),
      studentClient.callTool({
        name: 'toggle_chat_reaction',
        arguments: { message_id: msg2Id, reaction: 'star' },
      }),
      teacherClient.callTool({
        name: 'delete_chat_message',
        arguments: { message_id: msg2Id },
      }),
    ]);

    const [msgRow] = await sql`
      SELECT body, edited_at, deleted_at FROM chat_messages WHERE id = ${msg2Id}
    `;
    assert.ok(msgRow.deleted_at);
    assert.equal(msgRow.body, '');
    assert.equal(msgRow.edited_at, null);

    const reactionRows = await sql`
      SELECT reaction FROM chat_reactions WHERE message_id = ${msg2Id}
    `;
    assert.equal(reactionRows.length, 0);

    await Promise.all([teacherClient.close(), studentClient.close()]);
  } finally {
    await env.cleanup();
  }
});
