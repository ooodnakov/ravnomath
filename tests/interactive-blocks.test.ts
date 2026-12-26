import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseMarkdown } from '../shared/math/markdown.ts';
import {
  INTERACTIVE_KINDS,
  checkOrderSequence,
  clampSliderValue,
  computeDeterministicShuffle,
  computeInteractiveBlockId,
  evaluateExploreGoal,
  evaluateExplorePoint,
  evaluateExploreReadout,
  formatExploreNumber,
  fractionsEqual,
  getDefaultSliderValues,
  isInteractiveKind,
  parseFractionInput,
  parseInteractiveBlock,
  parseNumberInput,
  sampleExploreFunction,
  verifyCheckAnswer,
} from '../shared/math/interactive.ts';
import {
  paginateTelegramHtml,
  renderMarkdownToTelegramHtml,
} from '../server/modules/telegram/markdown.ts';

function assertBalancedTelegramHtml(html: string, context: string): void {
  const tagRegex = /<(\/?)([a-zA-Z]+)(?:\s[^>]*)?>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    const isClose = match[1] === '/';
    const name = match[2].toLowerCase();
    assert.ok(
      ['b', 'i', 'code', 'pre', 'blockquote', 'a'].includes(name),
      `${context}: disallowed Telegram HTML tag <${name}>`,
    );
    if (!isClose) {
      stack.push(name);
    } else {
      assert.ok(stack.length > 0, `${context}: unexpected closing tag </${name}>`);
      const top = stack.pop();
      assert.equal(top, name, `${context}: mismatched tag </${name}> (expected </${top}>)`);
    }
  }
  assert.equal(stack.length, 0, `${context}: unclosed tags ${stack.join(', ')}`);
}

// ---------------------------------------------------------------------------
// 1. Markdown AST recognition of all 5 interactive fence kinds
// ---------------------------------------------------------------------------

test('markdown: parses all 5 interactive fences into interactive AST nodes without affecting diagram/code', () => {
  assert.deepEqual([...INTERACTIVE_KINDS], ['check', 'steps', 'explore', 'reactive', 'order', 'match', 'geometry-interactive']);
  assert.equal(isInteractiveKind('check'), true);
  assert.equal(isInteractiveKind('plot'), false);

  const md = [
    '## Тема',
    '',
    '```check',
    '{"prompt":"2 + 2 = ?","type":"number","answer":4}',
    '```',
    '',
    '```Steps',
    '{"steps":[{"body":"Шаг 1"},{"body":"Шаг 2"}]}',
    '```',
    '',
    '```explore',
    '{"sliders":[{"name":"a","min":1,"max":5,"default":2}],"readouts":[{"label":"a^2","expr":"a^2"}]}',
    '```',
    '',
    '```order',
    '{"prompt":"Собери","items":["A","B","C"]}',
    '```',
    '',
    '```match',
    '{"prompt":"Сопоставь","pairs":[{"left":"1","right":"a"},{"left":"2","right":"b"},{"left":"3","right":"c"}]}',
    '```',
    '',
    '```plot',
    'fn: x^2',
    '```',
    '',
    '```json',
    '{"ok":true}',
    '```',
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 8);
  assert.equal(blocks[0].type, 'heading');

  const expectedKinds = ['check', 'steps', 'explore', 'order', 'match'] as const;
  expectedKinds.forEach((kind, idx) => {
    const b = blocks[idx + 1];
    assert.equal(b.type, 'interactive');
    if (b.type === 'interactive') {
      assert.equal(b.kind, kind);
      assert.ok(b.source.length > 0);
    }
  });

  assert.equal(blocks[6].type, 'diagram');
  assert.equal(blocks[7].type, 'code_block');
});

// ---------------------------------------------------------------------------
// 2. ```check — choice, number, fraction, expression + YAML + invalid schemas
// ---------------------------------------------------------------------------

