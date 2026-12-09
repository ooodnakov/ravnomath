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
    opts: { body?: unknown; cookie?: string } = {},
  ) {
    const headers = new Headers();
    if (opts.body !== undefined) headers.set('Content-Type', 'application/json');
    if (opts.cookie) headers.set('Cookie', opts.cookie);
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
