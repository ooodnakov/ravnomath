import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import {
  grade,
  isQuestionGroup,
  validateHomework,
  validateNote,
  type AnswerValue,
  type LeafQuestion,
} from '../lib.ts';
import { createPgliteSql } from '../server/db.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import {
  createTestContentFixtures,
  SYNTHETIC_NOTES,
  SYNTHETIC_STARTER_BANK,
} from './helpers/fixtures.ts';
import { createApp } from '../server/app-hono.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import { loadStarterBank, seedStarterBankIfEmpty, type StarterBankItem } from '../server/modules/bank-seed.ts';
import { loadMarkdownNotes } from '../server/notes-sync.ts';
import { parseNoteMarkdown } from '../src/math/frontmatter.ts';
import { parseMarkdown } from '../src/math/markdown.ts';
import {
  extractQuestionsFromLibraryMd,
  parseLibraryMarkdown,
} from '../scripts/import-library.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';
const EMOJI_RE = /\p{Extended_Pictographic}/u;

const EXPECTED_STARTER_TOPICS = [
  'Дроби и проценты',
  'Степени и корни',
  'Квадратные уравнения',
  'Неравенства',
];

interface ReqOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
  rawBody?: string;
}

interface ReqResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  cookie: string;
}

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-practice-uploads-'));
  const fixtures = createTestContentFixtures('anymath-practice-content-');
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
    { body = undefined, cookie = '', bearer = '', rawBody = undefined }: ReqOptions = {},
  ): Promise<ReqResult> {
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await response.json().catch(() => null);
    return { status: response.status, json, cookie: nextCookie };
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
    fixtures.cleanup();
  }

  return { db, sql, app, req, cleanup, fixtures };
}

function buildCorrectAnswerForQuestion(q: LeafQuestion): AnswerValue {
  if (q.type === 'choice' || q.type === 'number' || q.type === 'expression') return q.answer ?? '';
  if (q.type === 'fraction') {
    const [num, den] = String(q.answer).split('/').map(Number);
    return { numerator: num, denominator: den };
  }
  return 'Подробное решение ученика.';
}

test('external starter question bank validates all types, seeds idempotently, and handles missing files gracefully', async () => {
  const fixtures = createTestContentFixtures('anymath-bank-seed-');
  try {
    const missingPath = path.join(fixtures.rootDir, 'missing-bank.json');
    assert.deepEqual(loadStarterBank(missingPath), []);

    const items: StarterBankItem[] = loadStarterBank(fixtures.starterBankPath);
    assert.equal(items.length, SYNTHETIC_STARTER_BANK.length);

    const topicsPresent = new Set(items.map((item) => item.topic));
    for (const expectedTopic of EXPECTED_STARTER_TOPICS) {
      assert.ok(topicsPresent.has(expectedTopic), `missing topic: ${expectedTopic}`);
    }

    const typesSeen = new Set<string>();
    for (const item of items) {
      assert.match(item.id, /^qb-fixture-\d{3}$/);
      assert.equal(validateHomework({ title: 'check', questions: [item.question] }), null);
      assert.ok(!isQuestionGroup(item.question), `expected leaf question in synthetic fixture ${item.id}`);
      typesSeen.add(item.question.type);

      const textBlob = [
        item.topic,
        item.question.prompt,
        item.question.hint || '',
        item.question.rubric || '',
        typeof item.question.answer === 'string' ? item.question.answer : '',
        ...(item.question.options || []),
      ].join('\n');
      assert.equal(textBlob.includes('!'), false, `unexpected exclamation mark in ${item.id}`);
      assert.equal(EMOJI_RE.test(textBlob), false, `unexpected emoji in ${item.id}`);

      // Verify self-grading works cleanly for every auto-gradable item
      if (item.question.type !== 'open') {
        const graded = grade(
          { title: 't', questions: [item.question] },
          { [item.question.id]: buildCorrectAnswerForQuestion(item.question) },
        );
        assert.equal(graded.error, undefined);
        assert.equal(graded.results?.[item.question.id], true, `correct answer failed grade for ${item.id}`);
      }
    }
    assert.deepEqual([...typesSeen].sort(), ['choice', 'expression', 'fraction', 'number', 'open']);

    // Seed idempotently in PGlite
    const { db, sql } = await createMigratedTestDb();
    try {
      await runMigrations(sql);
      const emptySeed = await seedStarterBankIfEmpty(sql, { bankPath: missingPath });
      assert.equal(emptySeed.seeded, false);
      assert.equal(emptySeed.inserted, 0);
      assert.equal(emptySeed.total, 0);

      const first = await seedStarterBankIfEmpty(sql, { bankPath: fixtures.starterBankPath });
      assert.equal(first.seeded, true);
      assert.equal(first.inserted, SYNTHETIC_STARTER_BANK.length);

      const second = await seedStarterBankIfEmpty(sql, { bankPath: fixtures.starterBankPath });
      assert.equal(second.seeded, false);
      assert.equal(second.inserted, 0);
      assert.equal(second.existing, SYNTHETIC_STARTER_BANK.length);

      const forced = await seedStarterBankIfEmpty(sql, { force: true, bankPath: fixtures.starterBankPath });
      assert.equal(forced.seeded, true);
      assert.equal(forced.inserted, 0);

      const rows = await sql`SELECT COUNT(*)::int AS cnt FROM question_bank`;
      assert.equal(Number(rows[0].cnt), SYNTHETIC_STARTER_BANK.length);
    } finally {
      await db.close();
    }
  } finally {
    fixtures.cleanup();
  }
}, 30_000);

