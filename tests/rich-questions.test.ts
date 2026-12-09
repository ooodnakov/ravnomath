import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import katex from 'katex';

import {
  evaluateExpression,
  expressionToLatex,
  expressionsEquivalent,
  parseExpression,
} from '../src/math/expression.ts';
import {
  formatIntervalLatex,
  intervalsEquivalent,
  parseIntervalSet,
} from '../src/math/interval.ts';
import { formatAnswer } from '../src/format.ts';
import {
  flattenQuestions,
  grade,
  isQuestionGroup,
  sanitizeHomework,
  validateHomework,
  type HomeworkData,
} from '../lib.ts';
import { createApp } from '../server/app-hono.ts';
import { createPgliteSql } from '../server/db.ts';
import { runMigrations, splitSqlStatements } from '../server/migrate.ts';
import { loadStarterBank, seedStarterBankIfEmpty } from '../server/modules/bank-seed.ts';
import { generatePracticeWorkoutForUser } from '../server/modules/mastery.ts';
import { createMigratedTestDb } from './helpers/db.ts';

process.env.NODE_ENV = 'test';

const ADMIN_SECRET = 'test-admin-secret-0123456789abcdef012345';
const TUTOR_SECRET = 'test-tutor-secret-0123456789abcdef012345';

async function makeApiEnv() {
  const { db, sql } = await createMigratedTestDb();
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'anymath-rich-q-'));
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
    {
      body = undefined,
      cookie = '',
      bearer = '',
      headers: extraHeaders = {},
    }: {
      body?: unknown;
      cookie?: string;
      bearer?: string;
      headers?: Record<string, string>;
    } = {},
  ) {
    const headers = new Headers(extraHeaders);
    if (body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await response.json().catch(() => null);
    return { status: response.status, json, cookie: nextCookie };
  }

  async function mcpCall(bearer: string, method: string, params: Record<string, unknown> = {}) {
    return req('POST', '/api/mcp', {
      bearer,
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
      body: { jsonrpc: '2.0', id: 1, method, params },
    });
  }

  async function cleanup() {
    await db.close();
    rmSync(uploadDir, { recursive: true, force: true });
  }

  return { db, sql, app, req, mcpCall, cleanup };
}

// ---------------------------------------------------------------------------
// 1. Math engine: arbitrary-base logarithms & degree notation
// ---------------------------------------------------------------------------

test('expression: supports arbitrary-base logarithms in LaTeX and plain input with domain checks', () => {
  const evalNum = (expr: string, scope: Record<string, number> = {}): number => {
    const parsed = parseExpression(expr);
    assert.ok(parsed.ok, `Expected valid parse for ${expr}: ${parsed.error}`);
    return evaluateExpression(parsed.ast, scope);
  };

  assert.ok(Math.abs(evalNum('\\log_{2}(8)') - 3) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log_2 8') - 3) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log_{1/2}(4)') - -2) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log_{\\frac{1}{2}}(4)') - -2) < 1e-12);
  assert.ok(Math.abs(evalNum('log_2(8)') - 3) < 1e-12);
  assert.ok(Math.abs(evalNum('log_{2}(16)') - 4) < 1e-12);
  assert.ok(Math.abs(evalNum('2\\log_2(8) + 1') - 7) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log_{a}(x+1)', { a: 3, x: 8 }) - 2) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log_2 \\frac{1}{8}') - -3) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log_2 \\log_3 9') - 1) < 1e-12);

  // Equivalence checks
  assert.equal(expressionsEquivalent('\\log_{2}(8)', '3'), true);
  assert.equal(expressionsEquivalent('\\log_2 8', '3'), true);
  assert.equal(expressionsEquivalent('\\log_{a}(x+1)', 'ln(x+1)/ln(a)'), true);
  assert.equal(expressionsEquivalent('log_{2}(x)', 'ln(x)/ln(2)'), true);
  assert.equal(expressionsEquivalent('\\log_2 x^3', '3 * log_2(x)'), true);
  assert.equal(expressionsEquivalent('xlog_2(8)', '3x'), true);
  assert.equal(expressionsEquivalent('log_e(x)', 'ln(x)'), true);

  // Existing single-argument base-10 log stays identical
  assert.ok(Math.abs(evalNum('log(100)') - 2) < 1e-12);
  assert.ok(Math.abs(evalNum('\\log(1000)') - 3) < 1e-12);
  assert.equal(expressionsEquivalent('log(x)', 'lg(x)'), true);

  // Domain enforcement: base <= 0, base == 1, or arg <= 0 yields NaN
  assert.equal(Number.isNaN(evalNum('log_1(8)')), true);
  assert.equal(Number.isNaN(evalNum('log_0(8)')), true);
  assert.equal(Number.isNaN(evalNum('log_{-2}(8)')), true);
  assert.equal(Number.isNaN(evalNum('log_2(0)')), true);
  assert.equal(Number.isNaN(evalNum('log_2(-8)')), true);
  assert.equal(Number.isNaN(evalNum('\\log_{a}(x)', { a: 1, x: 4 })), true);
  assert.equal(Number.isNaN(evalNum('\\log_{a}(x)', { a: -2, x: 4 })), true);

  // Syntax errors reject cleanly
  for (const bad of ['log_', 'log_()', 'log_2()', 'log_2', 'log_2 + 1']) {
    assert.equal(parseExpression(bad).ok, false, `Expected error for: ${bad}`);
  }

  // KaTeX formatting round-trip
  for (const expr of ['log_2(8)', '\\log_{1/2}(4)', '\\log_{a}(x+1)']) {
    const latex = expressionToLatex(expr);
    assert.ok(latex.includes('\\log_{'), `Expected \\log_{ in ${latex}`);
    assert.doesNotThrow(() => katex.renderToString(latex, { throwOnError: true }));
  }
});