test('check: parses and verifies choice, number, fraction, and expression blocks', () => {
  // choice
  const choiceParsed = parseInteractiveBlock(
    'check',
    JSON.stringify({
      title: 'Выбор корня',
      prompt: 'Какое число является корнем уравнения $2x - 6 = 0$?',
      type: 'choice',
      options: ['$x = -3$', '$x = 2$', '$x = 3$', '$x = 6$'],
      answer: '$x = 3$',
      hint: 'Перенесите $-6$ в правую часть.',
      explain: 'Из $2x = 6$ получаем $x = 3$.',
    }),
  );
  assert.ok(choiceParsed.ok && choiceParsed.kind === 'check');
  assert.equal(verifyCheckAnswer(choiceParsed, '$x = 3$').correct, true);
  assert.equal(verifyCheckAnswer(choiceParsed, '$x = 2$').correct, false);
  assert.equal(verifyCheckAnswer(choiceParsed, '').empty, true);

  // number (Russian comma, unicode minus, tolerance 1e-6)
  const numParsed = parseInteractiveBlock(
    'check',
    JSON.stringify({
      prompt: 'Вычислите $-\\frac{1}{2} + 1$.',
      type: 'number',
      answer: 0.5,
    }),
  );
  assert.ok(numParsed.ok && numParsed.kind === 'check');
  assert.equal(verifyCheckAnswer(numParsed, '0,5').correct, true);
  assert.equal(verifyCheckAnswer(numParsed, '0.5000004').correct, true);
  assert.equal(verifyCheckAnswer(numParsed, '0.5001').correct, false);
  assert.equal(verifyCheckAnswer(numParsed, 'не число').invalidInput, true);

  const negNumParsed = parseInteractiveBlock(
    'check',
    JSON.stringify({ prompt: 'Чему равно $3 - 5{,}5$?', type: 'number', answer: '-2,5' }),
  );
  assert.ok(negNumParsed.ok && negNumParsed.kind === 'check');
  assert.equal(verifyCheckAnswer(negNumParsed, '−2,5').correct, true);

  // fraction (rational equivalence + mixed numbers + LaTeX)
  const fracParsed = parseInteractiveBlock(
    'check',
    JSON.stringify({
      prompt: 'Сократите дробь $\\frac{6}{4}$ и запишите ответ.',
      type: 'fraction',
      answer: '3/2',
    }),
  );
  assert.ok(fracParsed.ok && fracParsed.kind === 'check');
  assert.equal(verifyCheckAnswer(fracParsed, '6/4').correct, true);
  assert.equal(verifyCheckAnswer(fracParsed, '1 1/2').correct, true);
  assert.equal(verifyCheckAnswer(fracParsed, '1 2/4').correct, true);
  assert.equal(verifyCheckAnswer(fracParsed, '\\frac{9}{6}').correct, true);
  assert.equal(verifyCheckAnswer(fracParsed, '-3/-2').correct, true);
  assert.equal(verifyCheckAnswer(fracParsed, '2/3').correct, false);
  assert.equal(verifyCheckAnswer(fracParsed, '3/0').invalidInput, true);

  const negMixed = parseFractionInput('-2 3/4');
  assert.deepEqual(negMixed, { num: -11, den: 4 });
  assert.equal(fractionsEqual(negMixed!, parseFractionInput('-22/8')!), true);
  assert.equal(parseFractionInput('1 -1/2'), null);
  assert.equal(parseNumberInput('−12,25'), -12.25);

  // expression (symbolic equivalence, Cyrillic lookalike, LaTeX)
  const exprParsed = parseInteractiveBlock(
    'check',
    JSON.stringify({
      prompt: 'Раскройте скобки: $2(x + 3) + x$.',
      type: 'expression',
      answer: '3x + 6',
      variables: ['x'],
    }),
  );
  assert.ok(exprParsed.ok && exprParsed.kind === 'check');
  assert.equal(verifyCheckAnswer(exprParsed, '3(x + 2)').correct, true);
  assert.equal(verifyCheckAnswer(exprParsed, '6 + 3х').correct, true);
  assert.equal(verifyCheckAnswer(exprParsed, '2x + 6').correct, false);
  assert.equal(verifyCheckAnswer(exprParsed, '3 + * x').invalidInput, true);

  // Clean YAML fallback for check
  const yamlCheck = parseInteractiveBlock(
    'check',
    [
      'title: Проверка по YAML',
      'prompt: Выберите значение $\\sqrt{9}$.',
      'type: choice',
      'options:',
      '  - $2$',
      '  - $3$',
      '  - $9$',
      'answer: $3$',
      'hint: Какое положительное число в квадрате даёт 9?',
    ].join('\n'),
  );
  assert.ok(yamlCheck.ok && yamlCheck.kind === 'check');
  assert.equal(yamlCheck.title, 'Проверка по YAML');
  assert.equal(verifyCheckAnswer(yamlCheck, '$3$').correct, true);
});