test('0012_fsrs_practice migration is idempotent and enforces source_kind constraint', async () => {
  const db = new PGlite();
  await db.waitReady;
  const sql = createPgliteSql(db);
  try {
    const first = await runMigrations(sql);
    assert.ok(first.applied.includes('0012_fsrs_practice'));

    // Re-running raw 0012 DDL directly must succeed idempotently
    const ddl = readFileSync(new URL('../server/migrations/0012_fsrs_practice.sql', import.meta.url), 'utf8');
    for (const stmt of splitSqlStatements(ddl)) {
      await sql.query(stmt);
    }

    // Invalid source_kind must be rejected by CHECK constraint
    await sql`INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u1', 'u1@test.local', 'hash', 'Тест', 'student')`;
    await sql`INSERT INTO homework (id, title, data) VALUES ('hw1', 'Тест', '{"title":"Тест","questions":[]}'::jsonb)`;
    await assert.rejects(
      sql`
        INSERT INTO assignments (id, student_id, homework_id, teacher_id, source_kind)
        VALUES ('a-bad', 'u1', 'hw1', NULL, 'invalid_source')
      `,
    );
    await sql`
      INSERT INTO assignments (id, student_id, homework_id, teacher_id, source_kind)
      VALUES ('a-ok', 'u1', 'hw1', NULL, 'fsrs_practice')
    `;
    const rows = await sql`SELECT teacher_id, source_kind FROM assignments WHERE id = 'a-ok'`;
    assert.equal(rows[0].teacher_id, null);
    assert.equal(rows[0].source_kind, 'fsrs_practice');
  } finally {
    await db.close();
  }
}, 30_000);

test('external Markdown+KaTeX lessons load, validate, parse diagrams, and follow editorial invariants', () => {
  const fixtures = createTestContentFixtures('anymath-notes-parse-');
  try {
    const loaded = loadMarkdownNotes(fixtures.notesDir);
    assert.equal(loaded.length, SYNTHETIC_NOTES.length);
    for (const note of loaded) {
      assert.equal(validateNote(note), null, `invalid note ${note.rel}`);
      assert.equal(note.content.includes('!'), false, `exclamation mark found in ${note.rel}`);
      assert.equal(EMOJI_RE.test(note.content), false, `emoji found in ${note.rel}`);
      const blocks = parseMarkdown(note.content);
      assert.ok(blocks.length >= 2, `expected structured markdown blocks in ${note.rel}`);
      assert.ok(blocks.some((b) => b.type === 'heading'), `expected headings in ${note.rel}`);
      if (note.id === 'fixture-note-plot') {
        assert.ok(
          blocks.some((b) => b.type === 'diagram' && b.kind === 'plot'),
          'expected plot diagram block in fixture-note-plot',
        );
      }
      if (note.id === 'fixture-note-geometry') {
        assert.ok(
          blocks.some((b) => b.type === 'diagram' && b.kind === 'geometry'),
          'expected geometry diagram block in fixture-note-geometry',
        );
      }
    }
  } finally {
    fixtures.cleanup();
  }
});

