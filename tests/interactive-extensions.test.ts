import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { parseMarkdown } from '../shared/math/markdown.ts';
import {
  INTERACTIVE_KINDS,
  evaluateExploreCircle,
  evaluateExploreGoal,
  evaluateExplorePolygon,
  evaluateExploreReadout,
  evaluateExploreSegment,
  evaluateExploreVector,
  evaluateReactiveCases,
  getDefaultSliderValues,
  isInteractiveKind,
  parseInteractiveBlock,
  parseReactiveBlock,
  parseReactiveTemplate,
  renderReactiveTemplate,
} from '../shared/math/interactive.ts';
import { renderMarkdownToTelegramHtml } from '../server/modules/telegram/markdown.ts';

// ---------------------------------------------------------------------------
// 1. Reactive interactive block (`reactive`)
// ---------------------------------------------------------------------------

describe('reactive interactive block', () => {
  test('registers reactive kind in INTERACTIVE_KINDS and parses markdown fence', () => {
    assert.ok(INTERACTIVE_KINDS.includes('reactive'));
    assert.equal(isInteractiveKind('reactive'), true);

    const md = [
      '## Квадратное уравнение',
      '',
      '```reactive',
      JSON.stringify({
        title: 'Дискриминант',
        sliders: [
          { name: 'a', min: 1, max: 3, step: 1, default: 1 },
          { name: 'b', min: -6, max: 6, step: 1, default: 4 },
          { name: 'c', min: -4, max: 6, step: 1, default: 3 },
        ],
        template: 'При $a={{a}}, b={{b}}, c={{c}}$ получаем $D = {{b^2 - 4*a*c}}$.',
      }),
      '```',
    ].join('\n');

    const blocks = parseMarkdown(md);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[1].type, 'interactive');
    if (blocks[1].type === 'interactive') {
      assert.equal(blocks[1].kind, 'reactive');
    }
  });

  test('interpolates expressions, precision, absolute values, and non-finite results', () => {
    const allowed = new Set(['a', 'b', 'c', 'x']);
    const tpl = parseReactiveTemplate(
      'Сумма: {{a + b}}, частное: {{a / b | 2}}, модуль: {{|x - 2|}}, с точностью: {{|x - 2| / 3 | 3}}, деление на ноль: {{1 / x}}.',
      allowed,
    );
    assert.ok(tpl.ok);
    const out1 = renderReactiveTemplate(tpl.value, { a: 5, b: 2, c: 0, x: -1 });
    assert.equal(
      out1,
      'Сумма: 7, частное: 2.50, модуль: 3, с точностью: 1.000, деление на ноль: -1.',
    );

    const out2 = renderReactiveTemplate(tpl.value, { a: 1, b: 3, c: 0, x: 0 });
    assert.equal(
      out2,
      'Сумма: 4, частное: 0.33, модуль: 2, с точностью: 0.667, деление на ноль: —.',
    );
  });

  test('supports slider named e overriding Euler constant in reactive templates and cases', () => {
    const parsed = parseReactiveBlock(
      JSON.stringify({
        sliders: [{ name: 'e', min: 0, max: 5, step: 1, default: 2 }],
        template: 'Значение параметра: $e = {{e}}$, квадрат: ${{e^2}}$.',
        cases: [{ when: 'e == 2', text: 'Выбрано $e = {{e}}$.', tone: 'ok' }],
      }),
    );
    assert.ok(parsed.ok);
    assert.equal(renderReactiveTemplate(parsed.parsedTemplate, { e: 2 }), 'Значение параметра: $e = 2$, квадрат: $4$.');
    const matched = evaluateReactiveCases(parsed.cases, { e: 2 });
    assert.equal(matched.length, 1);
    assert.equal(matched[0].renderedText, 'Выбрано $e = 2$.');
  });

  test('evaluates conditional cases, readouts, and goal across discriminant thresholds', () => {
    const parsed = parseInteractiveBlock(
      'reactive',
      JSON.stringify({
        title: 'Корни квадратного уравнения',
        prompt: 'Подберите коэффициенты так, чтобы дискриминант стал равен нулю.',
        sliders: [
          { name: 'a', label: '$a$', min: 1, max: 4, step: 1, default: 1 },
          { name: 'b', label: '$b$', min: -6, max: 6, step: 1, default: 4 },
          { name: 'c', label: '$c$', min: -4, max: 6, step: 1, default: 3 },
        ],
        template:
          'Рассмотрим уравнение ${{a}}x^2 + ({{b}})x + ({{c}}) = 0$.\n\n$$D = {{b^2 - 4*a*c}}$$',
        cases: [
          {
            when: 'b^2 - 4*a*c > 0',
            text: 'Два различных корня: $x_1 = {{(-b - sqrt(b^2 - 4*a*c)) / (2*a) | 2}}$, $x_2 = {{(-b + sqrt(b^2 - 4*a*c)) / (2*a) | 2}}$.',
            tone: 'ok',
          },
          {
            when: 'b^2 - 4*a*c == 0',
            text: 'Единственный корень: $x = {{-b / (2*a) | 2}}$.',
            tone: 'neutral',
          },
          {
            when: 'b^2 - 4*a*c < 0',
            text: 'Дискриминант $D = {{b^2 - 4*a*c}} < 0$, действительных корней нет.',
            tone: 'warn',
          },
        ],
        readouts: [{ label: '$D$', expr: 'b^2 - 4*a*c', precision: 0 }],
        goal: {
          prompt: 'Получите ровно один корень ($D = 0$).',
          condition: 'b^2 - 4*a*c == 0',
          explain: 'При $D = 0$ квадратное уравнение имеет единственный корень.',
        },
      }),
    );

    assert.ok(parsed.ok && parsed.kind === 'reactive');
    const defaults = getDefaultSliderValues(parsed.sliders);
    assert.deepEqual(defaults, { a: 1, b: 4, c: 3 });

    // D = 4 > 0
    assert.equal(
      renderReactiveTemplate(parsed.parsedTemplate, defaults),
      'Рассмотрим уравнение $1x^2 + (4)x + (3) = 0$.\n\n$$D = 4$$',
    );
    assert.equal(evaluateExploreReadout(parsed.readouts[0], defaults), 4);
    assert.equal(evaluateExploreGoal(parsed.goal!, defaults), false);
    const posCases = evaluateReactiveCases(parsed.cases, defaults);
    assert.equal(posCases.length, 1);
    assert.equal(posCases[0].caseSpec.tone, 'ok');
    assert.equal(posCases[0].renderedText, 'Два различных корня: $x_1 = -3.00$, $x_2 = -1.00$.');

    // D = 0
    const zeroScope = { a: 1, b: 4, c: 4 };
    assert.equal(evaluateExploreGoal(parsed.goal!, zeroScope), true);
    const zeroCases = evaluateReactiveCases(parsed.cases, zeroScope);
    assert.equal(zeroCases.length, 1);
    assert.equal(zeroCases[0].caseSpec.tone, 'neutral');
    assert.equal(zeroCases[0].renderedText, 'Единственный корень: $x = -2.00$.');

    // D = -4 < 0
    const negScope = { a: 1, b: 2, c: 2 };
    assert.equal(evaluateExploreGoal(parsed.goal!, negScope), false);
    const negCases = evaluateReactiveCases(parsed.cases, negScope);
    assert.equal(negCases.length, 1);
    assert.equal(negCases[0].caseSpec.tone, 'warn');
    assert.equal(negCases[0].renderedText, 'Дискриминант $D = -4 < 0$, действительных корней нет.');
  });

  test('parses YAML-mini reactive block and renders clean Telegram HTML', () => {
    const yamlSource = [
      'title: Площадь круга',
      'sliders:',
      '  - name: r',
      '    min: 1',
      '    max: 10',
      '    step: 1',
      '    default: 3',
      'template: "При радиусе $r = {{r}}$ площадь равна $S = {{pi * r^2 | 2}}$."',
      'cases:',
      '  - when: r >= 5',
      '    text: "Большой круг: диаметр ${{2*r}}$."',
      '    tone: ok',
      '  - when: r < 5',
      '    text: "Малый круг: диаметр ${{2*r}}$."',
      '    tone: neutral',
    ].join('\n');

    const parsed = parseInteractiveBlock('reactive', yamlSource);
    assert.ok(parsed.ok && parsed.kind === 'reactive');
    assert.equal(parsed.title, 'Площадь круга');
    assert.equal(
      renderReactiveTemplate(parsed.parsedTemplate, { r: 3 }),
      'При радиусе $r = 3$ площадь равна $S = 28.27$.',
    );
    assert.equal(evaluateReactiveCases(parsed.cases, { r: 3 })[0].renderedText, 'Малый круг: диаметр $6$.');
    assert.equal(evaluateReactiveCases(parsed.cases, { r: 6 })[0].renderedText, 'Большой круг: диаметр $12$.');

    const tgHtml = renderMarkdownToTelegramHtml(`\`\`\`reactive\n${yamlSource}\n\`\`\``);
    assert.ok(tgHtml.includes('Модель'));
    assert.ok(tgHtml.includes('28.27'));
  });

  test('rejects invalid reactive blocks, malformed placeholders, unknown variables, and bad tones', () => {
    const baseSliders = [{ name: 'a', min: 1, max: 5, default: 2 }];

    // Missing template
    assert.equal(parseReactiveBlock(JSON.stringify({ sliders: baseSliders })).ok, false);
    // Unclosed placeholder
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: 'Значение {{a + 1' })).ok,
      false,
    );
    // Empty placeholder
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: 'Значение {{   }}' })).ok,
      false,
    );
    // Nested placeholder
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: 'Значение {{ {{a}} }}' })).ok,
      false,
    );
    // Invalid expression syntax in placeholder
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: '{{a + * 2}}' })).ok,
      false,
    );
    // Unknown variable in template
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: '{{a + b}}' })).ok,
      false,
    );
    // Invalid precision (out of range & non-integer)
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: '{{a | 9}}' })).ok,
      false,
    );
    assert.equal(
      parseReactiveBlock(JSON.stringify({ sliders: baseSliders, template: '{{a | abc}}' })).ok,
      false,
    );
    // Unknown variable in case condition
    assert.equal(
      parseReactiveBlock(
        JSON.stringify({
          sliders: baseSliders,
          template: '{{a}}',
          cases: [{ when: 'b > 0', text: 'ok' }],
        }),
      ).ok,
      false,
    );
    // Unknown variable in case text
    assert.equal(
      parseReactiveBlock(
        JSON.stringify({
          sliders: baseSliders,
          template: '{{a}}',
          cases: [{ when: 'a > 0', text: '{{b}}' }],
        }),
      ).ok,
      false,
    );
    // Invalid tone
    assert.equal(
      parseReactiveBlock(
        JSON.stringify({
          sliders: baseSliders,
          template: '{{a}}',
          cases: [{ when: 'a > 0', text: '{{a}}', tone: 'danger' }],
        }),
      ).ok,
      false,
    );
    // Missing comparison operator in case condition
    assert.equal(
      parseReactiveBlock(
        JSON.stringify({
          sliders: baseSliders,
          template: '{{a}}',
          cases: [{ when: 'a + 1', text: '{{a}}' }],
        }),
      ).ok,
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Declarative Interactive Geometry Primitives inside `explore`
// ---------------------------------------------------------------------------

describe('explore geometry primitives', () => {
  test('parses and evaluates segments, vectors, circles, and polygons without fns', () => {
    const parsed = parseInteractiveBlock(
      'explore',
      JSON.stringify({
        title: 'Прямоугольный треугольник и описанная окружность',
        x: [-1, 7],
        y: [-1, 7],
        sliders: [
          { name: 'a', min: 1, max: 6, step: 1, default: 3 },
          { name: 'b', min: 1, max: 6, step: 1, default: 4 },
        ],
        polygons: [
          {
            vertices: [
              { x: 0, y: 0 },
              { x: 'a', y: 0 },
              [0, 'b'],
            ],
            label: 'ABC',
            color: 'accent',
            fill: true,
          },
        ],
        circles: [
          {
            cx: 'a / 2',
            cy: 'b / 2',
            r: 'sqrt(a^2 + b^2) / 2',
            label: 'R',
            dashed: true,
            color: '#2d6a4f',
          },
        ],
        segments: [
          {
            x1: 0,
            y1: 0,
            x2: 'a / 2',
            y2: 'b / 2',
            label: 'm',
            dashed: true,
            color: 'warn',
          },
        ],
        vectors: [
          {
            x1: 0,
            y1: 0,
            x2: 'a',
            y2: 'b',
            label: 'v',
            color: '#b3261e',
          },
        ],
        readouts: [{ label: 'Гипотенуза', expr: 'sqrt(a^2 + b^2)', precision: 2 }],
      }),
    );

    assert.ok(parsed.ok && parsed.kind === 'explore');
    assert.equal(parsed.hasPlot, true);
    assert.equal(parsed.equalAxis, true);
    assert.equal(parsed.polygons.length, 1);
    assert.equal(parsed.circles.length, 1);
    assert.equal(parsed.segments.length, 1);
    assert.equal(parsed.vectors.length, 1);

    assert.equal(parsed.polygons[0].color, '#1f4fd8');
    assert.equal(parsed.polygons[0].fill, true);
    assert.equal(parsed.circles[0].dashed, true);
    assert.equal(parsed.segments[0].color, '#8a5300');

    const scope = { a: 3, b: 4 };
    const poly = evaluateExplorePolygon(parsed.polygons[0], scope);
    assert.deepEqual(poly, [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 0, y: 4 },
    ]);

    const circ = evaluateExploreCircle(parsed.circles[0], scope);
    assert.ok(circ);
    assert.equal(circ.cx, 1.5);
    assert.equal(circ.cy, 2);
    assert.equal(circ.r, 2.5);

    const seg = evaluateExploreSegment(parsed.segments[0], scope);
    assert.deepEqual(seg, { x1: 0, y1: 0, x2: 1.5, y2: 2 });

    const vec = evaluateExploreVector(parsed.vectors[0], scope);
    assert.deepEqual(vec, { x1: 0, y1: 0, x2: 3, y2: 4 });
  });

  test('equalAxis defaults cleanly and respects explicit overrides', () => {
    // Geometry + fns -> equalAxis defaults to false
    const mixed = parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'k', min: 1, max: 3, default: 1 }],
        fns: [{ fn: 'k * x' }],
        segments: [{ x1: 0, y1: 0, x2: 2, y2: '2*k' }],
      }),
    );
    assert.ok(mixed.ok && mixed.kind === 'explore');
    assert.equal(mixed.equalAxis, false);

    // Explicit equalAxis: true with fns
    const mixedForced = parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'k', min: 1, max: 3, default: 1 }],
        fns: [{ fn: 'k * x' }],
        segments: [{ x1: 0, y1: 0, x2: 2, y2: '2*k' }],
        equalAxis: true,
      }),
    );
    assert.ok(mixedForced.ok && mixedForced.kind === 'explore');
    assert.equal(mixedForced.equalAxis, true);

    // Explicit equalAxis: false on geometry-only block
    const geomUnforced = parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'r', min: 1, max: 4, default: 2 }],
        circles: [{ cx: 0, cy: 0, r: 'r' }],
        equalAxis: false,
      }),
    );
    assert.ok(geomUnforced.ok && geomUnforced.kind === 'explore');
    assert.equal(geomUnforced.equalAxis, false);
  });

  test('allows slider named x in geometry-only explore and handles degenerate circle/polygon', () => {
    const parsed = parseInteractiveBlock(
      'explore',
      JSON.stringify({
        sliders: [{ name: 'x', min: -2, max: 4, step: 1, default: 2 }],
        circles: [{ cx: 0, cy: 0, r: 'x' }],
        polygons: [
          {
            vertices: [
              [0, 0],
              ['1 / x', 0],
              [0, 2],
            ],
          },
        ],
      }),
    );
    assert.ok(parsed.ok && parsed.kind === 'explore');
    assert.equal(parsed.hasPlot, true);

    // Radius <= 0 -> null
    assert.equal(evaluateExploreCircle(parsed.circles[0], { x: 0 }), null);
    assert.equal(evaluateExploreCircle(parsed.circles[0], { x: -1 }), null);
    assert.deepEqual(evaluateExploreCircle(parsed.circles[0], { x: 2 }), { cx: 0, cy: 0, r: 2 });

    // Non-finite vertex (1 / 0) -> null
    assert.equal(evaluateExplorePolygon(parsed.polygons[0], { x: 0 }), null);
    assert.deepEqual(evaluateExplorePolygon(parsed.polygons[0], { x: 2 }), [
      { x: 0, y: 0 },
      { x: 0.5, y: 0 },
      { x: 0, y: 2 },
    ]);
  });

  test('parses YAML-mini explore block with vectors and segments', () => {
    const yaml = [
      'title: Сложение векторов',
      'x: [-1, 8]',
      'y: [-1, 8]',
      'sliders:',
      '  - name: a',
      '    min: 1',
      '    max: 5',
      '    default: 3',
      '  - name: b',
      '    min: 1',
      '    max: 5',
      '    default: 2',
      'vectors:',
      '  - x1: 0',
      '    y1: 0',
      '    x2: a',
      '    y2: 0',
      '    label: a',
      '  - x1: a',
      '    y1: 0',
      '    x2: a',
      '    y2: b',
      '    label: b',
      '  - x1: 0',
      '    y1: 0',
      '    x2: a',
      '    y2: b',
      '    color: success',
    ].join('\n');

    const parsed = parseInteractiveBlock('explore', yaml);
    assert.ok(parsed.ok && parsed.kind === 'explore');
    assert.equal(parsed.hasPlot, true);
    assert.equal(parsed.equalAxis, true);
    assert.equal(parsed.vectors.length, 3);
    assert.equal(parsed.vectors[2].color, '#2d6a4f');
    assert.deepEqual(evaluateExploreVector(parsed.vectors[2], { a: 4, b: 3 }), {
      x1: 0,
      y1: 0,
      x2: 4,
      y2: 3,
    });
  });

  test('rejects invalid geometry primitives, unknown variables, bad colors, and invalid equalAxis', () => {
    const sliders = [{ name: 'a', min: 1, max: 5, default: 2 }];

    // Unknown var in segment
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({ sliders, segments: [{ x1: 0, y1: 0, x2: 'b', y2: 1 }] }),
      ).ok,
      false,
    );
    // Unknown var in vector
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({ sliders, vectors: [{ x1: 0, y1: 0, x2: 'a', y2: 'c' }] }),
      ).ok,
      false,
    );
    // Unknown var in circle
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({ sliders, circles: [{ cx: 0, cy: 0, r: 'k' }] }),
      ).ok,
      false,
    );
    // Polygon with < 3 vertices
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({
          sliders,
          polygons: [{ vertices: [{ x: 0, y: 0 }, { x: 'a', y: 0 }] }],
        }),
      ).ok,
      false,
    );
    // Invalid color
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({
          sliders,
          segments: [{ x1: 0, y1: 0, x2: 'a', y2: 0, color: 'javascript:alert(1)' }],
        }),
      ).ok,
      false,
    );
    // Invalid equalAxis type
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({
          sliders,
          circles: [{ cx: 0, cy: 0, r: 'a' }],
          equalAxis: 'yes',
        }),
      ).ok,
      false,
    );
    // Non-boolean fill
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({
          sliders,
          circles: [{ cx: 0, cy: 0, r: 'a', fill: 'true' }],
        }),
      ).ok,
      false,
    );
    // Invalid syntax in geometry expr
    assert.equal(
      parseInteractiveBlock(
        'explore',
        JSON.stringify({
          sliders,
          segments: [{ x1: 0, y1: 0, x2: 'a + * 2', y2: 0 }],
        }),
      ).ok,
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// 3. SSR rendering checks for ReactiveBlockView & geometry ExploreBlockView
// ---------------------------------------------------------------------------

describe('SSR rendering of reactive and geometry explore widgets', () => {
  test('renders reactive block with KaTeX, matching case, readouts, sliders, goal, and error fallback', async () => {
    const React = await import('react');
    const { prerender } = await import('react-dom/static');
    const interactiveComponentPath = ['..', 'src', 'math', 'MathInteractive.tsx'].join('/');
    const { MathInteractive } = (await import(interactiveComponentPath)) as {
      MathInteractive: React.ComponentType<{
        kind: 'reactive' | 'explore';
        source: string;
      }>;
    };

    const validSource = JSON.stringify({
      title: 'Дискриминант',
      prompt: 'Двигайте ползунки и наблюдайте за формулой.',
      sliders: [
        { name: 'a', min: 1, max: 3, step: 1, default: 1 },
        { name: 'b', min: -4, max: 4, step: 1, default: 2 },
        { name: 'c', min: -4, max: 4, step: 1, default: 2 },
      ],
      template: 'Коэффициенты: $a={{a}}$, $b={{b}}$, $c={{c}}$.\n\n$$D = {{b^2 - 4*a*c}}$$',
      cases: [
        { when: 'b^2 - 4*a*c > 0', text: 'Два корня.', tone: 'ok' },
        { when: 'b^2 - 4*a*c < 0', text: 'Корней нет ($D = {{b^2 - 4*a*c}}$).', tone: 'warn' },
      ],
      readouts: [{ label: '$D$', expr: 'b^2 - 4*a*c' }],
      goal: { prompt: 'Сделайте $D = 0$.', condition: 'b^2 - 4*a*c == 0' },
    });

    const { prelude } = await prerender(
      React.createElement(MathInteractive, { kind: 'reactive', source: validSource }),
    );
    const html = (await new Response(prelude).text()).replace(/<!--\s*-->/g, '');

    assert.ok(html.includes('Модель'));
    assert.ok(html.includes('Дискриминант'));
    assert.ok(html.includes('ix-reactive-output'));
    assert.ok(html.includes('ix-reactive-formula'));
    assert.ok(html.includes('ix-callout--warn'));
    assert.ok(html.includes('Корней нет'));
    assert.ok(html.includes('katex'));
    assert.ok(html.includes('type="range"'));
    assert.ok(html.includes('Сбросить'));

    // Malformed reactive block renders calm error card
    const { prelude: errPrelude } = await prerender(
      React.createElement(MathInteractive, { kind: 'reactive', source: '{"sliders":[]}' }),
    );
    const errHtml = (await new Response(errPrelude).text()).replace(/<!--\s*-->/g, '');
    assert.ok(errHtml.includes('ix-card--error'));
  });

  test('renders geometry-only explore block SVG with polygons, circles, segments, and vectors', async () => {
    const React = await import('react');
    const { prerender } = await import('react-dom/static');
    const interactiveComponentPath = ['..', 'src', 'math', 'MathInteractive.tsx'].join('/');
    const { MathInteractive } = (await import(interactiveComponentPath)) as {
      MathInteractive: React.ComponentType<{
        kind: 'reactive' | 'explore';
        source: string;
      }>;
    };

    const geomSource = JSON.stringify({
      title: 'Треугольник и вектор',
      x: [-1, 6],
      y: [-1, 6],
      sliders: [{ name: 'a', min: 1, max: 5, step: 1, default: 3 }],
      polygons: [
        {
          vertices: [
            [0, 0],
            ['a', 0],
            [0, 4],
          ],
          label: 'ABC',
          fill: true,
        },
      ],
      circles: [{ cx: 'a / 2', cy: 2, r: 'sqrt(a^2 + 16) / 2', label: 'O', dashed: true }],
      segments: [{ x1: 0, y1: 0, x2: 'a', y2: 4, label: 'd' }],
      vectors: [{ x1: 0, y1: 0, x2: 'a', y2: 4, label: 'v', color: 'success' }],
    });

    const { prelude } = await prerender(
      React.createElement(MathInteractive, { kind: 'explore', source: geomSource }),
    );
    const html = (await new Response(prelude).text()).replace(/<!--\s*-->/g, '');

    assert.ok(html.includes('ix-explore-svg'));
    assert.ok(html.includes('<polygon'));
    assert.ok(html.includes('<ellipse'));
    assert.ok(html.includes('<line'));
    assert.ok(html.includes('vec-arrow-0'));
    assert.ok(html.includes('ABC'));
    assert.ok(html.includes('Исследуй модель'));
  });
});