test('check: rejects invalid schemas and unescaped JSON LaTeX control chars', () => {
  // Missing answer in options
  assert.equal(
    parseInteractiveBlock(
      'check',
      JSON.stringify({ prompt: 'Вопрос', type: 'choice', options: ['А', 'Б'], answer: 'В' }),
    ).ok,
    false,
  );
  // Duplicate options
  assert.equal(
    parseInteractiveBlock(
      'check',
      JSON.stringify({ prompt: 'Вопрос', type: 'choice', options: ['А', 'А'], answer: 'А' }),
    ).ok,
    false,
  );
  // Non-numeric answer for number
  assert.equal(
    parseInteractiveBlock('check', JSON.stringify({ prompt: 'Вопрос', type: 'number', answer: 'abc' }))
      .ok,
    false,
  );
  // Float answer for fraction
  assert.equal(
    parseInteractiveBlock('check', JSON.stringify({ prompt: 'Вопрос', type: 'fraction', answer: 0.5 }))
      .ok,
    false,
  );
  // Invalid expression syntax
  assert.equal(
    parseInteractiveBlock(
      'check',
      JSON.stringify({ prompt: 'Вопрос', type: 'expression', answer: '2 + * x' }),
    ).ok,
    false,
  );
  // Unescaped \frac in JSON turns \f into U+000C formfeed -> strictly caught!
  const unescapedFracJson = '{"prompt":"Вычислите $\\frac{1}{2}$","type":"number","answer":0.5}'.replace(
    '\\\\frac',
    '\\frac',
  );
  const badCtrl = parseInteractiveBlock('check', unescapedFracJson);
  assert.equal(badCtrl.ok, false);
  if (!badCtrl.ok) {
    assert.ok(badCtrl.error.includes('управляющий символ'));
  }
  // Malformed JSON
  assert.equal(parseInteractiveBlock('check', '{bad json').ok, false);
  assert.equal(parseInteractiveBlock('check', '').ok, false);
});

// ---------------------------------------------------------------------------
// 3. ```steps — Guided step-by-step with optional micro-checks
// ---------------------------------------------------------------------------

test('steps: parses multi-step guided solutions with nested micro-checks and rejects invalid specs', () => {
  const parsed = parseInteractiveBlock(
    'steps',
    JSON.stringify({
      title: 'Решение квадратного уравнения',
      prompt: 'Решите уравнение $x^2 - 5x + 6 = 0$.',
      steps: [
        {
          title: 'Находим дискриминант',
          body: 'Подставим коэффициенты $a = 1, b = -5, c = 6$ в формулу $D = b^2 - 4ac$.',
          check: {
            prompt: 'Чему равен дискриминант $D$?',
            type: 'number',
            answer: 1,
            hint: '$(-5)^2 - 4 \\cdot 1 \\cdot 6 = 25 - 24$.',
          },
        },
        {
          title: 'Находим корни',
          body: 'Так как $D = 1 > 0$, получаем $x_1 = \\frac{5 - 1}{2} = 2$ и $x_2 = \\frac{5 + 1}{2} = 3$.',
          check: {
            prompt: 'Выберите оба корня уравнения.',
            type: 'choice',
            options: ['$2$ и $3$', '$-2$ и $-3$', '$1$ и $6$'],
            answer: '$2$ и $3$',
          },
        },
      ],
    }),
  );

  assert.ok(parsed.ok && parsed.kind === 'steps');
  assert.equal(parsed.steps.length, 2);
  assert.ok(parsed.steps[0].check);
  assert.equal(verifyCheckAnswer(parsed.steps[0].check!, '1').correct, true);
  assert.equal(verifyCheckAnswer(parsed.steps[1].check!, '$2$ и $3$').correct, true);

  // Reject single step
  assert.equal(
    parseInteractiveBlock('steps', JSON.stringify({ steps: [{ body: 'Только один шаг' }] })).ok,
    false,
  );
  // Reject bad nested micro-check
  assert.equal(
    parseInteractiveBlock(
      'steps',
      JSON.stringify({
        steps: [
          { body: 'Шаг 1', check: { prompt: '?', type: 'number', answer: 'NaN' } },
          { body: 'Шаг 2' },
        ],
      }),
    ).ok,
    false,
  );
});