test('expression: supports degree notation in LaTeX and Unicode forms', () => {
  assert.equal(expressionsEquivalent('sin(30^\\circ)', '1/2'), true);
  assert.equal(expressionsEquivalent('\\sin(30^{\\circ})', '0.5'), true);
  assert.equal(expressionsEquivalent('cos(60°)', '1/2'), true);
  assert.equal(expressionsEquivalent('tg(45°)', '1'), true);
  assert.equal(expressionsEquivalent('30°', 'pi/6'), true);
  assert.equal(expressionsEquivalent('45^\\circ', '45°'), true);
  assert.equal(expressionsEquivalent('180^\\circ', 'pi'), true);
  assert.equal(expressionsEquivalent('(x+15)^\\circ', '(x + 15) * pi / 180'), true);
  assert.equal(expressionsEquivalent('sin((x+30)^{\\circ})', 'sin(x*pi/180 + pi/6)'), true);
  assert.equal(expressionsEquivalent('30° + 60°', 'pi/2'), true);
  assert.equal(expressionsEquivalent('-30°', '-pi/6'), true);
  assert.equal(expressionsEquivalent('sin(30°)^2 + cos(30°)^2', '1'), true);

  // Invalid degree syntax rejected cleanly
  for (const bad of ['°', '^\\circ', '30°°', 'sin(°)', '30^\\circ^\\circ']) {
    assert.equal(parseExpression(bad).ok, false, `Expected parse error for: ${bad}`);
  }

  // KaTeX formatting
  for (const expr of ['30°', 'sin(30^\\circ)', '(x+15)^\\circ']) {
    const latex = expressionToLatex(expr);
    assert.ok(latex.includes('^{\\circ}'), `Expected ^{\\circ} in ${latex}`);
    assert.doesNotThrow(() => katex.renderToString(latex, { throwOnError: true }));
  }
});

// ---------------------------------------------------------------------------
// 2. Interval engine (src/math/interval.ts)
// ---------------------------------------------------------------------------

