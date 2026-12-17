import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';
import { createApp } from '../server/app-hono.ts';
import { seedInitialContent } from '../server/modules/legacy.ts';
import { syncRepoNotes } from '../server/notes-sync.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

interface ReqOptions {
  body?: unknown;
  formData?: FormData;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}

interface ReqResult {
  status: number;
  headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-content-crud-'));
  const fixtures = createTestContentFixtures('anymath-content-crud-fixtures-');
  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    notesDir: fixtures.notesDir,
    initialHomeworkPath: fixtures.initialHomeworkPath,
    starterBankPath: fixtures.starterBankPath,
    textbooksPath: fixtures.textbooksPath,
    isDev: false,
  });

  async function req(
    method: string,
    urlPath: string,
    { body = undefined, formData = undefined, cookie = '', bearer = '', headers: extraHeaders = {} }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers(extraHeaders);
    if (body !== undefined && !formData) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);

    const response = await app.fetch(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers,
        body: formData || (body !== undefined ? JSON.stringify(body) : undefined),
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
    return { status: response.status, headers: response.headers, json, cookie: nextCookie };
  }

  async function mcpCall(token: string, method: string, params: Record<string, unknown> = {}) {
    const response = await app.fetch(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await response.json().catch(() => null);
    return { status: response.status, json };
  }

  async function bootstrapUsers() {
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@crud.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const tInv = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'teacher', maxUses: 5 },
    });
    assert.equal(tInv.status, 201);

    const t1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher1@crud.local',
        password: 'password123',
        fullName: 'Преподаватель 1',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(t1Reg.status, 201);

    const t2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'teacher2@crud.local',
        password: 'password123',
        fullName: 'Преподаватель 2',
        inviteCode: tInv.json.code,
      },
    });
    assert.equal(t2Reg.status, 201);

    const sInv = await req('POST', '/api/teacher/invites', {
      cookie: t1Reg.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(sInv.status, 201);

    const s1Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student1@crud.local',
        password: 'password123',
        fullName: 'Ученик 1',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(s1Reg.status, 201);

    const s2Reg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student2@crud.local',
        password: 'password123',
        fullName: 'Ученик 2',
        inviteCode: sInv.json.code,
      },
    });
    assert.equal(s2Reg.status, 201);

    return {
      admin: { user: adminReg.json.user, cookie: adminReg.cookie },
      teacher1: { user: t1Reg.json.user, cookie: t1Reg.cookie },
      teacher2: { user: t2Reg.json.user, cookie: t2Reg.cookie },
      student1: { user: s1Reg.json.user, cookie: s1Reg.cookie },
      student2: { user: s2Reg.json.user, cookie: s2Reg.cookie },
    };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { db, sql, app, uploadDir, fixtures, req, mcpCall, bootstrapUsers, cleanup };
}

function sampleHomework(title: string, extra: Record<string, unknown> = {}) {
  return {
    title,
    description: 'Описание работы',
    questions: [
      { id: 'q1', type: 'number', topic: 'Уравнения', prompt: 'Решите $2x = 10$', answer: 5 },
    ],
    ...extra,
  };
}