// ---------------------------------------------------------------------------
// 4. ```explore — Sliders, live curves, dynamic points, readouts, safe goal
// ---------------------------------------------------------------------------

test('explore: evaluates parameterized plots, asymptotes, dynamic points, readouts, and goals safely', () => {
  const parsed = parseInteractiveBlock(
    'explore',
    JSON.stringify({
      title: 'Квадратичная функция',
      prompt: 'Изменяйте параметры $a$, $b$, $c$ и наблюдайте за вершиной параболы.',
      x: [-6, 6],
      y: [-6, 8],
      sliders: [
        { name: 'a', label: 'Коэффициент $a$', min: -2, max: 3, step: 0.5, default: 1 },
        { name: 'b', label: 'Коэффициент $b$', min: -6, max: 6, step: 1, default: -2 },
        { name: 'c', label: 'Свободный член $c$', min: -4, max: 4, step: 1, default: 0 },
      ],
      fns: [
        { fn: 'a*x^2 + b*x + c', label: '$y = ax^2 + bx + c$' },
        { fn: '0', label: 'Ось $Ox$', dashed: true },
      ],
      points: [
        { x: '-b/(2*a)', y: 'c - b^2/(4*a)', label: 'Вершина' },
      ],
      readouts: [
        { label: 'Дискриминант $D$', expr: 'b^2 - 4*a*c' },
      ],
      goal: {
        prompt: 'Подберите параметры так, чтобы парабола касалась оси $Ox$ ($D = 0$) и ветви были направлены вверх ($a > 0$).',
        condition: 'b^2 - 4*a*c == 0 && a > 0',
        explain: 'При $D = 0$ и $a > 0$ парабола имеет единственную общую точку с осью $Ox$.',
      },
    }),
  );

  assert.ok(parsed.ok && parsed.kind === 'explore');
  assert.equal(parsed.hasPlot, true);
  assert.equal(parsed.fns.length, 2);
  assert.equal(parsed.fns[1].dashed, true);

  const defaults = getDefaultSliderValues(parsed.sliders);
  assert.deepEqual(defaults, { a: 1, b: -2, c: 0 });

  // Vertex at defaults (a=1, b=-2, c=0) is (1, -1)
  const vertex = evaluateExplorePoint(parsed.points[0], defaults);
  assert.deepEqual(vertex, { x: 1, y: -1 });
  // At a=0, vertex divides by 0 -> calmly returns null
  assert.equal(evaluateExplorePoint(parsed.points[0], { a: 0, b: -2, c: 0 }), null);

  // Discriminant at defaults: (-2)^2 - 0 = 4
  assert.equal(evaluateExploreReadout(parsed.readouts[0], defaults), 4);
  assert.equal(evaluateExploreGoal(parsed.goal!, defaults), false);

  // At a=1, b=-2, c=1 -> D = 0, a > 0 -> goal satisfied!
  assert.equal(evaluateExploreGoal(parsed.goal!, { a: 1, b: -2, c: 1 }), true);
  // At a=-1, b=2, c=-1 -> D = 0, but a < 0 -> goal NOT satisfied!
  assert.equal(evaluateExploreGoal(parsed.goal!, { a: -1, b: 2, c: -1 }), false);

  // Curve sampling produces valid points matching y = a*x^2 + b*x + c
  const branches = sampleExploreFunction(parsed.fns[0].ast, parsed.xRange, parsed.yRange, defaults);
  assert.ok(branches.length >= 1);
  for (const seg of branches) {
    for (const [px, py] of seg) {
      assert.ok(Number.isFinite(px) && Number.isFinite(py));
    }
  }

  // Hyperbola k / (x - p) splits cleanly into 2 branches around x = p
  const hyp = parseInteractiveBlock(
    'explore',
    JSON.stringify({
      x: [-5, 5],
      y: [-5, 5],
      sliders: [
        { name: 'k', min: 1, max: 4, step: 1, default: 2 },
        { name: 'p', min: -2, max: 2, step: 1, default: 1 },
      ],
      fns: [{ fn: 'k / (x - p)' }],
      goal: { prompt: 'Сдвиг вправо', condition: '0 < p <= 2 || k == 4' },
    }),
  );
  assert.ok(hyp.ok && hyp.kind === 'explore');
  const hypBranches = sampleExploreFunction(
    hyp.fns[0].ast,
    hyp.xRange,
    hyp.yRange,
    { k: 2, p: 1 },
    240,
  );
  assert.equal(hypBranches.length, 2);
  assert.ok(hypBranches[0].every(([x]) => x < 1));
  assert.ok(hypBranches[1].every(([x]) => x > 1));
  assert.equal(evaluateExploreGoal(hyp.goal!, { k: 2, p: 1 }), true);
  assert.equal(evaluateExploreGoal(hyp.goal!, { k: 2, p: 0 }), false);
  assert.equal(evaluateExploreGoal(hyp.goal!, { k: 4, p: -1 }), true);

  // Slider clamping removes float drift (0.1 + 0.2 -> 0.3)
  const floatSlider = { name: 't', label: 't', min: 0, max: 1, step: 0.1, default: 0 };
  assert.equal(clampSliderValue(floatSlider, 0.1 + 0.2), 0.3);
  assert.equal(formatExploreNumber(0.30000000000000004), '0.3');

  // Readout-only explore allows slider named `x`
  const readoutOnly = parseInteractiveBlock(
    'explore',
    JSON.stringify({
      sliders: [{ name: 'x', min: 1, max: 10, step: 1, default: 3, unit: 'см' }],
      readouts: [{ label: 'Площадь квадрата', expr: 'x^2', unit: 'см²' }],
    }),
  );
  assert.ok(readoutOnly.ok && readoutOnly.kind === 'explore');
  assert.equal(readoutOnly.hasPlot, false);
  assert.equal(evaluateExploreReadout(readoutOnly.readouts[0], { x: 4 }), 16);
});

