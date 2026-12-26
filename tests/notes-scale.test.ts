import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { normalizeNote, validateNote } from '../lib.ts';
import { attachContentWatcher, createDebouncedContentSync } from '../dev/dev-api.ts';
import { createApp } from '../server/app-hono.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import {
  computeFallbackOrder,
  loadMarkdownNotes,
  noteContentHash,
  scanMarkdownNotes,
  syncRepoNotes,
} from '../server/notes-sync.ts';
import type { DbRow, SqlClient } from '../server/types.ts';
import {
  countMarkdownSections,
  formatNoteMarkdown,
  parseNoteMarkdown,
} from '../shared/math/frontmatter.ts';
import type { Note } from '../shared/contracts/notes.ts';
import {
  buildSidebarLessonFolders,
  cleanChapterTitle,
  collectSubjectStats,
  compareSubjects,
  findNextCurriculumNote,
  formatSubjectLabel,
  groupNotesByGradeCurriculum,
  groupNotesBySubjectAndChapter,
  isChapterRedundantWithSubject,
  resolveDefaultGrade,
} from '../src/notes/curriculumOrder.ts';
import { createMigratedTestDb } from './helpers/db.ts';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef0123456789';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef0123456789';

const SUBJECTS_BY_GRADE: Record<number, string[]> = {
  5: ['Математика'],
  6: ['Математика'],
  7: ['Алгебра', 'Геометрия', 'Вероятность и статистика'],
  8: ['Алгебра', 'Геометрия', 'Вероятность и статистика'],
  9: ['Алгебра', 'Геометрия', 'Вероятность и статистика'],
  10: ['Алгебра и начала анализа', 'Геометрия', 'Вероятность и статистика'],
  11: ['Алгебра и начала анализа', 'Геометрия', 'Вероятность и статистика'],
};

function wrapSqlCounter(sql: SqlClient): { sql: SqlClient; count: () => number; reset: () => void } {
  let queries = 0;
  const wrapped = (async <T extends DbRow = DbRow>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    queries += 1;
    return sql<T>(strings, ...values);
  }) as SqlClient;
  wrapped.query = async <T extends DbRow = DbRow>(text: string, values?: unknown[]): Promise<T[]> => {
    queries += 1;
    return (sql.query ? sql.query<T>(text, values) : sql.unsafe!<T>(text, values));
  };
  wrapped.unsafe = wrapped.query;
  return {
    sql: wrapped,
    count: () => queries,
    reset: () => {
      queries = 0;
    },
  };
}

function wrapSqlWithFailingQuery(
  sql: SqlClient,
  shouldFail: (text: string) => boolean,
): SqlClient {
  const wrap = (base: SqlClient, withTransaction: boolean): SqlClient => {
    const run = async <T extends DbRow = DbRow>(text: string, values: unknown[]): Promise<T[]> => {
      if (shouldFail(text)) throw new Error('simulated sync failure');
      return base.query ? base.query<T>(text, values) : base.unsafe!<T>(text, values);
    };
    const tagged = (async <T extends DbRow = DbRow>(
      strings: TemplateStringsArray,
      ...values: unknown[]
    ): Promise<T[]> => {
      const text = strings.reduce(
        (acc, part, index) => acc + part + (index < values.length ? `$${index + 1}` : ''),
        '',
      );
      return run<T>(text, values);
    }) as SqlClient;
    tagged.query = async <T extends DbRow = DbRow>(text: string, values?: unknown[]) =>
      run<T>(text, values ?? []);
    tagged.unsafe = tagged.query;
    if (withTransaction && typeof sql.transaction === 'function') {
      const transaction = sql.transaction;
      tagged.transaction = async <T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T> =>
        transaction(async (tx) => fn(wrap(tx, false)));
    }
    return tagged;
  };
  return wrap(sql, true);
}

function createNestedCurriculumFixtures(totalLessons: number): {
  rootDir: string;
  notesDir: string;
  cleanup: () => void;
} {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'anymath-notes-scale-'));
  const notesDir = path.join(rootDir, 'notes');
  mkdirSync(notesDir, { recursive: true });

  const grades = [5, 6, 7, 8, 9, 10, 11];
  let created = 0;
  for (let i = 0; i < totalLessons; i += 1) {
    const grade = grades[i % grades.length];
    const perGradeIdx = Math.floor(i / grades.length);
    const topicNum = (perGradeIdx % 5) + 1;
    const lessonNum = Math.floor(perGradeIdx / 5) + 1;
    const subjects = SUBJECTS_BY_GRADE[grade];
    const subject = subjects[topicNum % subjects.length];
    const gradeDir = `${String(grade).padStart(2, '0')}-klass`;
    const topicDir = `${String(topicNum).padStart(2, '0')}-tema-${grade}-${topicNum}`;
    const fileName = `${String(lessonNum).padStart(2, '0')}-urok-${i + 1}.md`;
    const fullDir = path.join(notesDir, gradeDir, topicDir);
    mkdirSync(fullDir, { recursive: true });
    writeFileSync(
      path.join(fullDir, fileName),
      formatNoteMarkdown({
        title: `Урок ${i + 1} (${grade} класс)`,
        topic: `Тема ${grade}.${topicNum}`,
        grade,
        subject,
        summary: `Кратко о теме ${grade}.${topicNum} с формулой $x + ${i + 1}$`,
        content: [
          `## Введение ${i + 1}`,
          '',
          `Основная формула: $a^2 + b^2 = ${i + 1}$.`,
          '',
          '```txt',
          '# Это комментарий в коде, не заголовок',
          '```',
          '',
          '## Примеры',
          '',
          `Подробный разбор задания номер ${i + 1}. `.repeat(12),
        ].join('\n'),
      }),
      'utf8',
    );
    created += 1;
  }

  assert.equal(created, totalLessons);
  return {
    rootDir,
    notesDir,
    cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
  };
}

test('frontmatter, validation, normalization, and section counter support grade and subject cleanly', () => {
  const withMeta = {
    id: 'alg-7-01',
    title: 'Линейные уравнения',
    topic: 'Уравнения',
    grade: 7,
    subject: 'Алгебра',
    order: 35101,
    summary: 'Решение $ax + b = 0$',
    content: '## Правило\n\nПереносим слагаемые.\n\n## Примеры\n\n$2x = 6$.',
  };
  const md = formatNoteMarkdown(withMeta);
  assert.ok(md.includes('grade: 7'));
  assert.ok(md.includes('subject: Алгебра'));
  assert.deepEqual(parseNoteMarkdown(md), withMeta);

  // Backward compatibility when grade/subject are omitted
  const minimal = {
    id: '',
    title: 'Базовый урок',
    topic: 'Дроби',
    summary: '',
    order: null,
    content: 'Текст урока.',
  };
  const minimalMd = formatNoteMarkdown(minimal);
  assert.equal(minimalMd.includes('grade:'), false);
  assert.equal(minimalMd.includes('subject:'), false);
  assert.deepEqual(parseNoteMarkdown(minimalMd), minimal);

  // Validation bounds for grade (5..11 or null) and subject (<= 80 chars)
  assert.equal(validateNote({ title: 'А', content: 'Б', grade: 5, subject: 'Математика' }), null);
  assert.equal(validateNote({ title: 'А', content: 'Б', grade: 11, subject: 'Алгебра и начала анализа' }), null);
  assert.equal(validateNote({ title: 'А', content: 'Б', grade: null, subject: '' }), null);
  assert.ok(validateNote({ title: 'А', content: 'Б', grade: 4 }));
  assert.ok(validateNote({ title: 'А', content: 'Б', grade: 12 }));
  assert.ok(validateNote({ title: 'А', content: 'Б', grade: 7.5 }));
  assert.ok(validateNote({ title: 'А', content: 'Б', grade: '7' }));
  assert.ok(validateNote({ title: 'А', content: 'Б', subject: 'а'.repeat(81) }));

  // normalizeNote preserves legacy shape when grade/subject omitted and normalizes when provided
  assert.deepEqual(normalizeNote({ title: 'А', content: 'Б', grade: 8, subject: '  Геометрия  ' }), {
    title: 'А',
    topic: '',
    summary: '',
    order: null,
    grade: 8,
    subject: 'Геометрия',
    content: 'Б',
  });
  assert.equal(normalizeNote({ title: 'А', content: 'Б', grade: null }).grade, null);

  // countMarkdownSections counts #/##, ignores code fences & $$ math blocks, falls back to ###
  assert.equal(
    countMarkdownSections(
      [
        '## Один',
        '```md',
        '## Не заголовок',
        '```',
        '$$',
        '# Тоже не заголовок',
        '$$',
        '## Два',
        '### Подзаголовок',
      ].join('\n'),
    ),
    2,
  );
  assert.equal(countMarkdownSections('### Только H3\n\n### Второй H3'), 2);
  assert.equal(countMarkdownSections('Просто абзац без заголовков.'), 0);
});

