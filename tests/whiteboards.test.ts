import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { authorizeWhiteboardWsRequest, matchWhiteboardWsPath } from '../server/modules/whiteboards.ts';
import { mergeExcalidrawElements, type WhiteboardSocket } from '../server/modules/whiteboards-ws.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface ReqOptions {
  body?: unknown;
  cookie?: string;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-wb-'));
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
    { body = undefined, cookie = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }
    if (cookie) headers.set('Cookie', cookie);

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
    if (contentType.includes('application/json')) {
      try {
        json = await response.json();
      } catch {
        json = null;
      }
    }

    return { status: response.status, json, cookie: nextCookie };
  }

  async function seedUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@wb.local', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(adminReg.status, 201);
    const admin = { id: adminReg.json.user.id as string, cookie: adminReg.cookie };

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: admin.cookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(teacherInv.status, 201);

    const teacherAReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teachera@wb.local',
        password: 'password123',
        fullName: 'Учитель А',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherAReg.status, 201);
    const teacherA = { id: teacherAReg.json.user.id as string, cookie: teacherAReg.cookie };

    const teacherBReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherb@wb.local',
        password: 'password123',
        fullName: 'Учитель Б',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherBReg.status, 201);
    const teacherB = { id: teacherBReg.json.user.id as string, cookie: teacherBReg.cookie };

    const studentAInv = await req('POST', '/api/teacher/invites', {
      cookie: teacherA.cookie,
      body: { role: 'student', maxUses: 1 },
    });
    assert.equal(studentAInv.status, 201);

    const student1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@wb.local',
        password: 'password123',
        fullName: 'Ученик 1',
        inviteCode: studentAInv.json.code,
      },
    });
    assert.equal(student1Reg.status, 201);
    const student1 = { id: student1Reg.json.user.id as string, cookie: student1Reg.cookie };

    const student2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@wb.local',
        password: 'password123',
        fullName: 'Ученик 2',
      },
    });
    assert.equal(student2Reg.status, 201);
    const student2 = { id: student2Reg.json.user.id as string, cookie: student2Reg.cookie };

    return { admin, teacherA, teacherB, student1, student2 };
  }

  return {
    db,
    sql,
    app,
    req,
    seedUsers,
    async cleanup() {
      await app.whiteboardHub.closeAll();
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

function makeMockSocket() {
  const sent: Record<string, unknown>[] = [];
  let closed = false;
  const socket: WhiteboardSocket = {
    send(data: string) {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close() {
      closed = true;
    },
  };
  return {
    socket,
    sent,
    isClosed: () => closed,
  };
}

test('whiteboards REST CRUD and strict teacher_students RBAC', async () => {
  const env = await makeEnv();
  try {
    const { admin, teacherA, teacherB, student1, student2 } = await env.seedUsers();

    // Unauthenticated rejected
    const unauth = await env.req('GET', '/api/whiteboards');
    assert.equal(unauth.status, 401);

    // Student1 creates a shared board with linked teacherA
    const sharedRes = await env.req('POST', '/api/whiteboards', {
      cookie: student1.cookie,
      body: { title: 'Парабола и корни', shareWithTeacher: true },
    });
    assert.equal(sharedRes.status, 201);
    const sharedId = sharedRes.json.board.id as string;
    assert.equal(sharedRes.json.board.isShared, true);
    assert.equal(sharedRes.json.board.teacherId, teacherA.id);
    assert.equal(sharedRes.json.board.studentId, student1.id);

    // Student1 creates a strictly personal board
    const personalRes = await env.req('POST', '/api/whiteboards', {
      cookie: student1.cookie,
      body: { title: 'Черновик личный', shareWithTeacher: false },
    });
    assert.equal(personalRes.status, 201);
    const personalId = personalRes.json.board.id as string;
    assert.equal(personalRes.json.board.isShared, false);

    // Linked teacherA can access shared board, cannot access student1's personal board
    const teacherAGetShared = await env.req('GET', `/api/whiteboards/${sharedId}`, {
      cookie: teacherA.cookie,
    });
    assert.equal(teacherAGetShared.status, 200);
    assert.equal(teacherAGetShared.json.board.title, 'Парабола и корни');

    const teacherAGetPersonal = await env.req('GET', `/api/whiteboards/${personalId}`, {
      cookie: teacherA.cookie,
    });
    assert.equal(teacherAGetPersonal.status, 403);

    // Unlinked teacherB and unrelated student2 are denied
    const teacherBGet = await env.req('GET', `/api/whiteboards/${sharedId}`, {
      cookie: teacherB.cookie,
    });
    assert.equal(teacherBGet.status, 403);

    const student2Get = await env.req('GET', `/api/whiteboards/${sharedId}`, {
      cookie: student2.cookie,
    });
    assert.equal(student2Get.status, 403);

    // TeacherA cannot create a board for unlinked student2
    const forbiddenCreate = await env.req('POST', '/api/whiteboards', {
      cookie: teacherA.cookie,
      body: { title: 'Чужой ученик', studentId: student2.id },
    });
    assert.equal(forbiddenCreate.status, 403);

    // TeacherA saves scene and renames shared board
    const saveRes = await env.req('PUT', `/api/whiteboards/${sharedId}/scene`, {
      cookie: teacherA.cookie,
      body: {
        sceneData: {
          elements: [
            { id: 'el-1', type: 'rectangle', version: 2, versionNonce: 100, isDeleted: false },
          ],
          appState: { viewBackgroundColor: '#ffffff' },
          files: {},
        },
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.json.version, 2);

    const renameRes = await env.req('PATCH', `/api/whiteboards/${sharedId}`, {
      cookie: teacherA.cookie,
      body: { title: 'Квадратичная функция' },
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.json.board.title, 'Квадратичная функция');

    // Admin sees both boards
    const adminList = await env.req('GET', '/api/whiteboards', { cookie: admin.cookie });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json.boards.length, 2);

    // Delete board
    const delRes = await env.req('DELETE', `/api/whiteboards/${personalId}`, {
      cookie: student1.cookie,
    });
    assert.equal(delRes.status, 200);
    const afterDel = await env.req('GET', `/api/whiteboards/${personalId}`, {
      cookie: student1.cookie,
    });
    assert.equal(afterDel.status, 404);
  } finally {
    await env.cleanup();
  }
});

test('whiteboard WS hub syncs elements, cursors, auth, and persists to DB', async () => {
  const env = await makeEnv();
  try {
    const { teacherA, teacherB, student1 } = await env.seedUsers();

    assert.equal(matchWhiteboardWsPath('/api/whiteboards/abc-123/ws'), 'abc-123');
    assert.equal(matchWhiteboardWsPath('/api/whiteboards/abc-123/scene'), null);

    const created = await env.req('POST', '/api/whiteboards', {
      cookie: teacherA.cookie,
      body: { title: 'Совместный разбор', studentId: student1.id },
    });
    assert.equal(created.status, 201);
    const boardId = created.json.board.id as string;

    // WS auth check
    const noCookie = await authorizeWhiteboardWsRequest(env.sql, boardId, '');
    assert.equal(noCookie.ok, false);
    assert.equal(noCookie.status, 401);

    const forbiddenWs = await authorizeWhiteboardWsRequest(env.sql, boardId, teacherB.cookie);
    assert.equal(forbiddenWs.ok, false);
    assert.equal(forbiddenWs.status, 403);

    const teacherAuth = await authorizeWhiteboardWsRequest(env.sql, boardId, teacherA.cookie);
    const studentAuth = await authorizeWhiteboardWsRequest(env.sql, boardId, student1.cookie);
    assert.equal(teacherAuth.ok, true);
    assert.equal(studentAuth.ok, true);
    if (!teacherAuth.ok || !studentAuth.ok) return;

    const sockT = makeMockSocket();
    const sockS = makeMockSocket();

    const metaT = env.app.whiteboardHub.join(
      boardId,
      sockT.socket,
      { id: teacherAuth.user.id, fullName: teacherAuth.user.full_name, role: teacherAuth.user.role },
      { scene: teacherAuth.scene, version: teacherAuth.version },
    );
    const metaS = env.app.whiteboardHub.join(
      boardId,
      sockS.socket,
      { id: studentAuth.user.id, fullName: studentAuth.user.full_name, role: studentAuth.user.role },
      { scene: studentAuth.scene, version: studentAuth.version },
    );

    assert.equal(env.app.whiteboardHub.getActiveCount(boardId), 2);
    assert.equal(sockT.sent[0].type, 'init');
    assert.equal(sockT.sent[1].type, 'peer_joined');
    assert.equal(sockS.sent[0].type, 'init');
    assert.equal((sockS.sent[0].peers as unknown[]).length, 1);

    // Teacher draws a formula image element + file
    env.app.whiteboardHub.handleMessage(
      metaT,
      JSON.stringify({
        type: 'scene_update',
        elements: [
          {
            id: 'formula-el-1',
            type: 'image',
            fileId: 'file-1',
            version: 1,
            versionNonce: 500,
            isDeleted: false,
          },
        ],
        files: {
          'file-1': {
            id: 'file-1',
            mimeType: 'image/svg+xml',
            dataURL: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
            created: 1700000000000,
          },
        },
      }),
    );

    const studentUpdate = sockS.sent.find((m) => m.type === 'scene_update');
    assert.ok(studentUpdate);
    assert.equal((studentUpdate.elements as unknown[]).length, 1);
    assert.ok((studentUpdate.files as Record<string, unknown>)['file-1']);

    // Student moves pointer
    env.app.whiteboardHub.handleMessage(
      metaS,
      JSON.stringify({
        type: 'pointer_update',
        pointer: { x: 120, y: 240, tool: 'pointer' },
        button: 'down',
        selectedElementIds: { 'formula-el-1': true },
      }),
    );
    const teacherPointer = sockT.sent.find((m) => m.type === 'pointer_update');
    assert.ok(teacherPointer);
    assert.deepEqual((teacherPointer.peer as Record<string, unknown>).pointer, {
      x: 120,
      y: 240,
      tool: 'pointer',
    });

    // Flush to DB and verify persistence
    await env.app.whiteboardHub.flushAll();
    const fetched = await env.req('GET', `/api/whiteboards/${boardId}`, {
      cookie: student1.cookie,
    });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.board.sceneData.elements.length, 1);
    assert.equal(fetched.json.board.sceneData.elements[0].id, 'formula-el-1');
    assert.ok(fetched.json.board.sceneData.files['file-1']);

    // Leave cleanup
    env.app.whiteboardHub.leave(metaS);
    assert.ok(sockT.sent.some((m) => m.type === 'peer_left'));
    env.app.whiteboardHub.leave(metaT);
  } finally {
    await env.cleanup();
  }
});

test('mergeExcalidrawElements resolves version and versionNonce deterministically', () => {
  const base = [
    { id: 'a', version: 2, versionNonce: 50 },
    { id: 'b', version: 3, versionNonce: 20 },
  ];
  const incoming = [
    { id: 'a', version: 3, versionNonce: 99 }, // higher version wins
    { id: 'b', version: 3, versionNonce: 10 }, // same version, lower nonce wins
    { id: 'c', version: 1, versionNonce: 1 }, // new element added
  ];
  const { merged, changed } = mergeExcalidrawElements(base, incoming);
  assert.equal(merged.length, 3);
  assert.equal(changed.length, 3);
  assert.equal(merged.find((e) => e.id === 'a')?.version, 3);
  assert.equal(merged.find((e) => e.id === 'b')?.versionNonce, 10);

  // Stale update ignored
  const stale = mergeExcalidrawElements(merged, [{ id: 'a', version: 2, versionNonce: 1 }]);
  assert.equal(stale.changed.length, 0);
  assert.equal(stale.merged.find((e) => e.id === 'a')?.version, 3);
});