test('interval: parses, canonicalizes, merges, formats, and compares real interval sets', () => {
  // Basic equivalence across semicolon/comma/LaTeX/Unicode notations
  assert.equal(intervalsEquivalent('(-\\infty; 2]', '(-inf, 2]'), true);
  assert.equal(intervalsEquivalent('(-\\infty; 2]', '(-∞; 2]'), true);
  assert.equal(intervalsEquivalent('(-1; 3) \\cup [5; +\\infty)', '(-1, 3) U [5, +∞)'), true);
  assert.equal(intervalsEquivalent('[5; +\\infty) \\cup (-1; 3)', '(-1; 3) \\cup [5; +\\infty)'), true);
  assert.equal(intervalsEquivalent('[0; 1] ∪ [2; 3]', '[2, 3] U [0, 1]'), true);
  assert.equal(intervalsEquivalent('$\\left(-\\infty;\\; 2\\right]$', '(-inf; 2]'), true);

  // Expressions & Russian decimal commas in endpoints
  assert.equal(intervalsEquivalent('[0,5; 1,5]', '[1/2; 3/2]'), true);
  assert.equal(intervalsEquivalent('(-\\infty; \\frac{1}{2}]', '(-inf; 0.5]'), true);
  assert.equal(intervalsEquivalent('[\\sqrt[3]{-8}; \\log_2(8)]', '[-2; 3]'), true);
  assert.equal(intervalsEquivalent('[30^\\circ; 90^\\circ]', '[\\pi/6; \\pi/2]'), true);

  // Singletons and finite sets
  assert.equal(intervalsEquivalent('{2}', '\\{2\\}'), true);
  assert.equal(intervalsEquivalent('{2}', '[2; 2]'), true);
  assert.equal(intervalsEquivalent('{0,5}', '[1/2; 1/2]'), true);
  assert.equal(intervalsEquivalent('\\{1; 3\\}', '[3; 3] \\cup [1; 1]'), true);

  // Empty set & all reals
  assert.equal(intervalsEquivalent('\\emptyset', '∅'), true);
  assert.equal(intervalsEquivalent('нет решений', '\\emptyset'), true);
  assert.equal(intervalsEquivalent('{}', '\\emptyset'), true);
  assert.equal(intervalsEquivalent('\\mathbb{R}', '(-\\infty; +\\infty)'), true);
  assert.equal(intervalsEquivalent('ℝ', '(-inf, inf)'), true);
  assert.equal(intervalsEquivalent('[1; 2] \\cup \\emptyset', '[1; 2]'), true);

  // Merging overlapping and touching segments
  assert.equal(intervalsEquivalent('(-inf; 2] U (2; 5]', '(-\\infty; 5]'), true);
  assert.equal(intervalsEquivalent('(-inf; 2) U [2; 5]', '(-\\infty; 5]'), true);
  assert.equal(intervalsEquivalent('(-inf; 2) U {2} U (2; +inf)', '\\mathbb{R}'), true);
  assert.equal(intervalsEquivalent('[0; 3] U [1; 2]', '[0; 3]'), true);

  // Non-equivalent intervals (holes, open vs closed endpoints)
  assert.equal(intervalsEquivalent('(-inf; 2) U (2; 5]', '(-inf; 5]'), false);
  assert.equal(intervalsEquivalent('[1; 2)', '[1; 2]'), false);
  assert.equal(intervalsEquivalent('\\emptyset', '\\mathbb{R}'), false);

  // Rejected inverted / invalid intervals
  for (const bad of [
    '',
    '   ',
    '[5; 2]',
    '(5; 2)',
    '(2; 2)',
    '[2; 2)',
    '(2; 2]',
    '[-\\infty; 2]',
    '[2; +\\infty]',
    '(+\\infty; 2]',
    '[2; -\\infty)',
    '[1; 2] [3; 4]',
    '[1; 2] \\cup',
    '\\cup [1; 2]',
    '(x; 2]',
    '(1; 2; 3)',
    '[1; 2',
  ]) {
    const parsed = parseIntervalSet(bad);
    assert.equal(parsed.ok, false, `Expected parse failure for: ${bad}`);
    assert.equal(intervalsEquivalent(bad, '[0; 1]'), false);
  }

  // Canonical LaTeX formatting + KaTeX rendering + round-trip
  const cases = [
    '\\emptyset',
    '{2}',
    '(-inf; 2] U (2; 5]',
    '(-1; 3) U [5; +∞)',
    '\\mathbb{R}',
  ];
  for (const raw of cases) {
    const parsed = parseIntervalSet(raw);
    assert.ok(parsed.ok);
    const latex = formatIntervalLatex(parsed);
    assert.doesNotThrow(() => katex.renderToString(latex, { throwOnError: true }));
    assert.equal(intervalsEquivalent(latex, raw), true, `Round-trip failed for ${raw} -> ${latex}`);
  }
});

// ---------------------------------------------------------------------------
// 3. lib.ts: rich question types, visual, solution, sanitization, grading
// ---------------------------------------------------------------------------