test('POST /api/me/practice/generate builds playable FSRS workouts, updates mastery on submit, and enforces strict RBAC', async () => {
  const env = await makeEnv();
  const { sql, req } = env;

  try {
    // Unauthenticated rejected
    assert.equal((await req('POST', '/api/me/practice/generate')).status, 401);

    // Bootstrap admin and 2 unlinked students via invites (teacher_id = null!)
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@prac.local', password: 'password123', fullName: 'Администратор' },
    });
    assert.equal(adminReg.status, 201);

    const inviteRes = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'student', maxUses: 5 },
    });
    assert.equal(inviteRes.status, 201);

    const studentA = await req('POST', '/api/auth/register', {
      body: {
        email: 'studenta@prac.local',
        password: 'password123',
        fullName: 'Ученик Альфа',
        inviteCode: inviteRes.json.code,
      },
    });
    assert.equal(studentA.status, 201);
    const studentAId = studentA.json.user.id;

    const studentB = await req('POST', '/api/auth/register', {
      body: {
        email: 'studentb@prac.local',
        password: 'password123',
        fullName: 'Ученик Бета',
        inviteCode: inviteRes.json.code,
      },
    });
    assert.equal(studentB.status, 201);

    // Confirm question_bank is initially empty
    assert.equal(Number((await sql`SELECT COUNT(*)::int AS cnt FROM question_bank`)[0].cnt), 0);

    // 1. Diagnostic practice for brand-new student (empty body allowed) auto-seeds starter bank
    const diagRes = await req('POST', '/api/me/practice/generate', {
      cookie: studentA.cookie,
      rawBody: '',
    });
    assert.equal(diagRes.status, 201);
    assert.equal(diagRes.json.ok, true);
    assert.ok(diagRes.json.assignmentId);
    assert.match(diagRes.json.homeworkId, /^prac-/);
    assert.equal(diagRes.json.questionCount, 5);
    assert.ok(diagRes.json.topics.length >= 3, 'diagnostic workout should span multiple topics');

    // Starter bank is now seeded
    assert.equal(Number((await sql`SELECT COUNT(*)::int AS cnt FROM question_bank`)[0].cnt), SYNTHETIC_STARTER_BANK.length);

    // Assignment has source_kind = 'fsrs_practice' and teacher_id = NULL
    const diagAssignRow = (
      await sql`SELECT student_id, teacher_id, source_kind, max_attempts FROM assignments WHERE id = ${diagRes.json.assignmentId}`
    )[0];
    assert.equal(diagAssignRow.student_id, studentAId);
    assert.equal(diagAssignRow.teacher_id, null);
    assert.equal(diagAssignRow.source_kind, 'fsrs_practice');
    assert.equal(diagAssignRow.max_attempts, 3);

    // Private FSRS practice workouts must NOT leak into public or teacher homework listings
    const pubHw = await req('GET', '/api/homework');
    assert.equal(pubHw.status, 200);
    assert.equal(
      pubHw.json.homeworks.some((h: { id: string }) => h.id === diagRes.json.homeworkId || h.id.startsWith('prac-')),
      false,
      'prac-* workout must not appear in GET /api/homework',
    );
    const teacherHw = await req('GET', '/api/teacher/homework', { cookie: adminReg.cookie });
    assert.equal(teacherHw.status, 200);
    assert.equal(
      teacherHw.json.homeworks.some((h: { id: string }) => h.id === diagRes.json.homeworkId || h.id.startsWith('prac-')),
      false,
      'prac-* workout must not appear in GET /api/teacher/homework',
    );
    const legacySubmitPrac = await req('POST', '/api/submit', {
      body: { homeworkId: diagRes.json.homeworkId, answers: { q1: 1 } },
    });
    assert.equal(legacySubmitPrac.status, 404);

    // Student A can open assignment and answers are sanitized
    const openA = await req('GET', `/api/assignments/${diagRes.json.assignmentId}`, {
      cookie: studentA.cookie,
    });
    assert.equal(openA.status, 200);
    assert.equal(openA.json.homework.questions.length, 5);
    assert.equal(JSON.stringify(openA.json.homework).includes('"answer"'), false);

    // Strict cross-user RBAC: Student B cannot read, draft, or submit Student A's practice assignment
    assert.equal(
      (await req('GET', `/api/assignments/${diagRes.json.assignmentId}`, { cookie: studentB.cookie })).status,
      403,
    );
    assert.equal(
      (
        await req('PUT', `/api/assignments/${diagRes.json.assignmentId}/draft`, {
          cookie: studentB.cookie,
          body: { answers: {} },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req('POST', `/api/assignments/${diagRes.json.assignmentId}/submit`, {
          cookie: studentB.cookie,
          body: { answers: { q1: 1 } },
        })
      ).status,
      403,
    );

    // 2. Weak/due topic targeting + submit + topic_mastery update
    const pastIso = new Date(Date.now() - 5 * 86_400_000).toISOString();
    const futureIso = new Date(Date.now() + 20 * 86_400_000).toISOString();
    await sql`
      INSERT INTO topic_mastery (user_id, topic, attempts, correct, stability, difficulty, mastery_score, last_practiced_at, next_review_at)
      VALUES
        (${studentAId}, 'Квадратные уравнения', 4, 1, 0.8, 7.2, 32.0, ${pastIso}::timestamptz, ${pastIso}::timestamptz),
        (${studentAId}, 'Степени и корни', 10, 10, 25.0, 2.5, 92.0, now(), ${futureIso}::timestamptz)
    `;

    const dueGen = await req('POST', '/api/me/practice/generate', {
      cookie: studentA.cookie,
      body: { count: 5 },
    });
    assert.equal(dueGen.status, 201);
    assert.deepEqual(dueGen.json.topics, ['Квадратные уравнения']);
    assert.equal(dueGen.json.questionCount, 5);

    // Inspect stored homework questions to submit correct answers
    const hwRow = (await sql`SELECT data, grading_mode FROM homework WHERE id = ${dueGen.json.homeworkId}`)[0];
    assert.equal(hwRow.grading_mode, 'auto');
    const answers: Record<string, AnswerValue> = {};
    for (const q of hwRow.data.questions as LeafQuestion[]) {
      assert.notEqual(q.type, 'open', 'auto-gradable questions should be prioritized first');
      answers[q.id] = buildCorrectAnswerForQuestion(q);
    }

    const submitRes = await req('POST', `/api/assignments/${dueGen.json.assignmentId}/submit`, {
      cookie: studentA.cookie,
      body: { answers },
    });
    assert.equal(submitRes.status, 201);
    assert.equal(submitRes.json.ok, true);

    const masteryAfter = await req('GET', '/api/me/mastery', { cookie: studentA.cookie });
    assert.equal(masteryAfter.status, 200);
    const quadMastery = masteryAfter.json.topics.find((t: { topic: string }) => t.topic === 'Квадратные уравнения');
    assert.ok(quadMastery);
    assert.equal(quadMastery.attempts, 9);
    assert.equal(quadMastery.correct, 6);
    assert.ok(quadMastery.masteryScore > 32.0, `expected masteryScore > 32, got ${quadMastery.masteryScore}`);

    // 3. Explicit topics, count clamping (2 -> 3, 25 -> 10), fallback padding, validation
    const clampedLow = await req('POST', '/api/me/practice/generate', {
      cookie: studentA.cookie,
      body: { topics: ['Неравенства'], count: 1 },
    });
    assert.equal(clampedLow.status, 201);
    assert.equal(clampedLow.json.questionCount, 3);
    assert.deepEqual(clampedLow.json.topics, ['Неравенства']);

    const paddedUnknown = await req('POST', '/api/me/practice/generate', {
      cookie: studentA.cookie,
      body: { topics: ['Редкая неизвестная тема'], count: 4 },
    });
    assert.equal(paddedUnknown.status, 201);
    assert.equal(paddedUnknown.json.questionCount, 4);

    const badCount = await req('POST', '/api/me/practice/generate', {
      cookie: studentA.cookie,
      body: { count: 'not-a-number' },
    });
    assert.equal(badCount.status, 400);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('import-library parser extracts clean draft lessons and validated question bank items', () => {
  const sampleMathprosto = [
    '# Сложение алгебраических дробей',
    '',
    'Источник: https://math-prosto.ru/ru/pages/algebraic_fractions/addition/',
    '',
    'Алгебраические дроби складывают по правилам обыкновенных дробей.',
    '',
    '## Общий знаменатель',
    '',
    'Запомните!',
    '',
    'Складывать можно только дроби с одинаковыми знаменателями!',
    '',
    '![нельзя складывать](images/sample-1.png)',
    '',
    'Важно!',
    '',
    'Заключите числитель вычитаемой дроби в скобки.',
  ].join('\n');

  const parsedLesson = parseLibraryMarkdown(sampleMathprosto, {
    sourcePath: 'library/02-drobi/mathprosto-algebraic-fractions.md',
    order: 210,
  });
  assert.ok(parsedLesson.ok);
  assert.equal(parsedLesson.note.title, 'Сложение алгебраических дробей');
  assert.equal(parsedLesson.note.topic, 'Дроби и проценты');
  assert.equal(parsedLesson.note.content.includes('images/sample-1.png'), false);
  assert.equal(parsedLesson.note.content.includes('!'), false);
  assert.ok(parsedLesson.note.content.includes('> **Важно.**'));

  // Round-trip frontmatter validation
  const reparsed = parseNoteMarkdown(parsedLesson.note.markdown);
  assert.equal(validateNote(reparsed), null);
  assert.equal(reparsed.id, parsedLesson.note.id);
  assert.equal(reparsed.title, parsedLesson.note.title);

  const sampleSdamgia = [
    '# Т15. Простейшие текстовые задачи / Проценты, округление',
    '',
    'Источник: https://mathb-ege.sdamgia.ru/test?category_id=5',
    '',
    'Заданий в каталоге: 62; выгружено: 3.',
    '',
    '### Задача 26618',
    '',
    'Источник: https://mathb-ege.sdamgia.ru/problem?id=26618',
    '',
    'Тип 15 №',
    '26618',
    '',
    'Раздел кодификатора ФИПИ:',
    'Проценты, округление',
    'i',
    '',
    'Флакон шампуня стоит 160 рублей. Какое наибольшее число флаконов можно купить на 1000 рублей со скидкой 25%?',
    '',
    'Решение',
    '.',
    'После скидки цена равна 120 рублей. Делим 1000 на 120 и берём целую часть.',
    'Ответ: 8',
    '',
    '### Задача 16621',
    '',
    'Найдите значение выражения $(-2{,}75 - 0{,}375) \\cdot 160$.',
    '',
    'Решение.',
    'Вычислим сумму в скобках и умножим на 160.',
    'Ответ: −500.',
    '',
    '### Задача 90001',
    '',
    'Сократите дробь $\\frac{18}{24}$ и запишите результат обыкновенной дробью.',
    '',
    'Ответ: 3/4',
    '',
    '### Задача 90002',
    '',
    'Найдите значение выражения $0{,}45 \\cdot 25 + 1{,}375$.',
    '',
    'Ответ: 12,625',
  ].join('\n');

  const extracted = extractQuestionsFromLibraryMd(sampleSdamgia, {
    sourcePath: 'library/03-procenty/sdamgia-t15.md',
  });
  assert.equal(extracted.length, 4);

  assert.equal(extracted[0].question.type, 'number');
  assert.equal(extracted[0].question.answer, 8);
  assert.equal(extracted[0].topic, 'Дроби и проценты');
  assert.ok(extracted[0].question.hint?.includes('120 рублей'));

  assert.equal(extracted[1].question.type, 'number');
  assert.equal(extracted[1].question.answer, -500);

  assert.equal(extracted[2].question.type, 'fraction');
  assert.equal(extracted[2].question.answer, '3/4');

  assert.equal(extracted[3].question.type, 'number');
  assert.equal(extracted[3].question.answer, 12.625);

  for (const item of extracted) {
    assert.equal(validateHomework({ title: 'batch', questions: [item.question] }), null);
  }
});
