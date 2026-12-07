import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  evaluateExpression,
  expressionToLatex,
  expressionsEquivalent,
  parseExpression,
} from '../src/math/expression.ts';
import {
  grade,
  isQuestionGroup,
  sanitizeHomework,
  validateHomework,
  type HomeworkData,
} from '../lib.ts';
import { parseMarkdown } from '../src/math/markdown.ts';
import {
  parseDiagram,
  parseGeometryDiagram,
  parsePlotDiagram,
  samplePlotFunction,
} from '../src/math/diagram.ts';

// ---------------------------------------------------------------------------
// 1. Algebraic Expression Engine (src/math/expression.ts)
// ---------------------------------------------------------------------------

test('expression: parses arithmetic precedence, unary ops, and right-associative powers', () => {
  const r1 = parseExpression('2 + 3 * 4');
  assert.ok(r1.ok);
  assert.equal(evaluateExpression(r1.ast), 14);

  const r2 = parseExpression('-x^2');
  assert.ok(r2.ok);
  assert.equal(evaluateExpression(r2.ast, { x: 3 }), -9);

  const r3 = parseExpression('(-x)^2');
  assert.ok(r3.ok);
  assert.equal(evaluateExpression(r3.ast, { x: 3 }), 9);

  const r4 = parseExpression('2^3^2');
  assert.ok(r4.ok);
  assert.equal(evaluateExpression(r4.ast), 512);

  const r5 = parseExpression('2^-3');
  assert.ok(r5.ok);
  assert.ok(Math.abs(evaluateExpression(r5.ast) - 0.125) < 1e-12);
});

test('expression: supports implicit multiplication, constants, functions, and unicode ops', () => {
  assert.equal(expressionsEquivalent('2x + 4', '2(x + 2)'), true);
  assert.equal(expressionsEquivalent('2(x + 2)', '4 + 2x'), true);
  assert.equal(expressionsEquivalent('(x - 1)(x + 1)', 'x^2 - 1'), true);
  assert.equal(expressionsEquivalent('x(x - 1)', 'x^2 - x'), true);
  assert.equal(expressionsEquivalent('2pi', '2 * pi'), true);
  assert.equal(expressionsEquivalent('2π', '2 * pi'), true);
  assert.equal(expressionsEquivalent('(a + b)^2', 'a^2 + 2ab + b^2'), true);
  assert.equal(expressionsEquivalent('2x² − 3×x + 1', '2*x^2 - 3*x + 1'), true);
  assert.equal(expressionsEquivalent('x³ - 1', '(x - 1)(x^2 + x + 1)'), true);
  assert.equal(expressionsEquivalent('2·x ÷ 4', '0,5x'), true);
  assert.equal(expressionsEquivalent('√(x + 1)', 'sqrt(x + 1)'), true);
  assert.equal(expressionsEquivalent('√x', 'x^(1/2)'), true);
  assert.equal(expressionsEquivalent('abs(x)', '|x|'), true);
  assert.equal(expressionsEquivalent('sqrt(x^2)', 'abs(x)'), true);
  assert.equal(expressionsEquivalent('sin(x)^2 + cos(x)^2', '1'), true);
  assert.equal(expressionsEquivalent('tan(x)', 'sin(x)/cos(x)'), true);
  assert.equal(expressionsEquivalent('log(100)', '2'), true);
  assert.equal(expressionsEquivalent('ln(x^2)', '2 * ln(abs(x))'), true);
  assert.equal(expressionsEquivalent('0*y + x', 'x'), true);
  assert.equal(expressionsEquivalent('xsin(x)', 'x * sin(x)'), true);
});

test('expression: normalizes Cyrillic lookalikes and LaTeX syntax seamlessly', () => {
  assert.equal(expressionsEquivalent('2х + 4', '2x + 4'), true);
  assert.equal(expressionsEquivalent('у^2 - 1', '(y - 1)(y + 1)'), true);
  assert.equal(expressionsEquivalent('а*с + р*к - т', 'a*c + p*k - t'), true);

  assert.equal(expressionsEquivalent('\\frac{x+1}{2}', '(x + 1)/2'), true);
  assert.equal(expressionsEquivalent('\\frac{\\frac{x}{2} + 1}{3}', '(x + 2)/6'), true);
  assert.equal(expressionsEquivalent('\\sqrt{x + 1}', 'sqrt(x + 1)'), true);
  assert.equal(expressionsEquivalent('2\\cdot x + \\pi', '2x + pi'), true);
  assert.equal(expressionsEquivalent('$2(x + 2)$', '2x + 4'), true);
  assert.equal(expressionsEquivalent('$$\\frac{x^2 - 1}{x - 1}$$', 'x + 1'), true);
  assert.equal(expressionsEquivalent('\\left(x - 1\\right)\\left(x + 1\\right)', 'x^{2} - 1'), true);
  assert.equal(expressionsEquivalent('\\left|x - 3\\right|', 'abs(x - 3)'), true);
});