test('lib: validates, sanitizes (stripping solution), flattens parentVisual, and auto-grades all 4 new question types', () => {
  const hw: HomeworkData = {
    title: 'Расширенные типы заданий',
    questions: [
      {
        id: 'mc1',
        type: 'multi_choice',
        topic: 'Числа',
        prompt: 'Выберите все простые числа.',
        options: ['2', '4', '5', '9'],
        answer: ['2', '5'],
        solution: 'Простые числа делятся только на 1 и на себя: 2 и 5.',
        visual: {
          kind: 'image',
          url: '/uploads/primes.png',
          alt: 'Таблица чисел',
          caption: 'Рис. 1',
        },
      },
      {
        id: 'ns1',
        type: 'number_set',
        topic: 'Квадратные уравнения',
        prompt: 'Укажите все корни уравнения $x^2 - 3x + 2 = 0$.',
        answer: [1, 2],
        solution: 'По теореме Виета $x_1 = 1$, $x_2 = 2$.',
      },
      {
        id: 'iv1',
        type: 'interval',
        topic: 'Неравенства',
        prompt: 'Решите неравенство $x \\le 5$.',
        answer: '(-\\infty; 5]',
        placeholder: 'Например: (-inf; 5]',
        solution: 'Множество решений: $(-\\infty; 5]$.',
        visual: {
          kind: 'plot',
          spec: 'x: -2..8\ny: -2..6\nfn: x - 5',
        },
      },
      {
        id: 'mt1',
        type: 'matching',
        topic: 'Функции',
        prompt: 'Сопоставьте функции и их значения при $x = 2$.',
        left: ['f(x) = x^2', 'g(x) = 2x + 1'],
        right: ['4', '5', '6'],
        answer: { 'f(x) = x^2': '4', 'g(x) = 2x + 1': '5' },
        solution: '$f(2) = 4$, $g(2) = 5$.',
      },
      {
        id: 'grp1',
        type: 'group',
        topic: 'Геометрия',
        prompt: 'Дан прямоугольный треугольник $ABC$.',
        visual: {
          kind: 'geometry',
          spec: 'point: A 0 0\npoint: B 4 0\npoint: C 0 3\npolygon: A B C',
          caption: 'Треугольник ABC',
        },
        solution: 'Общий разбор группы по теореме Пифагора.',
        subquestions: [
          {
            id: 'grp1a',
            type: 'number',
            prompt: 'Найдите гипотенузу $BC$.',
            answer: 5,
            solution: '$\\sqrt{3^2 + 4^2} = 5$.',
          },
        ],
      },
    ],
  };

  assert.equal(validateHomework(hw), null);

  // Flattening propagates parentVisual
  const flat = flattenQuestions(hw);
  const subFlat = flat.find((q) => q.id === 'grp1a');
  assert.ok(subFlat);
  assert.equal(subFlat.parentVisual?.kind, 'geometry');
  assert.equal(subFlat.parentVisual?.caption, 'Треугольник ABC');

  // Sanitization without includeAnswers MUST strip answer, solution, rubric, modelAnswer, while keeping visual, left, right
  const studentSafe = sanitizeHomework(hw);
  const studentJson = JSON.stringify(studentSafe);
  assert.equal(studentJson.includes('"answer"'), false);
  assert.equal(studentJson.includes('"solution"'), false);
  assert.equal(studentJson.includes('По теореме Виета'), false);
  assert.equal(studentJson.includes('Общий разбор группы'), false);
  assert.equal(studentJson.includes('"/uploads/primes.png"'), true);
  assert.equal(studentJson.includes('"f(x) = x^2"'), true);
  assert.equal(studentJson.includes('"Треугольник ABC"'), true);

  // Sanitization WITH includeAnswers MUST include answer & solution on both leaves and groups
  const reviewed = sanitizeHomework(hw, { includeAnswers: true });
  const revMc = reviewed.questions[0];
  assert.ok(!isQuestionGroup(revMc));
  assert.deepEqual(revMc.answer, ['2', '5']);
  assert.equal(revMc.solution, 'Простые числа делятся только на 1 и на себя: 2 и 5.');
  const revGrp = reviewed.questions[4];
  assert.ok(isQuestionGroup(revGrp));
  assert.equal(revGrp.solution, 'Общий разбор группы по теореме Пифагора.');
  assert.equal(revGrp.subquestions[0].solution, '$\\sqrt{3^2 + 4^2} = 5$.');

  // Grading: correct answers (order-independent, tolerance, interval equivalence)
  const pass = grade(hw, {
    mc1: ['5', '2'],
    ns1: [2, 1.000000001],
    iv1: '(-inf; 2] U (2; 5]',
    mt1: { 'f(x) = x^2': '4', 'g(x) = 2x + 1': '5' },
    grp1a: 5,
  });
  assert.equal(pass.error, undefined);
  assert.deepEqual(pass.results, {
    mc1: true,
    ns1: true,
    iv1: true,
    mt1: true,
    grp1a: true,
  });

  // Grading: incorrect answers
  const fail = grade(hw, {
    mc1: ['2'],
    ns1: [1, 1],
    iv1: '(-inf; 5)',
    mt1: { 'f(x) = x^2': '5', 'g(x) = 2x + 1': '4' },
    grp1a: 6,
  });
  assert.equal(fail.error, undefined);
  assert.deepEqual(fail.results, {
    mc1: false,
    ns1: false,
    iv1: false,
    mt1: false,
    grp1a: false,
  });

  // Malformed interval answer grades false cleanly without throwing
  const badIv = grade(hw, {
    mc1: ['2', '5'],
    ns1: [1, 2],
    iv1: '[5; 2]',
    mt1: { 'f(x) = x^2': '4', 'g(x) = 2x + 1': '5' },
    grp1a: 5,
  });
  assert.equal(badIv.error, undefined);
  assert.equal(badIv.results?.iv1, false);

  // allowBlank handles empty arrays / records / strings cleanly
  const blank = grade(
    hw,
    { mc1: [], ns1: [], iv1: '   ', mt1: {}, grp1a: '' },
    [],
    { allowBlank: true },
  );
  assert.equal(blank.error, undefined);
  assert.deepEqual(blank.results, {
    mc1: null,
    ns1: null,
    iv1: null,
    mt1: null,
    grp1a: null,
  });

  // formatAnswer handles all AnswerValue variants cleanly
  assert.equal(formatAnswer({ numerator: 3, denominator: 4 }), '3/4');
  assert.equal(formatAnswer([1.5, -2]), '1,5; -2');
  assert.equal(formatAnswer(['A', 'B']), 'A; B');
  assert.equal(formatAnswer({ 'f(x)': '4', 'g(x)': '5' }), 'f(x) → 4; g(x) → 5');
  assert.equal(formatAnswer([]), 'нет ответа');
  assert.equal(formatAnswer({}), 'нет ответа');
});