test('0021_notes_curriculum_meta migration is idempotent and mirrored in scripts/schema.sql', async () => {
  const { db, sql } = await createMigratedTestDb();
  try {
    const first = await runMigrations(sql);
    assert.equal(first.applied.length, 0); // already applied by createMigratedTestDb

    const ddl = readFileSync(
      path.resolve(import.meta.dir, '../server/migrations/0021_notes_curriculum_meta.sql'),
      'utf8',
    );
    for (const stmt of splitSqlStatements(ddl)) {
      await sql.unsafe!(stmt);
    }

    const cols = await sql<{ column_name: string }>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'notes' AND column_name IN ('grade', 'subject')
      ORDER BY column_name ASC
    `;
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['grade', 'subject'],
    );

    const schemaSql = readFileSync(path.resolve(import.meta.dir, '../scripts/schema.sql'), 'utf8');
    assert.ok(schemaSql.includes('0021_notes_curriculum_meta'));
    assert.ok(schemaSql.includes('ALTER TABLE notes ADD COLUMN IF NOT EXISTS grade smallint'));
    assert.ok(
      schemaSql.includes("ALTER TABLE notes ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT ''"),
    );
  } finally {
    await db.close();
  }
});

test('computeFallbackOrder and loadMarkdownNotes never collide across nested grade/topic folders', () => {
  // Backward compatibility for root and 1-level folders
  assert.equal(computeFallbackOrder('01-drobi.md'), 10);
  assert.equal(computeFallbackOrder('01-drobi/02-slozhenie.md'), 102);

  // Nested 2-level grade folders never collide and preserve strict order within [-100000, 100000]
  const paths = [
    '05-klass/01-drobi/01-a.md',
    '05-klass/01-drobi/02-b.md',
    '05-klass/02-protsenty/01-a.md',
    '07-klass/01-algebra/01-a.md',
    '10-klass/01-trig/01-a.md',
    '11-klass/15-integraly/10-z.md',
  ];
  const orders = paths.map((p) => computeFallbackOrder(p));
  assert.equal(new Set(orders).size, paths.length);
  for (let i = 0; i < orders.length; i += 1) {
    assert.ok(orders[i] >= -100000 && orders[i] <= 100000, `out of range: ${orders[i]}`);
    if (i > 0) {
      assert.ok(orders[i - 1] < orders[i], `expected ${orders[i - 1]} < ${orders[i]}`);
    }
  }

  // Unprefixed nested folders also produce distinct orders
  const dir = mkdtempSync(path.join(tmpdir(), 'anymath-unprefixed-'));
  try {
    mkdirSync(path.join(dir, 'grade-a', 'topic-x'), { recursive: true });
    mkdirSync(path.join(dir, 'grade-b', 'topic-x'), { recursive: true });
    writeFileSync(path.join(dir, 'grade-a', 'topic-x', '01-a.md'), '# Урок A\n\nТекст A.', 'utf8');
    writeFileSync(path.join(dir, 'grade-b', 'topic-x', '01-a.md'), '# Урок B\n\nТекст B.', 'utf8');
    const loaded = loadMarkdownNotes(dir);
    assert.equal(loaded.length, 2);
    assert.notEqual(loaded[0].order, loaded[1].order);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('syncRepoNotes uses bulk prefetch & batched SQL writes for 130 nested lessons', async () => {
  const { db, sql } = await createMigratedTestDb();
  const fixtures = createNestedCurriculumFixtures(130);
  const spy = wrapSqlCounter(sql);

  try {
    // Cold sync of 130 nested lessons: 3 prefetches + 3 batch inserts (50+50+30) = 6 queries!
    const first = await syncRepoNotes({ sql: spy.sql, notesDir: fixtures.notesDir });
    assert.equal(first.scanned, 130);
    assert.equal(first.inserted, 130);
    assert.equal(first.updated, 0);
    assert.ok(
      spy.count() <= 10,
      `expected bulk sync of 130 notes to use <= 10 SQL queries, got ${spy.count()}`,
    );

    // Idempotent second run with 0 changes: exact 3 prefetch queries
    spy.reset();
    const second = await syncRepoNotes({ sql: spy.sql, notesDir: fixtures.notesDir });
    assert.equal(second.scanned, 130);
    assert.equal(second.inserted, 0);
    assert.equal(second.updated, 0);
    assert.equal(spy.count(), 3);

    // Verify nested fallback orders are all unique in DB and grade/subject persisted
    const dbNotes = await sql<{ id: string; sort_order: number; grade: number | null; subject: string }>`
      SELECT id, sort_order, grade, subject FROM notes ORDER BY sort_order ASC
    `;
    assert.equal(dbNotes.length, 130);
    assert.equal(new Set(dbNotes.map((r) => r.sort_order)).size, 130);
    assert.ok(dbNotes.every((r) => r.grade !== null && r.grade >= 5 && r.grade <= 11));
    assert.ok(dbNotes.every((r) => r.subject.length > 0));

    // Mark one note as source='db' and modify both a repo note and the db note on disk
    const loaded = loadMarkdownNotes(fixtures.notesDir);
    const repoNote = loaded[0];
    const manualNote = loaded[1];
    await sql`UPDATE notes SET source = 'db', title = 'Ручная правка' WHERE id = ${manualNote.id}`;

    writeFileSync(
      path.join(fixtures.notesDir, repoNote.rel),
      formatNoteMarkdown({
        title: `${repoNote.title} (обновлён)`,
        topic: repoNote.topic,
        grade: 9,
        subject: 'Геометрия',
        summary: repoNote.summary,
        content: `${repoNote.content}\n\n## Новый раздел\n\nДополнение.`,
      }),
      'utf8',
    );
    writeFileSync(
      path.join(fixtures.notesDir, manualNote.rel),
      formatNoteMarkdown({
        title: 'Не должно перезаписать ручную правку',
        topic: manualNote.topic,
        grade: 11,
        subject: 'Алгебра',
        content: 'Другой текст.',
      }),
      'utf8',
    );

    // Verify noteContentHash changes when grade/subject changes
    const hashA = noteContentHash({
      title: 'T',
      topic: 'K',
      summary: 'S',
      content: 'C',
      order: 10,
      grade: 7,
      subject: 'Алгебра',
    });
    const hashB = noteContentHash({
      title: 'T',
      topic: 'K',
      summary: 'S',
      content: 'C',
      order: 10,
      grade: 8,
      subject: 'Алгебра',
    });
    assert.notEqual(hashA, hashB);

    spy.reset();
    const third = await syncRepoNotes({ sql: spy.sql, notesDir: fixtures.notesDir });
    assert.equal(third.inserted, 0);
    assert.equal(third.updated, 1);

    const updatedRow = (
      await sql<{ title: string; grade: number | null; subject: string }>`
        SELECT title, grade, subject FROM notes WHERE id = ${repoNote.id}
      `
    )[0];
    assert.equal(updatedRow.title, `${repoNote.title} (обновлён)`);
    assert.equal(updatedRow.grade, 9);
    assert.equal(updatedRow.subject, 'Геометрия');

    const manualRow = (
      await sql<{ title: string; source: string }>`
        SELECT title, source FROM notes WHERE id = ${manualNote.id}
      `
    )[0];
    assert.equal(manualRow.title, 'Ручная правка');
    assert.equal(manualRow.source, 'db');
  } finally {
    fixtures.cleanup();
    await db.close();
  }
});