test('expression: rejects non-equivalent expressions and domain mismatches', () => {
  assert.equal(expressionsEquivalent('x^2', '2x'), false);
  assert.equal(expressionsEquivalent('x + 1', 'x - 1'), false);
  assert.equal(expressionsEquivalent('x', 'y'), false);
  assert.equal(expressionsEquivalent('x + y', '2x'), false);
  assert.equal(expressionsEquivalent('-x^2', '(-x)^2'), false);
  assert.equal(expressionsEquivalent('sqrt(x^2)', 'x'), false);
  assert.equal(expressionsEquivalent('sqrt(x)^2', 'x'), false);
  assert.equal(expressionsEquivalent('1/(x - x)', '1'), false);
  assert.equal(expressionsEquivalent('1/0', '1/0'), false);
  assert.equal(expressionsEquivalent('1/0', 'sqrt(-1)'), false);
});

test('expression: handles poles, domain boundaries, and shifted domains safely', () => {
  assert.equal(expressionsEquivalent('1/x', '2/(2x)'), true);
  assert.equal(expressionsEquivalent('(x^2 - 1)/(x - 1)', 'x + 1'), true);
  assert.equal(expressionsEquivalent('sqrt(x - 5)', '(x - 5)^(1/2)'), true);

  const divZero = parseExpression('1/x');
  assert.ok(divZero.ok);
  assert.equal(Number.isNaN(evaluateExpression(divZero.ast, { x: 0 })), true);

  const negSqrt = parseExpression('sqrt(x)');
  assert.ok(negSqrt.ok);
  assert.equal(Number.isNaN(evaluateExpression(negSqrt.ast, { x: -4 })), true);

  const badLog = parseExpression('ln(x)');
  assert.ok(badLog.ok);
  assert.equal(Number.isNaN(evaluateExpression(badLog.ast, { x: 0 })), true);
  assert.equal(Number.isNaN(evaluateExpression(badLog.ast, { x: -1 })), true);

  const missingVar = parseExpression('x + y');
  assert.ok(missingVar.ok);
  assert.equal(Number.isNaN(evaluateExpression(missingVar.ast, { x: 2 })), true);
});

test('expression: rejects syntax errors, unknown commands, and deep/long payloads without throwing', () => {
  const badInputs = [
    '',
    '   ',
    '2 + * 3',
    '(x + 1',
    'x + 1)',
    '()',
    'sqrt()',
    'sqrt',
    '2 3',
    'x = 5',
    'x + @',
    '\\unknown{x}',
    '\\frac{x}',
    'x^{2',
    '|x',
    'a'.repeat(501),
    '('.repeat(70) + 'x' + ')'.repeat(70),
  ];

  for (const bad of badInputs) {
    const parsed = parseExpression(bad);
    assert.equal(parsed.ok, false, `Expected parse error for: ${bad.slice(0, 30)}`);
    assert.equal(expressionsEquivalent(bad, 'x'), false);
    assert.equal(expressionsEquivalent('x', bad), false);
  }
});

test('expression: expressionToLatex formats fractions, powers, pi, and typing fallbacks cleanly', () => {
  assert.equal(expressionToLatex('(x+1)/2'), '\\frac{x + 1}{2}');
  assert.equal(expressionToLatex('sqrt(x + 1)'), '\\sqrt{x + 1}');
  assert.equal(expressionToLatex('abs(x - 2)'), '\\left|x - 2\\right|');

  const piProd = expressionToLatex('2*pi*r^2');
  assert.equal(piProd.includes('\\pir'), false);
  assert.equal(piProd.includes('\\pi'), true);
  assert.equal(piProd.includes('r^{2}'), true);

  const partial = expressionToLatex('2х + ');
  assert.equal(typeof partial, 'string');
  assert.equal(partial.includes('x'), true);
});

// ---------------------------------------------------------------------------
// 2. lib.ts: expression validation, sanitization, and grading
// ---------------------------------------------------------------------------

