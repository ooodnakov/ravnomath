import { test } from 'bun:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import {
  evaluateExpression,
  expressionToLatex,
  expressionsEquivalent,
  parseExpression,
} from '../shared/math/expression.ts';
import {
  grade,
  isQuestionGroup,
  sanitizeHomework,
  validateHomework,
  type HomeworkData,
} from '../lib.ts';
import { parseMarkdown } from '../shared/math/markdown.ts';
import { hasMath, splitMath } from '../shared/math/parse.ts';
import {
  computeGeometryMetrics,
  parseDiagram,
  parseGeometryDiagram,
  parsePlotDiagram,
  samplePlotFunction,
  type DiagramKind,
} from '../shared/math/diagram.ts';

async function loadMathDiagramComponent(): Promise<
  React.ComponentType<{ kind: DiagramKind; source: string }>
> {
  const modPath = '../src/math/MathDiagram.tsx';
  const mod = (await import(modPath)) as {
    MathDiagram: React.ComponentType<{ kind: DiagramKind; source: string }>;
  };
  return mod.MathDiagram;
}

async function loadMathTextComponent(): Promise<
  React.ComponentType<{ text: string; className?: string }>
> {
  const modPath = '../src/math/MathText.tsx';
  const mod = (await import(modPath)) as {
    MathText: React.ComponentType<{ text: string; className?: string }>;
  };
  return mod.MathText;
}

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

// ---------------------------------------------------------------------------
// 4. Grades 9-11 Math Functions, Constant `e`, Asymptotes, Scaling & `\$`
// ---------------------------------------------------------------------------