test('lib: rejects invalid new question payloads, unsafe visual URLs, and oversized solution', () => {
  const cases: Array<{ name: string; question: unknown }> = [
    {
      name: 'multi_choice duplicate answers',
      question: { id: 'q1', type: 'multi_choice', prompt: 'P', options: ['a', 'b'], answer: ['a', 'a'] },
    },
    {
      name: 'multi_choice answer outside options',
      question: { id: 'q1', type: 'multi_choice', prompt: 'P', options: ['a', 'b'], answer: ['c'] },
    },
    {
      name: 'number_set empty',
      question: { id: 'q1', type: 'number_set', prompt: 'P', answer: [] },
    },
    {
      name: 'number_set > 20 items',
      question: { id: 'q1', type: 'number_set', prompt: 'P', answer: Array.from({ length: 21 }, (_, i) => i) },
    },
    {
      name: 'interval inverted',
      question: { id: 'q1', type: 'interval', prompt: 'P', answer: '[5; 2]' },
    },
    {
      name: 'matching missing left mapping',
      question: { id: 'q1', type: 'matching', prompt: 'P', left: ['A', 'B'], right: ['1', '2'], answer: { A: '1' } },
    },
    {
      name: 'matching value outside right',
      question: { id: 'q1', type: 'matching', prompt: 'P', left: ['A', 'B'], right: ['1', '2'], answer: { A: '1', B: '3' } },
    },
    {
      name: 'visual javascript URL',
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'P',
        answer: 1,
        visual: { kind: 'image', url: 'javascript:alert(1)' },
      },
    },
    {
      name: 'visual data URL',
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'P',
        answer: 1,
        visual: { kind: 'image', url: 'data:image/svg+xml,<svg/>' },
      },
    },
    {
      name: 'visual http URL',
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'P',
        answer: 1,
        visual: { kind: 'image', url: 'http://example.com/a.png' },
      },
    },
    {
      name: 'visual protocol-relative URL',
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'P',
        answer: 1,
        visual: { kind: 'image', url: '//evil.example/a.png' },
      },
    },
    {
      name: 'visual plot missing spec',
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'P',
        answer: 1,
        visual: { kind: 'plot', spec: '   ' },
      },
    },
    {
      name: 'oversized solution',
      question: {
        id: 'q1',
        type: 'number',
        prompt: 'P',
        answer: 1,
        solution: 'x'.repeat(6001),
      },
    },
  ];

  for (const tc of cases) {
    const err = validateHomework({ title: 'Проверка', questions: [tc.question] });
    assert.ok(err, `Expected validation error for: ${tc.name}`);
    assert.equal(err.includes('!'), false, `Exclamation mark found in Russian error: ${err}`);
  }
});

// ---------------------------------------------------------------------------
// 4. Migration 0022 idempotency & partial unique fingerprint index
// ---------------------------------------------------------------------------

test('0022_question_bank_rich_meta migration is idempotent and enforces partial unique fingerprint', async () => {
  const db = new PGlite();
  await db.waitReady;
  const sql = createPgliteSql(db);
  try {
    const first = await runMigrations(sql);
    assert.ok(first.applied.includes('0022_question_bank_rich_meta'));

    // Re-running raw 0022 DDL directly succeeds idempotently
    const ddl = readFileSync(
      new URL('../server/migrations/0022_question_bank_rich_meta.sql', import.meta.url),
      'utf8',
    );
    for (const stmt of splitSqlStatements(ddl)) {
      await sql.query(stmt);
    }

    // Multiple NULL and empty fingerprints are allowed
    await sql`INSERT INTO question_bank (id, topic, question, fingerprint) VALUES ('b1', 'T', '{}'::jsonb, NULL)`;
    await sql`INSERT INTO question_bank (id, topic, question, fingerprint) VALUES ('b2', 'T', '{}'::jsonb, NULL)`;
    await sql`INSERT INTO question_bank (id, topic, question, fingerprint) VALUES ('b3', 'T', '{}'::jsonb, '')`;
    await sql`INSERT INTO question_bank (id, topic, question, fingerprint) VALUES ('b4', 'T', '{}'::jsonb, '')`;

    // Duplicate non-empty fingerprint is rejected
    await sql`INSERT INTO question_bank (id, topic, question, fingerprint) VALUES ('b5', 'T', '{}'::jsonb, 'fp-unique-1')`;
    await assert.rejects(
      sql`INSERT INTO question_bank (id, topic, question, fingerprint) VALUES ('b6', 'T', '{}'::jsonb, 'fp-unique-1')`,
    );
  } finally {
    await db.close();
  }
}, 30_000);