test('lib: validates, sanitizes, and grades expression questions safely', () => {
  const hw: HomeworkData = {
    title: 'Алгебраические выражения',
    questions: [
      {
        id: 'e1',
        type: 'expression',
        topic: 'Раскрытие скобок',
        prompt: 'Упрости выражение $2(x + 2)$',
        answer: '2x + 4',
        placeholder: 'Например: 2x + 4',
        variables: ['x'],
      },
      {
        id: 'e2',
        type: 'expression',
        prompt: 'Разложи на множители $x^2 - 1$',
        correct: '(x - 1)(x + 1)',
      },
    ],
  };

  assert.equal(validateHomework(hw), null);

  // Sanitization strips answer & correct while preserving placeholder & variables
  const clean = sanitizeHomework(hw);
  assert.equal(JSON.stringify(clean).includes('"answer"'), false);
  assert.equal(JSON.stringify(clean).includes('"correct"'), false);
  const firstQ = clean.questions[0];
  assert.ok(!isQuestionGroup(firstQ));
  assert.equal(firstQ.placeholder, 'Например: 2x + 4');
  assert.deepEqual(firstQ.variables, ['x']);

  // Invalid expression homework is rejected
  assert.ok(
    validateHomework({
      title: 'Плохое выражение',
      questions: [{ id: 'e1', type: 'expression', prompt: 'Упрости', answer: '2 + * x' }],
    }),
  );
  assert.ok(
    validateHomework({
      title: 'Пустое выражение',
      questions: [{ id: 'e1', type: 'expression', prompt: 'Упрости', answer: '   ' }],
    }),
  );

  // Equivalent student answers (including Cyrillic & LaTeX) grade true
  const pass = grade(hw, { e1: '2(х + 2)', e2: 'x^2 - 1' });
  assert.equal(pass.error, undefined);
  assert.deepEqual(pass.results, { e1: true, e2: true });

  // Non-equivalent or syntactically broken student answers grade false cleanly without throwing
  const fail = grade(hw, { e1: '2x + 5', e2: '(x + 1' });
  assert.equal(fail.error, undefined);
  assert.deepEqual(fail.results, { e1: false, e2: false });

  // Skipped expression yields null
  const skipped = grade(hw, { e1: '4 + 2x' }, ['e2']);
  assert.deepEqual(skipped.results, { e1: true, e2: null });

  // Non-string expression answer returns validation error
  assert.ok(grade(hw, { e1: 42, e2: 'x^2 - 1' }).error);
});

// ---------------------------------------------------------------------------
// 3. Markdown diagram AST & declarative SVG plot/geometry parser
// ---------------------------------------------------------------------------

test('markdown: emits diagram AST blocks for plot and geometry fences without breaking code blocks', () => {
  const md = [
    '## График параболы',
    '',
    '```plot',
    'x: -5..5',
    'y: -4..6',
    'fn: x^2 - 2x - 3',
    'point: (1, -4) "Вершина"',
    'title: Парабола',
    '```',
    '',
    '```geometry',
    'point: A 30 150',
    'point: B 210 150',
    'point: C 30 40',
    'polygon: A B C',
    'right-angle: B A C',
    '```',
    '',
    '```js',
    'const x = 1;',
    '```',
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].type, 'heading');
  const b1 = blocks[1];
  assert.ok(b1.type === 'diagram');
  assert.equal(b1.kind, 'plot');
  assert.equal(b1.source.includes('fn: x^2 - 2x - 3'), true);

  const b2 = blocks[2];
  assert.ok(b2.type === 'diagram');
  assert.equal(b2.kind, 'geometry');
  assert.equal(b2.source.includes('right-angle: B A C'), true);

  const b3 = blocks[3];
  assert.ok(b3.type === 'code_block');
  assert.equal(b3.lang, 'js');
});

