import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app-hono.ts';
import { compareTextbookSections } from '../server/modules/textbooks.ts';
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

async function makeEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-tb-sec-test-'));
  const fixtures = createTestContentFixtures('anymath-tb-sec-fix-');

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

  return {
    db,
    sql,
    app,
    req,
    registerUser,
    async cleanup() {
      await db.close();
      fixtures.cleanup();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

describe('Textbook sections navigation, bank sectionRef filter & practice generation', () => {
  test('compareTextbookSections sorts Arabic, Roman chapters, dotted §§, and trailing sections naturally', () => {
    const romanInput = [
      'Повторение',
      'Глава X, § 1',
      'Глава IV, § 10',
      'Глава II, § 3',
      'Глава IV, § 2',
      'Глава IX, § 1',
      'Глава I, § 1',
    ];
    expect([...romanInput].sort(compareTextbookSections)).toEqual([
      'Глава I, § 1',
      'Глава II, § 3',
      'Глава IV, § 2',
      'Глава IV, § 10',
      'Глава IX, § 1',
      'Глава X, § 1',
      'Повторение',
    ]);

    const dottedInput = [
      '§ 10. Графики',
      '§ 2.1. Равенство',
      '§ 1.10. Свойства',
      '§ 1.2. Определения',
      '§ 1',
      'Задачи повышенной трудности',
    ];
    expect([...dottedInput].sort(compareTextbookSections)).toEqual([
      '§ 1',
      '§ 1.2. Определения',
      '§ 1.10. Свойства',
      '§ 2.1. Равенство',
      '§ 10. Графики',
      'Задачи повышенной трудности',
    ]);
  });

  test('GET /api/textbooks/:id/sections aggregates counts/autoCount/topics safely and sorts naturally', async () => {
    const env = await makeEnv();
    try {
      const tbCreate = await env.req('POST', '/api/admin/textbooks', {
        bearer: ADMIN_SECRET,
        body: {
          id: 'atanasyan-7-9',
          title: 'Геометрия 7–9',
          authors: 'Атанасян Л. С.',
          grade: '7–9 класс',
          subject: 'Геометрия',
        },
      });
      assert.equal(tbCreate.status, 201, tbCreate.text);

      const emptyTbCreate = await env.req('POST', '/api/admin/textbooks', {
        bearer: ADMIN_SECRET,
        body: {
          id: 'empty-tb-7',
          title: 'Пустой учебник',
        },
      });
      assert.equal(emptyTbCreate.status, 201, emptyTbCreate.text);

      const items = [
        // Chapter X, § 1 — 1 auto leaf
        {
          topic: 'Окружность',
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава X, § 1',
          question: { id: 'q1', type: 'number', prompt: 'Найдите радиус', answer: 5 },
        },
        // Chapter IV, § 10 — 1 auto group + 1 open leaf
        {
          topic: 'Треугольники',
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 10',
          question: {
            id: 'q2',
            type: 'group',
            prompt: 'Найдите углы треугольника',
            subquestions: [
              { id: 'q2a', type: 'number', prompt: 'Угол A', answer: 60 },
              { id: 'q2b', type: 'number', prompt: 'Угол B', answer: 60 },
            ],
          },
        },
        {
          topic: 'Сумма углов',
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 10',
          question: {
            id: 'q3',
            type: 'open',
            prompt: 'Докажите теорему о сумме углов',
            rubric: 'Секретный критерий',
            modelAnswer: 'Секретное доказательство',
          },
        },
        // Chapter IV, § 2 — 1 mixed group (has open subquestion -> not auto) + 1 auto leaf
        {
          topic: 'Треугольники',
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 2',
          question: {
            id: 'q4',
            type: 'group',
            prompt: 'Исследуйте треугольник',
            subquestions: [
              { id: 'q4a', type: 'number', prompt: 'Периметр', answer: 12 },
              { id: 'q4b', type: 'open', prompt: 'Обоснуйте', rubric: 'Скрытая рубрика' },
            ],
          },
        },
        {
          topic: 'Равнобедренный треугольник',
          textbookId: 'atanasyan-7-9',
          sectionRef: 'Глава IV, § 2',
          question: { id: 'q5', type: 'number', prompt: 'Найдите основание', answer: 8 },
        },
        // Unsectioned row — must be excluded from sections list
        {
          topic: 'Треугольники',
          textbookId: 'atanasyan-7-9',
          sectionRef: '   ',
          question: { id: 'q6', type: 'number', prompt: 'Без параграфа', answer: 1 },
        },
      ];

      for (const body of items) {
        const res = await env.req('POST', '/api/bank', { bearer: ADMIN_SECRET, body });
        assert.equal(res.status, 201, res.text);
      }

      // Public request (no auth cookie/bearer) returns aggregated sections safely
      const secRes = await env.req('GET', '/api/textbooks/atanasyan-7-9/sections');
      assert.equal(secRes.status, 200, secRes.text);
      assert.equal(secRes.json.textbookId, 'atanasyan-7-9');
      assert.deepEqual(
        secRes.json.sections.map((s: { sectionRef: string }) => s.sectionRef),
        ['Глава IV, § 2', 'Глава IV, § 10', 'Глава X, § 1'],
      );

      assert.deepEqual(secRes.json.sections[0], {
        sectionRef: 'Глава IV, § 2',
        questionCount: 2,
        autoCount: 1,
        topics: ['Равнобедренный треугольник', 'Треугольники'],
      });
      assert.deepEqual(secRes.json.sections[1], {
        sectionRef: 'Глава IV, § 10',
        questionCount: 2,
        autoCount: 1,
        topics: ['Сумма углов', 'Треугольники'],
      });
      assert.deepEqual(secRes.json.sections[2], {
        sectionRef: 'Глава X, § 1',
        questionCount: 1,
        autoCount: 1,
        topics: ['Окружность'],
      });

      // Ensure zero answer/rubric/modelAnswer leakage in public payload
      assert.equal(secRes.text.includes('Секретный критерий'), false);
      assert.equal(secRes.text.includes('Секретное доказательство'), false);
      assert.equal(secRes.text.includes('Скрытая рубрика'), false);

      // Existing textbook with zero sectioned bank rows -> 200 with empty sections
      const emptySecRes = await env.req('GET', '/api/textbooks/empty-tb-7/sections');
      assert.equal(emptySecRes.status, 200, emptySecRes.text);
      assert.deepEqual(emptySecRes.json, { textbookId: 'empty-tb-7', sections: [] });

      // Unknown textbook -> 404
      const missingRes = await env.req('GET', '/api/textbooks/nonexistent-tb/sections');
      assert.equal(missingRes.status, 404);

      // Malformed textbook ID -> 400
      const invalidRes = await env.req('GET', '/api/textbooks/BAD%20ID!/sections');
      assert.equal(invalidRes.status, 400);
    } finally {
      await env.cleanup();
    }
  });

  test('GET /api/bank supports exact and normalized sectionRef filtering with staff RBAC', async () => {
    const env = await makeEnv();
    try {
      // First registered user in a fresh DB becomes bootstrap admin
      const admin = await env.registerUser('sec-admin@test.local', 'pass1234', 'Админ');
      assert.equal(admin.user.role, 'admin');

      const student = await env.registerUser('sec-student@test.local', 'pass1234', 'Ученик');
      assert.equal(student.user.role, 'student');

      const teacherInvite = await env.req('POST', '/api/teacher/invites', {
        bearer: ADMIN_SECRET,
        body: { role: 'teacher' },
      });
      assert.equal(teacherInvite.status, 201, teacherInvite.text);
      const teacher = await env.registerUser(
        'sec-teacher@test.local',
        'pass1234',
        'Учитель',
        teacherInvite.json.code,
      );
      assert.equal(teacher.user.role, 'teacher');

      const seeds = [
        {
          topic: 'Дроби',
          textbookId: 'vilenkin-6',
          sectionRef: '§ 1.  Обыкновенные дроби',
          exerciseNumber: '12',
          question: { id: 'v1', type: 'number', prompt: 'Задача 12', answer: 2 },
        },
        {
          topic: 'Дроби',
          textbookId: 'vilenkin-6',
          sectionRef: '§ 2. Сравнение дробей',
          exerciseNumber: '45',
          question: { id: 'v2', type: 'number', prompt: 'Задача 45', answer: 3 },
        },
        {
          topic: 'Дроби',
          textbookId: 'merzlyak-6',
          sectionRef: '§ 1. Обыкновенные дроби',
          exerciseNumber: '7',
          question: { id: 'm1', type: 'number', prompt: 'Задача 7', answer: 4 },
        },
      ];
      for (const body of seeds) {
        const res = await env.req('POST', '/api/bank', { cookie: teacher.cookie, body });
        assert.equal(res.status, 201, res.text);
      }

      // Combined textbookId + normalized sectionRef (different whitespace & case)
      const filtered = await env.req(
        'GET',
        `/api/bank?textbookId=vilenkin-6&sectionRef=${encodeURIComponent('§ 1. обыкновенные дроби')}`,
        { cookie: teacher.cookie },
      );
      assert.equal(filtered.status, 200, filtered.text);
      assert.equal(filtered.json.total, 1);
      assert.equal(filtered.json.items[0].exerciseNumber, '12');

      // sectionRef alone matches across textbooks
      const crossTb = await env.req(
        'GET',
        `/api/bank?sectionRef=${encodeURIComponent('§ 1. Обыкновенные дроби')}`,
        { cookie: teacher.cookie },
      );
      assert.equal(crossTb.status, 200, crossTb.text);
      assert.equal(crossTb.json.total, 2);

      // Student cannot read /api/bank
      const forbidden = await env.req(
        'GET',
        `/api/bank?textbookId=vilenkin-6&sectionRef=${encodeURIComponent('§ 1. Обыкновенные дроби')}`,
        { cookie: student.cookie },
      );
      assert.equal(forbidden.status, 403);
    } finally {
      await env.cleanup();
    }
  });

  test('POST /api/me/practice/generate prioritizes textbookId + sectionRef, enforces exact count, and never leaks answers', async () => {
    const env = await makeEnv();
    try {
      // First registered user becomes bootstrap admin; second user is a real student
      const admin = await env.registerUser('prac-sec-admin@test.local', 'pass1234', 'Админ');
      assert.equal(admin.user.role, 'admin');
      const student = await env.registerUser('prac-sec-student@test.local', 'pass1234', 'Ученик');
      assert.equal(student.user.role, 'student');

      // Seed 3 questions in target section, 2 in another section of same textbook, and 3 in another textbook
      const bankSeed = [
        {
          topic: 'Логарифмы',
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 15',
          exerciseNumber: '266',
          question: {
            id: 'al-1',
            type: 'number',
            prompt: 'SEC_TARGET_1: Вычислите $\\log_2 8$',
            answer: 3,
            rubric: 'PRIVATE_RUBRIC_1',
            modelAnswer: 'PRIVATE_MODEL_1',
          },
        },
        {
          topic: 'Логарифмы',
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 15',
          exerciseNumber: '267',
          question: {
            id: 'al-2',
            type: 'number',
            prompt: 'SEC_TARGET_2: Вычислите $\\log_3 9$',
            answer: 2,
          },
        },
        {
          topic: 'Логарифмы',
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 15',
          exerciseNumber: '268',
          question: {
            id: 'al-3',
            type: 'number',
            prompt: 'SEC_TARGET_3: Вычислите $\\log_5 25$',
            answer: 2,
          },
        },
        {
          topic: 'Логарифмы',
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 16',
          exerciseNumber: '290',
          question: {
            id: 'al-4',
            type: 'number',
            prompt: 'TB_OTHER_SEC_1: Решите $\\log_2 x = 4$',
            answer: 16,
          },
        },
        {
          topic: 'Логарифмы',
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 16',
          exerciseNumber: '291',
          question: {
            id: 'al-5',
            type: 'number',
            prompt: 'TB_OTHER_SEC_2: Решите $\\log_3 x = 3$',
            answer: 27,
          },
        },
        {
          topic: 'Логарифмы',
          textbookId: 'other-10',
          sectionRef: '§ 2',
          question: {
            id: 'ot-log-1',
            type: 'number',
            prompt: 'OTHER_TB_LOG_1: Вычислите $\\log_2 16$',
            answer: 4,
          },
        },
        {
          topic: 'Показательные уравнения',
          textbookId: 'other-10',
          sectionRef: '§ 1',
          question: {
            id: 'ot-1',
            type: 'number',
            prompt: 'OTHER_TB_1: Решите $2^x = 8$',
            answer: 3,
          },
        },
        {
          topic: 'Показательные уравнения',
          textbookId: 'other-10',
          sectionRef: '§ 1',
          question: {
            id: 'ot-2',
            type: 'number',
            prompt: 'OTHER_TB_2: Решите $3^x = 27$',
            answer: 3,
          },
        },
      ];

      for (const body of bankSeed) {
        const res = await env.req('POST', '/api/bank', { bearer: ADMIN_SECRET, body });
        assert.equal(res.status, 201, res.text);
      }

      // 1. Full section match (count = 3 -> all 3 from Глава IV, § 15)
      const fullSec = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: {
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV,  § 15',
          count: 3,
        },
      });
      assert.equal(fullSec.status, 201, fullSec.text);
      assert.equal(fullSec.json.questionCount, 3);
      assert.ok(String(fullSec.json.title).includes('Глава IV, § 15'));

      const fullAssign = await env.req('GET', `/api/assignments/${fullSec.json.assignmentId}`, {
        cookie: student.cookie,
      });
      assert.equal(fullAssign.status, 200, fullAssign.text);
      const fullQuestions = fullAssign.json.homework.questions as Array<Record<string, unknown>>;
      assert.equal(fullQuestions.length, 3);
      for (const q of fullQuestions) {
        assert.ok(String(q.prompt).startsWith('SEC_TARGET_'), `Unexpected prompt: ${q.prompt}`);
        assert.equal('answer' in q, false, 'Student payload must not leak answer');
        assert.equal('rubric' in q, false, 'Student payload must not leak rubric');
        assert.equal('modelAnswer' in q, false, 'Student payload must not leak modelAnswer');
      }
      assert.equal(fullAssign.text.includes('PRIVATE_RUBRIC_1'), false);
      assert.equal(fullAssign.text.includes('PRIVATE_MODEL_1'), false);

      // 2. Partial section match (count = 5 -> 3 from § 15 + 2 from same textbook § 16 = exact 5)
      const partialSec = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: {
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 15',
          count: 5,
        },
      });
      assert.equal(partialSec.status, 201, partialSec.text);
      assert.equal(partialSec.json.questionCount, 5);

      const partialAssign = await env.req(
        'GET',
        `/api/assignments/${partialSec.json.assignmentId}`,
        { cookie: student.cookie },
      );
      assert.equal(partialAssign.status, 200);
      const partialPrompts = (
        partialAssign.json.homework.questions as Array<{ prompt: string }>
      ).map((q) => q.prompt);
      assert.equal(partialPrompts.length, 5);
      assert.equal(partialPrompts.filter((p) => p.startsWith('SEC_TARGET_')).length, 3);
      assert.equal(partialPrompts.filter((p) => p.startsWith('TB_OTHER_SEC_')).length, 2);

      // 3. Exact count clamping (count = 1 -> clamped to 3) & Lesson CTA payload ({ topics, textbookId, count: 6 })
      const clamped = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: {
          textbookId: 'alimov-10-11',
          sectionRef: 'Глава IV, § 15',
          count: 1,
        },
      });
      assert.equal(clamped.status, 201, clamped.text);
      assert.equal(clamped.json.questionCount, 3);

      const lessonCta = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: {
          topics: ['Логарифмы'],
          textbookId: 'alimov-10-11',
          count: 6,
        },
      });
      assert.equal(lessonCta.status, 201, lessonCta.text);
      assert.equal(lessonCta.json.questionCount, 6);
      const lessonCtaAssign = await env.req(
        'GET',
        `/api/assignments/${lessonCta.json.assignmentId}`,
        { cookie: student.cookie },
      );
      assert.equal(lessonCtaAssign.status, 200);
      const lessonCtaPrompts = (
        lessonCtaAssign.json.homework.questions as Array<{ prompt: string }>
      ).map((q) => q.prompt);
      assert.equal(lessonCtaPrompts.length, 6);
      assert.equal(lessonCtaPrompts.filter((p) => p.startsWith('SEC_TARGET_')).length, 3);
      assert.equal(lessonCtaPrompts.filter((p) => p.startsWith('TB_OTHER_SEC_')).length, 2);
      assert.equal(lessonCtaPrompts.filter((p) => p.startsWith('OTHER_TB_LOG_')).length, 1);

      // 4. Invalid sectionRef validation -> 400
      const badSecType = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: { textbookId: 'alimov-10-11', sectionRef: 12345 },
      });
      assert.equal(badSecType.status, 400);

      const overlongSec = await env.req('POST', '/api/me/practice/generate', {
        cookie: student.cookie,
        body: { textbookId: 'alimov-10-11', sectionRef: '§'.repeat(201) },
      });
      assert.equal(overlongSec.status, 400);
    } finally {
      await env.cleanup();
    }
  });
});