test('expression: supports Russian and senior-grade functions, domains, and LaTeX formatting', () => {
  const evalNum = (expr: string, scope: Record<string, number> = {}): number => {
    const parsed = parseExpression(expr);
    assert.ok(parsed.ok, `Expected valid parse for ${expr}: ${parsed.error}`);
    return evaluateExpression(parsed.ast, scope);
  };

  assert.ok(Math.abs(evalNum('tg(pi/4)') - 1) < 1e-12);
  assert.ok(Math.abs(evalNum('ctg(pi/4)') - 1) < 1e-12);
  assert.ok(Math.abs(evalNum('cot(pi/4)') - 1) < 1e-12);
  assert.ok(Math.abs(evalNum('ctg(pi/2)') - 0) < 1e-12);
  assert.ok(Math.abs(evalNum('lg(1000)') - 3) < 1e-12);
  assert.ok(Math.abs(evalNum('arcsin(0.5)') - Math.PI / 6) < 1e-12);
  assert.ok(Math.abs(evalNum('asin(-1)') + Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(evalNum('arccos(0.5)') - Math.PI / 3) < 1e-12);
  assert.ok(Math.abs(evalNum('acos(-1)') - Math.PI) < 1e-12);
  assert.ok(Math.abs(evalNum('arctg(1)') - Math.PI / 4) < 1e-12);
  assert.ok(Math.abs(evalNum('atan(-1)') + Math.PI / 4) < 1e-12);
  assert.ok(Math.abs(evalNum('arcctg(1)') - Math.PI / 4) < 1e-12);
  assert.ok(Math.abs(evalNum('acot(0)') - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(evalNum('arcctg(-1)') - (3 * Math.PI) / 4) < 1e-12);
  assert.ok(Math.abs(evalNum('exp(2)') - Math.exp(2)) < 1e-12);
  assert.equal(evalNum('cbrt(-8)'), -2);
  assert.equal(evalNum('cbrt(0)'), 0);
  assert.equal(evalNum('cbrt(27)'), 3);
  assert.equal(evalNum('∛(-27)'), -3);
  assert.equal(evalNum('\\sqrt[3]{-8}'), -2);

  // Domain boundaries and vertical poles yield NaN safely
  assert.equal(Number.isNaN(evalNum('tg(pi/2)')), true);
  assert.equal(Number.isNaN(evalNum('ctg(0)')), true);
  assert.equal(Number.isNaN(evalNum('cot(pi)')), true);
  assert.equal(Number.isNaN(evalNum('lg(0)')), true);
  assert.equal(Number.isNaN(evalNum('lg(-5)')), true);
  assert.equal(Number.isNaN(evalNum('arcsin(1.1)')), true);
  assert.equal(Number.isNaN(evalNum('asin(-1.2)')), true);
  assert.equal(Number.isNaN(evalNum('arccos(1.1)')), true);
  assert.equal(Number.isNaN(evalNum('acos(-1.2)')), true);

  // Equivalence checks including inverse trig, derivatives, Russian aliases, and LaTeX commands
  assert.equal(expressionsEquivalent('tg(x)', 'tan(x)'), true);
  assert.equal(expressionsEquivalent('tg(x)', 'sin(x)/cos(x)'), true);
  assert.equal(expressionsEquivalent('ctg(x)', 'cot(x)'), true);
  assert.equal(expressionsEquivalent('ctg(x)', 'cos(x)/sin(x)'), true);
  assert.equal(expressionsEquivalent('ctg(x)', '1/tg(x)'), true);
  assert.equal(expressionsEquivalent('lg(x)', 'log(x)'), true);
  assert.equal(expressionsEquivalent('lg(x)', 'ln(x)/ln(10)'), true);
  assert.equal(expressionsEquivalent('arcsin(x)', 'asin(x)'), true);
  assert.equal(expressionsEquivalent('arccos(x)', 'acos(x)'), true);
  assert.equal(expressionsEquivalent('arcsin(x)', 'pi/2 - arccos(x)'), true);
  assert.equal(expressionsEquivalent('arcsin(2x)', 'pi/2 - arccos(2x)'), true);
  assert.equal(expressionsEquivalent('cos(arcsin(x))', 'sqrt(1 - x^2)'), true);
  assert.equal(expressionsEquivalent('sin(arccos(x))', 'sqrt(1 - x^2)'), true);
  assert.equal(expressionsEquivalent('arctg(x)', 'atan(x)'), true);
  assert.equal(expressionsEquivalent('arctg(x)', 'arctan(x)'), true);
  assert.equal(expressionsEquivalent('arcctg(x)', 'acot(x)'), true);
  assert.equal(expressionsEquivalent('arcctg(x)', 'pi/2 - arctg(x)'), true);
  assert.equal(expressionsEquivalent('arctg(x) + arcctg(x)', 'pi/2'), true);
  assert.equal(expressionsEquivalent('1/cos(x)^2', '1 + tg(x)^2'), true);
  assert.equal(expressionsEquivalent('-1/sin(x)^2', '-(1 + ctg(x)^2)'), true);
  assert.equal(expressionsEquivalent('cbrt(x)', '\\sqrt[3]{x}'), true);
  assert.equal(expressionsEquivalent('1/(3*cbrt(x)^2)', '1/(3*cbrt(x^2))'), true);
  assert.equal(expressionsEquivalent('xtg(x)', 'x * tan(x)'), true);
  assert.equal(expressionsEquivalent('xarctg(x)', 'x * atan(x)'), true);
  assert.equal(expressionsEquivalent('\\tg(x) + \\ctg(x)', 'tan(x) + cot(x)'), true);
  assert.equal(expressionsEquivalent('\\operatorname{arcctg}(x)', 'arcctg(x)'), true);

  // Domain mismatches are still rejected accurately
  assert.equal(expressionsEquivalent('arcsin(x) + arccos(x)', 'pi/2'), false);
  assert.equal(expressionsEquivalent('cbrt(x)', 'x^(1/3)'), false);
  assert.equal(expressionsEquivalent('arcsin(x)', 'arccos(x)'), false);

  // Every new function formats to valid KaTeX without parse errors
  for (const expr of [
    'tg(x)',
    'ctg(x)',
    'cot(x)',
    'lg(x)',
    'arcsin(x)',
    'asin(x)',
    'arccos(x)',
    'acos(x)',
    'arctg(x)',
    'atan(x)',
    'arcctg(x)',
    'acot(x)',
    'exp(x)',
    'cbrt(x + 1)',
    '2e^x + 1e-3',
    '(1e-3)^2',
  ]) {
    const latex = expressionToLatex(expr);
    assert.doesNotThrow(() => katex.renderToString(latex, { throwOnError: true }), `KaTeX failed for ${expr} -> ${latex}`);
  }
  assert.equal(expressionToLatex('cbrt(x)'), '\\sqrt[3]{x}');
});

test('expression: handles Euler constant e, scientific notation, and explicit variable e binding', () => {
  const expX = parseExpression('e^x');
  assert.ok(expX.ok);
  assert.deepEqual(expX.variables, ['x']);
  assert.ok(Math.abs(evaluateExpression(expX.ast, { x: 2 }) - Math.exp(2)) < 1e-12);
  // Explicit scope binding for `e` overrides Euler's constant when supplied
  assert.equal(evaluateExpression(expX.ast, { x: 2, e: 3 }), 9);

  assert.equal(expressionsEquivalent('e^x', 'exp(x)'), true);
  assert.equal(expressionsEquivalent('2e^x', '2 * exp(x)'), true);
  assert.equal(expressionsEquivalent('2ex', '2 * e * x'), true);
  assert.equal(expressionsEquivalent('ln(e)', '1'), true);
  assert.equal(expressionsEquivalent('ln(e^x)', 'x'), true);
  assert.equal(expressionsEquivalent('e-3', 'exp(1) - 3'), true);
  assert.equal(expressionsEquivalent('2e - 3', '2*exp(1) - 3'), true);
  assert.equal(expressionsEquivalent('е^х', 'exp(x)'), true);

  // Scientific notation parses cleanly without introducing variable `e`
  const sci = parseExpression('1e-3');
  assert.ok(sci.ok);
  assert.deepEqual(sci.variables, []);
  assert.ok(Math.abs(evaluateExpression(sci.ast) - 0.001) < 1e-15);
  assert.equal(expressionsEquivalent('1e-3', '0.001'), true);
  assert.equal(expressionsEquivalent('2.5e+4', '25000'), true);
  assert.equal(expressionsEquivalent('1,5e-2', '0.015'), true);
  assert.equal(expressionsEquivalent('1E-3', '0.001'), true);
  assert.equal(expressionsEquivalent('1e-3x', '0.001 * x'), true);

  // Explicit `variables: ['e']` treats `e` as a free variable instead of Math.E
  const varE = parseExpression('2e + 1', { variables: ['e'] });
  assert.ok(varE.ok);
  assert.deepEqual(varE.variables, ['e']);
  assert.equal(evaluateExpression(varE.ast, { e: 5 }), 11);
  assert.equal(Number.isNaN(evaluateExpression(varE.ast, {})), true);

  const varESub = parseExpression('2e-3', { variables: ['e'] });
  assert.ok(varESub.ok);
  assert.deepEqual(varESub.variables, ['e']);
  assert.equal(evaluateExpression(varESub.ast, { e: 4 }), 5);

  assert.equal(expressionsEquivalent('e + e', '2e', { variables: ['e'] }), true);
  assert.equal(expressionsEquivalent('2e-3', '2*e - 3', { variables: ['e'] }), true);
  assert.equal(expressionsEquivalent('e^x', 'exp(x)', { variables: ['e'] }), false);

  // Uppercase `E` stays a regular variable by default
  const upperE = parseExpression('E*t');
  assert.ok(upperE.ok);
  assert.deepEqual(upperE.variables, ['E', 't']);
});

test('diagram: clips vertical asymptotes and poles cleanly to viewport boundaries', () => {
  // Plots accept Euler `e` and all new senior-grade functions without unknown-variable errors
  const expPlot = parsePlotDiagram('x: -3..3\ny: -1..10\nfn: e^x\nfn: tg(x)\nfn: cbrt(x)');
  assert.ok(expPlot.ok);
  assert.equal(expPlot.functions.length, 3);

  // 1/x on wide/tall range traces all the way to y = ±50 instead of stopping early at the last grid point before x = 0
  const invAst = parseExpression('1/x');
  assert.ok(invAst.ok);
  const tallBranches = samplePlotFunction(invAst.ast, [-20, 20], [-50, 50], 240);
  assert.equal(tallBranches.length, 2);
  assert.ok(tallBranches[0].every(([x, y]) => x < 0 && y >= -50 && y <= 50));
  assert.ok(tallBranches[1].every(([x, y]) => x > 0 && y >= -50 && y <= 50));
  assert.ok(Math.abs(tallBranches[0][tallBranches[0].length - 1][1] - -50) < 1e-6);
  assert.ok(Math.abs(tallBranches[1][0][1] - 50) < 1e-6);

  // tg(x) and thin 0.05*tg(x) across [-4, 4] split cleanly into 3 branches clipped to [-5, 5]
  for (const expr of ['tg(x)', '0.05*tg(x)']) {
    const ast = parseExpression(expr);
    assert.ok(ast.ok);
    const branches = samplePlotFunction(ast.ast, [-4, 4], [-5, 5], 240);
    assert.equal(branches.length, 3, `Expected 3 branches for ${expr}`);
    for (const b of branches) {
      assert.ok(b.every(([, y]) => y >= -5 && y <= 5));
    }
    assert.ok(Math.abs(branches[0][branches[0].length - 1][1] - 5) < 1e-6);
    assert.ok(Math.abs(branches[1][0][1] - -5) < 1e-6);
    assert.ok(Math.abs(branches[1][branches[1].length - 1][1] - 5) < 1e-6);
    assert.ok(Math.abs(branches[2][0][1] - -5) < 1e-6);
  }

  // ctg(x) across [-4, 4] splits at -pi, 0, +pi into 4 branches
  const ctgAst = parseExpression('ctg(x)');
  assert.ok(ctgAst.ok);
  const ctgBranches = samplePlotFunction(ctgAst.ast, [-4, 4], [-5, 5], 240);
  assert.equal(ctgBranches.length, 4);

  // Even poles 1/(x-2)^2 and thin 0.001/(x-2.01)^2 never bridge across the pole
  const pole2 = parseExpression('1/(x - 2)^2');
  assert.ok(pole2.ok);
  const pole2Branches = samplePlotFunction(pole2.ast, [-2, 6], [-1, 10], 240);
  assert.equal(pole2Branches.length, 2);
  assert.ok(pole2Branches[0].every(([x]) => x < 2));
  assert.ok(pole2Branches[1].every(([x]) => x > 2));
  assert.ok(Math.abs(pole2Branches[0][pole2Branches[0].length - 1][1] - 10) < 1e-6);
  assert.ok(Math.abs(pole2Branches[1][0][1] - 10) < 1e-6);

  const thinEvenPole = parseExpression('0.001/(x - 2.01)^2');
  assert.ok(thinEvenPole.ok);
  const thinEvenBranches = samplePlotFunction(thinEvenPole.ast, [-2, 6], [-1, 10], 240);
  assert.equal(thinEvenBranches.length, 2);
  assert.ok(thinEvenBranches[0].every(([x]) => x < 2.01));
  assert.ok(thinEvenBranches[1].every(([x]) => x > 2.01));

  // Thin odd pole 0.0005/(x - 2.003) splits cleanly without a diagonal bridge
  const thinOddPole = parseExpression('0.0005/(x - 2.003)');
  assert.ok(thinOddPole.ok);
  const thinOddBranches = samplePlotFunction(thinOddPole.ast, [-2, 6], [-5, 5], 240);
  assert.equal(thinOddBranches.length, 2);
  assert.ok(thinOddBranches[0].every(([x]) => x < 2.003));
  assert.ok(thinOddBranches[1].every(([x]) => x > 2.003));

  // ln(x) reaches the bottom viewport edge y = -5 cleanly instead of floating above it
  const lnAst = parseExpression('ln(x)');
  assert.ok(lnAst.ok);
  const lnBranches = samplePlotFunction(lnAst.ast, [-2, 5], [-5, 5], 240);
  assert.equal(lnBranches.length, 1);
  assert.ok(Math.abs(lnBranches[0][0][1] - -5) < 1e-6);

  // cbrt(x) plots continuously across negative and positive x
  const cbrtAst = parseExpression('cbrt(x)');
  assert.ok(cbrtAst.ok);
  const cbrtBranches = samplePlotFunction(cbrtAst.ast, [-8, 8], [-3, 3], 240);
  assert.equal(cbrtBranches.length, 1);
  assert.ok(cbrtBranches[0][0][0] === -8 && Math.abs(cbrtBranches[0][0][1] - -2) < 1e-9);
});

test('diagram: scales small-unit geometry viewBox, metrics, and KaTeX captions proportionally', async () => {
  // Natural-unit 3-4-5 right triangle must not be shrunk into a 40+ viewBox with pad >= 28
  const tri = parseGeometryDiagram(
    [
      'title: Треугольник $3$-$4$-$5$',
      'point: A 0 0',
      'point: B 4 0',
      'point: C 0 3',
      'polygon: A B C',
      'right-angle: B A C',
    ].join('\n'),
  );
  assert.ok(tri.ok);
  assert.ok(tri.viewBox[2] > 4 && tri.viewBox[2] < 7, `Expected tight width, got ${tri.viewBox[2]}`);
  assert.ok(tri.viewBox[3] > 3 && tri.viewBox[3] < 6, `Expected tight height, got ${tri.viewBox[3]}`);
  assert.ok(4 / tri.viewBox[2] > 0.65);

  // Unit circle radius 1 stays tightly framed and centered
  const unitCircle = parseGeometryDiagram('point: O 0 0\ncircle: O 1');
  assert.ok(unitCircle.ok);
  assert.ok(unitCircle.viewBox[2] > 2 && unitCircle.viewBox[2] < 3.5);
  assert.equal(unitCircle.viewBox[2], unitCircle.viewBox[3]);
  assert.ok(Math.abs(unitCircle.viewBox[0] + unitCircle.viewBox[2] / 2) < 1e-6);

  // Degenerate single point still gets a valid non-zero viewBox
  const singlePt = parseGeometryDiagram('point: P 5 5');
  assert.ok(singlePt.ok);
  assert.deepEqual(singlePt.viewBox, [4, 4, 2, 2]);

  // Metrics scale linearly with viewBox span across [0..5] and [0..400]
  const smallM = computeGeometryMetrics([0, 0, 5, 4]);
  const largeM = computeGeometryMetrics([0, 0, 400, 320]);
  const ratio = 400 / 5;
  assert.ok(Math.abs(largeM.strokeWidth / smallM.strokeWidth - ratio) < 1e-9);
  assert.ok(Math.abs(largeM.pointRadius / smallM.pointRadius - ratio) < 1e-9);
  assert.ok(Math.abs(largeM.rightAngleSize / smallM.rightAngleSize - ratio) < 1e-9);
  assert.ok(Math.abs(largeM.labelSize / smallM.labelSize - ratio) < 1e-9);
  assert.ok(Math.abs(largeM.labelHaloWidth / smallM.labelHaloWidth - ratio) < 1e-9);
  assert.ok(smallM.strokeWidth < 0.1 && smallM.pointRadius < 0.1 && smallM.labelSize < 0.3);

  // MathDiagram renders KaTeX via MathText in plot titles, plot legends, and geometry titles
  const MathDiagram = await loadMathDiagramComponent();
  const plotMarkup = renderToStaticMarkup(
    React.createElement(MathDiagram, {
      kind: 'plot',
      source: [
        'title: График $y = \\tg(x)$',
        'x: -3..3',
        'y: -4..4',
        'fn: tg(x) "$y = \\tg x$"',
        'fn: e^x "$y = e^x$"',
      ].join('\n'),
    }),
  );
  const plotCaption = plotMarkup.match(/<figcaption[\s\S]*<\/figcaption>/)?.[0] ?? '';
  assert.ok(plotCaption.includes('class="katex"'));
  assert.equal(plotCaption.includes('$y ='), false);

  const geoMarkup = renderToStaticMarkup(
    React.createElement(MathDiagram, {
      kind: 'geometry',
      source: [
        'title: Треугольник $3$-$4$-$5$',
        'point: A 0 0',
        'point: B 4 0',
        'point: C 0 3',
        'polygon: A B C',
        'right-angle: B A C',
      ].join('\n'),
    }),
  );
  const geoCaption = geoMarkup.match(/<figcaption[\s\S]*<\/figcaption>/)?.[0] ?? '';
  assert.ok(geoCaption.includes('class="katex"'));
  assert.equal(geoCaption.includes('$3$'), false);
  // Small-unit SVG attributes are scaled well below 1 user unit (not clamped to 1.2 / 2.6 / 11)
  const strokeMatch = geoMarkup.match(/stroke-width="([0-9.]+)"/);
  assert.ok(strokeMatch && Number(strokeMatch[1]) < 0.2);
});

test('parse: handles escaped \\$ inside and around inline and display math safely', async () => {
  // Escaped \$ inside inline math does not terminate the math block prematurely
  assert.deepEqual(splitMath('$\\text{цена } \\$5$'), [
    { type: 'math', value: '\\text{цена } \\$5', display: false },
  ]);

  // Escaped \$ inside display math (including right before closing $$)
  assert.deepEqual(splitMath('$$\\text{цена } \\$10$$'), [
    { type: 'math', value: '\\text{цена } \\$10', display: true },
  ]);
  assert.deepEqual(splitMath('$$\\$$$'), [
    { type: 'math', value: '\\$', display: true },
  ]);

  // Even number of backslashes (LaTeX line break `\\`) does NOT escape closing `$`
  assert.deepEqual(splitMath('$a \\\\$'), [
    { type: 'math', value: 'a \\\\', display: false },
  ]);

  // Escaped \$ around inline math and immediately preceding inline math
  assert.deepEqual(splitMath('\\$5 + $x^2$ = \\$10'), [
    { type: 'text', value: '$5 + ', display: false },
    { type: 'math', value: 'x^2', display: false },
    { type: 'text', value: ' = $10', display: false },
  ]);
  assert.deepEqual(splitMath('\\$$x$'), [
    { type: 'text', value: '$', display: false },
    { type: 'math', value: 'x', display: false },
  ]);

  // Unclosed `$` followed by escaped `\$` stays literal text instead of breaking into math
  assert.deepEqual(splitMath('цена $5 и \\$10'), [
    { type: 'text', value: 'цена $5 и $10', display: false },
  ]);
  assert.equal(hasMath('цена $5 и \\$10'), false);

  // MathText renders unescaped `$` even when there are no math segments
  const MathText = await loadMathTextComponent();
  const plainEscaped = renderToStaticMarkup(React.createElement(MathText, { text: 'Цена \\$5' }));
  assert.equal(plainEscaped, '<span>Цена $5</span>');
});