// ---------------------------------------------------------------------------
// 5. /api/bank SQL filters, pagination, groups, dedup 409, MCP, bank-seed & mastery
// ---------------------------------------------------------------------------

test('/api/bank supports SQL filters, pagination, groups, 409 fingerprint dedup, MCP list_question_bank, seeding, and practice workouts', async () => {
  const env = await makeApiEnv();
  const tempDir = mkdtempSync(path.join(tmpdir(), 'anymath-rich-seed-'));

  try {
    const { sql, req, mcpCall } = env;

    // Register admin & teacher + student
    const adminReg = await req('POST', '/api/auth/register', {
      body: { email: 'admin@rich.local', password: 'password123', fullName: 'Админ' },
    });
    assert.equal(adminReg.status, 201);

    const invStudent = await req('POST', '/api/teacher/invites', {
      cookie: adminReg.cookie,
      body: { role: 'student', maxUses: 2 },
    });
    assert.equal(invStudent.status, 201);

    const studentReg = await req('POST', '/api/auth/register', {
      body: {
        email: 'student@rich.local',
        password: 'password123',
        fullName: 'Ученик',
        inviteCode: invStudent.json.code,
      },
    });
    assert.equal(studentReg.status, 201);

    // 1. Create rich leaf items + group item via POST /api/bank
    const item1 = await req('POST', '/api/bank', {
      cookie: adminReg.cookie,
      body: {
        topic: 'Неравенства',
        difficulty: 2,
        grade: 9,
        subject: 'Алгебра',
        tags: ['ОГЭ', 'интервалы'],
        source: 'sdamgia',
        fingerprint: 'fp-iv-001',
        verified: true,
        question: {
          type: 'interval',
          prompt: 'Решите неравенство $x \\le 4$.',
          answer: '(-\\infty; 4]',
          solution: 'Все числа не больше 4.',
        },
      },
    });
    assert.equal(item1.status, 201);
    assert.equal(item1.json.item.grade, 9);
    assert.equal(item1.json.item.subject, 'Алгебра');
    assert.deepEqual(item1.json.item.tags, ['ОГЭ', 'интервалы']);
    assert.equal(item1.json.item.source, 'sdamgia');
    assert.equal(item1.json.item.fingerprint, 'fp-iv-001');
    assert.equal(item1.json.item.verified, true);

    // Duplicate fingerprint returns clean 409
    const dupFp = await req('POST', '/api/bank', {
      cookie: adminReg.cookie,
      body: {
        topic: 'Неравенства',
        difficulty: 2,
        fingerprint: 'fp-iv-001',
        question: {
          type: 'interval',
          prompt: 'Дубль неравенства $x \\le 4$.',
          answer: '(-\\infty; 4]',
        },
      },
    });
    assert.equal(dupFp.status, 409);
    assert.equal(typeof dupFp.json.error, 'string');
    assert.equal(dupFp.json.error.includes('!'), false);

    // Create QuestionGroup item in bank
    const groupItem = await req('POST', '/api/bank', {
      cookie: adminReg.cookie,
      body: {
        topic: 'Геометрия',
        difficulty: 4,
        grade: 10,
        subject: 'Геометрия',
        tags: ['ЕГЭ', 'стереометрия'],
        source: 'vasmirnov',
        fingerprint: 'fp-grp-001',
        verified: false,
        question: {
          type: 'group',
          prompt: 'Рассмотрите прямоугольный треугольник $ABC$ с катетами $3$ и $4$.',
          visual: {
            kind: 'geometry',
            spec: 'point: A 0 0\npoint: B 4 0\npoint: C 0 3\npolygon: A B C',
          },
          solution: 'Примените теорему Пифагора и формулу площади.',
          subquestions: [
            { type: 'number', prompt: 'Найдите гипотенузу.', answer: 5 },
            { type: 'number', prompt: 'Найдите площадь.', answer: 6 },
          ],
        },
      },
    });
    assert.equal(groupItem.status, 201);
    assert.equal(groupItem.json.item.question.type, 'group');
    assert.equal(groupItem.json.item.question.subquestions.length, 2);

    // Create matching + multi_choice + number_set items (without fingerprints -> null, no conflict)
    const matchItem = await req('POST', '/api/bank', {
      cookie: adminReg.cookie,
      body: {
        topic: 'Функции',
        difficulty: 3,
        grade: 9,
        subject: 'Алгебра',
        tags: ['ОГЭ', 'графики'],
        source: 'sdamgia',
        verified: true,
        question: {
          type: 'matching',
          prompt: 'Установите соответствие между функциями и их значениями при $x=1$.',
          left: ['y = 2x', 'y = x + 3'],
          right: ['2', '4', '5'],
          answer: { 'y = 2x': '2', 'y = x + 3': '4' },
        },
      },
    });
    assert.equal(matchItem.status, 201);
    assert.equal(matchItem.json.item.fingerprint, null);

    const mcItem = await req('POST', '/api/bank', {
      cookie: adminReg.cookie,
      body: {
        topic: 'Числа',
        difficulty: 1,
        grade: 6,
        subject: 'Математика',
        tags: ['ВПР'],
        source: 'vpr',
        verified: true,
        question: {
          type: 'multi_choice',
          prompt: 'Выберите чётные числа.',
          options: ['2', '3', '8'],
          answer: ['2', '8'],
        },
      },
    });
    assert.equal(mcItem.status, 201);

    const nsItem = await req('POST', '/api/bank', {
      cookie: adminReg.cookie,
      body: {
        topic: 'Уравнения',
        difficulty: 2,
        grade: 8,
        subject: 'Алгебра',
        tags: ['корни'],
        source: 'problems_ru',
        verified: false,
        question: {
          type: 'number_set',
          prompt: 'Решите уравнение $x^2 = 9$.',
          answer: [-3, 3],
        },
      },
    });
    assert.equal(nsItem.status, 201);

    // 2. PUT update metadata & 409 on conflicting fingerprint
    const updConflict = await req('PUT', `/api/bank/${nsItem.json.item.id}`, {
      cookie: adminReg.cookie,
      body: { fingerprint: 'fp-iv-001' },
    });
    assert.equal(updConflict.status, 409);

    const updOk = await req('PUT', `/api/bank/${nsItem.json.item.id}`, {
      cookie: adminReg.cookie,
      body: { verified: true, tags: ['корни', 'ОГЭ'] },
    });
    assert.equal(updOk.status, 200);
    assert.equal(updOk.json.item.verified, true);
    assert.equal(updOk.json.item.grade, 8); // preserved untouched field
    assert.deepEqual(updOk.json.item.tags, ['корни', 'ОГЭ']);

    // 3. GET /api/bank SQL filters + pagination
    const allRes = await req('GET', '/api/bank', { cookie: adminReg.cookie });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.total, 5);
    assert.equal(allRes.json.items.length, 5);
    assert.equal(allRes.json.limit, 100);
    assert.equal(allRes.json.offset, 0);

    const byGradeSubject = await req(
      'GET',
      `/api/bank?grade=9&subject=${encodeURIComponent('алгебра')}`,
      { cookie: adminReg.cookie },
    );
    assert.equal(byGradeSubject.status, 200);
    assert.equal(byGradeSubject.json.total, 2);

    const byTag = await req('GET', `/api/bank?tag=${encodeURIComponent('огэ')}`, {
      cookie: adminReg.cookie,
    });
    assert.equal(byTag.status, 200);
    assert.equal(byTag.json.total, 3);

    const bySourceVerified = await req('GET', '/api/bank?source=sdamgia&verified=true', {
      cookie: adminReg.cookie,
    });
    assert.equal(bySourceVerified.status, 200);
    assert.equal(bySourceVerified.json.total, 2);

    const byUnverified = await req('GET', '/api/bank?verified=false', {
      cookie: adminReg.cookie,
    });
    assert.equal(byUnverified.status, 200);
    assert.equal(byUnverified.json.total, 1);
    assert.equal(byUnverified.json.items[0].id, groupItem.json.item.id);

    const byQuery = await req('GET', `/api/bank?q=${encodeURIComponent('гипотенузу')}`, {
      cookie: adminReg.cookie,
    });
    assert.equal(byQuery.status, 200);
    assert.equal(byQuery.json.total, 1);
    assert.equal(byQuery.json.items[0].id, groupItem.json.item.id);

    const page1 = await req('GET', '/api/bank?limit=2&offset=0', { cookie: adminReg.cookie });
    const page2 = await req('GET', '/api/bank?limit=2&offset=2', { cookie: adminReg.cookie });
    const page3 = await req('GET', '/api/bank?limit=2&offset=4', { cookie: adminReg.cookie });
    assert.equal(page1.json.total, 5);
    assert.equal(page1.json.items.length, 2);
    assert.equal(page2.json.items.length, 2);
    assert.equal(page3.json.items.length, 1);
    const pagedIds = new Set([
      ...page1.json.items.map((x: { id: string }) => x.id),
      ...page2.json.items.map((x: { id: string }) => x.id),
      ...page3.json.items.map((x: { id: string }) => x.id),
    ]);
    assert.equal(pagedIds.size, 5);

    // 4. MCP list_question_bank supports new metadata filters & pagination
    const mcpRes = await mcpCall(TUTOR_SECRET, 'tools/call', {
      name: 'list_question_bank',
      arguments: { grade: 9, tag: 'ОГЭ', verified: true, limit: 1, offset: 0 },
    });
    assert.equal(mcpRes.status, 200);
    assert.equal(mcpRes.json.result.isError, undefined);
    const sc = mcpRes.json.result.structuredContent;
    assert.equal(sc.total, 2);
    assert.equal(sc.limit, 1);
    assert.equal(sc.offset, 0);
    assert.equal(sc.items.length, 1);
    assert.equal(sc.items[0].grade, 9);
    assert.equal(sc.items[0].verified, true);
    assert.ok(Array.isArray(sc.items[0].tags));

    // 5. Practice workout builder handles QuestionGroup and all 4 new leaf types cleanly
    const practiceRes = await generatePracticeWorkoutForUser(sql, studentReg.json.user.id, {
      count: 5,
    });
    assert.equal(practiceRes.ok, true);
    if (practiceRes.ok) {
      assert.equal(practiceRes.questionCount, 5);
      const hwRow = (await sql`SELECT data, grading_mode FROM homework WHERE id = ${practiceRes.homeworkId}`)[0];
      assert.equal(hwRow.grading_mode, 'auto');
      assert.equal(validateHomework(hwRow.data), null);
      const flatPrac = flattenQuestions(hwRow.data);
      assert.equal(flatPrac.length, 6); // 4 leaves + 2 subquestions in group
    }

    // 6. bank-seed.ts supports QuestionGroup + rich metadata + fingerprint dedup
    const seedPath = path.join(tempDir, 'rich-starter-bank.json');
    writeFileSync(
      seedPath,
      JSON.stringify([
        {
          id: 'seed-grp-1',
          topic: 'Геометрия',
          difficulty: 3,
          grade: 8,
          subject: 'Геометрия',
          tags: ['треугольники', 'ОГЭ'],
          source: 'smirnov',
          fingerprint: 'fp-seed-grp-1',
          verified: true,
          question: {
            type: 'group',
            prompt: 'Прямоугольник со сторонами $a = 3$ и $b = 4$.',
            subquestions: [
              { type: 'number', prompt: 'Найдите периметр.', answer: 14 },
              { type: 'number', prompt: 'Найдите площадь.', answer: 12 },
            ],
          },
        },
        {
          id: 'seed-dup-fp',
          topic: 'Неравенства',
          difficulty: 2,
          fingerprint: 'fp-iv-001', // collides with existing item1
          question: {
            type: 'interval',
            prompt: 'Дубль через сидер.',
            answer: '(-\\infty; 4]',
          },
        },
      ]),
      'utf8',
    );

    const loaded = loadStarterBank(seedPath);
    assert.equal(loaded.length, 2);
    assert.equal(isQuestionGroup(loaded[0].question), true);
    assert.equal(loaded[0].grade, 8);
    assert.deepEqual(loaded[0].tags, ['треугольники', 'ОГЭ']);

    const seeded = await seedStarterBankIfEmpty(sql, { force: true, bankPath: seedPath });
    assert.equal(seeded.seeded, true);
    assert.equal(seeded.inserted, 1); // seed-grp-1 inserted, seed-dup-fp skipped via fingerprint conflict

    const seededRow = (await sql`SELECT * FROM question_bank WHERE id = 'seed-grp-1'`)[0];
    assert.ok(seededRow);
    assert.equal(Number(seededRow.grade), 8);
    assert.equal(seededRow.subject, 'Геометрия');
    assert.deepEqual(seededRow.tags, ['треугольники', 'ОГЭ']);
    assert.equal(seededRow.source, 'smirnov');
    assert.equal(seededRow.fingerprint, 'fp-seed-grp-1');
    assert.equal(seededRow.verified, true);
    assert.equal(seededRow.question.type, 'group');
  } finally {
    await env.cleanup();
    rmSync(tempDir, { recursive: true, force: true });
  }
}, 30_000);