test('createDebouncedContentSync coalesces 100 watcher bursts and serializes concurrent runs', async () => {
  let noteSyncRuns = 0;
  let textbookSyncRuns = 0;
  let inFlight = 0;
  let maxConcurrent = 0;
  let releaseFirstRun: (() => void) | null = null;

  const controller = createDebouncedContentSync({
    debounceMs: 25,
    onSyncTextbooks: async () => {
      textbookSyncRuns += 1;
    },
    onSyncNotes: async () => {
      noteSyncRuns += 1;
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      if (noteSyncRuns === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstRun = resolve;
        });
      } else {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      inFlight -= 1;
    },
  });

  try {
    // Simulate dropping 100 .md files at once
    for (let i = 0; i < 100; i += 1) {
      controller.schedule('notes');
    }
    controller.schedule('textbooks');

    // Wait for debounce to trigger the first coalesced run
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(textbookSyncRuns, 1);
    assert.equal(noteSyncRuns, 1);

    // Schedule another burst while the first run is still in flight
    for (let i = 0; i < 20; i += 1) {
      controller.schedule('notes');
    }
    assert.equal(noteSyncRuns, 1); // must NOT start concurrently!

    // Release first run and wait for serialized follow-up pass
    releaseFirstRun!();
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.equal(noteSyncRuns, 2);
    assert.equal(maxConcurrent, 1);
  } finally {
    controller.dispose();
  }
});