test('Homework CRUD on /api/teacher/homework and /api/admin/homework with RBAC, validation, and prac-* protection', async () => {
  const env = await makeEnv();
  try {
    const { sql } = env;
    const { admin, teacher1, teacher2, student1 } = await env.bootstrapUsers();

    // Create a course & module to test module_id preservation and explicit updates
    const courseRes = await env.req('POST', '/api/courses', {
      cookie: admin.cookie,
      body: { title: 'Алгебра 8' },
    });
    assert.equal(courseRes.status, 201);
    const modRes = await env.req('POST', `/api/courses/${courseRes.json.course.id}/modules`, {
      cookie: admin.cookie,
      body: { title: 'Модуль 1' },
    });
    assert.equal(modRes.status, 201);
    const moduleId = modRes.json.module.id as string;

    // POST /api/teacher/homework returns { id, homework } with counts 0
    const createT1 = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: sampleHomework('Работа учителя 1', { moduleId, allowAttachments: false }),
    });
    assert.equal(createT1.status, 201);
    assert.equal(typeof createT1.json.id, 'string');
    assert.equal(createT1.json.homework.id, createT1.json.id);
    assert.equal(createT1.json.homework.created_by, teacher1.user.id);
    assert.equal(createT1.json.homework.module_id, moduleId);
    assert.equal(createT1.json.homework.allow_attachments, false);
    assert.equal(createT1.json.homework.grading_mode, 'auto');
    assert.equal(createT1.json.homework.submission_count, 0);
    assert.equal(createT1.json.homework.assignment_count, 0);
    const hwT1Id = createT1.json.id as string;

    // POST /api/admin/homework returns { id, homework }
    const createAdmin = await env.req('POST', '/api/admin/homework', {
      cookie: admin.cookie,
      body: sampleHomework('Работа админа'),
    });
    assert.equal(createAdmin.status, 201);
    assert.equal(createAdmin.json.homework.id, createAdmin.json.id);
    assert.equal(createAdmin.json.homework.created_by, admin.user.id);
    assert.equal(createAdmin.json.homework.submission_count, 0);
    assert.equal(createAdmin.json.homework.assignment_count, 0);
    const hwAdminId = createAdmin.json.id as string;

    const createT2 = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher2.cookie,
      body: sampleHomework('Работа учителя 2'),
    });
    assert.equal(createT2.status, 201);
    const hwT2Id = createT2.json.id as string;

    // PUT /api/teacher/homework/:id updates own homework, strips transport id, recomputes grading_mode, preserves module_id & allow_attachments
    const updT1 = await env.req('PUT', `/api/teacher/homework/${hwT1Id}`, {
      cookie: teacher1.cookie,
      body: {
        id: 'stale-transport-id',
        title: 'Работа учителя 1 (обновлена)',
        description: 'Новое описание',
        questions: [
          { id: 'q1', type: 'number', topic: 'Уравнения', prompt: 'Решите $3x = 12$', answer: 4 },
          { id: 'q2', type: 'open', topic: 'Доказательство', prompt: 'Объясните решение' },
        ],
      },
    });
    assert.equal(updT1.status, 200);
    assert.equal(updT1.json.ok, true);
    assert.equal(updT1.json.id, hwT1Id);
    assert.equal(updT1.json.homework.title, 'Работа учителя 1 (обновлена)');
    assert.equal(updT1.json.homework.grading_mode, 'mixed');
    assert.equal(updT1.json.homework.module_id, moduleId);
    assert.equal(updT1.json.homework.allow_attachments, false);
    assert.equal(updT1.json.homework.data.id, undefined);
    assert.equal(updT1.json.homework.submission_count, 0);
    assert.equal(updT1.json.homework.assignment_count, 0);

    // PUT /api/teacher/homework (id in body) explicitly updates allowAttachments and clears moduleId
    const updT1Body = await env.req('PUT', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        id: hwT1Id,
        title: 'Работа учителя 1 (ручная)',
        allowAttachments: true,
        moduleId: null,
        questions: [{ id: 'q1', type: 'open', topic: 'Алгебра', prompt: 'Напишите вывод формулы' }],
      },
    });
    assert.equal(updT1Body.status, 200);
    assert.equal(updT1Body.json.homework.grading_mode, 'manual');
    assert.equal(updT1Body.json.homework.allow_attachments, true);
    assert.equal(updT1Body.json.homework.module_id, null);
    assert.equal(updT1Body.json.homework.data.id, undefined);

    // Validation error returns 400
    const badUpd = await env.req('PUT', `/api/teacher/homework/${hwT1Id}`, {
      cookie: teacher1.cookie,
      body: { title: '', questions: [] },
    });
    assert.equal(badUpd.status, 400);

    // 404 on unknown homework
    assert.equal(
      (await env.req('PUT', '/api/teacher/homework/non-existent-id', {
        cookie: teacher1.cookie,
        body: sampleHomework('Нет'),
      })).status,
      404,
    );
    assert.equal(
      (await env.req('DELETE', '/api/teacher/homework/non-existent-id', { cookie: teacher1.cookie })).status,
      404,
    );

    // prac-* protection: cannot PUT or DELETE practice homework even as admin
    await sql`
      INSERT INTO homework (id, title, data, created_by)
      VALUES ('prac-test-123', 'Практика', ${JSON.stringify(sampleHomework('Практика'))}::jsonb, ${teacher1.user.id})
    `;
    assert.equal(
      (await env.req('PUT', '/api/admin/homework/prac-test-123', {
        cookie: admin.cookie,
        body: sampleHomework('Взлом практики'),
      })).status,
      404,
    );
    assert.equal(
      (await env.req('DELETE', '/api/admin/homework/prac-test-123', { cookie: admin.cookie })).status,
      404,
    );

    // RBAC: teacher1 gets 403 on admin, system (initial-homework-01), and teacher2 homework
    for (const targetId of [hwAdminId, 'initial-homework-01', hwT2Id]) {
      const putDenied = await env.req('PUT', `/api/teacher/homework/${targetId}`, {
        cookie: teacher1.cookie,
        body: sampleHomework('Чужая работа'),
      });
      assert.equal(putDenied.status, 403);
      assert.equal(putDenied.json.error, 'Нет доступа к этой работе');

      const delDenied = await env.req('DELETE', `/api/teacher/homework/${targetId}`, {
        cookie: teacher1.cookie,
      });
      assert.equal(delDenied.status, 403);
      assert.equal(delDenied.json.error, 'Нет доступа к этой работе');
    }

    // Student gets 403 on teacher and admin homework endpoints
    assert.equal((await env.req('GET', '/api/teacher/homework', { cookie: student1.cookie })).status, 403);
    assert.equal(
      (await env.req('PUT', `/api/teacher/homework/${hwT1Id}`, {
        cookie: student1.cookie,
        body: sampleHomework('Ученик'),
      })).status,
      403,
    );
    assert.equal(
      (await env.req('DELETE', `/api/teacher/homework/${hwT1Id}`, { cookie: student1.cookie })).status,
      403,
    );
    assert.equal(
      (await env.req('PUT', `/api/admin/homework/${hwT1Id}`, {
        cookie: student1.cookie,
        body: sampleHomework('Ученик'),
      })).status,
      403,
    );

    // Admin can edit and delete teacher's homework via /api/admin/homework (param and body)
    const adminUpd = await env.req('PUT', '/api/admin/homework', {
      bearer: ADMIN_SECRET,
      body: { id: hwT2Id, ...sampleHomework('Отредактировано админом', { gradingMode: 'manual' }) },
    });
    assert.equal(adminUpd.status, 200);
    assert.equal(adminUpd.json.homework.title, 'Отредактировано админом');
    assert.equal(adminUpd.json.homework.grading_mode, 'manual');

    const adminDel = await env.req('DELETE', '/api/admin/homework', {
      cookie: admin.cookie,
      body: { id: hwT2Id },
    });
    assert.equal(adminDel.status, 200);
    assert.equal(adminDel.json.ok, true);
    assert.equal(adminDel.json.deletedSubmissions, 0);

    // Teacher1 can delete own homework via query string ?id=
    const t1Del = await env.req('DELETE', `/api/teacher/homework?id=${encodeURIComponent(hwT1Id)}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(t1Del.status, 200);
    assert.equal(t1Del.json.ok, true);
    assert.equal((await sql`SELECT id FROM homework WHERE id = ${hwT1Id}`).length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Deleting homework cascades submissions, assignments, drafts, nulls plan_items, cleans storage, and tombstones seed homework', async () => {
  const env = await makeEnv();
  try {
    const { sql, uploadDir } = env;
    const { admin, teacher1, student1, student2 } = await env.bootstrapUsers();

    // Teacher1 creates a homework
    const hwRes = await env.req('POST', '/api/teacher/homework', {
      cookie: teacher1.cookie,
      body: {
        title: 'Работа с вложениями и планом',
        questions: [
          { id: 'q1', type: 'number', topic: 'Дроби', prompt: 'Вычислите $2+2$', answer: 4 },
          { id: 'q2', type: 'open', topic: 'Дроби', prompt: 'Приложите фото решения' },
        ],
      },
    });
    assert.equal(hwRes.status, 201);
    const hwId = hwRes.json.id as string;

    // Assign to student1 and student2
    const assign1Res = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, homeworkId: hwId, maxAttempts: 3 },
    });
    assert.equal(assign1Res.status, 201);
    const assign1Id = assign1Res.json.assignment.id as string;

    const assign2Res = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student2.user.id, homeworkId: hwId, maxAttempts: 3 },
    });
    assert.equal(assign2Res.status, 201);
    const assign2Id = assign2Res.json.assignment.id as string;

    // Save a draft for student2
    const draftRes = await env.req('PUT', `/api/assignments/${assign2Id}/draft`, {
      cookie: student2.cookie,
      body: { answers: { q1: 4 } },
    });
    assert.equal(draftRes.status, 200);

    // Link assignment1 in a study plan item
    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.user.id,
        title: 'План проверки каскада',
        items: [{ kind: 'assignment', assignmentId: assign1Id, title: 'Домашка в плане' }],
      },
    });
    assert.equal(planRes.status, 201);
    const planItemId = planRes.json.plan.items[0].id as string;

    // Upload attachment on assignment1 and submit
    const fd1 = new FormData();
    fd1.append('file', new File([VALID_PNG], 'sol1.png', { type: 'image/png' }));
    fd1.append('assignmentId', assign1Id);
    fd1.append('questionId', 'q2');
    const att1Res = await env.req('POST', '/api/media/upload', { cookie: student1.cookie, formData: fd1 });
    assert.equal(att1Res.status, 201);
    const att1Id = att1Res.json.attachment.id as string;

    const sub1Res = await env.req('POST', `/api/assignments/${assign1Id}/submit`, {
      cookie: student1.cookie,
      body: { answers: { q1: 4, q2: 'Решение на фото' }, attachmentIds: [att1Id] },
    });
    assert.equal(sub1Res.status, 201);

    // Submit a second attempt from student2 so submission_count=2 and assignment_count=2 (guards against join multiplication)
    const sub2Res = await env.req('POST', `/api/assignments/${assign2Id}/submit`, {
      cookie: student2.cookie,
      body: { answers: { q1: 4, q2: 'Второе решение' } },
    });
    assert.equal(sub2Res.status, 201);

    // Also upload an unsubmitted direct homework draft attachment (homework_id set, submission_id IS NULL) as staff
    const fd2 = new FormData();
    fd2.append('file', new File([VALID_PNG], 'draft-hw.png', { type: 'image/png' }));
    fd2.append('homeworkId', hwId);
    fd2.append('questionId', 'q2');
    const att2Res = await env.req('POST', '/api/media/upload', { cookie: teacher1.cookie, formData: fd2 });
    assert.equal(att2Res.status, 201);
    const att2Id = att2Res.json.attachment.id as string;

    const attRows = await sql<{ id: string; storage_key: string }>`
      SELECT id, storage_key FROM submission_attachments WHERE id IN (${att1Id}, ${att2Id})
    `;
    assert.equal(attRows.length, 2);
    for (const row of attRows) {
      assert.equal(existsSync(path.join(uploadDir, row.storage_key)), true);
    }

    // Verify counts on GET /api/teacher/homework, /api/admin/homework, /api/tutor/homework
    for (const [url, opts] of [
      ['/api/teacher/homework', { cookie: teacher1.cookie }],
      ['/api/admin/homework', { cookie: admin.cookie }],
      ['/api/tutor/homework', { bearer: TUTOR_SECRET }],
    ] as const) {
      const listRes = await env.req('GET', url, opts);
      assert.equal(listRes.status, 200);
      const found = listRes.json.homeworks.find((h: { id: string }) => h.id === hwId);
      assert.ok(found, `Expected homework in ${url}`);
      assert.equal(found.submission_count, 2);
      assert.equal(found.assignment_count, 2);
    }

    // Delete homework as owner teacher1
    const delRes = await env.req('DELETE', `/api/teacher/homework/${hwId}`, { cookie: teacher1.cookie });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.ok, true);
    assert.equal(delRes.json.deletedSubmissions, 2);

    // Verify DB cascades & plan_items soft-reference nullification
    assert.equal((await sql`SELECT id FROM homework WHERE id = ${hwId}`).length, 0);
    assert.equal((await sql`SELECT id FROM submissions WHERE homework_id = ${hwId}`).length, 0);
    assert.equal((await sql`SELECT id FROM assignments WHERE homework_id = ${hwId}`).length, 0);
    assert.equal((await sql`SELECT assignment_id FROM drafts WHERE assignment_id IN (${assign1Id}, ${assign2Id})`).length, 0);
    assert.equal((await sql`SELECT id FROM submission_attachments WHERE id IN (${att1Id}, ${att2Id})`).length, 0);

    const planItems = await sql<{ id: string; assignment_id: string | null }>`
      SELECT id, assignment_id FROM plan_items WHERE id = ${planItemId}
    `;
    assert.equal(planItems.length, 1);
    assert.equal(planItems[0].assignment_id, null);

    // Verify storage files were deleted from disk
    for (const row of attRows) {
      assert.equal(existsSync(path.join(uploadDir, row.storage_key)), false);
    }

    // Deleting initial-homework-01 writes tombstone and prevents re-seed on seedInitialContent
    assert.equal((await sql`SELECT id FROM homework WHERE id = 'initial-homework-01'`).length, 1);
    const delSeed = await env.req('DELETE', '/api/admin/homework/initial-homework-01', { cookie: admin.cookie });
    assert.equal(delSeed.status, 200);
    const marker = await sql<{ value: string }>`
      SELECT value FROM app_meta WHERE key = 'deleted_seed_homework:initial-homework-01'
    `;
    assert.equal(marker.length, 1);
    assert.equal(marker[0].value, '1');

    await seedInitialContent(sql, {
      notesDir: env.fixtures.notesDir,
      initialHomeworkPath: env.fixtures.initialHomeworkPath,
      textbooksPath: env.fixtures.textbooksPath,
    });
    assert.equal((await sql`SELECT id FROM homework WHERE id = 'initial-homework-01'`).length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Teacher lesson (notes) CRUD and RBAC on /api/teacher/notes with repo tombstone support', async () => {
  const env = await makeEnv();
  try {
    const { sql } = env;
    const { admin, teacher1, teacher2, student1 } = await env.bootstrapUsers();

    // GET /api/teacher/notes exposes synced repo notes with createdBy: null
    const initialList = await env.req('GET', '/api/teacher/notes', { cookie: teacher1.cookie });
    assert.equal(initialList.status, 200);
    const repoNote = initialList.json.notes.find((n: { id: string }) => n.id === 'initial-note-01');
    assert.ok(repoNote);
    assert.equal(repoNote.createdBy, null);
    assert.equal(repoNote.source, 'repo');

    // POST /api/admin/notes records created_by
    const adminNoteRes = await env.req('POST', '/api/admin/notes', {
      cookie: admin.cookie,
      body: { title: 'Урок админа', topic: 'Алгебра', summary: 'Кратко', content: 'Текст урока $x^2$' },
    });
    assert.equal(adminNoteRes.status, 201);
    assert.equal(adminNoteRes.json.note.createdBy, admin.user.id);
    const adminNoteId = adminNoteRes.json.note.id as string;

    // POST /api/teacher/notes creates note owned by teacher1
    const t1NoteRes = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher1.cookie,
      body: {
        title: 'Урок учителя 1',
        topic: 'Дроби',
        summary: 'Как складывать дроби',
        order: 42,
        content: '## Сложение\n\n$\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}$',
      },
    });
    assert.equal(t1NoteRes.status, 201);
    assert.equal(t1NoteRes.json.note.createdBy, teacher1.user.id);
    assert.equal(t1NoteRes.json.note.source, 'db');
    assert.equal(t1NoteRes.json.note.order, 42);
    const t1NoteId = t1NoteRes.json.note.id as string;

    const t2NoteRes = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher2.cookie,
      body: { title: 'Урок учителя 2', topic: 'Геометрия', content: 'Треугольники' },
    });
    assert.equal(t2NoteRes.status, 201);
    const t2NoteId = t2NoteRes.json.note.id as string;

    // Teacher1 updates own note via :id and body id, preserving sort_order when omitted
    const updT1 = await env.req('PUT', `/api/teacher/notes/${t1NoteId}`, {
      cookie: teacher1.cookie,
      body: {
        title: 'Урок учителя 1 (обновлён)',
        topic: 'Дроби',
        summary: 'Новое описание',
        content: '## Обновлено\n\nТекст',
      },
    });
    assert.equal(updT1.status, 200);
    assert.equal(updT1.json.note.title, 'Урок учителя 1 (обновлён)');
    assert.equal(updT1.json.note.order, 42);
    assert.equal(updT1.json.note.createdBy, teacher1.user.id);

    const updT1Body = await env.req('PUT', '/api/teacher/notes', {
      cookie: teacher1.cookie,
      body: {
        id: t1NoteId,
        title: 'Урок учителя 1 (порядок)',
        topic: 'Дроби',
        order: 10,
        content: 'Новый текст',
      },
    });
    assert.equal(updT1Body.status, 200);
    assert.equal(updT1Body.json.note.order, 10);

    // Validation 400 and 404
    assert.equal(
      (await env.req('PUT', `/api/teacher/notes/${t1NoteId}`, {
        cookie: teacher1.cookie,
        body: { title: '', content: '' },
      })).status,
      400,
    );
    assert.equal(
      (await env.req('PUT', '/api/teacher/notes/missing-note', {
        cookie: teacher1.cookie,
        body: { title: 'Нет', content: 'Текст' },
      })).status,
      404,
    );
    assert.equal(
      (await env.req('DELETE', '/api/teacher/notes/missing-note', { cookie: teacher1.cookie })).status,
      404,
    );

    // RBAC: teacher1 gets 403 on repo note, admin note, and teacher2 note
    for (const targetId of ['initial-note-01', adminNoteId, t2NoteId]) {
      const putDenied = await env.req('PUT', `/api/teacher/notes/${targetId}`, {
        cookie: teacher1.cookie,
        body: { title: 'Нельзя', content: 'Чужой урок' },
      });
      assert.equal(putDenied.status, 403);
      assert.equal(putDenied.json.error, 'Нет доступа к этому уроку');

      const delDenied = await env.req('DELETE', `/api/teacher/notes/${targetId}`, {
        cookie: teacher1.cookie,
      });
      assert.equal(delDenied.status, 403);
      assert.equal(delDenied.json.error, 'Нет доступа к этому уроку');
    }

    // Student gets 403 on /api/teacher/notes
    assert.equal((await env.req('GET', '/api/teacher/notes', { cookie: student1.cookie })).status, 403);
    assert.equal(
      (await env.req('POST', '/api/teacher/notes', {
        cookie: student1.cookie,
        body: { title: 'Ученик', content: 'Текст' },
      })).status,
      403,
    );
    assert.equal(
      (await env.req('PUT', `/api/teacher/notes/${t1NoteId}`, {
        cookie: student1.cookie,
        body: { title: 'Ученик', content: 'Текст' },
      })).status,
      403,
    );
    assert.equal(
      (await env.req('DELETE', `/api/teacher/notes/${t1NoteId}`, { cookie: student1.cookie })).status,
      403,
    );

    // Teacher1 deletes own note
    const delOwn = await env.req('DELETE', `/api/teacher/notes/${t1NoteId}`, { cookie: teacher1.cookie });
    assert.equal(delOwn.status, 200);
    assert.equal(delOwn.json.ok, true);
    assert.equal((await sql`SELECT id FROM notes WHERE id = ${t1NoteId}`).length, 0);

    // Admin manages all notes via /api/teacher/notes, including repo note tombstone
    const adminUpdT2 = await env.req('PUT', `/api/teacher/notes/${t2NoteId}`, {
      cookie: admin.cookie,
      body: { title: 'Правлено админом', topic: 'Геометрия', content: 'Новый текст' },
    });
    assert.equal(adminUpdT2.status, 200);
    assert.equal(adminUpdT2.json.note.title, 'Правлено админом');

    const adminDelRepo = await env.req('DELETE', '/api/teacher/notes/initial-note-01', {
      cookie: admin.cookie,
    });
    assert.equal(adminDelRepo.status, 200);
    assert.equal(adminDelRepo.json.ok, true);

    const tombstone = await sql<{ value: string }>`
      SELECT value FROM app_meta WHERE key = 'deleted_repo_note:initial-note-01'
    `;
    assert.equal(tombstone.length, 1);
    assert.ok(tombstone[0].value.length > 0);

    await syncRepoNotes({ sql, notesDir: env.fixtures.notesDir });
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'initial-note-01'`).length, 0);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('MCP update_homework and delete_homework enforce RBAC, prac-* guard, submission confirmation, and cleanup', async () => {
  const env = await makeEnv();
  try {
    const { sql, uploadDir } = env;
    const { teacher1, teacher2, student1 } = await env.bootstrapUsers();

    // Issue MCP tokens for teacher1 and teacher2
    const tok1Res = await env.req('POST', '/api/teacher/mcp-tokens', {
      cookie: teacher1.cookie,
      body: { label: 't1-mcp' },
    });
    assert.equal(tok1Res.status, 201);
    const t1Token = tok1Res.json.token as string;

    const tok2Res = await env.req('POST', '/api/teacher/mcp-tokens', {
      cookie: teacher2.cookie,
      body: { label: 't2-mcp' },
    });
    assert.equal(tok2Res.status, 201);
    const t2Token = tok2Res.json.token as string;

    // Verify tools/list includes update_homework and delete_homework
    const toolsList = await env.mcpCall(TUTOR_SECRET, 'tools/list');
    const toolNames = (toolsList.json.result.tools as Array<{ name: string }>).map((t) => t.name);
    assert.ok(toolNames.includes('update_homework'));
    assert.ok(toolNames.includes('delete_homework'));

    // Teacher1 publishes homework via MCP
    const pubT1 = await env.mcpCall(t1Token, 'tools/call', {
      name: 'publish_homework',
      arguments: { homework: sampleHomework('MCP работа T1') },
    });
    assert.equal(pubT1.json.result.isError, undefined);
    const t1HwId = pubT1.json.result.structuredContent.id as string;

    // Teacher1 updates own homework via MCP and recomputes grading_mode
    const updOwn = await env.mcpCall(t1Token, 'tools/call', {
      name: 'update_homework',
      arguments: {
        id: t1HwId,
        homework: {
          title: 'MCP работа T1 (смешанная)',
          questions: [
            { id: 'q1', type: 'number', prompt: '3+3', answer: 6 },
            { id: 'q2', type: 'open', prompt: 'Поясните решение' },
          ],
        },
      },
    });
    assert.equal(updOwn.json.result.isError, undefined);
    assert.equal(updOwn.json.result.structuredContent.id, t1HwId);
    assert.equal(updOwn.json.result.structuredContent.title, 'MCP работа T1 (смешанная)');
    assert.equal((await sql`SELECT grading_mode FROM homework WHERE id = ${t1HwId}`)[0].grading_mode, 'mixed');

    // Teacher2 cannot update or delete Teacher1's homework or initial-homework-01
    for (const targetId of [t1HwId, 'initial-homework-01']) {
      const updDenied = await env.mcpCall(t2Token, 'tools/call', {
        name: 'update_homework',
        arguments: { id: targetId, homework: sampleHomework('Чужое') },
      });
      assert.equal(updDenied.json.result.isError, true);

      const delDenied = await env.mcpCall(t2Token, 'tools/call', {
        name: 'delete_homework',
        arguments: { id: targetId },
      });
      assert.equal(delDenied.json.result.isError, true);
    }

    // prac-* is rejected by both update_homework and delete_homework
    await sql`
      INSERT INTO homework (id, title, data, created_by)
      VALUES ('prac-mcp-1', 'Практика MCP', ${JSON.stringify(sampleHomework('Практика MCP'))}::jsonb, ${teacher1.user.id})
    `;
    assert.equal(
      (await env.mcpCall(TUTOR_SECRET, 'tools/call', {
        name: 'update_homework',
        arguments: { id: 'prac-mcp-1', homework: sampleHomework('Изменение') },
      })).json.result.isError,
      true,
    );
    assert.equal(
      (await env.mcpCall(TUTOR_SECRET, 'tools/call', {
        name: 'delete_homework',
        arguments: { id: 'prac-mcp-1', confirm_with_submissions: true },
      })).json.result.isError,
      true,
    );

    // Assign t1HwId, link in plan, upload attachment, submit answer
    const assignRes = await env.req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, homeworkId: t1HwId },
    });
    assert.equal(assignRes.status, 201);
    const assignId = assignRes.json.assignment.id as string;

    const planRes = await env.req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.user.id,
        title: 'План MCP',
        items: [{ kind: 'assignment', assignmentId: assignId, title: 'Работа MCP' }],
      },
    });
    assert.equal(planRes.status, 201);
    const planItemId = planRes.json.plan.items[0].id as string;

    const fd = new FormData();
    fd.append('file', new File([VALID_PNG], 'mcp-att.png', { type: 'image/png' }));
    fd.append('assignmentId', assignId);
    fd.append('questionId', 'q2');
    const attRes = await env.req('POST', '/api/media/upload', { cookie: student1.cookie, formData: fd });
    assert.equal(attRes.status, 201);
    const attId = attRes.json.attachment.id as string;
    const storageKey = (
      await sql<{ storage_key: string }>`SELECT storage_key FROM submission_attachments WHERE id = ${attId}`
    )[0].storage_key;
    assert.equal(existsSync(path.join(uploadDir, storageKey)), true);

    const subRes = await env.req('POST', `/api/assignments/${assignId}/submit`, {
      cookie: student1.cookie,
      body: { answers: { q1: 6, q2: 'Ответ' }, attachmentIds: [attId] },
    });
    assert.equal(subRes.status, 201);

    // delete_homework without confirm_with_submissions fails with informative error
    const delUnconfirmed = await env.mcpCall(t1Token, 'tools/call', {
      name: 'delete_homework',
      arguments: { id: t1HwId },
    });
    assert.equal(delUnconfirmed.json.result.isError, true);
    const errText = String(delUnconfirmed.json.result.content[0].text || '');
    assert.ok(errText.includes('1'));
    assert.ok(errText.includes('confirm_with_submissions'));
    assert.equal((await sql`SELECT id FROM homework WHERE id = ${t1HwId}`).length, 1);

    // delete_homework with confirm_with_submissions: true deletes homework, submissions, nulls plan_items, cleans storage
    const delConfirmed = await env.mcpCall(t1Token, 'tools/call', {
      name: 'delete_homework',
      arguments: { id: t1HwId, confirm_with_submissions: true },
    });
    assert.equal(delConfirmed.json.result.isError, undefined);
    assert.equal(delConfirmed.json.result.structuredContent.deleted, 1);
    assert.equal(delConfirmed.json.result.structuredContent.deleted_submissions, 1);
    assert.equal((await sql`SELECT id FROM homework WHERE id = ${t1HwId}`).length, 0);
    assert.equal((await sql`SELECT id FROM submissions WHERE homework_id = ${t1HwId}`).length, 0);
    assert.equal((await sql`SELECT assignment_id FROM plan_items WHERE id = ${planItemId}`)[0].assignment_id, null);
    assert.equal(existsSync(path.join(uploadDir, storageKey)), false);

    // Admin via TUTOR_SECRET can delete initial-homework-01 via MCP and tombstone is written
    const delSeedMcp = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'delete_homework',
      arguments: { id: 'initial-homework-01' },
    });
    assert.equal(delSeedMcp.json.result.isError, undefined);
    assert.equal(delSeedMcp.json.result.structuredContent.deleted, 1);
    assert.equal(
      (await sql`SELECT value FROM app_meta WHERE key = 'deleted_seed_homework:initial-homework-01'`).length,
      1,
    );
  } finally {
    await env.cleanup();
  }
}, 30_000);