test('explore: rejects multi-letter slider names, x conflict, unknown vars, and invalid goals', () => {
  // Multi-letter slider name
  assert.equal(
    parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'slope', min: -5, max: 5, default: 1 }],
        readouts: [{ label: 'v', expr: 'slope' }],
      }),
    ).ok,
    false,
  );
  // Slider named x when fns present
  assert.equal(
    parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'x', min: -5, max: 5, default: 1 }],
        fns: [{ fn: 'x^2' }],
      }),
    ).ok,
    false,
  );
  // Unknown variable in fn
  assert.equal(
    parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'a', min: -5, max: 5, default: 1 }],
        fns: [{ fn: 'a*x + b' }],
      }),
    ).ok,
    false,
  );
  // Unknown variable in goal condition
  assert.equal(
    parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'a', min: -5, max: 5, default: 1 }],
        readouts: [{ label: 'a', expr: 'a' }],
        goal: { prompt: 'Найдите', condition: 'b == 2' },
      }),
    ).ok,
    false,
  );
  // Condition missing comparison operator
  assert.equal(
    parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'a', min: -5, max: 5, default: 1 }],
        readouts: [{ label: 'a', expr: 'a' }],
        goal: { prompt: 'Найдите', condition: 'a + 1' },
      }),
    ).ok,
    false,
  );
  // Missing fns, points, and readouts
  assert.equal(
    parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'a', min: -5, max: 5, default: 1 }],
      }),
    ).ok,
    false,
  );
});

// ---------------------------------------------------------------------------
// 5. ```order & ```match — Deterministic non-identity shuffle + verification
// ---------------------------------------------------------------------------