test('notes API, GET /api/notes/:id access control, ?slim=1, and MCP scale cleanly past 100 lessons without N+1', async () => {
  const { db, sql } = await createMigratedTestDb();
  const fixtures = createNestedCurriculumFixtures(130);
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-scale-uploads-'));
  const spy = wrapSqlCounter(sql);

  const app = createApp({
    sql: spy.sql,
    adminSecret: ADMIN_SECRET,
    tutorSecret: TUTOR_SECRET,
    uploadDir,
    notesDir: fixtures.notesDir,
    initialHomeworkPath: path.join(uploadDir, 'missing-hw.json'),
    starterBankPath: path.join(uploadDir, 'missing-bank.json'),
    textbooksPath: path.join(uploadDir, 'missing-textbooks.json'),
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
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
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

  async function registerUser(email: string, password: string, fullName: string, inviteCode?: string) {
    const res = await req('POST', '/api/auth/register', {
      body: { email, password, fullName, ...(inviteCode ? { inviteCode } : {}) },
    });
    assert.equal(res.status, 201, res.text);
    const setCookie = res.headers.get('set-cookie') || '';
    return { cookie: setCookie.split(';')[0], user: res.json.user };
  }

  try {
    // 1. GET /api/notes returns all 130 notes with full content, grade, subject, sectionCount
    const fullRes = await req('GET', '/api/notes');
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.json.notes.length, 130);
    const sampleNote = fullRes.json.notes[120]; // past old LIMIT 100!
    assert.ok(sampleNote.id.includes('/'), `expected nested repo id, got ${sampleNote.id}`);
    assert.ok(sampleNote.content.includes('## Введение'));
    assert.equal(sampleNote.sectionCount, 2);
    assert.ok(sampleNote.grade >= 5 && sampleNote.grade <= 11);
    assert.ok(sampleNote.subject.length > 0);

    // 2. GET /api/notes?slim=1 returns all 130 notes with empty content, intact sectionCount, and much smaller payload
    const slimRes = await req('GET', '/api/notes?slim=1');
    assert.equal(slimRes.status, 200);
    assert.equal(slimRes.json.notes.length, 130);
    assert.equal(slimRes.json.notes[120].content, '');
    assert.equal(slimRes.json.notes[120].sectionCount, 2);
    assert.equal(slimRes.json.notes[120].grade, sampleNote.grade);
    assert.equal(slimRes.json.notes[120].subject, sampleNote.subject);
    assert.ok(
      slimRes.text.length < fullRes.text.length * 0.6,
      `expected slim payload (${slimRes.text.length}) to be substantially smaller than full (${fullRes.text.length})`,
    );

    // 3. GET /api/notes/:id fetches full content even for nested IDs containing ':' and '/'
    const singleRes = await req('GET', `/api/notes/${encodeURIComponent(sampleNote.id)}`);
    assert.equal(singleRes.status, 200, singleRes.text);
    assert.equal(singleRes.json.note.id, sampleNote.id);
    assert.equal(singleRes.json.note.content, sampleNote.content);
    assert.equal(singleRes.json.note.grade, sampleNote.grade);
    assert.equal(singleRes.json.note.subject, sampleNote.subject);
    assert.equal(singleRes.json.note.sectionCount, 2);

    // Non-existent note ID returns 404
    const missingRes = await req('GET', '/api/notes/does-not-exist-404');
    assert.equal(missingRes.status, 404);

    // 4. Register admin, teacher, and two students
    const admin = await registerUser('admin-scale@test.local', 'pass12345', 'Админ');
    const teacher = await registerUser('teacher-scale@test.local', 'pass12345', 'Учитель');
    await sql`UPDATE users SET role = 'teacher' WHERE id = ${teacher.user.id}`;
    const studentA = await registerUser('student-a@test.local', 'pass12345', 'Ученик А');
    const studentB = await registerUser('student-b@test.local', 'pass12345', 'Ученик Б');

    // Admin & teacher note lists return all 130 notes (not truncated at 100)
    const adminList = await req('GET', '/api/admin/notes', { cookie: admin.cookie });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json.notes.length, 130);
    const teacherList = await req('GET', '/api/teacher/notes', { cookie: teacher.cookie });
    assert.equal(teacherList.status, 200);
    assert.equal(teacherList.json.notes.length, 130);

    // 5. Course-gated note access control on GET /api/notes/:id
    const courseRes = await req('POST', '/api/courses', {
      cookie: admin.cookie,
      body: { title: 'Закрытый курс 10 класс' },
    });
    const courseId = courseRes.json.course.id;
    const modRes = await req('POST', `/api/courses/${courseId}/modules`, {
      cookie: admin.cookie,
      body: { title: 'Модуль 1' },
    });
    const moduleId = modRes.json.module.id;
    const gatedRes = await req('POST', '/api/admin/notes', {
      cookie: admin.cookie,
      body: {
        id: 'gated-grade-10',
        title: 'Секретная тригонометрия',
        topic: 'Тригонометрия',
        grade: 10,
        subject: 'Алгебра и начала анализа',
        content: '## Формула\n\n$\\sin^2 x + \\cos^2 x = 1$.',
        moduleId,
      },
    });
    assert.equal(gatedRes.status, 201);
    assert.equal(gatedRes.json.note.grade, 10);
    assert.equal(gatedRes.json.note.subject, 'Алгебра и начала анализа');

    // Guest and unenrolled studentB are denied on GET /api/notes/:id
    assert.equal((await req('GET', '/api/notes/gated-grade-10')).status, 403);
    assert.equal((await req('GET', '/api/notes/gated-grade-10', { cookie: studentB.cookie })).status, 403);

    // Enroll studentA in course -> studentA, teacher, and admin get 200 with full content
    await sql`
      INSERT INTO enrollments (id, user_id, course_id, status)
      VALUES ('enr-scale-1', ${studentA.user.id}, ${courseId}, 'active')
    `;
    const enrolledFetch = await req('GET', '/api/notes/gated-grade-10', { cookie: studentA.cookie });
    assert.equal(enrolledFetch.status, 200);
    assert.ok(enrolledFetch.json.note.content.includes('\\sin^2 x'));
    assert.equal((await req('GET', '/api/notes/gated-grade-10', { cookie: teacher.cookie })).status, 200);
    assert.equal((await req('GET', '/api/notes/gated-grade-10', { cookie: admin.cookie })).status, 200);

    // 6. PUT preserves grade/subject when omitted and clears when explicitly set to null/''
    const preservePut = await req('PUT', '/api/admin/notes/gated-grade-10', {
      cookie: admin.cookie,
      body: {
        title: 'Секретная тригонометрия (обновлена)',
        topic: 'Тригонометрия',
        content: '## Формула\n\nОбновлённый текст.',
      },
    });
    assert.equal(preservePut.status, 200);
    assert.equal(preservePut.json.note.grade, 10);
    assert.equal(preservePut.json.note.subject, 'Алгебра и начала анализа');

    const clearPut = await req('PUT', '/api/admin/notes/gated-grade-10', {
      cookie: admin.cookie,
      body: {
        title: 'Секретная тригонометрия (обновлена)',
        topic: 'Тригонометрия',
        grade: null,
        subject: '',
        content: '## Формула\n\nОбновлённый текст.',
      },
    });
    assert.equal(clearPut.status, 200);
    assert.equal(clearPut.json.note.grade, null);
    assert.equal(clearPut.json.note.subject, '');

    // 7. Core MCP list_notes returns >100 notes and filters by grade/subject; publish_note persists them
    const mcpAllNotes = await mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'list_notes',
      arguments: {},
    });
    assert.equal(mcpAllNotes.status, 200);
    assert.equal(mcpAllNotes.json.result.structuredContent.notes.length, 131);

    const mcpGrade7 = await mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'list_notes',
      arguments: { grade: 7, subject: 'Алгебра' },
    });
    assert.equal(mcpGrade7.status, 200);
    const grade7Notes = mcpGrade7.json.result.structuredContent.notes as Array<{
      grade: number | null;
      subject: string;
    }>;
    assert.ok(grade7Notes.length > 0);
    assert.ok(grade7Notes.every((n) => n.grade === 7 && n.subject === 'Алгебра'));

    const mcpPub = await mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'publish_note',
      arguments: {
        title: 'MCP урок 8 класс',
        topic: 'Квадратные корни',
        grade: 8,
        subject: 'Алгебра',
        content: '## Определение\n\n$\\sqrt{a}$ для $a \\ge 0$.',
      },
    });
    assert.equal(mcpPub.status, 200);
    assert.equal(mcpPub.json.result.structuredContent.note.grade, 8);
    assert.equal(mcpPub.json.result.structuredContent.note.subject, 'Алгебра');

    // 8. Student MCP list_lessons returns >100 lessons with batched constant SQL queries (no N+1!)
    const tokRes = await req('POST', '/api/me/mcp-tokens', {
      cookie: studentB.cookie,
      body: { label: 'Scale Test' },
    });
    assert.equal(tokRes.status, 201);
    const studentToken = tokRes.json.token as string;

    // Revoke one public note via explicit entitlement to confirm batched entitlement check works
    const revokedNoteId = sampleNote.id;
    await sql`
      INSERT INTO entitlements (id, user_id, scope_type, scope_id, status)
      VALUES ('ent-revoke-1', ${studentB.user.id}, 'lesson', ${revokedNoteId}, 'revoked')
    `;

    spy.reset();
    const stuLessonsRes = await mcpCall(studentToken, 'tools/call', {
      name: 'list_lessons',
      arguments: {},
    });
    const sqlQueriesForStudentList = spy.count();
    assert.equal(stuLessonsRes.status, 200);
    const stuLessons = stuLessonsRes.json.result.structuredContent.lessons as Array<{
      id: string;
      grade: number | null;
      subject: string;
    }>;
    // 130 synced + 1 MCP published + 1 gated (excluded for studentB) - 1 revoked = 130 visible!
    assert.equal(stuLessons.length, 130);
    assert.equal(stuLessons.some((l) => l.id === 'gated-grade-10'), false);
    assert.equal(stuLessons.some((l) => l.id === revokedNoteId), false);
    assert.ok(
      sqlQueriesForStudentList <= 12,
      `expected student list_lessons to avoid N+1 (<= 12 SQL queries including auth), got ${sqlQueriesForStudentList}`,
    );

    // Filter student list_lessons by grade + subject
    const stuGrade8 = await mcpCall(studentToken, 'tools/call', {
      name: 'list_lessons',
      arguments: { grade: 8, subject: 'Алгебра' },
    });
    assert.equal(stuGrade8.status, 200);
    const stuGrade8Lessons = stuGrade8.json.result.structuredContent.lessons as Array<{
      grade: number | null;
      subject: string;
    }>;
    assert.ok(stuGrade8Lessons.length > 0);
    assert.ok(stuGrade8Lessons.every((l) => l.grade === 8 && l.subject === 'Алгебра'));
  } finally {
    fixtures.cleanup();
    rmSync(uploadDir, { recursive: true, force: true });
    await db.close();
  }
});

