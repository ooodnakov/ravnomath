import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createApp } from '../server/app-hono.ts';
import { createMailer } from '../server/shared/mailer.ts';
import { resolveHostAction } from '../server/shared/host-routing.ts';
import type { SendMailInput } from '../server/types.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

interface ReqOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
  rawCookie: string;
}

async function makeEnv(appOptions: Record<string, unknown> = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-groups-signup-'));
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    isDev: false,
    ...appOptions,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, cookie = '', bearer = '' }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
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
      rawCookie: setCookieHeader,
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { app, sql, req, cleanup };
}

test('student groups: CRUD, strict cross-teacher RBAC, member links, and transactional bulk assign', async () => {
  const env = await makeEnv();
  try {
    const { req } = env;

    // 1. Seed admin, Teacher A, Teacher B, and students S1, S2 (Teacher A) + S3 (Teacher B)
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@groups.test', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);
    const adminCookie = adminReg.cookie;

    const teacherInv = await req('POST', '/api/teacher/invites', {
      cookie: adminCookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    assert.equal(teacherInv.status, 201);

    const tAReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherA@groups.test',
        password: 'password123',
        fullName: 'Преподаватель А',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(tAReg.status, 201);
    const tACookie = tAReg.cookie;

    const tBReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacherB@groups.test',
        password: 'password123',
        fullName: 'Преподаватель Б',
        inviteCode: teacherInv.json.code,
      },
    });
    assert.equal(tBReg.status, 201);
    const tBCookie = tBReg.cookie;

    const invA = await req('POST', '/api/teacher/invites', {
      cookie: tACookie,
      body: { role: 'student', maxUses: 5 },
    });
    const invB = await req('POST', '/api/teacher/invites', {
      cookie: tBCookie,
      body: { role: 'student', maxUses: 5 },
    });

    const s1 = await req('POST', '/api/auth/register', {
      body: {
        email: 's1@groups.test',
        password: 'password123',
        fullName: 'Софья Первая',
        grade: '7 класс',
        inviteCode: invA.json.code,
      },
    });
    const s2 = await req('POST', '/api/auth/register', {
      body: {
        email: 's2@groups.test',
        password: 'password123',
        fullName: 'Иван Второй',
        grade: '7 класс',
        inviteCode: invA.json.code,
      },
    });
    const s3 = await req('POST', '/api/auth/register', {
      body: {
        email: 's3@groups.test',
        password: 'password123',
        fullName: 'Ольга Чужая',
        grade: '8 класс',
        inviteCode: invB.json.code,
      },
    });
    assert.equal(s1.status, 201);
    assert.equal(s2.status, 201);
    assert.equal(s3.status, 201);

    const s1Id = s1.json.user.id;
    const s2Id = s2.json.user.id;
    const s3Id = s3.json.user.id;

    // Student cannot access teacher groups endpoint
    assert.equal((await req('GET', '/api/teacher/groups', { cookie: s1.cookie })).status, 403);

    // 2. Teacher A cannot create a group with an unlinked student (S3 belongs to Teacher B)
    const badCreate = await req('POST', '/api/teacher/groups', {
      cookie: tACookie,
      body: { title: 'Чужой класс', studentIds: [s3Id] },
    });
    assert.equal(badCreate.status, 403);

    // 3. Teacher A creates group with S1
    const created = await req('POST', '/api/teacher/groups', {
      cookie: tACookie,
      body: { title: '7А класс', description: 'Вторник и четверг', studentIds: [s1Id] },
    });
    assert.equal(created.status, 201);
    const groupId = created.json.group.id;
    assert.equal(created.json.group.title, '7А класс');
    assert.equal(created.json.group.members.length, 1);
    assert.equal(created.json.group.members[0].id, s1Id);

    // 4. Teacher A updates title & description
    const patched = await req('PATCH', `/api/teacher/groups/${groupId}`, {
      cookie: tACookie,
      body: { title: '7А — Алгебра', description: 'Основная группа' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.group.title, '7А — Алгебра');
    assert.equal(patched.json.group.description, 'Основная группа');

    // 5. Teacher A adds S2, and cannot add unlinked S3
    const addS2 = await req('POST', `/api/teacher/groups/${groupId}/members`, {
      cookie: tACookie,
      body: { studentIds: [s2Id] },
    });
    assert.equal(addS2.status, 200);
    assert.equal(addS2.json.group.members.length, 2);

    const addS3 = await req('POST', `/api/teacher/groups/${groupId}/members`, {
      cookie: tACookie,
      body: { studentId: s3Id },
    });
    assert.equal(addS3.status, 403);

    // 6. Strict cross-teacher isolation: Teacher B sees 0 groups and gets 403 on every mutation
    const tBList = await req('GET', '/api/teacher/groups', { cookie: tBCookie });
    assert.equal(tBList.status, 200);
    assert.equal(tBList.json.groups.length, 0);

    assert.equal(
      (await req('PATCH', `/api/teacher/groups/${groupId}`, { cookie: tBCookie, body: { title: 'Взлом' } })).status,
      403,
    );
    assert.equal(
      (await req('POST', `/api/teacher/groups/${groupId}/members`, { cookie: tBCookie, body: { studentId: s3Id } })).status,
      403,
    );
    assert.equal(
      (await req('DELETE', `/api/teacher/groups/${groupId}/members/${s1Id}`, { cookie: tBCookie })).status,
      403,
    );
    assert.equal(
      (await req('DELETE', `/api/teacher/groups/${groupId}`, { cookie: tBCookie })).status,
      403,
    );

    // 7. Create homework and bulk-assign to Teacher A's group (2 students)
    const hw = await req('POST', '/api/teacher/homework', {
      cookie: tACookie,
      body: {
        title: 'Дроби: контрольный лист',
        questions: [
          { id: 'q1', type: 'fraction', topic: 'Дроби', prompt: 'Найдите $\\frac{1}{6}+\\frac{1}{4}$', answer: '5/12' },
        ],
      },
    });
    assert.equal(hw.status, 201);
    const hwId = hw.json.id;

    // Teacher B cannot bulk-assign Teacher A's group
    assert.equal(
      (await req('POST', `/api/teacher/groups/${groupId}/assign`, { cookie: tBCookie, body: { homeworkId: hwId } })).status,
      403,
    );

    const bulkRes = await req('POST', `/api/teacher/groups/${groupId}/assign`, {
      cookie: tACookie,
      body: {
        homeworkId: hwId,
        titleOverride: 'Домашняя для 7А',
        dueAt: '2027-05-01T20:00:00.000Z',
        maxAttempts: 4,
        showAnswersAfterReview: true,
      },
    });
    assert.equal(bulkRes.status, 201);
    assert.equal(bulkRes.json.ok, true);
    assert.equal(bulkRes.json.assignedCount, 2);
    assert.equal(bulkRes.json.assignmentIds.length, 2);

    // Both S1 and S2 received their assignments AND notifications
    const [s1Asgn, s2Asgn, s3Asgn, s1Notif, s2Notif] = await Promise.all([
      req('GET', '/api/me/assignments', { cookie: s1.cookie }),
      req('GET', '/api/me/assignments', { cookie: s2.cookie }),
      req('GET', '/api/me/assignments', { cookie: s3.cookie }),
      req('GET', '/api/notifications', { cookie: s1.cookie }),
      req('GET', '/api/notifications', { cookie: s2.cookie }),
    ]);

    assert.equal(s1Asgn.json.assignments.length, 1);
    assert.equal(s2Asgn.json.assignments.length, 1);
    assert.equal(s3Asgn.json.assignments.length, 0);
    assert.equal(s1Asgn.json.assignments[0].title, 'Домашняя для 7А');
    assert.equal(s2Asgn.json.assignments[0].title, 'Домашняя для 7А');
    assert.ok(bulkRes.json.assignmentIds.includes(s1Asgn.json.assignments[0].id));
    assert.ok(bulkRes.json.assignmentIds.includes(s2Asgn.json.assignments[0].id));

    assert.equal(s1Notif.json.notifications.length, 1);
    assert.equal(s2Notif.json.notifications.length, 1);
    assert.equal(s1Notif.json.notifications[0].kind, 'assignment_assigned');
    assert.equal(s1Notif.json.notifications[0].body, 'Домашняя для 7А');
    assert.equal(s2Notif.json.notifications[0].link, `/assignment/${s2Asgn.json.assignments[0].id}`);

    // Admin sees Teacher A's group
    const adminGroups = await req('GET', '/api/teacher/groups', { cookie: adminCookie });
    assert.equal(adminGroups.status, 200);
    assert.equal(adminGroups.json.groups.length, 1);

    // 8. Remove member S2 and delete group
    const removed = await req('DELETE', `/api/teacher/groups/${groupId}/members/${s2Id}`, {
      cookie: tACookie,
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.json.group.members.length, 1);

    const deleted = await req('DELETE', `/api/teacher/groups/${groupId}`, {
      cookie: tACookie,
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.ok, true);

    const afterDelete = await req('GET', '/api/teacher/groups', { cookie: tACookie });
    assert.equal(afterDelete.json.groups.length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('unlinking a student removes teacher group memberships and list endpoint enforces active teacher_students link', async () => {
  const env = await makeEnv();
  try {
    const { req, sql } = env;

    // Seed admin, Teacher A, Teacher B, and students S1, S2 (both linked to Teacher A, S2 also linked to Teacher B)
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin-unlink@groups.test', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(adminReg.status, 201);
    const adminCookie = adminReg.cookie;

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminCookie,
      body: { role: 'teacher', maxUses: 2 },
    });
    const tAReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'ta-unlink@groups.test',
        password: 'password123',
        fullName: 'Учитель А',
        inviteCode: tInv.json.code,
      },
    });
    const tBReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'tb-unlink@groups.test',
        password: 'password123',
        fullName: 'Учитель Б',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(tAReg.status, 201);
    assert.equal(tBReg.status, 201);

    const sInvA = await req('POST', '/api/teacher/invites', {
      cookie: tAReg.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    const s1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 's1-unlink@groups.test',
        password: 'password123',
        fullName: 'Иван Отвязываемый',
        grade: '8 класс',
        inviteCode: sInvA.json.code,
      },
    });
    const s2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 's2-unlink@groups.test',
        password: 'password123',
        fullName: 'Мария Двойная',
        grade: '8 класс',
        inviteCode: sInvA.json.code,
      },
    });
    const s3Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 's3-unlink@groups.test',
        password: 'password123',
        fullName: 'Пётр Остающийся',
        grade: '9 класс',
        inviteCode: sInvA.json.code,
      },
    });
    assert.equal(s1Reg.status, 201);
    assert.equal(s2Reg.status, 201);
    assert.equal(s3Reg.status, 201);

    const tAId = tAReg.json.user.id as string;
    const tBId = tBReg.json.user.id as string;
    const s1Id = s1Reg.json.user.id as string;
    const s2Id = s2Reg.json.user.id as string;
    const s3Id = s3Reg.json.user.id as string;

    // Also link S2 to Teacher B so DELETE without ?mode=unlink triggers fallback unlink
    const linkB = await req('POST', '/api/admin/teacher-students', {
      cookie: adminCookie,
      body: { teacherId: tBId, studentId: s2Id },
    });
    assert.equal(linkB.status, 201);

    // Teacher A creates a group with S1, S2, S3; Teacher B creates a group with S2
    const gARes = await req('POST', '/api/teacher/groups', {
      cookie: tAReg.cookie,
      body: { title: 'Группа А', studentIds: [s1Id, s2Id, s3Id] },
    });
    const gBRes = await req('POST', '/api/teacher/groups', {
      cookie: tBReg.cookie,
      body: { title: 'Группа Б', studentIds: [s2Id] },
    });
    assert.equal(gARes.status, 201);
    assert.equal(gBRes.status, 201);
    const groupAId = gARes.json.group.id as string;
    const groupBId = gBRes.json.group.id as string;

    // 1. Unlink S1 with ?mode=unlink -> S1 removed from Teacher A's group & hidden from GET /api/teacher/groups
    const unlinkS1 = await req('DELETE', `/api/teacher/students/${s1Id}?mode=unlink`, {
      cookie: tAReg.cookie,
    });
    assert.equal(unlinkS1.status, 200);
    assert.equal(unlinkS1.json.mode, 'unlinked');

    const dbMembersAfterS1 = await sql`
      SELECT student_id FROM student_group_members WHERE group_id = ${groupAId} ORDER BY student_id
    `;
    assert.equal(dbMembersAfterS1.some((r) => r.student_id === s1Id), false);

    const groupsAfterS1 = await req('GET', '/api/teacher/groups', { cookie: tAReg.cookie });
    assert.equal(groupsAfterS1.status, 200);
    assert.deepEqual(
      groupsAfterS1.json.groups[0].members.map((m: { id: string }) => m.id).sort(),
      [s2Id, s3Id].sort(),
    );

    // 2. DELETE S2 without ?mode=unlink falls back to unlink (because S2 is linked to Teacher B)
    // and removes S2 from Teacher A's group WITHOUT touching Teacher B's group
    const unlinkS2 = await req('DELETE', `/api/teacher/students/${s2Id}`, {
      cookie: tAReg.cookie,
    });
    assert.equal(unlinkS2.status, 200);
    assert.equal(unlinkS2.json.mode, 'unlinked');

    const groupsAfterS2A = await req('GET', '/api/teacher/groups', { cookie: tAReg.cookie });
    assert.deepEqual(
      groupsAfterS2A.json.groups[0].members.map((m: { id: string }) => m.id),
      [s3Id],
    );
    const groupsAfterS2B = await req('GET', '/api/teacher/groups', { cookie: tBReg.cookie });
    assert.equal(groupsAfterS2B.json.groups[0].id, groupBId);
    assert.deepEqual(
      groupsAfterS2B.json.groups[0].members.map((m: { id: string }) => m.id),
      [s2Id],
    );

    // 3. Admin unlink via DELETE /api/admin/teacher-students also cleans up group membership
    const adminUnlinkB = await req(
      'DELETE',
      `/api/admin/teacher-students?teacherId=${encodeURIComponent(tBId)}&studentId=${encodeURIComponent(s2Id)}`,
      { cookie: adminCookie },
    );
    assert.equal(adminUnlinkB.status, 200);
    const groupsBAfterAdminUnlink = await req('GET', '/api/teacher/groups', { cookie: tBReg.cookie });
    assert.equal(groupsBAfterAdminUnlink.json.groups[0].members.length, 0);

    // 4. Defense-in-depth: even if a stale student_group_members row exists without teacher_students,
    // GET /api/teacher/groups never exposes unlinked student's name/email/grade to Teacher A
    await sql`DELETE FROM teacher_students WHERE teacher_id = ${tAId} AND student_id = ${s3Id}`;
    const staleMembers = await sql`
      SELECT student_id FROM student_group_members WHERE group_id = ${groupAId} AND student_id = ${s3Id}
    `;
    assert.equal(staleMembers.length, 1);

    const groupsWithStaleRow = await req('GET', '/api/teacher/groups', { cookie: tAReg.cookie });
    assert.equal(groupsWithStaleRow.status, 200);
    assert.equal(groupsWithStaleRow.json.groups[0].members.length, 0);
    assert.equal(JSON.stringify(groupsWithStaleRow.json).includes('s3-unlink@groups.test'), false);
    assert.equal(JSON.stringify(groupsWithStaleRow.json).includes('Пётр Остающийся'), false);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('open student self-registration forces student role, sends verification email, preserves invites, and respects PUBLIC_SIGNUP_ENABLED=false', async () => {
  const sentEmails: SendMailInput[] = [];
  const mailer = createMailer({
    user: 'noreply@example.com',
    from: 'Математика <noreply@example.com>',
    sendRaw: async (msg) => {
      sentEmails.push(msg);
    },
  });

  const prevEnv = process.env.PUBLIC_SIGNUP_ENABLED;
  delete process.env.PUBLIC_SIGNUP_ENABLED;

  const env = await makeEnv({ mailer, appUrl: 'https://app.example.com' });
  try {
    const { req } = env;

    // Default: publicSignupEnabled = true in /api/auth/me
    const meGuest = await req('GET', '/api/auth/me');
    assert.equal(meGuest.status, 200);
    assert.equal(meGuest.json.publicSignupEnabled, true);

    // First user becomes admin
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'first@signup.test', password: 'password123', fullName: 'Первый Админ' },
    });
    assert.equal(adminReg.status, 201);
    assert.equal(adminReg.json.user.role, 'admin');

    // Public student self-signup without invite ignores spoofed role='admin'
    const selfAdminAttempt = await req('POST', '/api/auth/register', {
      body: {
        email: 'open1@signup.test',
        password: 'password123',
        fullName: 'Самостоятельный Ученик',
        role: 'admin',
        grammaticalGender: 'male',
      },
    });
    assert.equal(selfAdminAttempt.status, 201);
    assert.equal(selfAdminAttempt.json.user.role, 'student');
    assert.equal(selfAdminAttempt.json.user.grammaticalGender, 'male');
    assert.ok(selfAdminAttempt.rawCookie.includes('math_session='));
    assert.equal(selfAdminAttempt.json.verificationEmailSent, true);
    while (await env.app.deps.jobs.processNext()) {
      // drain queued send_email jobs
    }
    assert.ok(sentEmails.some((m) => m.to === 'open1@signup.test'));

    // Also ignores spoofed role='teacher'
    const selfTeacherAttempt = await req('POST', '/api/auth/register', {
      body: {
        email: 'open2@signup.test',
        password: 'password123',
        fullName: 'Другой Ученик',
        role: 'teacher',
      },
    });
    assert.equal(selfTeacherAttempt.status, 201);
    assert.equal(selfTeacherAttempt.json.user.role, 'student');

    // Invalid invite code is still rejected even when public signup is enabled
    const badInvite = await req('POST', '/api/auth/register', {
      body: {
        email: 'badinv@signup.test',
        password: 'password123',
        fullName: 'Неверный Код',
        inviteCode: 'does-not-exist-12345',
      },
    });
    assert.equal(badInvite.status, 400);

    // Valid invite code still assigns invited role (teacher)
    const inv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 1 },
    });
    const invitedTeacher = await req('POST', '/api/auth/register', {
      body: {
        email: 'invited-teacher@signup.test',
        password: 'password123',
        fullName: 'Приглашённый Преподаватель',
        inviteCode: inv.json.code,
      },
    });
    assert.equal(invitedTeacher.status, 201);
    assert.equal(invitedTeacher.json.user.role, 'teacher');

    // When PUBLIC_SIGNUP_ENABLED=false, /api/auth/me reflects it and invite-less register returns 400
    process.env.PUBLIC_SIGNUP_ENABLED = 'false';
    const meClosed = await req('GET', '/api/auth/me');
    assert.equal(meClosed.status, 200);
    assert.equal(meClosed.json.publicSignupEnabled, false);

    const blockedSignup = await req('POST', '/api/auth/register', {
      body: {
        email: 'closed@signup.test',
        password: 'password123',
        fullName: 'Закрытая Регистрация',
      },
    });
    assert.equal(blockedSignup.status, 400);
  } finally {
    if (prevEnv === undefined) delete process.env.PUBLIC_SIGNUP_ENABLED;
    else process.env.PUBLIC_SIGNUP_ENABLED = prevEnv;
    await env.cleanup();
  }
}, 30_000);