test('order & match: parse cleanly, shuffle deterministically without identity, and verify sequences', () => {
  const orderParsed = parseInteractiveBlock(
    'order',
    JSON.stringify({
      title: 'Алгоритм решения линейного уравнения',
      prompt: 'Расположите шаги решения уравнения $3(x - 2) = 9$ в верном порядке.',
      items: [
        'Раскрыть скобки: $3x - 6 = 9$',
        'Перенести $-6$ в правую часть: $3x = 15$',
        'Разделить обе части на $3$: $x = 5$',
        'Выполнить проверку подстановкой',
      ],
      hint: 'Начните с раскрытия скобок.',
      explain: 'Последовательное упрощение приводит к $x = 5$.',
    }),
  );
  assert.ok(orderParsed.ok && orderParsed.kind === 'order');
  assert.equal(orderParsed.items.length, 4);

  // Deterministic shuffle never returns identity across 200 seeds & lengths 2..8
  for (let len = 2; len <= 8; len += 1) {
    for (let s = 0; s < 40; s += 1) {
      const seed = `seed-${len}-${s}`;
      const p1 = computeDeterministicShuffle(len, seed);
      const p2 = computeDeterministicShuffle(len, seed);
      assert.deepEqual(p1, p2, 'shuffle must be deterministic');
      assert.deepEqual([...p1].sort((a, b) => a - b), Array.from({ length: len }, (_, i) => i));
      assert.equal(
        p1.every((v, idx) => v === idx),
        false,
        `shuffle must never equal identity for len=${len}, seed=${seed}`,
      );
    }
  }

  // Sequence verification
  const wrong = checkOrderSequence([0, 2, 1, 3], 4);
  assert.equal(wrong.solved, false);
  assert.deepEqual(wrong.positionCorrect, [true, false, false, true]);
  assert.equal(wrong.correctCount, 2);

  const right = checkOrderSequence([0, 1, 2, 3], 4);
  assert.equal(right.solved, true);
  assert.equal(right.correctCount, 4);

  // Match block
  const matchParsed = parseInteractiveBlock(
    'match',
    JSON.stringify({
      title: 'Формулы сокращённого умножения',
      prompt: 'Сопоставьте выражение слева с его разложением справа.',
      pairs: [
        { left: '$(a + b)^2$', right: '$a^2 + 2ab + b^2$' },
        { left: '$(a - b)^2$', right: '$a^2 - 2ab + b^2$' },
        { left: '$a^2 - b^2$', right: '$(a - b)(a + b)$' },
      ],
      explain: 'Эти три тождества используются чаще всего в алгебре 7 класса.',
    }),
  );
  assert.ok(matchParsed.ok && matchParsed.kind === 'match');
  assert.equal(matchParsed.pairs.length, 3);

  // Reject invalid order/match schemas
  assert.equal(
    parseInteractiveBlock('order', JSON.stringify({ prompt: 'Мало', items: ['А', 'Б'] })).ok,
    false,
  );
  assert.equal(
    parseInteractiveBlock('order', JSON.stringify({ prompt: 'Дубли', items: ['А', 'А', 'Б'] })).ok,
    false,
  );
  assert.equal(
    parseInteractiveBlock(
      'match',
      JSON.stringify({ prompt: 'Мало пар', pairs: [{ left: '1', right: 'a' }, { left: '2', right: 'b' }] }),
    ).ok,
    false,
  );
  assert.equal(
    parseInteractiveBlock(
      'match',
      JSON.stringify({
        prompt: 'Дубль справа',
        pairs: [
          { left: '1', right: 'a' },
          { left: '2', right: 'a' },
          { left: '3', right: 'c' },
        ],
      }),
    ).ok,
    false,
  );

  // Stable block IDs
  const id1 = computeInteractiveBlockId('check', '{"a":1}', 0);
  const id2 = computeInteractiveBlockId('check', '{"a":1}', 0);
  const id3 = computeInteractiveBlockId('check', '{"a":2}', 0);
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
});

// ---------------------------------------------------------------------------
// 6. Telegram Markdown converter for all 5 interactive blocks
// ---------------------------------------------------------------------------