function makeCurriculumNote(overrides: Partial<Note> & { id: string; title: string }): Note {
  return {
    topic: '',
    summary: '',
    content: '',
    order: 100,
    grade: null,
    subject: '',
    source: 'repo',
    moduleId: null,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('curriculumOrder enforces canonical Russian school subject order, compact labels, and prefix stripping', () => {
  const shuffledSubjects = [
    'Подготовка к ЕГЭ',
    'Олимпиадные задачи',
    'Вероятность и статистика',
    'Геометрия',
    'Астрономия',
    'Подготовка к ОГЭ',
    'Алгебра и начала математического анализа',
    'Алгебра',
    'Математика',
    '',
  ];
  const sorted = [...shuffledSubjects].sort(compareSubjects);
  assert.deepEqual(sorted, [
    'Математика',
    'Алгебра',
    'Алгебра и начала математического анализа',
    'Геометрия',
    'Вероятность и статистика',
    'Подготовка к ОГЭ',
    'Подготовка к ЕГЭ',
    'Астрономия',
    'Олимпиадные задачи',
    '',
  ]);

  assert.equal(
    formatSubjectLabel('Алгебра и начала математического анализа', true),
    'Алгебра и начала анализа',
  );
  assert.equal(
    formatSubjectLabel('Алгебра и начала математического анализа', false),
    'Алгебра и начала математического анализа',
  );

  // Prefix stripping for legacy topics & redundancy detection
  assert.equal(cleanChapterTitle('7 класс · Алгебра', 'Алгебра'), 'Алгебра');
  assert.equal(isChapterRedundantWithSubject('Алгебра', 'Алгебра'), true);
  assert.equal(
    cleanChapterTitle('10 класс · Алгебра и начала анализа', 'Алгебра и начала математического анализа'),
    'Алгебра и начала анализа',
  );
  assert.equal(
    isChapterRedundantWithSubject(
      'Алгебра и начала анализа',
      'Алгебра и начала математического анализа',
    ),
    true,
  );
  assert.equal(cleanChapterTitle('10 класс · Стереометрия', 'Геометрия'), 'Стереометрия');
  assert.equal(isChapterRedundantWithSubject('Стереометрия', 'Геометрия'), false);
  assert.equal(cleanChapterTitle('7 класс · Алгебра · Многочлены', 'Алгебра'), 'Многочлены');

  // Default grade selection: preferred (open lesson) -> student grade -> first grade (not all)
  assert.equal(resolveDefaultGrade([5, 6, 7, 8, 9], '8 класс', 9), '9');
  assert.equal(resolveDefaultGrade([5, 6, 7, 8, 9], '8 класс', null), '8');
  assert.equal(resolveDefaultGrade([5, 6, 7, 8, 9], null, null), '5');
  assert.equal(resolveDefaultGrade([7, 8, 9], '5 класс', null), '7');
  assert.equal(resolveDefaultGrade([], '8 класс', null), 'all');
});

test('curriculumOrder groups grades, subjects, chapters, sidebar folders, and findNextCurriculumNote in school sequence', () => {
  const sampleNotes: Note[] = [
    // Deliberately unsorted across grades, subjects, chapters, and order
    makeCurriculumNote({
      id: 'g8-alg-1',
      title: 'Квадратные корни',
      grade: 8,
      subject: 'Алгебра',
      topic: 'Арифметический квадратный корень',
      order: 8010,
    }),
    makeCurriculumNote({
      id: 'g7-stat-1',
      title: 'Таблицы и диаграммы',
      grade: 7,
      subject: 'Вероятность и статистика',
      topic: 'Представление данных',
      order: 7510,
    }),
    makeCurriculumNote({
      id: 'g7-geom-2',
      title: 'Признаки равенства треугольников',
      grade: 7,
      subject: 'Геометрия',
      topic: 'Треугольники',
      order: 7320,
    }),
    makeCurriculumNote({
      id: 'g7-geom-1',
      title: 'Точка, прямая, отрезок',
      grade: 7,
      subject: 'Геометрия',
      topic: 'Начальные геометрические сведения',
      order: 7310,
    }),
    makeCurriculumNote({
      id: 'g7-alg-3',
      title: 'Одночлены и многочлены',
      grade: 7,
      subject: 'Алгебра',
      topic: 'Алгебраические выражения',
      order: 7030,
    }),
    makeCurriculumNote({
      id: 'g7-alg-2',
      title: 'Линейные уравнения с одной переменной',
      grade: 7,
      subject: 'Алгебра',
      topic: 'Уравнения',
      order: 7020,
    }),
    makeCurriculumNote({
      id: 'g7-alg-1',
      title: 'Числовые и буквенные выражения',
      grade: 7,
      subject: 'Алгебра',
      topic: 'Уравнения',
      order: 7010,
    }),
    makeCurriculumNote({
      id: 'g5-math-2',
      title: 'Десятичные дроби',
      grade: 5,
      subject: 'Математика',
      topic: 'Десятичные дроби',
      order: 5090,
    }),
    makeCurriculumNote({
      id: 'g5-math-1',
      title: 'Натуральные числа и шкалы',
      grade: 5,
      subject: 'Математика',
      topic: 'Натуральные числа',
      order: 5010,
    }),
    makeCurriculumNote({
      id: 'g9-oge-1',
      title: 'Задания 1–5 ОГЭ',
      grade: 9,
      subject: 'Подготовка к ОГЭ',
      topic: 'Практико-ориентированные задачи',
      order: 9910,
    }),
    makeCurriculumNote({
      id: 'g9-alg-1',
      title: 'Квадратичная функция',
      grade: 9,
      subject: 'Алгебра',
      topic: 'Функции',
      order: 9010,
    }),
    makeCurriculumNote({
      id: 'g11-ege-1',
      title: 'Параметры ЕГЭ',
      grade: 11,
      subject: 'Подготовка к ЕГЭ',
      topic: 'Задачи с параметром',
      order: 11910,
    }),
    makeCurriculumNote({
      id: 'g11-alg-1',
      title: 'Первообразная и интеграл',
      grade: 11,
      subject: 'Алгебра и начала математического анализа',
      topic: 'Интеграл',
      order: 11010,
    }),
  ];

  // Grade 7 subject tabs must follow Алгебра -> Геометрия -> Вероятность и статистика (NOT alphabetical!)
  const g7Notes = sampleNotes.filter((n) => n.grade === 7);
  assert.deepEqual(
    collectSubjectStats(g7Notes).map((s) => s.subject),
    ['Алгебра', 'Геометрия', 'Вероятность и статистика'],
  );

  // Within grade 7 Алгебра, chapters must sort chronologically by minOrder (Уравнения 7010 before Алгебраические выражения 7030, even though 'А' < 'У'!)
  const g7Sections = groupNotesBySubjectAndChapter(g7Notes);
  assert.deepEqual(
    g7Sections.map((s) => s.subject),
    ['Алгебра', 'Геометрия', 'Вероятность и статистика'],
  );
  assert.deepEqual(
    g7Sections[0].chapters.map((c) => c.title),
    ['Уравнения', 'Алгебраические выражения'],
  );
  assert.deepEqual(
    g7Sections[0].chapters[0].notes.map((n) => n.id),
    ['g7-alg-1', 'g7-alg-2'],
  );

  // Grade 5 Математика chapters sort chronologically (Натуральные числа 5010 before Десятичные дроби 5090, even though 'Д' < 'Н')
  const gradeTree = groupNotesByGradeCurriculum(sampleNotes);
  assert.deepEqual(
    gradeTree.map((g) => g.grade),
    [5, 7, 8, 9, 11],
  );
  assert.deepEqual(
    gradeTree[0].subjects[0].chapters.map((c) => c.title),
    ['Натуральные числа', 'Десятичные дроби'],
  );

  // Sidebar folders:
  // - Grade 7 (multi-subject): grouped by canonical school subject with 1..N lesson indices
  const sidebarG7 = buildSidebarLessonFolders(sampleNotes, '7');
  assert.deepEqual(
    sidebarG7.map((f) => ({ kind: f.kind, label: f.label, ids: f.items.map((i) => i.note.id) })),
    [
      { kind: 'subject', label: 'Алгебра', ids: ['g7-alg-1', 'g7-alg-2', 'g7-alg-3'] },
      { kind: 'subject', label: 'Геометрия', ids: ['g7-geom-1', 'g7-geom-2'] },
      { kind: 'subject', label: 'Вероятность и статистика', ids: ['g7-stat-1'] },
    ],
  );
  assert.deepEqual(
    sidebarG7[0].items.map((i) => i.lessonNumber),
    [1, 2, 3],
  );

  // - Grade 5 (single subject Математика with chapters): grouped by chronological chapter with continuous numbering
  const sidebarG5 = buildSidebarLessonFolders(sampleNotes, '5');
  assert.deepEqual(
    sidebarG5.map((f) => ({ kind: f.kind, label: f.label, nums: f.items.map((i) => i.lessonNumber) })),
    [
      { kind: 'chapter', label: 'Натуральные числа', nums: [1] },
      { kind: 'chapter', label: 'Десятичные дроби', nums: [2] },
    ],
  );

  // - Grade 11: compact label 'Алгебра и начала анализа' before 'Подготовка к ЕГЭ'
  const sidebarG11 = buildSidebarLessonFolders(sampleNotes, '11');
  assert.deepEqual(
    sidebarG11.map((f) => f.label),
    ['Алгебра и начала анализа', 'Подготовка к ЕГЭ'],
  );

  // - All grades: grouped by grade ascending
  const sidebarAll = buildSidebarLessonFolders(sampleNotes, 'all');
  assert.deepEqual(
    sidebarAll.map((f) => f.label),
    ['5 класс', '7 класс', '8 класс', '9 класс', '11 класс'],
  );

  // findNextCurriculumNote progression:
  const byId = (id: string) => sampleNotes.find((n) => n.id === id)!;

  // 1. Same chapter next lesson
  const next1 = findNextCurriculumNote(sampleNotes, byId('g7-alg-1'));
  assert.equal(next1?.note.id, 'g7-alg-2');
  assert.equal(next1?.sameTopic, true);
  assert.equal(next1?.sameSubject, true);
  assert.equal(next1?.sameGrade, true);

  // 2. Next chapter within same subject
  const next2 = findNextCurriculumNote(sampleNotes, byId('g7-alg-2'));
  assert.equal(next2?.note.id, 'g7-alg-3');
  assert.equal(next2?.sameTopic, false);
  assert.equal(next2?.sameSubject, true);
  assert.equal(next2?.sameGrade, true);

  // 3. Last lesson of 7 класс Алгебра -> first lesson of 7 класс Геометрия (canonical school order!)
  const next3 = findNextCurriculumNote(sampleNotes, byId('g7-alg-3'));
  assert.equal(next3?.note.id, 'g7-geom-1');
  assert.equal(next3?.sameSubject, false);
  assert.equal(next3?.sameGrade, true);

  // 4. Last lesson of 7 класс Геометрия -> 7 класс Вероятность и статистика
  const next4 = findNextCurriculumNote(sampleNotes, byId('g7-geom-2'));
  assert.equal(next4?.note.id, 'g7-stat-1');
  assert.equal(next4?.sameSubject, false);
  assert.equal(next4?.sameGrade, true);

  // 5. Last lesson of 7 класс -> first lesson of 8 класс
  const next5 = findNextCurriculumNote(sampleNotes, byId('g7-stat-1'));
  assert.equal(next5?.note.id, 'g8-alg-1');
  assert.equal(next5?.sameGrade, false);

  // 6. Last lesson of 9 класс Алгебра -> 9 класс Подготовка к ОГЭ
  const next6 = findNextCurriculumNote(sampleNotes, byId('g9-alg-1'));
  assert.equal(next6?.note.id, 'g9-oge-1');
  assert.equal(next6?.sameGrade, true);

  // 7. Last lesson of entire curriculum -> null (no wrap-around to 5 класс)
  assert.equal(findNextCurriculumNote(sampleNotes, byId('g11-ege-1')), null);
});

test('syncRepoNotes reconciles deleted Markdown lessons safely without touching DB notes or failing on scan errors', async () => {
  const { db, sql } = await createMigratedTestDb();
  const rootDir = mkdtempSync(path.join(tmpdir(), 'anymath-notes-reconcile-'));
  const notesDir = path.join(rootDir, 'notes');
  mkdirSync(notesDir, { recursive: true });

  try {
    // Seed 2 repo lessons on disk and 1 manual DB-only lesson
    writeFileSync(
      path.join(notesDir, '01-keep.md'),
      formatNoteMarkdown({
        id: 'repo-keep',
        title: 'Оставляемый урок',
        topic: 'Алгебра',
        content: 'Текст оставляемого урока.',
      }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '02-remove.md'),
      formatNoteMarkdown({
        id: 'repo-remove',
        title: 'Удаляемый урок',
        topic: 'Алгебра',
        content: 'Текст удаляемого урока.',
      }),
      'utf8',
    );
    await sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash)
      VALUES ('manual-db-note', 'Ручной урок в БД', 'Геометрия', '', 'Ручной текст.', 10, 'db', 'manual-hash')
    `;

    const first = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(first, { scanned: 2, inserted: 2, updated: 0, deleted: 0 });

    // 1. Missing directory must NEVER delete existing repo notes
    const missingDirResult = await syncRepoNotes({
      sql,
      notesDir: path.join(rootDir, 'does-not-exist'),
    });
    assert.deepEqual(missingDirResult, { scanned: 0, inserted: 0, updated: 0, deleted: 0 });
    assert.equal((await sql`SELECT id FROM notes WHERE source = 'repo'`).length, 2);

    // 2. Scan error must abort before deleting any repo notes
    await assert.rejects(
      () =>
        syncRepoNotes({
          sql,
          notesDir,
          loadNotes: () => {
            throw new Error('EACCES: simulated directory scan failure');
          },
        }),
      /EACCES: simulated directory scan failure/,
    );
    assert.equal((await sql`SELECT id FROM notes WHERE source = 'repo'`).length, 2);

    // Remove 02-remove.md from disk -> reconciled and removed, while repo-keep and manual-db-note remain
    rmSync(path.join(notesDir, '02-remove.md'));
    const afterPartialDelete = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(afterPartialDelete, { scanned: 1, inserted: 0, updated: 0, deleted: 1 });

    const remainingRows = await sql<{ id: string; source: string }>`
      SELECT id, source FROM notes ORDER BY id ASC
    `;
    assert.deepEqual(remainingRows, [
      { id: 'manual-db-note', source: 'db' },
      { id: 'repo-keep', source: 'repo' },
    ]);

    // 3. Remove the last remaining Markdown file -> repo-keep removed cleanly, manual-db-note untouched
    rmSync(path.join(notesDir, '01-keep.md'));
    const afterAllRemoved = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(afterAllRemoved, { scanned: 0, inserted: 0, updated: 0, deleted: 1 });

    const finalRows = await sql<{ id: string; source: string }>`
      SELECT id, source FROM notes ORDER BY id ASC
    `;
    assert.deepEqual(finalRows, [{ id: 'manual-db-note', source: 'db' }]);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    await db.close();
  }
});

test('syncRepoNotes suppresses deletes for mixed good/bad scans and duplicate ids, preserves progress/annotations/links, then deletes on complete scans', async () => {
  const { db, sql } = await createMigratedTestDb();
  const rootDir = mkdtempSync(path.join(tmpdir(), 'anymath-notes-incomplete-'));
  const notesDir = path.join(rootDir, 'notes');
  mkdirSync(notesDir, { recursive: true });

  try {
    writeFileSync(
      path.join(notesDir, '01-a.md'),
      formatNoteMarkdown({
        id: 'repo-a',
        title: 'Урок A',
        topic: 'Алгебра',
        content: 'Текст урока A.',
        textbooks: [{ textbookId: 'tb-a', section: '1', pages: '10' }],
      }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '02-b.md'),
      formatNoteMarkdown({
        id: 'repo-b',
        title: 'Урок B',
        topic: 'Геометрия',
        content: 'Текст урока B.',
      }),
      'utf8',
    );
    await sql`
      INSERT INTO notes (id, title, topic, summary, content, sort_order, source, content_hash)
      VALUES ('manual-db-note', 'Ручной урок', 'Геометрия', '', 'Ручной текст.', 10, 'db', 'manual-hash')
    `;

    const initial = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(initial, { scanned: 2, inserted: 2, updated: 0, deleted: 0 });
    assert.equal(
      (await sql`SELECT note_id FROM note_textbooks WHERE note_id = 'repo-a' AND textbook_id = 'tb-a'`).length,
      1,
    );

    await sql`INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u-1', 'u1@test.local', 'hash', 'Ученик', 'student')`;
    await sql`INSERT INTO lesson_progress (user_id, lesson_id, status, scroll_pct) VALUES ('u-1', 'repo-a', 'reading', 42)`;
    await sql`INSERT INTO lesson_notes (id, user_id, note_id, content) VALUES ('ln-1', 'u-1', 'repo-a', 'Заметка ученика')`;
    await sql`INSERT INTO study_plans (id, student_id, title) VALUES ('plan-1', 'u-1', 'План')`;
    await sql`INSERT INTO plan_items (id, plan_id, kind, lesson_id, title) VALUES ('pi-1', 'plan-1', 'lesson', 'repo-a', 'Урок A')`;

    // Mixed good/bad scan: repo-a is removed from disk, an invalid file appears,
    // repo-b is updated, and repo-d is added. Deletes must be suppressed while
    // valid inserts/updates still proceed.
    rmSync(path.join(notesDir, '01-a.md'));
    writeFileSync(
      path.join(notesDir, '03-bad.md'),
      '---\nid: repo-bad\ntitle: Плохой урок\ngrade: 4\n---\n\nНекорректный текст.\n',
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '02-b.md'),
      formatNoteMarkdown({
        id: 'repo-b',
        title: 'Урок B (обновлён)',
        topic: 'Геометрия',
        content: 'Обновлённый текст урока B.',
      }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '04-d.md'),
      formatNoteMarkdown({
        id: 'repo-d',
        title: 'Урок D',
        topic: 'Алгебра',
        content: 'Текст урока D.',
      }),
      'utf8',
    );

    const mixed = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(mixed, { scanned: 2, inserted: 1, updated: 1, deleted: 0 });

    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'manual-db-note'`).length, 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-b' AND title = 'Урок B (обновлён)'`).length, 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-d'`).length, 1);
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE user_id = 'u-1' AND lesson_id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM lesson_notes WHERE id = 'ln-1'`).length, 1);
    assert.equal((await sql`SELECT note_id FROM note_textbooks WHERE note_id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT lesson_id FROM plan_items WHERE id = 'pi-1'`)[0].lesson_id, 'repo-a');

    // Duplicate ids also invalidate the scan for deletion purposes.
    rmSync(path.join(notesDir, '03-bad.md'));
    writeFileSync(
      path.join(notesDir, '05-dup-one.md'),
      formatNoteMarkdown({ id: 'repo-dup', title: 'Дубль 1', topic: 'Тема', content: 'Первый дубль.' }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '06-dup-two.md'),
      formatNoteMarkdown({ id: 'repo-dup', title: 'Дубль 2', topic: 'Тема', content: 'Второй дубль.' }),
      'utf8',
    );

    const duplicates = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(duplicates, { scanned: 3, inserted: 1, updated: 0, deleted: 0 });
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE user_id = 'u-1' AND lesson_id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM lesson_notes WHERE id = 'ln-1'`).length, 1);

    // Complete valid scan now removes repo-a and its cascading dependencies.
    rmSync(path.join(notesDir, '05-dup-one.md'));
    rmSync(path.join(notesDir, '06-dup-two.md'));
    const afterFix = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(afterFix, { scanned: 2, inserted: 0, updated: 0, deleted: 2 });

    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-a'`).length, 0);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-dup'`).length, 0);
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE lesson_id = 'repo-a'`).length, 0);
    assert.equal((await sql`SELECT id FROM lesson_notes WHERE note_id = 'repo-a'`).length, 0);
    assert.equal((await sql`SELECT note_id FROM note_textbooks WHERE note_id = 'repo-a'`).length, 0);
    assert.equal((await sql`SELECT lesson_id FROM plan_items WHERE id = 'pi-1'`)[0].lesson_id, null);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'manual-db-note'`).length, 1);

    // Removing the last Markdown file on a complete scan still deletes the last repo rows.
    rmSync(path.join(notesDir, '02-b.md'));
    rmSync(path.join(notesDir, '04-d.md'));
    const lastRemoved = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(lastRemoved, { scanned: 0, inserted: 0, updated: 0, deleted: 2 });

    const finalRows = await sql<{ id: string; source: string }>`
      SELECT id, source FROM notes ORDER BY id ASC
    `;
    assert.deepEqual(finalRows, [{ id: 'manual-db-note', source: 'db' }]);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    await db.close();
  }
});

test('syncRepoNotes preserves repo notes when the external notes dir is missing with bundled notes, on transient scan errors, and scanMarkdownNotes reports doctor diagnostics', async () => {
  const { db, sql } = await createMigratedTestDb();
  const rootDir = mkdtempSync(path.join(tmpdir(), 'anymath-notes-diagnostics-'));
  const notesDir = path.join(rootDir, 'notes');
  mkdirSync(notesDir, { recursive: true });

  try {
    writeFileSync(
      path.join(notesDir, '01-a.md'),
      formatNoteMarkdown({ id: 'repo-a', title: 'Урок A', topic: 'Алгебра', content: 'Текст A.' }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '02-b.md'),
      formatNoteMarkdown({ id: 'repo-b', title: 'Урок B', topic: 'Алгебра', content: 'Текст B.' }),
      'utf8',
    );
    const initial = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(initial, { scanned: 2, inserted: 2, updated: 0, deleted: 0 });
    await sql`INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u-2', 'u2@test.local', 'hash', 'Ученик', 'student')`;
    await sql`INSERT INTO lesson_progress (user_id, lesson_id, status) VALUES ('u-2', 'repo-a', 'reading')`;

    // scanMarkdownNotes reports validation/duplicate errors and leaves loadMarkdownNotes API intact.
    const doctorDir = path.join(rootDir, 'doctor-notes');
    mkdirSync(doctorDir, { recursive: true });
    writeFileSync(
      path.join(doctorDir, '01-good.md'),
      formatNoteMarkdown({ id: 'doc-good', title: 'Хороший', topic: 'Тема', content: 'Текст.' }),
      'utf8',
    );
    writeFileSync(
      path.join(doctorDir, '02-bad.md'),
      '---\nid: doc-bad\ntitle: Плохой\ngrade: 4\n---\n\nТекст.\n',
      'utf8',
    );
    writeFileSync(
      path.join(doctorDir, '03-dup-one.md'),
      formatNoteMarkdown({ id: 'doc-dup', title: 'Дубль 1', topic: 'Тема', content: 'Текст.' }),
      'utf8',
    );
    writeFileSync(
      path.join(doctorDir, '04-dup-two.md'),
      formatNoteMarkdown({ id: 'doc-dup', title: 'Дубль 2', topic: 'Тема', content: 'Текст.' }),
      'utf8',
    );
    const doctor = scanMarkdownNotes(doctorDir);
    assert.deepEqual(
      doctor.notes.map((note) => note.id),
      ['doc-good', 'doc-dup', 'doc-dup'],
    );
    assert.ok(doctor.errors.some((message) => message.includes('02-bad.md')));
    assert.ok(doctor.errors.some((message) => message.includes('Дубликат id "doc-dup"')));
    assert.deepEqual(
      loadMarkdownNotes(doctorDir).map((note) => note.id),
      ['doc-good', 'doc-dup', 'doc-dup'],
    );
    const missingDoctor = scanMarkdownNotes(path.join(rootDir, 'missing'));
    assert.equal(missingDoctor.notes.length, 0);
    assert.equal(missingDoctor.errors.length, 1);

    // Missing external notes dir must not delete repo rows even when bundled notes keep syncing.
    const bundled = await syncRepoNotes({
      sql,
      notesDir: path.join(rootDir, 'missing'),
      includeBundledNotes: true,
    });
    assert.equal(bundled.deleted, 0);
    assert.ok(bundled.scanned >= 1);
    assert.ok(bundled.inserted >= 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-b'`).length, 1);
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE user_id = 'u-2' AND lesson_id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo:examples/triangle-altitudes'`).length, 1);

    // Transient scan errors abort before any writes and keep existing rows intact.
    await assert.rejects(
      () =>
        syncRepoNotes({
          sql,
          notesDir,
          loadNotes: () => {
            throw new Error('EIO: transient scan failure');
          },
        }),
      /EIO: transient scan failure/,
    );
    assert.deepEqual(
      (await sql<{ id: string }>`SELECT id FROM notes WHERE id IN ('repo-a', 'repo-b') ORDER BY id ASC`).map(
        (row) => row.id,
      ),
      ['repo-a', 'repo-b'],
    );
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE user_id = 'u-2' AND lesson_id = 'repo-a'`).length, 1);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    await db.close();
  }
});

test('syncRepoNotes applies deletes, updates, inserts, and textbook links atomically and rolls back on failure', async () => {
  const { db, sql } = await createMigratedTestDb();
  const rootDir = mkdtempSync(path.join(tmpdir(), 'anymath-notes-rollback-'));
  const notesDir = path.join(rootDir, 'notes');
  mkdirSync(notesDir, { recursive: true });

  try {
    writeFileSync(
      path.join(notesDir, '01-a.md'),
      formatNoteMarkdown({
        id: 'repo-a',
        title: 'Урок A',
        topic: 'Алгебра',
        content: 'Текст A.',
        textbooks: [{ textbookId: 'tb-old-a', section: '1', pages: '1' }],
      }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '02-b.md'),
      formatNoteMarkdown({
        id: 'repo-b',
        title: 'Урок B',
        topic: 'Алгебра',
        content: 'Текст B.',
        textbooks: [{ textbookId: 'tb-old-b', section: '1', pages: '2' }],
      }),
      'utf8',
    );
    const initial = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(initial, { scanned: 2, inserted: 2, updated: 0, deleted: 0 });
    await sql`INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u-3', 'u3@test.local', 'hash', 'Ученик', 'student')`;
    await sql`INSERT INTO lesson_progress (user_id, lesson_id, status) VALUES ('u-3', 'repo-a', 'reading')`;
    await sql`INSERT INTO lesson_notes (id, user_id, note_id, content) VALUES ('ln-3', 'u-3', 'repo-a', 'Аннотация')`;
    const oldHashB = (await sql<{ content_hash: string }>`SELECT content_hash FROM notes WHERE id = 'repo-b'`)[0].content_hash;

    rmSync(path.join(notesDir, '01-a.md'));
    writeFileSync(
      path.join(notesDir, '02-b.md'),
      formatNoteMarkdown({
        id: 'repo-b',
        title: 'Урок B (новый)',
        topic: 'Алгебра',
        content: 'Новый текст B.',
        textbooks: [{ textbookId: 'tb-new-b', section: '2', pages: '3' }],
      }),
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, '03-c.md'),
      formatNoteMarkdown({
        id: 'repo-c',
        title: 'Урок C',
        topic: 'Геометрия',
        content: 'Текст C.',
        textbooks: [{ textbookId: 'tb-new-c', section: '1', pages: '4' }],
      }),
      'utf8',
    );

    const failingSql = wrapSqlWithFailingQuery(sql, (text) => /INSERT INTO note_textbooks/i.test(text));
    await assert.rejects(
      () => syncRepoNotes({ sql: failingSql, notesDir }),
      /simulated sync failure/,
    );

    // Everything rolled back: deletes, cascades, inserts, updates, and textbook links.
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-c'`).length, 0);
    assert.equal((await sql`SELECT title FROM notes WHERE id = 'repo-b'`)[0].title, 'Урок B');
    assert.equal((await sql`SELECT content_hash FROM notes WHERE id = 'repo-b'`)[0].content_hash, oldHashB);
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE user_id = 'u-3' AND lesson_id = 'repo-a'`).length, 1);
    assert.equal((await sql`SELECT id FROM lesson_notes WHERE id = 'ln-3'`).length, 1);
    assert.deepEqual(
      (await sql<{ note_id: string; textbook_id: string }>`
        SELECT note_id, textbook_id FROM note_textbooks ORDER BY note_id ASC
      `).map((row) => [row.note_id, row.textbook_id]),
      [
        ['repo-a', 'tb-old-a'],
        ['repo-b', 'tb-old-b'],
      ],
    );
    assert.equal((await sql`SELECT id FROM textbooks WHERE id IN ('tb-new-b', 'tb-new-c')`).length, 0);

    // A later healthy sync completes the full reconciliation.
    const healed = await syncRepoNotes({ sql, notesDir });
    assert.deepEqual(healed, { scanned: 2, inserted: 1, updated: 1, deleted: 1 });
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-a'`).length, 0);
    assert.equal((await sql`SELECT title FROM notes WHERE id = 'repo-b'`)[0].title, 'Урок B (новый)');
    assert.equal((await sql`SELECT id FROM notes WHERE id = 'repo-c'`).length, 1);
    assert.equal((await sql`SELECT lesson_id FROM lesson_progress WHERE lesson_id = 'repo-a'`).length, 0);
    assert.deepEqual(
      (await sql<{ note_id: string; textbook_id: string }>`
        SELECT note_id, textbook_id FROM note_textbooks ORDER BY note_id ASC
      `).map((row) => [row.note_id, row.textbook_id]),
      [
        ['repo-b', 'tb-new-b'],
        ['repo-c', 'tb-new-c'],
      ],
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    await db.close();
  }
});