test('diagram: parses plot specs, supports multiple curves, and breaks polylines at asymptotes/NaN', () => {
  const parsed = parsePlotDiagram(
    [
      'x: -5..5',
      'y: -4..6',
      'fn: x^2 - 2x - 3',
      'fn: y = -x + 1 "Прямая"',
      'point: (1, -4) "Вершина"',
      'title: Парабола и прямая',
    ].join('\n'),
  );

  assert.ok(parsed.ok);
  assert.deepEqual(parsed.xRange, [-5, 5]);
  assert.deepEqual(parsed.yRange, [-4, 6]);
  assert.equal(parsed.title, 'Парабола и прямая');
  assert.equal(parsed.functions.length, 2);
  assert.equal(parsed.functions[0].color, '#1f4fd8');
  assert.equal(parsed.functions[1].color, '#2d6a4f');
  assert.equal(parsed.functions[1].label, 'Прямая');
  assert.ok(parsed.functions[0].polylines.length >= 1);
  assert.equal(parsed.points.length, 1);
  assert.deepEqual(parsed.points[0], { x: 1, y: -4, label: 'Вершина' });

  // Hyperbola 1/x MUST split into 2 separate polylines on both symmetric (hits x=0) and asymmetric (jumps across x=0) ranges
  const hyperbolaAst = parseExpression('1/x');
  assert.ok(hyperbolaAst.ok);
  const branches = samplePlotFunction(hyperbolaAst.ast, [-5, 5], [-5, 5], 240);
  assert.equal(branches.length, 2);
  assert.ok(branches[0].every(([x]) => x < 0));
  assert.ok(branches[1].every(([x]) => x > 0));

  const asymBranches = samplePlotFunction(hyperbolaAst.ast, [-4, 5], [-5, 5], 240);
  assert.equal(asymBranches.length, 2);
  assert.ok(asymBranches[0].every(([x]) => x < 0));
  assert.ok(asymBranches[1].every(([x]) => x > 0));

  // tan(x) across [-4, 4] has vertical asymptotes at -pi/2 and +pi/2 -> 3 branches
  const tanAst = parseExpression('tan(x)');
  assert.ok(tanAst.ok);
  const tanBranches = samplePlotFunction(tanAst.ast, [-4, 4], [-5, 5], 240);
  assert.equal(tanBranches.length, 3);

  // sqrt(x) on [-5, 5] MUST only sample x >= 0 without NaN points
  const sqrtAst = parseExpression('sqrt(x)');
  assert.ok(sqrtAst.ok);
  const sqrtBranches = samplePlotFunction(sqrtAst.ast, [-5, 5], [-2, 4], 200);
  assert.equal(sqrtBranches.length, 1);
  assert.ok(sqrtBranches[0].every(([x, y]) => x >= 0 && Number.isFinite(y)));

  // JSON plot spec also works
  const jsonPlot = parseDiagram(
    'plot',
    JSON.stringify({ x: [-3, 3], y: [-2, 4], fns: ['x^2'], title: 'JSON график' }),
  );
  assert.ok(jsonPlot.ok);
  assert.equal(jsonPlot.title, 'JSON график');

  // Malformed plot specs return calm error without throwing
  assert.equal(parsePlotDiagram('').ok, false);
  assert.equal(parsePlotDiagram('x: 5..1\nfn: x').ok, false);
  assert.equal(parsePlotDiagram('fn: 2 + * x').ok, false);
  assert.equal(parsePlotDiagram('fn: x + y').ok, false);
  assert.equal(parsePlotDiagram('{bad json').ok, false);
});

test('diagram: parses geometry specs with auto-fit, circles, right angles, and angles safely', () => {
  const geo = parseGeometryDiagram(
    [
      'title: Прямоугольный треугольник',
      'circle: O 45',
      'point: A 30 150',
      'point: B 210 150',
      'point: C 30 40',
      'point: O 120 95',
      'polygon: A B C',
      'segment: A B "b = 4"',
      'segment: B C "c = 5"',
      'right-angle: C A B',
      'angle: A B C "37°"',
    ].join('\n'),
  );

  assert.ok(geo.ok);
  assert.equal(geo.title, 'Прямоугольный треугольник');
  assert.equal(geo.points.length, 4);
  assert.equal(geo.polygons.length, 1);
  assert.equal(geo.segments.length, 2);
  assert.equal(geo.circles.length, 1);
  assert.equal(geo.circles[0].cx, 120);
  assert.equal(geo.circles[0].cy, 95);
  assert.equal(geo.rightAngles.length, 1);
  assert.equal(geo.angles.length, 1);
  assert.equal(geo.angles[0].label, '37°');
  // Auto-fit viewBox encompasses all points and circles with positive width/height
  assert.equal(geo.viewBox.length, 4);
  assert.ok(geo.viewBox[2] > 180 && geo.viewBox[3] > 110);

  // Explicit viewBox works
  const withView = parseGeometryDiagram('view: 0 0 260 180\npoint: A 30 150\npoint: B 200 150');
  assert.ok(withView.ok);
  assert.deepEqual(withView.viewBox, [0, 0, 260, 180]);

  // Malformed geometry specs fail calmly without throwing
  assert.equal(parseGeometryDiagram('').ok, false);
  assert.equal(parseGeometryDiagram('view: 0 0 -10 100\npoint: A 10 10').ok, false);
  assert.equal(parseGeometryDiagram('circle: MISSING 30').ok, false);
  assert.equal(parseGeometryDiagram('not a valid line').ok, false);
});
