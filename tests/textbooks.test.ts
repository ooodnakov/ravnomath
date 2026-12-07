import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import { syncRepoNotes } from '../server/notes-sync.ts';
import { loadTextbooksCatalog, syncTextbooks } from '../server/modules/textbooks.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures, SYNTHETIC_TEXTBOOKS } from './helpers/fixtures.ts';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef0123456789';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef0123456789';

interface ReqOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}

async function makeEnv(options: { useFixtures?: boolean } = {}) {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-textbooks-test-'));
  const fixtures = options.useFixtures === false ? null : createTestContentFixtures('anymath-tb-fixtures-');

  const app = createApp({
    sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    notesDir: fixtures ? fixtures.notesDir : path.join(uploadDir, 'missing-notes'),
    initialHomeworkPath: fixtures
      ? fixtures.initialHomeworkPath
      : path.join(uploadDir, 'missing-hw.json'),
    starterBankPath: fixtures ? fixtures.starterBankPath : path.join(uploadDir, 'missing-bank.json'),
    textbooksPath: fixtures ? fixtures.textbooksPath : path.join(uploadDir, 'missing-textbooks.json'),
    isDev: false,
  });

  async function req(method: string, urlPath: string, opts: ReqOptions = {}) {
    const headers = new Headers(opts.headers);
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
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  async function registerUser(email: string, password: string, fullName: string, inviteCode?: string) {
    const res = await req('POST', '/api/auth/register', {
      body: { email, password, fullName, ...(inviteCode ? { inviteCode } : {}) },
    });
    assert.equal(res.status, 201, `Register failed for ${email}: ${res.text}`);
    const setCookie = res.headers.get('set-cookie') || '';
    const sessionMatch = /(math_session=[^;]+)/.exec(setCookie);
    const cookie = sessionMatch ? sessionMatch[1] : setCookie.split(';')[0];
    return { user: res.json.user as { id: string; role: string }, cookie };
  }

  async function mcpCall(token: string, method: string, params: Record<string, unknown> = {}) {
    const res = await app.fetch(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      const dataLine = text
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .pop();
      if (dataLine) json = JSON.parse(dataLine);
    }
    return { status: res.status, json, text };
  }

  return {
    db,
    sql,
    app,
    uploadDir,
    fixtures,
    req,
    registerUser,
    mcpCall,
    async cleanup() {
      await db.close();
      fixtures?.cleanup();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

test('0019_textbooks migration is idempotent and handles missing textbooks.json gracefully', async () => {
  const env = await makeEnv({ useFixtures: false });
  try {
    const { sql, uploadDir } = env;

    // Missing catalog returns [] safely
    const missingPath = path.join(uploadDir, 'does-not-exist.json');
    assert.deepEqual(loadTextbooksCatalog(missingPath), []);
    const syncEmpty = await syncTextbooks({ sql, textbooksPath: missingPath });
    assert.deepEqual(syncEmpty, { scanned: 0, upserted: 0 });

    // Re-running migration SQL and runMigrations must succeed idempotently
    const migrationSql = readFileSync(
      path.resolve(import.meta.dir, '../server/migrations/0019_textbooks.sql'),
      'utf8',
    );
    for (const stmt of splitSqlStatements(migrationSql)) {
      await sql.unsafe!(stmt);
    }
    const reRun = await runMigrations(sql);
    assert.equal(reRun.applied.length, 0);

    // Public GET /api/textbooks returns empty array cleanly
    const res = await env.req('GET', '/api/textbooks');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { textbooks: [] });
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('syncTextbooks + syncRepoNotes link note_textbooks, hydrate GET /api/notes, and reverse-lookup via GET /api/textbooks', async () => {
  const env = await makeEnv({ useFixtures: true });
  try {
    const { sql, fixtures } = env;
    assert.ok(fixtures);

    // Trigger app startup (runs syncTextbooks before syncRepoNotes)
    const notesRes = await env.req('GET', '/api/notes');
    assert.equal(notesRes.status, 200);
    const note01 = notesRes.json.notes.find((n: { id: string }) => n.id === 'initial-note-01');
    assert.ok(note01);
    assert.equal(note01.textbooks.length, 1);
    assert.equal(note01.textbooks[0].textbookId, 'math-6-sample');
    assert.equal(note01.textbooks[0].title, 'Математика. 6 класс');
    assert.equal(note01.textbooks[0].authors, 'Иванов И. И., Петров П. П.');
    assert.equal(note01.textbooks[0].grade, '6 класс');
    assert.equal(note01.textbooks[0].year, 2023);
    assert.equal(note01.textbooks[0].section, '§ 7 «Основное свойство дроби»');
    assert.equal(note01.textbooks[0].pages, '34–39');

    // Reverse lookup via GET /api/textbooks
    const tbRes = await env.req('GET', '/api/textbooks');
    assert.equal(tbRes.status, 200);
    assert.equal(tbRes.json.textbooks.length, SYNTHETIC_TEXTBOOKS.length);

    const math6 = tbRes.json.textbooks.find((t: { id: string }) => t.id === 'math-6-sample');
    assert.ok(math6);
    assert.equal(math6.lessonCount, 2);
    assert.deepEqual(
      math6.lessons.map((l: { id: string }) => l.id),
      ['initial-note-01', 'initial-note-03'],
    );
    assert.equal(math6.lessons[0].section, '§ 7 «Основное свойство дроби»');
    assert.equal(math6.lessons[0].pages, '34–39');

    const alg7 = tbRes.json.textbooks.find((t: { id: string }) => t.id === 'algebra-7-sample');
    assert.ok(alg7);
    assert.equal(alg7.lessonCount, 0);
    assert.deepEqual(alg7.lessons, []);

    // Verify backfill when note_textbooks rows are cleared for an unchanged source='repo' note
    await sql`DELETE FROM note_textbooks WHERE note_id = 'initial-note-01'`;
    const beforeBackfill = await sql`SELECT * FROM note_textbooks WHERE note_id = 'initial-note-01'`;
    assert.equal(beforeBackfill.length, 0);
    await syncRepoNotes({ sql, notesDir: fixtures.notesDir });
    const afterBackfill = await sql`SELECT * FROM note_textbooks WHERE note_id = 'initial-note-01'`;
    assert.equal(afterBackfill.length, 1);

    // Verify auto-stub creation when a repo note cites an unregistered textbookId
    writeFileSync(
      path.join(fixtures.notesDir, '99-stub-ref.md'),
      [
        '---',
        'id: repo-stub-note',
        'title: Урок с новым учебником',
        'topic: Алгебра',
        'textbooks:',
        '  - unregistered-tb-8 | § 2 | 12–15',
        '---',
        '',
        'Конспект с ссылкой на ещё не заведённый учебник.',
      ].join('\n'),
      'utf8',
    );
    const syncRes = await syncRepoNotes({ sql, notesDir: fixtures.notesDir });
    assert.equal(syncRes.inserted, 1);

    const stubRows = await sql<{ id: string; title: string }>`
      SELECT id, title FROM textbooks WHERE id = 'unregistered-tb-8'
    `;
    assert.equal(stubRows.length, 1);
    assert.equal(stubRows[0].title, 'unregistered-tb-8');

    // Public GET /api/textbooks hides lessons attached to restricted modules from anonymous users
    await sql`INSERT INTO courses (id, slug, title) VALUES ('course-priv', 'course-priv', 'Закрытый курс')`;
    await sql`INSERT INTO modules (id, course_id, title, sort_order) VALUES ('mod-priv', 'course-priv', 'Модуль 1', 1)`;
    await sql`UPDATE notes SET module_id = 'mod-priv' WHERE id = 'initial-note-03'`;

    const publicTb = await env.req('GET', '/api/textbooks');
    const publicMath6 = publicTb.json.textbooks.find((t: { id: string }) => t.id === 'math-6-sample');
    assert.equal(publicMath6.lessonCount, 1);
    assert.deepEqual(
      publicMath6.lessons.map((l: { id: string }) => l.id),
      ['initial-note-01'],
    );

    // Privileged caller sees restricted lessons too
    const adminTb = await env.req('GET', '/api/textbooks', { bearer: ADMIN_SECRET });
    const adminMath6 = adminTb.json.textbooks.find((t: { id: string }) => t.id === 'math-6-sample');
    assert.equal(adminMath6.lessonCount, 2);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('Textbooks CRUD, RBAC, note citation updates/clearing, and MCP tools', async () => {
  const env = await makeEnv({ useFixtures: true });
  try {
    const { sql } = env;

    // Trigger startup & create admin, student, and teacher accounts
    await env.req('GET', '/api/notes');
    const admin = await env.registerUser('admin-tb@test.local', 'pass1234', 'Администратор');
    assert.equal(admin.user.role, 'admin');
    const student = await env.registerUser('student-tb@test.local', 'pass1234', 'Ученик');
    assert.equal(student.user.role, 'student');
    const teacher = await env.registerUser('teacher-tb@test.local', 'pass1234', 'Преподаватель');
    await sql`UPDATE users SET role = 'teacher' WHERE id = ${teacher.user.id}`;

    // RBAC checks on teacher & admin textbook endpoints
    assert.equal((await env.req('GET', '/api/teacher/textbooks')).status, 401);
    assert.equal((await env.req('GET', '/api/teacher/textbooks', { cookie: student.cookie })).status, 403);
    assert.equal(
      (
        await env.req('POST', '/api/teacher/textbooks', {
          cookie: student.cookie,
          body: { title: 'Запрещённый учебник' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await env.req('POST', '/api/admin/textbooks', {
          cookie: teacher.cookie,
          body: { title: 'Только админ' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await env.req('PUT', '/api/admin/textbooks/math-6-sample', {
          cookie: teacher.cookie,
          body: { title: 'Попытка преподавателя' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await env.req('DELETE', '/api/admin/textbooks/math-6-sample', {
          cookie: teacher.cookie,
        })
      ).status,
      403,
    );

    // Teacher lists textbooks and adds a new textbook (explicit ID + auto-generated ID)
    const teacherList = await env.req('GET', '/api/teacher/textbooks', { cookie: teacher.cookie });
    assert.equal(teacherList.status, 200);
    assert.equal(teacherList.json.textbooks.length, 2);

    const createdExplicit = await env.req('POST', '/api/teacher/textbooks', {
      cookie: teacher.cookie,
      body: {
        id: 'geometry-7-atanasyan',
        title: 'Геометрия. 7–9 классы',
        authors: 'Атанасян Л. С. и др.',
        grade: '7–9 классы',
        year: 2022,
        subject: 'Геометрия',
        publisher: 'Просвещение',
        url: 'https://example.org/geometry-7-9',
      },
    });
    assert.equal(createdExplicit.status, 201, createdExplicit.text);
    assert.equal(createdExplicit.json.textbook.id, 'geometry-7-atanasyan');
    assert.equal(createdExplicit.json.textbook.lessonCount, 0);

    // Duplicate ID returns 409
    const dupRes = await env.req('POST', '/api/teacher/textbooks', {
      cookie: teacher.cookie,
      body: { id: 'geometry-7-atanasyan', title: 'Дубликат' },
    });
    assert.equal(dupRes.status, 409);

    // Auto-generated ID when omitted
    const createdAuto = await env.req('POST', '/api/teacher/textbooks', {
      cookie: teacher.cookie,
      body: { title: 'Сборник задач по алгебре', grade: '8 класс' },
    });
    assert.equal(createdAuto.status, 201, createdAuto.text);
    assert.match(createdAuto.json.textbook.id, /^[a-z0-9][a-z0-9_-]{0,79}$/);

    // Teacher creates a note citing textbooks, updates links, and clears links
    const noteCreate = await env.req('POST', '/api/teacher/notes', {
      cookie: teacher.cookie,
      body: {
        title: 'Смежные и вертикальные углы',
        topic: 'Геометрия',
        content: 'Сумма смежных углов равна $180^\\circ$.',
        textbooks: [
          {
            textbookId: 'geometry-7-atanasyan',
            section: '§ 6 «Смежные и вертикальные углы»',
            pages: '22–25',
          },
        ],
      },
    });
    assert.equal(noteCreate.status, 201, noteCreate.text);
    const noteId = noteCreate.json.note.id as string;
    assert.equal(noteCreate.json.note.textbooks.length, 1);
    assert.equal(noteCreate.json.note.textbooks[0].title, 'Геометрия. 7–9 классы');
    assert.equal(noteCreate.json.note.textbooks[0].section, '§ 6 «Смежные и вертикальные углы»');

    // Reverse lookup reflects the new lesson
    const tbAfterCreate = await env.req('GET', '/api/teacher/textbooks', { cookie: teacher.cookie });
    const geomTb = tbAfterCreate.json.textbooks.find(
      (t: { id: string }) => t.id === 'geometry-7-atanasyan',
    );
    assert.equal(geomTb.lessonCount, 1);
    assert.equal(geomTb.lessons[0].id, noteId);

    // Teacher updates note textbook references (switch to algebra-7-sample)
    const noteUpdate = await env.req('PUT', `/api/teacher/notes/${noteId}`, {
      cookie: teacher.cookie,
      body: {
        title: 'Смежные и вертикальные углы',
        topic: 'Геометрия',
        content: 'Сумма смежных углов равна $180^\\circ$.',
        textbooks: [
          {
            textbookId: 'algebra-7-sample',
            section: 'Введение',
            pages: '5–6',
          },
        ],
      },
    });
    assert.equal(noteUpdate.status, 200, noteUpdate.text);
    assert.equal(noteUpdate.json.note.textbooks.length, 1);
    assert.equal(noteUpdate.json.note.textbooks[0].textbookId, 'algebra-7-sample');

    // Teacher clears textbook references with textbooks: []
    const noteClear = await env.req('PUT', `/api/teacher/notes/${noteId}`, {
      cookie: teacher.cookie,
      body: {
        title: 'Смежные и вертикальные углы',
        topic: 'Геометрия',
        content: 'Сумма смежных углов равна $180^\\circ$.',
        textbooks: [],
      },
    });
    assert.equal(noteClear.status, 200, noteClear.text);
    assert.deepEqual(noteClear.json.note.textbooks, []);

    const tbAfterClear = await env.req('GET', '/api/teacher/textbooks', { cookie: teacher.cookie });
    const algAfterClear = tbAfterClear.json.textbooks.find(
      (t: { id: string }) => t.id === 'algebra-7-sample',
    );
    assert.equal(algAfterClear.lessonCount, 0);

    // Admin POST, PUT, DELETE /api/admin/textbooks
    const adminCreate = await env.req('POST', '/api/admin/textbooks', {
      bearer: ADMIN_SECRET,
      body: {
        id: 'admin-tb-9',
        title: 'Алгебра. 9 класс',
        authors: 'Макарычев Ю. Н.',
        grade: '9 класс',
        year: 2021,
      },
    });
    assert.equal(adminCreate.status, 201, adminCreate.text);

    const adminUpdate = await env.req('PUT', '/api/admin/textbooks/admin-tb-9', {
      bearer: ADMIN_SECRET,
      body: {
        title: 'Алгебра. 9 класс (обновлённый)',
        authors: 'Макарычев Ю. Н. и др.',
        grade: '9 класс',
        year: 2024,
        subject: 'Алгебра',
        publisher: 'Просвещение',
        url: 'https://example.org/alg-9',
        sortOrder: 5,
      },
    });
    assert.equal(adminUpdate.status, 200, adminUpdate.text);
    assert.equal(adminUpdate.json.textbook.title, 'Алгебра. 9 класс (обновлённый)');
    assert.equal(adminUpdate.json.textbook.year, 2024);
    assert.equal(adminUpdate.json.textbook.sortOrder, 5);

    // MCP: publish_note with textbooks, list_textbooks, list_notes, update_note clearing textbooks
    const mcpPublish = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'publish_note',
      arguments: {
        title: 'Квадратичная функция',
        topic: 'Функции',
        content: 'График $y = ax^2 + bx + c$ — парабола.',
        textbooks: [{ textbookId: 'admin-tb-9', section: '§ 5', pages: '30–35' }],
      },
    });
    assert.equal(mcpPublish.status, 200);
    assert.equal(mcpPublish.json.result.isError, undefined);
    const mcpNoteId = mcpPublish.json.result.structuredContent.id as string;
    assert.equal(mcpPublish.json.result.structuredContent.note.textbooks.length, 1);
    assert.equal(
      mcpPublish.json.result.structuredContent.note.textbooks[0].title,
      'Алгебра. 9 класс (обновлённый)',
    );

    const mcpListTb = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'list_textbooks',
      arguments: {},
    });
    assert.equal(mcpListTb.status, 200);
    assert.equal(mcpListTb.json.result.isError, undefined);
    const mcpAdminTb = mcpListTb.json.result.structuredContent.textbooks.find(
      (t: { id: string }) => t.id === 'admin-tb-9',
    );
    assert.ok(mcpAdminTb);
    assert.equal(mcpAdminTb.lessonCount, 1);
    assert.equal(mcpAdminTb.lessons[0].id, mcpNoteId);

    const mcpListNotes = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'list_notes',
      arguments: { topic: 'Функции' },
    });
    const mcpListedNote = mcpListNotes.json.result.structuredContent.notes.find(
      (n: { id: string }) => n.id === mcpNoteId,
    );
    assert.ok(mcpListedNote);
    assert.equal(mcpListedNote.textbooks.length, 1);

    // MCP update_note clears textbooks when [] is passed
    const mcpUpdateClear = await env.mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'update_note',
      arguments: {
        id: mcpNoteId,
        title: 'Квадратичная функция',
        topic: 'Функции',
        content: 'График $y = ax^2 + bx + c$ — парабола.',
        textbooks: [],
      },
    });
    assert.equal(mcpUpdateClear.status, 200);
    assert.equal(mcpUpdateClear.json.result.isError, undefined);
    assert.deepEqual(mcpUpdateClear.json.result.structuredContent.note.textbooks, []);

    // Re-attach via admin PUT so we can verify CASCADE delete on textbooks
    await env.req('PUT', `/api/admin/notes/${mcpNoteId}`, {
      bearer: ADMIN_SECRET,
      body: {
        title: 'Квадратичная функция',
        topic: 'Функции',
        content: 'График $y = ax^2 + bx + c$ — парабола.',
        textbooks: [{ textbookId: 'admin-tb-9', section: '§ 5', pages: '30–35' }],
      },
    });

    // OpenAPI spec documents all textbooks endpoints
    const specRes = await env.req('GET', '/api/openapi.json', { bearer: ADMIN_SECRET });
    assert.equal(specRes.status, 200);
    assert.ok(specRes.json.paths['/api/textbooks']?.get);
    assert.ok(specRes.json.paths['/api/teacher/textbooks']?.get);
    assert.ok(specRes.json.paths['/api/teacher/textbooks']?.post);
    assert.ok(specRes.json.paths['/api/admin/textbooks']?.post);
    assert.ok(specRes.json.paths['/api/admin/textbooks/{id}']?.put);
    assert.ok(specRes.json.paths['/api/admin/textbooks/{id}']?.delete);

    // Deleting textbook cascades note_textbooks cleanly
    const adminDelete = await env.req('DELETE', '/api/admin/textbooks/admin-tb-9', {
      bearer: ADMIN_SECRET,
    });
    assert.equal(adminDelete.status, 200);
    assert.deepEqual(adminDelete.json, { ok: true });

    const remainingLinks = await sql`SELECT * FROM note_textbooks WHERE textbook_id = 'admin-tb-9'`;
    assert.equal(remainingLinks.length, 0);

    // Deleting missing textbook returns 404
    const delMissing = await env.req('DELETE', '/api/admin/textbooks/no-such-id', {
      bearer: ADMIN_SECRET,
    });
    assert.equal(delMissing.status, 404);
  } finally {
    await env.cleanup();
  }
}, 30_000);
