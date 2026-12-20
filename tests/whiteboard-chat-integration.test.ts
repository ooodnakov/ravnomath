import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { authorizeWhiteboardWsRequest } from '../server/modules/whiteboards.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

// Minimal valid 1x1 PNG bytes
const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x60,
  0x00, 0x00, 0x00, 0x05, 0x00, 0x01, 0xa5, 0xf6, 0x45, 0x40, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

interface ReqOptions {
  body?: unknown;
  formData?: FormData;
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
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-wb-chat-'));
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
    { body = undefined, formData = undefined, cookie = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    let payload: FormData | string | undefined;
    if (formData) {
      payload = formData;
    } else if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      payload = JSON.stringify(body);
    }
    if (cookie) headers.set('Cookie', cookie);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: payload,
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

  async function seedUsersAndGroup() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@wbchat.local', password: 'password123', fullName: 'Админ' },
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
        email: 'teachera@wbchat.local',
        password: 'password123',
        fullName: 'Учитель А',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherAReg.status, 201);
    const teacherA = { id: teacherAReg.json.user.id as string, cookie: teacherAReg.cookie };

    const teacherBReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherb@wbchat.local',
        password: 'password123',
        fullName: 'Учитель Б',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(teacherBReg.status, 201);
    const teacherB = { id: teacherBReg.json.user.id as string, cookie: teacherBReg.cookie };

    const studentAInv = await req('POST', '/api/teacher/invites', {
      cookie: teacherA.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(studentAInv.status, 201);

    const student1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@wbchat.local',
        password: 'password123',
        fullName: 'Ученик 1',
        inviteCode: studentAInv.json.code,
      },
    });
    assert.equal(student1Reg.status, 201);
    const student1 = { id: student1Reg.json.user.id as string, cookie: student1Reg.cookie };

    const student2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@wbchat.local',
        password: 'password123',
        fullName: 'Ученик 2',
      },
    });
    assert.equal(student2Reg.status, 201);
    const student2 = { id: student2Reg.json.user.id as string, cookie: student2Reg.cookie };

    const groupRes = await req('POST', '/api/teacher/groups', {
      cookie: teacherA.cookie,
      body: {
        title: 'ОГЭ 9 класс',
        description: 'Подготовка к экзамену',
        studentIds: [student1.id],
      },
    });
    assert.equal(groupRes.status, 201);
    const groupA = {
      id: groupRes.json.group.id as string,
      title: groupRes.json.group.title as string,
    };

    return { admin, teacherA, teacherB, student1, student2, groupA };
  }

  return {
    db,
    sql,
    app,
    req,
    seedUsersAndGroup,
    async cleanup() {
      await app.whiteboardHub.closeAll();
      await db.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('POST /api/whiteboards/for-chat handles teacher-student DM boards with strict RBAC', async () => {
  const env = await makeEnv();
  try {
    const { teacherA, teacherB, student1, student2 } = await env.seedUsersAndGroup();

    // Unauthenticated rejected
    const unauth = await env.req('POST', '/api/whiteboards/for-chat', {
      body: { peerId: student1.id },
    });
    assert.equal(unauth.status, 401);

    // Invalid payloads rejected
    const emptyBody = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: {},
    });
    assert.equal(emptyBody.status, 400);

    const bothTargets = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, groupId: 'some-group' },
    });
    assert.equal(bothTargets.status, 400);

    // Student with linked teacher before any board exists gets board: null (no auto-create)
    const studentBefore = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: student1.cookie,
      body: { peerId: teacherA.id },
    });
    assert.equal(studentBefore.status, 200);
    assert.equal(studentBefore.json.board, null);
    assert.equal(studentBefore.json.created, false);

    // Student with unlinked teacher is rejected with 403
    const studentUnlinked = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: student1.cookie,
      body: { peerId: teacherB.id },
    });
    assert.equal(studentUnlinked.status, 403);

    // Teacher with unlinked student is rejected with 403
    const teacherUnlinked = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { peerId: student2.id },
    });
    assert.equal(teacherUnlinked.status, 403);

    // Teacher with linked student creates a new shared board
    const createdRes = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, title: 'Разбор геометрии' },
    });
    assert.equal(createdRes.status, 201);
    assert.equal(createdRes.json.created, true);
    assert.equal(createdRes.json.board.isShared, true);
    assert.equal(createdRes.json.board.teacherId, teacherA.id);
    assert.equal(createdRes.json.board.studentId, student1.id);
    assert.equal(createdRes.json.board.groupId, null);
    assert.equal(createdRes.json.board.title, 'Разбор геометрии');
    const dmBoardId = createdRes.json.board.id as string;

    // Second call by teacher reuses the same board
    const reusedRes = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id },
    });
    assert.equal(reusedRes.status, 200);
    assert.equal(reusedRes.json.created, false);
    assert.equal(reusedRes.json.board.id, dmBoardId);

    // Linked student now finds the shared board
    const studentAfter = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: student1.cookie,
      body: { peerId: teacherA.id },
    });
    assert.equal(studentAfter.status, 200);
    assert.equal(studentAfter.json.created, false);
    assert.equal(studentAfter.json.board.id, dmBoardId);
  } finally {
    await env.cleanup();
  }
});