test('telegram: converts all 5 interactive blocks to clean readable HTML without raw JSON', () => {
  const md = [
    '## Квадратные уравнения',
    '',
    '```check',
    JSON.stringify({
      title: 'Быстрый вопрос',
      prompt: 'Чему равен дискриминант уравнения $x^2 - 4x + 4 = 0$?',
      type: 'choice',
      options: ['$0$', '$4$', '$16$'],
      answer: '$0$',
      hint: 'Используйте $D = b^2 - 4ac$.',
    }),
    '```',
    '',
    '```steps',
    JSON.stringify({
      title: 'Разбор примера',
      prompt: 'Решите $2x + 4 = 10$.',
      steps: [
        { title: 'Перенос', body: 'Получим $2x = 6$.' },
        { title: 'Деление', body: 'Разделим на $2$: $x = 3$.', check: { prompt: 'Чему равен $x$?', type: 'number', answer: 3 } },
      ],
    }),
    '```',
    '',
    '```explore',
    JSON.stringify({
      title: 'График прямой',
      prompt: 'Понаблюдайте за наклоном прямой.',
      sliders: [{ name: 'k', min: -3, max: 3, step: 1, default: 1 }],
      fns: [{ fn: 'k*x', label: '$y = kx$' }],
      goal: { prompt: 'Сделайте прямую убывающей.', condition: 'k < 0' },
    }),
    '```',
    '',
    '```order',
    JSON.stringify({
      prompt: 'Упорядочите этапы.',
      items: ['Первый этап', 'Второй этап', 'Третий этап'],
    }),
    '```',
    '',
    '```match',
    JSON.stringify({
      prompt: 'Сопоставьте квадраты.',
      pairs: [
        { left: '$2^2$', right: '$4$' },
        { left: '$3^2$', right: '$9$' },
        { left: '$4^2$', right: '$16$' },
      ],
    }),
    '```',
    '',
    '```check',
    '{invalid json',
    '```',
  ].join('\n');

  const html = renderMarkdownToTelegramHtml(md, {
    diagramLink: 'https://math.example.com/notes/quad',
  });

  assertBalancedTelegramHtml(html, 'interactive blocks telegram html');

  // Must NOT dump raw JSON keys or braces
  assert.equal(html.includes('"prompt"'), false);
  assert.equal(html.includes('"sliders"'), false);
  assert.equal(html.includes('{invalid json'), false);

  // Must include readable Russian labels, math Unicode, options, steps, and HTTPS site links
  assert.ok(html.includes('Проверь себя: Быстрый вопрос'));
  assert.ok(html.includes('<code>x² - 4x + 4 = 0</code>'));
  assert.ok(html.includes('А) <code>0</code>'));
  assert.ok(html.includes('Пошаговый разбор: Разбор примера'));
  assert.ok(html.includes('Шаг 1. Перенос'));
  assert.ok(html.includes('Исследуй модель: График прямой'));
  assert.ok(html.includes('k ∈ [-3; 3]'));
  assert.ok(html.includes('Собери по порядку'));
  assert.ok(html.includes('Сопоставь пары'));
  assert.ok(html.includes('Варианты соответствия:'));
  assert.ok(html.includes('https://math.example.com/notes/quad'));

  // Pagination keeps HTML balanced
  const pages = paginateTelegramHtml(html, 450);
  assert.ok(pages.length >= 2);
  pages.forEach((p, idx) => assertBalancedTelegramHtml(p, `page ${idx + 1}`));
});

// ---------------------------------------------------------------------------
// 7. Static invariants check (zero eval, single HTML boundary, CSS & copy rules)
// ---------------------------------------------------------------------------