test('host-routing serves /try, /privacy, /terms on example.com and app.example.com and PWA assets are valid', () => {
  const hostCfg = {
    landingHost: 'example.com',
    appUrl: 'https://app.example.com',
    landingUrl: 'https://example.com',
  };
  for (const pathname of ['/try', '/try/', '/privacy', '/privacy/', '/terms', '/terms/']) {
    assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname }), {
      kind: 'html',
      mode: 'landing',
    });
    assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname }), {
      kind: 'html',
      mode: 'app',
    });
  }

  // App-only routes still redirect from example.com to app.example.com
  assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname: '/register' }), {
    kind: 'redirect',
    status: 302,
    location: 'https://app.example.com/register',
  });

  // PWA static assets bypass redirects on both hosts
  for (const asset of ['/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png']) {
    assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'example.com', pathname: asset }), { kind: 'asset' });
    assert.deepEqual(resolveHostAction({ ...hostCfg, host: 'app.example.com', pathname: asset }), { kind: 'asset' });
  }

  // Validate manifest JSON, service worker /api/ bypass, and PNG icons
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8')) as {
    short_name: string;
    display: string;
    background_color: string;
    theme_color: string;
    icons: Array<{ src: string; sizes: string }>;
  };
  assert.equal(manifest.short_name, 'Математика');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#eef1f3');
  assert.equal(manifest.theme_color, '#1f4fd8');
  assert.ok(manifest.icons.some((i) => i.src === '/icon-192.png' && i.sizes === '192x192'));
  assert.ok(manifest.icons.some((i) => i.src === '/icon-512.png' && i.sizes === '512x512'));

  const sw = readFileSync('public/sw.js', 'utf8');
  assert.ok(sw.includes("p.startsWith('/api/')"));
  assert.ok(sw.includes("request.method !== 'GET'"));

  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const iconChecks: ReadonlyArray<[string, number]> = [
    ['public/icon-192.png', 192],
    ['public/icon-512.png', 512],
  ];
  for (const [file, size] of iconChecks) {
    const buf = readFileSync(file);
    assert.deepEqual(buf.subarray(0, 8), pngSig);
    assert.equal(buf.readUInt32BE(16), size);
    assert.equal(buf.readUInt32BE(20), size);
  }
});