test('POST /api/whiteboards/for-chat handles group boards, WS access, and strict group RBAC', async () => {
  const env = await makeEnv();
  try {
    const { teacherA, teacherB, student1, student2, groupA } = await env.seedUsersAndGroup();

    // Nonexistent group -> 404
    const missingGroup = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { groupId: 'missing-group-id' },
    });
    assert.equal(missingGroup.status, 404);

    // Other teacher rejected with 403
    const teacherBGroup = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherB.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(teacherBGroup.status, 403);

    // Non-member student rejected with 403
    const nonMemberBefore = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: student2.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(nonMemberBefore.status, 403);

    // Group member student before board exists gets board: null
    const memberBefore = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: student1.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(memberBefore.status, 200);
    assert.equal(memberBefore.json.board, null);

    // Owner teacher creates group board
    const createdGroupBoard = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(createdGroupBoard.status, 201);
    assert.equal(createdGroupBoard.json.created, true);
    assert.equal(createdGroupBoard.json.board.groupId, groupA.id);
    assert.equal(createdGroupBoard.json.board.groupName, groupA.title);
    assert.equal(createdGroupBoard.json.board.isShared, true);
    const groupBoardId = createdGroupBoard.json.board.id as string;

    // Owner teacher reuses existing group board
    const reusedGroupBoard = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(reusedGroupBoard.status, 200);
    assert.equal(reusedGroupBoard.json.created, false);
    assert.equal(reusedGroupBoard.json.board.id, groupBoardId);

    // Group member student finds it via /for-chat, lists it in GET /api/whiteboards, reads it, and passes WS auth
    const memberAfter = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: student1.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(memberAfter.status, 200);
    assert.equal(memberAfter.json.board.id, groupBoardId);

    const student1List = await env.req('GET', '/api/whiteboards', { cookie: student1.cookie });
    assert.equal(student1List.status, 200);
    assert.ok(student1List.json.boards.some((b: { id: string }) => b.id === groupBoardId));

    const student1Get = await env.req('GET', `/api/whiteboards/${encodeURIComponent(groupBoardId)}`, {
      cookie: student1.cookie,
    });
    assert.equal(student1Get.status, 200);
    assert.equal(student1Get.json.board.groupId, groupA.id);

    const memberWs = await authorizeWhiteboardWsRequest(env.sql, groupBoardId, student1.cookie);
    assert.equal(memberWs.ok, true);

    // Group member student cannot delete the group board
    const memberDelete = await env.req('DELETE', `/api/whiteboards/${encodeURIComponent(groupBoardId)}`, {
      cookie: student1.cookie,
    });
    assert.equal(memberDelete.status, 403);

    // Non-member student and other teacher cannot read or join WS of the group board
    const nonMemberGet = await env.req('GET', `/api/whiteboards/${encodeURIComponent(groupBoardId)}`, {
      cookie: student2.cookie,
    });
    assert.equal(nonMemberGet.status, 403);

    const nonMemberWs = await authorizeWhiteboardWsRequest(env.sql, groupBoardId, student2.cookie);
    assert.equal(nonMemberWs.ok, false);
    assert.equal(nonMemberWs.status, 403);

    const teacherBGet = await env.req('GET', `/api/whiteboards/${encodeURIComponent(groupBoardId)}`, {
      cookie: teacherB.cookie,
    });
    assert.equal(teacherBGet.status, 403);

    const teacherBWs = await authorizeWhiteboardWsRequest(env.sql, groupBoardId, teacherB.cookie);
    assert.equal(teacherBWs.ok, false);
    assert.equal(teacherBWs.status, 403);
  } finally {
    await env.cleanup();
  }
});