test('invariants: zero eval, no extra dangerouslySetInnerHTML, no uppercase/gradients/exclamations', () => {
  const root = path.resolve(import.meta.dir, '..');
  const interactiveTs = fs.readFileSync(path.join(root, 'shared/math/interactive.ts'), 'utf8');
  const interactiveTsx = fs.readFileSync(path.join(root, 'src/math/MathInteractive.tsx'), 'utf8');
  const markdownTsx = fs.readFileSync(path.join(root, 'src/math/MathMarkdown.tsx'), 'utf8');
  const interactiveCss = fs.readFileSync(path.join(root, 'src/math/interactive.css'), 'utf8');

  const stripComments = (code: string) =>
    code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');

  for (const [name, src] of [
    ['interactive.ts', interactiveTs],
    ['MathInteractive.tsx', interactiveTsx],
  ] as const) {
    const codeOnly = stripComments(src);
    assert.equal(/\beval\s*\(/.test(codeOnly), false, `${name} must not call eval()`);
    assert.equal(/\bnew\s+Function\b/.test(codeOnly), false, `${name} must not use new Function`);
  }

  assert.equal(
    interactiveTsx.includes('dangerouslySetInnerHTML'),
    false,
    'MathInteractive.tsx must not use dangerouslySetInnerHTML',
  );
  assert.equal(
    markdownTsx.includes('dangerouslySetInnerHTML'),
    false,
    'MathMarkdown.tsx must not use dangerouslySetInnerHTML',
  );

  assert.equal(
    /text-transform\s*:\s*uppercase/i.test(interactiveCss),
    false,
    'interactive.css must not use text-transform: uppercase',
  );
  assert.equal(
    /gradient\s*\(/i.test(interactiveCss),
    false,
    'interactive.css must not use gradients',
  );

  // Check Russian UI strings in MathInteractive.tsx and interactive.ts have no `!`
  const cyrillicWithBang = /[А-Яа-яЁё][^'"`\n]*!/;
  assert.equal(
    cyrillicWithBang.test(interactiveTsx),
    false,
    'MathInteractive.tsx Russian UI copy must not contain exclamation marks',
  );
  assert.equal(
    cyrillicWithBang.test(interactiveTs),
    false,
    'interactive.ts Russian messages must not contain exclamation marks',
  );
});

// ---------------------------------------------------------------------------
// 8. SSR rendering check for MathMarkdown + all 5 interactive widgets + fallback
// ---------------------------------------------------------------------------

test('ssr: MathMarkdown renders all 5 interactive widgets, progress bar, KaTeX, and graceful error fallback', async () => {
  const React = await import('react');
  const { prerender } = await import('react-dom/static');
  const markdownComponentPath = ['..', 'src', 'math', 'MathMarkdown.tsx'].join('/');
  const { MathMarkdown } = (await import(markdownComponentPath)) as {
    MathMarkdown: React.ComponentType<{ content: string; noteKey?: string }>;
  };

  const md = [
    '## Урок с интерактивом',
    '',
    '```check',
    JSON.stringify({
      title: 'Проверка',
      prompt: 'Чему равно $2^3$?',
      type: 'choice',
      options: ['$6$', '$8$', '$9$'],
      answer: '$8$',
      hint: 'Умножьте три двойки.',
    }),
    '```',
    '',
    '```steps',
    JSON.stringify({
      title: 'Пошаговый пример',
      steps: [
        { title: 'Шаг 1', body: 'Запишем $x + 2 = 5$.' },
        { title: 'Шаг 2', body: 'Получим $x = 3$.' },
      ],
    }),
    '```',
    '',
    '```explore',
    JSON.stringify({
      title: 'Прямая',
      sliders: [{ name: 'k', min: -2, max: 2, step: 1, default: 1 }],
      fns: [{ fn: 'k*x', label: '$y = kx$' }],
      readouts: [{ label: 'Наклон', expr: 'k' }],
      goal: { prompt: 'Сделайте $k = 2$.', condition: 'k == 2' },
    }),
    '```',
    '',
    '```order',
    JSON.stringify({
      prompt: 'Расставьте шаги.',
      items: ['Первый', 'Второй', 'Третий'],
    }),
    '```',
    '',
    '```match',
    JSON.stringify({
      prompt: 'Сопоставьте пары.',
      pairs: [
        { left: '$1^2$', right: '$1$' },
        { left: '$2^2$', right: '$4$' },
        { left: '$3^2$', right: '$9$' },
      ],
    }),
    '```',
    '',
    '```check',
    '{not valid json',
    '```',
  ].join('\n');

  const { prelude } = await prerender(
    React.createElement(MathMarkdown, { content: md, noteKey: 'ssr-lesson-test' }),
  );
  const html = (await new Response(prelude).text()).replace(/<!--\s*-->/g, '');

  // Only valid interactive blocks (5) count toward progress; malformed block renders calm fallback
  assert.ok(html.includes('Интерактивные задания: 0 из 5'));
  assert.ok(html.includes('Проверь себя'));
  assert.ok(html.includes('Пошаговый разбор'));
  assert.ok(html.includes('Шаг 1 из 2'));
  assert.ok(html.includes('Исследуй модель'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('Собери по порядку'));
  assert.ok(html.includes('Сопоставь пары'));
  assert.ok(html.includes('ix-card--error'));
  assert.ok(html.includes('katex'));
});