test('attachContentWatcher schedules notes sync on add, change, unlink, and unlinkDir events', () => {
  const listeners = new Map<string, Array<(p: string) => void>>();
  const watchedPaths: string[] = [];
  const scheduled: Array<'notes' | 'textbooks'> = [];

  const fakeWatcher = {
    add(p: string | string[]) {
      if (Array.isArray(p)) watchedPaths.push(...p);
      else watchedPaths.push(p);
    },
    on(event: 'add' | 'change' | 'unlink' | 'unlinkDir', listener: (filePath: string) => void) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
  };

  const notesDir = path.resolve(tmpdir(), 'anymath-watch-notes');
  const textbooksPath = path.resolve(tmpdir(), 'anymath-watch-textbooks.json');

  attachContentWatcher(fakeWatcher, {
    notesDir,
    textbooksPath,
    contentSync: {
      schedule(kind) {
        scheduled.push(kind);
      },
    },
  });

  assert.deepEqual(watchedPaths, [notesDir, textbooksPath]);

  const emit = (event: string, p: string) => {
    for (const fn of listeners.get(event) ?? []) fn(p);
  };

  emit('add', path.join(notesDir, '05-klass', '01-a.md'));
  emit('change', path.join(notesDir, '05-klass', '01-a.md'));
  emit('unlink', path.join(notesDir, '05-klass', '01-a.md'));
  emit('unlinkDir', path.join(notesDir, '05-klass'));
  emit('unlink', path.join(notesDir, 'ignore.txt')); // non-.md ignored
  emit('change', textbooksPath);

  assert.deepEqual(scheduled, ['notes', 'notes', 'notes', 'notes', 'textbooks']);
});
