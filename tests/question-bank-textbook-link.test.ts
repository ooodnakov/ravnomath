import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { splitSqlStatements } from '../server/migrate.ts';
import { loadStarterBank, seedStarterBankIfEmpty } from '../server/modules/bank-seed.ts';
import { syncTextbooks } from '../server/modules/textbooks.ts';
import {
  bankFormFromItem,
  buildBankQuestionPayload,
} from '../src/components/question-editor/bankFormModel.ts';
import {
  extractLeadAuthorSurname,
  formatBankTextbookAttribution,
  formatExerciseRef,
  formatTextbookSelectLabel,
  formatTextbookShortLabel,
  indexTextbooksById,
} from '../src/teacher/textbookFormat.ts';
import type { QuestionBankItem } from '../src/teacher/teacherTypes.ts';
import { createMigratedTestDb } from './helpers/db.ts';
import { createTestContentFixtures } from './helpers/fixtures.ts';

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
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-bank-tb-test-'));
  const fixtures =
    options.useFixtures === false ? null : createTestContentFixtures('anymath-bank-tb-fix-');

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
    textbooksPath: fixtures
      ? fixtures.textbooksPath
      : path.join(uploadDir, 'missing-textbooks.json'),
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

  async function registerUser(
    email: string,
    password: string,
    fullName: string,
    inviteCode?: string,
  ) {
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

describe('question_bank textbook attribution (migration, API, MCP, practice, UI)', () => {
  test('0031 migration is idempotent, mirrored in scripts/schema.sql, and allows soft textbook references', async () => {
    const env = await makeEnv({ useFixtures: false });
    try {
      const migrationPath = path.resolve(
        import.meta.dir,
        '../server/migrations/0031_question_bank_textbook_link.sql',
      );
      const migrationSql = readFileSync(migrationPath, 'utf8');
      const schemaSql = readFileSync(
        path.resolve(import.meta.dir, '../scripts/schema.sql'),
        'utf8',
      );

      expect(schemaSql).toContain('-- 0031_question_bank_textbook_link');
      expect(schemaSql).toContain('ADD COLUMN IF NOT EXISTS textbook_id text');
      expect(schemaSql).toContain('ADD COLUMN IF NOT EXISTS section_ref text');
      expect(schemaSql).toContain('ADD COLUMN IF NOT EXISTS exercise_number text');
      expect(schemaSql).toContain('idx_question_bank_textbook_id');

      // Re-run every statement in 0031 twice to verify idempotency on PGlite
      const statements = splitSqlStatements(migrationSql);
      assert.ok(statements.length >= 4);
      for (let run = 0; run < 2; run += 1) {
        for (const stmt of statements) {
          await env.sql.unsafe!(stmt);
        }
      }

      // Insert row without textbook fields (NULL defaults)
      await env.sql`
        INSERT INTO question_bank (id, topic, difficulty, question)
        VALUES ('qb-legacy-1', 'Дроби', 1, ${JSON.stringify({ id: 'q1', type: 'number', prompt: '1+1', answer: 2 })}::jsonb)
      `;

      // Insert row referencing a textbook not yet in textbooks table (soft reference)
      await env.sql`
        INSERT INTO question_bank (id, topic, difficulty, textbook_id, section_ref, exercise_number, question)
        VALUES (
          'qb-soft-tb-1',
          'Треугольники',
          2,
          'atanasyan-7-9',
          'Глава III, § 2',
          '245',
          ${JSON.stringify({ id: 'q1', type: 'number', prompt: 'Сумма углов треугольника', answer: 180 })}::jsonb
        )
      `;

      const rows = await env.sql<{
        id: string;
        textbook_id: string | null;
        section_ref: string | null;
        exercise_number: string | null;
      }>`
        SELECT id, textbook_id, section_ref, exercise_number
        FROM question_bank
        ORDER BY id ASC
      `;

      assert.equal(rows.length, 2);
      assert.equal(rows[0].textbook_id, null);
      assert.equal(rows[0].section_ref, null);
      assert.equal(rows[0].exercise_number, null);
      assert.equal(rows[1].textbook_id, 'atanasyan-7-9');
      assert.equal(rows[1].section_ref, 'Глава III, § 2');
      assert.equal(rows[1].exercise_number, '245');
    } finally {
      await env.cleanup();
    }
  });

  test('/api/bank CRUD, textbookId filtering, textbook hydration, search, MCP, and RBAC', async () => {
    const env = await makeEnv({ useFixtures: true });
    try {
      const admin = await env.registerUser('admin@math.test', 'pass1234', 'Администратор');
      const studentInvite = await env.req('POST', '/api/admin/invites', {
        cookie: admin.cookie,
        body: { role: 'student', maxUses: 2 },
      });
      const student = await env.registerUser(
        'student@math.test',
        'pass1234',
        'Ученик',
        studentInvite.json.code,
      );

      // Seed textbooks catalog (includes test-algebra-7 and test-geometry-7-9 from fixtures)
      await syncTextbooks({ sql: env.sql, textbooksPath: env.fixtures!.textbooksPath });
      // Also create a realistic Atanasyan entry via admin API
      const createTb = await env.req('POST', '/api/admin/textbooks', {
        cookie: admin.cookie,
        body: {
          id: 'atanasyan-7-9',
          title: 'Геометрия 7–9',
          authors: 'Атанасян Л. С., Бутузов В. Ф.',
          grade: '7–9',
          year: 2023,
          subject: 'Геометрия',
        },
      });
      assert.equal(createTb.status, 201, createTb.text);

      // 1. Create bank item WITH textbook attribution (including uppercase textbookId -> lowercase)
      const withTb = await env.req('POST', '/api/bank', {
        cookie: admin.cookie,
        body: {
          topic: 'Треугольники',
          difficulty: 2,
          grade: 7,
          subject: 'Геометрия',
          source: 'textbook_ocr',
          textbookId: 'ATANASYAN-7-9',
          sectionRef: 'Глава III, § 2',
          exerciseNumber: '245',
          verified: true,
          question: {
            type: 'number',
            prompt: 'Найдите третий угол треугольника, если два других равны $40^\\circ$ и $65^\\circ$.',
            answer: 75,
          },
        },
      });
      assert.equal(withTb.status, 201, withTb.text);
      assert.equal(withTb.json.item.textbookId, 'atanasyan-7-9');
      assert.equal(withTb.json.item.sectionRef, 'Глава III, § 2');
      assert.equal(withTb.json.item.exerciseNumber, '245');
      assert.deepEqual(withTb.json.item.textbook, {
        id: 'atanasyan-7-9',
        title: 'Геометрия 7–9',
        authors: 'Атанасян Л. С., Бутузов В. Ф.',
        grade: '7–9',
        year: 2023,
      });

      // 2. Create bank item with soft-referenced (unregistered) textbookId
      const softTb = await env.req('POST', '/api/bank', {
        cookie: admin.cookie,
        body: {
          topic: 'Логарифмы',
          difficulty: 3,
          grade: 11,
          textbookId: 'nikolsky-11',
          exerciseNumber: '5.12',
          question: {
            type: 'number',
            prompt: 'Вычислите $\\log_2 32$.',
            answer: 5,
          },
        },
      });
      assert.equal(softTb.status, 201, softTb.text);
      assert.equal(softTb.json.item.textbookId, 'nikolsky-11');
      assert.equal(softTb.json.item.sectionRef, null);
      assert.equal(softTb.json.item.exerciseNumber, '5.12');
      assert.equal(softTb.json.item.textbook, null);

      // 3. Create legacy bank item WITHOUT textbook attribution
      const plain = await env.req('POST', '/api/bank', {
        cookie: admin.cookie,
        body: {
          topic: 'Уравнения',
          difficulty: 1,
          question: {
            type: 'number',
            prompt: 'Решите $2x = 10$.',
            answer: 5,
          },
        },
      });
      assert.equal(plain.status, 201, plain.text);
      assert.equal(plain.json.item.textbookId, null);
      assert.equal(plain.json.item.sectionRef, null);
      assert.equal(plain.json.item.exerciseNumber, null);
      assert.equal(plain.json.item.textbook, null);

      // 4. Validation rejects malformed textbookId or overlong fields
      const badTb = await env.req('POST', '/api/bank', {
        cookie: admin.cookie,
        body: {
          topic: 'Тест',
          textbookId: 'bad id with spaces!',
          question: { type: 'number', prompt: '1+1', answer: 2 },
        },
      });
      assert.equal(badTb.status, 400);

      const badEx = await env.req('POST', '/api/bank', {
        cookie: admin.cookie,
        body: {
          topic: 'Тест',
          exerciseNumber: '1'.repeat(65),
          question: { type: 'number', prompt: '1+1', answer: 2 },
        },
      });
      assert.equal(badEx.status, 400);

      // 5. PUT preserves textbook fields when omitted, and clears them when set to null/''
      const partialUpdate = await env.req('PUT', `/api/bank/${withTb.json.item.id}`, {
        cookie: admin.cookie,
        body: { difficulty: 3 },
      });
      assert.equal(partialUpdate.status, 200, partialUpdate.text);
      assert.equal(partialUpdate.json.item.difficulty, 3);
      assert.equal(partialUpdate.json.item.textbookId, 'atanasyan-7-9');
      assert.equal(partialUpdate.json.item.sectionRef, 'Глава III, § 2');
      assert.equal(partialUpdate.json.item.exerciseNumber, '245');
      assert.equal(partialUpdate.json.item.textbook.title, 'Геометрия 7–9');

      const clearSoft = await env.req('PUT', `/api/bank/${softTb.json.item.id}`, {
        cookie: admin.cookie,
        body: { textbookId: null, exerciseNumber: '' },
      });
      assert.equal(clearSoft.status, 200, clearSoft.text);
      assert.equal(clearSoft.json.item.textbookId, null);
      assert.equal(clearSoft.json.item.exerciseNumber, null);

      // Restore softTb for filtering tests
      await env.req('PUT', `/api/bank/${softTb.json.item.id}`, {
        cookie: admin.cookie,
        body: { textbookId: 'nikolsky-11', exerciseNumber: '5.12' },
      });

      // 6. GET /api/bank?textbookId=... filters accurately (case-insensitive)
      const byAtanasyan = await env.req('GET', '/api/bank?textbookId=atanasyan-7-9', {
        cookie: admin.cookie,
      });
      assert.equal(byAtanasyan.status, 200, byAtanasyan.text);
      assert.equal(byAtanasyan.json.total, 1);
      assert.equal(byAtanasyan.json.items[0].id, withTb.json.item.id);
      assert.equal(byAtanasyan.json.items[0].textbook.authors, 'Атанасян Л. С., Бутузов В. Ф.');

      const byAtanasyanUpper = await env.req('GET', '/api/bank?textbookId=ATANASYAN-7-9', {
        cookie: admin.cookie,
      });
      assert.equal(byAtanasyanUpper.status, 200);
      assert.equal(byAtanasyanUpper.json.total, 1);

      // 7. GET /api/bank?q=... matches exercise number and textbook author
      const byExerciseQuery = await env.req('GET', '/api/bank?q=245', { cookie: admin.cookie });
      assert.equal(byExerciseQuery.status, 200);
      assert.equal(byExerciseQuery.json.total, 1);
      assert.equal(byExerciseQuery.json.items[0].id, withTb.json.item.id);

      const byAuthorQuery = await env.req(
        'GET',
        `/api/bank?q=${encodeURIComponent('Атанасян')}`,
        { cookie: admin.cookie },
      );
      assert.equal(byAuthorQuery.status, 200);
      assert.equal(byAuthorQuery.json.total, 1);
      assert.equal(byAuthorQuery.json.items[0].id, withTb.json.item.id);

      // 8. RBAC: student cannot access /api/bank
      const studentBankRes = await env.req('GET', '/api/bank?textbookId=atanasyan-7-9', {
        cookie: student.cookie,
      });
      assert.equal(studentBankRes.status, 403);

      // 9. MCP list_question_bank supports textbook_id filter and returns attribution fields
      const mcpTokenRes = await env.req('POST', '/api/me/mcp-tokens', {
        cookie: admin.cookie,
        body: { label: 'test-mcp' },
      });
      assert.equal(mcpTokenRes.status, 201);
      const mcpRes = await env.mcpCall(mcpTokenRes.json.token, 'tools/call', {
        name: 'list_question_bank',
        arguments: { textbook_id: 'atanasyan-7-9' },
      });
      assert.equal(mcpRes.status, 200, mcpRes.text);
      const structured = mcpRes.json.result.structuredContent;
      assert.equal(structured.total, 1);
      assert.equal(structured.items[0].textbook_id, 'atanasyan-7-9');
      assert.equal(structured.items[0].section_ref, 'Глава III, § 2');
      assert.equal(structured.items[0].exercise_number, '245');

      // 10. Public /api/textbooks includes safe questionCount without leaking question keys
      const publicTb = await env.req('GET', '/api/textbooks');
      assert.equal(publicTb.status, 200);
      const atanasyanEntry = publicTb.json.textbooks.find((t: any) => t.id === 'atanasyan-7-9');
      assert.ok(atanasyanEntry);
      assert.equal(atanasyanEntry.questionCount, 1);
      assert.equal('answer' in atanasyanEntry, false);
    } finally {
      await env.cleanup();
    }
  });

  test('starter bank seeding persists textbook attribution and student practice prioritizes textbookId without leaking keys', async () => {
    const env = await makeEnv({ useFixtures: false });
    try {
      const admin = await env.registerUser('admin2@math.test', 'pass1234', 'Админ');
      const invite = await env.req('POST', '/api/admin/invites', {
        cookie: admin.cookie,
        body: { role: 'student', maxUses: 1 },
      });
      const student = await env.registerUser(
        'student2@math.test',
        'pass1234',
        'Ученик',
        invite.json.code,
      );

      // Create textbook and lesson referencing it
      await env.req('POST', '/api/admin/textbooks', {
        cookie: admin.cookie,
        body: {
          id: 'atanasyan-7-9',
          title: 'Геометрия 7–9',
          authors: 'Атанасян Л. С. и др.',
          grade: '7–9',
        },
      });
      const noteRes = await env.req('POST', '/api/admin/notes', {
        cookie: admin.cookie,
        body: {
          title: 'Сумма углов треугольника',
          topic: 'Треугольники',
          content: 'Сумма углов треугольника равна $180^\\circ$.',
          isPublic: true,
          textbooks: [{ textbookId: 'atanasyan-7-9', section: 'Глава IV, § 1', pages: '70–72' }],
        },
      });
      assert.equal(noteRes.status, 201, noteRes.text);
      const noteId = noteRes.json.note.id as string;

      // Write a synthetic starter-bank JSON with textbook attribution + legacy items
      const bankJsonPath = path.join(env.uploadDir, 'starter-with-tb.json');
      const bankSeedItems = [
        {
          id: 'qb-tb-1',
          topic: 'Треугольники',
          difficulty: 2,
          grade: 7,
          subject: 'Геометрия',
          source: 'textbook_ocr',
          verified: true,
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 1',
          exerciseNumber: '223',
          question: {
            id: 'qb-tb-1',
            type: 'number',
            prompt: 'Найдите угол $C$, если $\\angle A = 50^\\circ$, $\\angle B = 60^\\circ$.',
            answer: 70,
          },
        },
        {
          id: 'qb-tb-2',
          topic: 'Треугольники',
          difficulty: 2,
          grade: 7,
          subject: 'Геометрия',
          source: 'textbook_ocr',
          verified: true,
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 1',
          exerciseNumber: '224',
          question: {
            id: 'qb-tb-2',
            type: 'number',
            prompt: 'В равнобедренном треугольнике угол при вершине $80^\\circ$. Найдите угол при основании.',
            answer: 50,
          },
        },
        {
          id: 'qb-tb-3',
          topic: 'Треугольники',
          difficulty: 3,
          grade: 7,
          subject: 'Геометрия',
          source: 'textbook_ocr',
          verified: true,
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 1',
          exerciseNumber: '225',
          question: {
            id: 'qb-tb-3',
            type: 'number',
            prompt: 'В прямоугольном треугольнике один острый угол $35^\\circ$. Найдите второй острый угол.',
            answer: 55,
          },
        },
        {
          id: 'qb-other-1',
          topic: 'Дроби',
          difficulty: 1,
          grade: 6,
          question: {
            id: 'qb-other-1',
            type: 'number',
            prompt: 'Вычислите $12 + 8$.',
            answer: 20,
          },
        },
      ];
      writeFileSync(bankJsonPath, JSON.stringify(bankSeedItems), 'utf8');

      const loaded = loadStarterBank(bankJsonPath);
      assert.equal(loaded.length, 4);
      assert.equal(loaded[0].textbookId, 'atanasyan-7-9');
      assert.equal(loaded[0].sectionRef, 'Глава IV, § 1');
      assert.equal(loaded[0].exerciseNumber, '223');
      assert.equal(loaded[3].textbookId, undefined);

      const seeded = await seedStarterBankIfEmpty(env.sql, {
        force: true,
        bankPath: bankJsonPath,
      });
      assert.equal(seeded.inserted, 4);

      // Lesson GET returns textbook reference with questionCount = 3
      const loadedNote = await env.req('GET', `/api/notes/${noteId}`, { cookie: student.cookie });
      assert.equal(loadedNote.status, 200, loadedNote.text);
      assert.equal(loadedNote.json.note.textbooks.length, 1);
      assert.equal(loadedNote.json.note.textbooks[0].textbookId, 'atanasyan-7-9');
      assert.equal(loadedNote.json.note.textbooks[0].questionCount, 3);

      // Student generates practice targeting textbookId
      const genRes = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: { lessonId: noteId, textbookId: 'atanasyan-7-9', count: 3, autoOnly: true },
      });
      assert.equal(genRes.status, 201, genRes.text);
      assert.equal(genRes.json.questionCount, 3);

      // Verify student homework payload does NOT leak answer/rubric/modelAnswer
      const assignDetail = await env.req(
        'GET',
        `/api/assignments/${genRes.json.assignmentId}`,
        { cookie: student.cookie },
      );
      assert.equal(assignDetail.status, 200, assignDetail.text);
      const questions = assignDetail.json.homework.questions as Array<Record<string, unknown>>;
      assert.equal(questions.length, 3);
      for (const q of questions) {
        assert.equal('answer' in q, false, 'Student payload must not contain answer');
        assert.equal('rubric' in q, false, 'Student payload must not contain rubric');
        assert.equal('modelAnswer' in q, false, 'Student payload must not contain modelAnswer');
        assert.equal(q.topic, 'Треугольники');
      }
      // Partial textbook match (< count): must cap total returned questions strictly at requested count
      const partialTbSeedPath = path.join(env.uploadDir, 'partial-tb-bank.json');
      const partialItems = [
        {
          id: 'qb-part-tb-1',
          topic: 'Векторы',
          difficulty: 2,
          grade: 8,
          textbookId: 'pogorelov-7-9',
          exerciseNumber: '12',
          question: { id: 'qb-part-tb-1', type: 'number', prompt: 'Вектор 1', answer: 1 },
        },
        {
          id: 'qb-part-tb-2',
          topic: 'Векторы',
          difficulty: 2,
          grade: 8,
          textbookId: 'pogorelov-7-9',
          exerciseNumber: '13',
          question: { id: 'qb-part-tb-2', type: 'number', prompt: 'Вектор 2', answer: 2 },
        },
        {
          id: 'qb-part-other-1',
          topic: 'Векторы',
          difficulty: 2,
          grade: 8,
          question: { id: 'qb-part-other-1', type: 'number', prompt: 'Вектор 3', answer: 3 },
        },
        {
          id: 'qb-part-other-2',
          topic: 'Векторы',
          difficulty: 2,
          grade: 8,
          question: { id: 'qb-part-other-2', type: 'number', prompt: 'Вектор 4', answer: 4 },
        },
        {
          id: 'qb-part-other-3',
          topic: 'Векторы',
          difficulty: 2,
          grade: 8,
          question: { id: 'qb-part-other-3', type: 'number', prompt: 'Вектор 5', answer: 5 },
        },
      ];
      writeFileSync(partialTbSeedPath, JSON.stringify(partialItems), 'utf8');
      await seedStarterBankIfEmpty(env.sql, { force: true, bankPath: partialTbSeedPath });

      // Topic-targeted partial textbook match (2 textbook + 2 fallback = 4, never 6)
      const partialTopicGen = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: { topics: ['Векторы'], textbookId: 'pogorelov-7-9', count: 4, autoOnly: true },
      });
      assert.equal(partialTopicGen.status, 201, partialTopicGen.text);
      assert.equal(partialTopicGen.json.questionCount, 4);
      const partialTopicAssign = await env.req(
        'GET',
        `/api/assignments/${partialTopicGen.json.assignmentId}`,
        { cookie: student.cookie },
      );
      assert.equal(partialTopicAssign.status, 200);
      assert.equal(partialTopicAssign.json.homework.questions.length, 4);

      // Diagnostic (no topics) partial textbook match (2 textbook + 2 fallback = 4, never 6)
      const partialDiagGen = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: { textbookId: 'pogorelov-7-9', count: 4, autoOnly: true },
      });
      assert.equal(partialDiagGen.status, 201, partialDiagGen.text);
      assert.equal(partialDiagGen.json.questionCount, 4);
      const partialDiagAssign = await env.req(
        'GET',
        `/api/assignments/${partialDiagGen.json.assignmentId}`,
        { cookie: student.cookie },
      );
      assert.equal(partialDiagAssign.status, 200);
      assert.equal(partialDiagAssign.json.homework.questions.length, 4);
    } finally {
      await env.cleanup();
    }
  });

  test('textbook formatting helpers and bankFormModel round-trip textbook attribution', () => {
    expect(extractLeadAuthorSurname('Атанасян Л. С., Бутузов В. Ф.')).toBe('Атанасян');
    expect(extractLeadAuthorSurname('Л. С. Атанасян и др.')).toBe('Атанасян');
    expect(extractLeadAuthorSurname('С. М. Никольский, М. К. Потапов')).toBe('Никольский');
    expect(extractLeadAuthorSurname('Иванов и др.')).toBe('Иванов');
    expect(extractLeadAuthorSurname('и др.')).toBe('');

    expect(
      formatTextbookShortLabel({
        id: 'atanasyan-7-9',
        title: 'Геометрия 7–9',
        authors: 'Атанасян Л. С. и др.',
        grade: '7–9 кл.',
      }),
    ).toBe('Атанасян 7–9');

    expect(formatExerciseRef('245')).toBe('№ 245');
    expect(formatExerciseRef('№ 245')).toBe('№ 245');
    expect(formatExerciseRef('§64.1')).toBe('§64.1');
    expect(formatExerciseRef('п. 12')).toBe('п. 12');
    expect(formatExerciseRef('Задача 5')).toBe('Задача 5');
    expect(formatExerciseRef('Задание 5')).toBe('Задание 5');
    expect(formatExerciseRef('Зад. 5')).toBe('Зад. 5');
    expect(formatExerciseRef('')).toBe('');

    const catalogMap = indexTextbooksById([
      {
        id: 'nikolsky-11',
        title: 'Алгебра и начала математического анализа',
        authors: 'Никольский С. М. и др.',
        grade: '11',
        year: 2022,
      },
    ]);

    expect(
      formatBankTextbookAttribution({
        textbookId: 'atanasyan-7-9',
        sectionRef: null,
        exerciseNumber: '245',
        textbook: {
          id: 'atanasyan-7-9',
          title: 'Геометрия 7–9',
          authors: 'Атанасян Л. С. и др.',
          grade: '7–9',
          year: 2023,
        },
      }),
    ).toBe('Атанасян 7–9 · № 245');

    expect(
      formatBankTextbookAttribution(
        {
          textbookId: 'nikolsky-11',
          sectionRef: 'Глава II, § 4',
          exerciseNumber: '4.18',
          textbook: null,
        },
        catalogMap,
      ),
    ).toBe('Никольский 11 · Глава II, § 4 · № 4.18');

    expect(
      formatBankTextbookAttribution({
        textbookId: null,
        sectionRef: null,
        exerciseNumber: null,
        textbook: null,
      }),
    ).toBeNull();

    expect(
      formatTextbookSelectLabel({
        id: 'atanasyan-7-9',
        title: 'Геометрия 7–9',
        authors: 'Атанасян Л. С. и др.',
        grade: '7–9',
      }),
    ).toBe('Атанасян — Геометрия 7–9');

    // bankFormModel round-trip
    const mockItem: QuestionBankItem = {
      id: 'qb-form-1',
      topic: 'Треугольники',
      difficulty: 2,
      grade: 7,
      subject: 'Геометрия',
      tags: ['Базовый'],
      source: 'textbook_ocr',
      fingerprint: null,
      verified: true,
      textbookId: 'atanasyan-7-9',
      sectionRef: 'Глава III, § 2',
      exerciseNumber: '245',
      textbook: null,
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'Найдите угол.',
        answer: 60,
      },
      createdBy: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const form = bankFormFromItem(mockItem);
    expect(form.textbookId).toBe('atanasyan-7-9');
    expect(form.sectionRef).toBe('Глава III, § 2');
    expect(form.exerciseNumber).toBe('245');

    const built = buildBankQuestionPayload(form);
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.payload.textbookId).toBe('atanasyan-7-9');
      expect(built.payload.sectionRef).toBe('Глава III, § 2');
      expect(built.payload.exerciseNumber).toBe('245');
    }
  });
});