test('whiteboard PNG snapshot with contextRef can be sent to DM and group chats', async () => {
  const env = await makeEnv();
  try {
    const { teacherA, student1, groupA } = await env.seedUsersAndGroup();

    const dmBoardRes = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { peerId: student1.id, title: 'Треугольники' },
    });
    assert.equal(dmBoardRes.status, 201);
    const dmBoard = dmBoardRes.json.board;

    // Send snapshot to DM chat
    const dmForm = new FormData();
    dmForm.set('peerId', student1.id);
    dmForm.set('body', `Снимок доски «${dmBoard.title}»`);
    dmForm.set(
      'contextRef',
      JSON.stringify({
        type: 'whiteboard',
        id: dmBoard.id,
        title: dmBoard.title,
        url: `/teacher/boards/${encodeURIComponent(dmBoard.id)}`,
      }),
    );
    dmForm.append(
      'files',
      new File([TINY_PNG_BYTES], 'whiteboard-snapshot.png', { type: 'image/png' }),
    );

    const dmSendRes = await env.req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      formData: dmForm,
    });
    assert.equal(dmSendRes.status, 201);
    assert.equal(dmSendRes.json.message.attachments.length, 1);
    assert.equal(dmSendRes.json.message.attachments[0].mimeType, 'image/png');
    assert.equal(dmSendRes.json.message.contextRef?.type, 'whiteboard');
    assert.equal(dmSendRes.json.message.contextRef?.id, dmBoard.id);

    // Send snapshot to group chat
    const groupBoardRes = await env.req('POST', '/api/whiteboards/for-chat', {
      cookie: teacherA.cookie,
      body: { groupId: groupA.id },
    });
    assert.equal(groupBoardRes.status, 201);
    const groupBoard = groupBoardRes.json.board;

    const groupForm = new FormData();
    groupForm.set('groupId', groupA.id);
    groupForm.set('body', 'Итоговый чертёж с урока');
    groupForm.set(
      'contextRef',
      JSON.stringify({
        type: 'whiteboard',
        id: groupBoard.id,
        title: groupBoard.title,
        url: `/teacher/boards/${encodeURIComponent(groupBoard.id)}`,
      }),
    );
    groupForm.append(
      'files',
      new File([TINY_PNG_BYTES], 'whiteboard-snapshot.png', { type: 'image/png' }),
    );

    const groupSendRes = await env.req('POST', '/api/chat/messages', {
      cookie: teacherA.cookie,
      formData: groupForm,
    });
    assert.equal(groupSendRes.status, 201);
    assert.equal(groupSendRes.json.message.groupId, groupA.id);
    assert.equal(groupSendRes.json.message.attachments.length, 1);
    assert.equal(groupSendRes.json.message.contextRef?.type, 'whiteboard');
    assert.equal(groupSendRes.json.message.contextRef?.id, groupBoard.id);
  } finally {
    await env.cleanup();
  }
});
