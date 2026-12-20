import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import {
  formatMathLabelForKaTeX,
  formatSvgMathPlainText,
  parseSvgMathRuns,
} from '../src/math/diagram-svg/svgMathFormat.ts';
import { estimateTextWidth, rectOverlapArea } from '../src/math/diagram-svg/labelPlacement.ts';
import { placeExploreLabels } from '../src/math/diagram-svg/exploreLabelPlacement.ts';

interface ParsedSvgText {
  rawInner: string;
  plain: string;
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  fontSize: number;
  className: string;
  attrs: string;
}

function extractSvgTexts(html: string): ParsedSvgText[] {
  const out: ParsedSvgText[] = [];
  for (const svgMatch of html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)) {
    const svg = svgMatch[0];
    for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
      const attrs = m[1] ?? '';
      const rawInner = m[2] ?? '';
      const plain = rawInner
        .replace(/<[^>]+>/g, '')
        .replace(/&#x27;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      const anchorRaw = attrs.match(/\btext-anchor="([^"]+)"/)?.[1];
      const anchor: 'start' | 'middle' | 'end' =
        anchorRaw === 'end' || anchorRaw === 'middle' ? anchorRaw : 'start';
      out.push({
        rawInner,
        plain,
        x: Number(attrs.match(/\bx="([^"]+)"/)?.[1] ?? 0),
        y: Number(attrs.match(/\by="([^"]+)"/)?.[1] ?? 0),
        anchor,
        fontSize: Number(attrs.match(/\bfont-size="([^"]+)"/)?.[1] ?? 12),
        className: attrs.match(/\bclass="([^"]+)"/)?.[1] ?? '',
        attrs,
      });
    }
  }
  return out;
}

function approxBox(t: ParsedSvgText) {
  const w = estimateTextWidth(t.plain, t.fontSize);
  const h = t.fontSize * 1.18;
  const descent = t.fontSize * 0.32;
  const x1 = t.anchor === 'start' ? t.x : t.anchor === 'end' ? t.x - w : t.x - w / 2;
  return { x1, y1: t.y + descent - h, x2: x1 + w, y2: t.y + descent };
}

describe('svgMathFormat: pure SVG math label parsing', () => {
  test('converts vectors, Greek letters, operators, fractions, roots, and wrappers cleanly with zero $ or \\', () => {
    expect(parseSvgMathRuns('$\\vec{\\tau}$')).toEqual([{ text: 'τ\u20D7' }]);
    expect(parseSvgMathRuns('$\\overrightarrow{AB}$')).toEqual([{ text: 'AB\u20D7' }]);
    expect(parseSvgMathRuns('$\\vec{u} + \\vec{v}$')).toEqual([{ text: 'u\u20D7 + v\u20D7' }]);
    expect(parseSvgMathRuns('$u\\vec{a}$')).toEqual([{ text: 'ua\u20D7' }]);

    expect(formatSvgMathPlainText('$\\Delta x = 1$')).toBe('Δx = 1');
    expect(formatSvgMathPlainText('$\\alpha + \\beta = 90^\\circ$')).toBe('α + β = 90°');
    expect(formatSvgMathPlainText('$90^\\circ+\\alpha$')).toBe('90°+α');
    expect(formatSvgMathPlainText('$\\pi - \\arcsin a$')).toBe('π − arcsin a');
    expect(formatSvgMathPlainText('$M(\\cos\\alpha; \\sin\\alpha)$')).toBe('M(cos α; sin α)');
    expect(formatSvgMathPlainText('$\\triangle A_1B_1C_1$')).toBe('△A1B1C1');
    expect(formatSvgMathPlainText('$\\angle ABC \\perp \\parallel \\in \\subset \\infty$')).toBe(
      '∠ABC ⊥ ∥ ∈ ⊂ ∞',
    );
    expect(formatSvgMathPlainText('$a \\cdot b \\times c \\pm d \\le e \\ge f \\ne g \\approx h$')).toBe(
      'a · b × c ± d ≤ e ≥ f ≠ g ≈ h',
    );
    expect(formatSvgMathPlainText('$\\frac{1}{2}$')).toBe('1/2');
    expect(formatSvgMathPlainText('$\\frac{a+b}{c+d}$')).toBe('(a+b)/(c+d)');
    expect(formatSvgMathPlainText('$\\sqrt{2}$')).toBe('√2');
    expect(formatSvgMathPlainText('$\\sqrt{x^2 + 1}$')).toBe('√(x2 + 1)');
    expect(formatSvgMathPlainText('$\\mathrm{const} + \\text{шаг}$')).toBe('const + шаг');
    expect(formatSvgMathPlainText('$\\mathbb{R}$')).toBe('ℝ');

    const boldRuns = parseSvgMathRuns('$\\mathbf{v}$');
    expect(boldRuns).toEqual([{ text: 'v', bold: true }]);
  });

  test('parses subscripts and superscripts both inside and outside $...$', () => {
    expect(parseSvgMathRuns('M(x_0; f(x_0))')).toEqual([
      { text: 'M(x' },
      { text: '0', script: 'sub' },
      { text: '; f(x' },
      { text: '0', script: 'sub' },
      { text: '))' },
    ]);

    expect(parseSvgMathRuns('y = x^3 - 3x')).toEqual([
      { text: 'y = x' },
      { text: '3', script: 'sup' },
      { text: ' - 3x' },
    ]);

    expect(parseSvgMathRuns('$x_0^2 + x_{n+1}$')).toEqual([
      { text: 'x' },
      { text: '0', script: 'sub' },
      { text: '2', script: 'sup' },
      { text: ' + x' },
      { text: 'n+1', script: 'sub' },
    ]);

    expect(parseSvgMathRuns('$S_{\\text{осн}}$')).toEqual([
      { text: 'S' },
      { text: 'осн', script: 'sub' },
    ]);

    expect(parseSvgMathRuns('(-1; (-1)^n)')).toEqual([
      { text: '(-1; (-1)' },
      { text: 'n', script: 'sup' },
      { text: ')' },
    ]);

    expect(parseSvgMathRuns('$\\sqrt[3]{x}$')).toEqual([
      { text: '3', script: 'sup' },
      { text: '√x' },
    ]);
  });

  test('never leaks raw $ or \\ on malformed or unknown LaTeX commands', () => {
    const samples = [
      '$\\vec{\\tau}$',
      'M(x_0; f(x_0))',
      '$unclosed \\alpha',
      '$\\unknowncmd + \\left(x\\right)$',
      'Окружность $r$',
      'Сечение ($2r$)',
      '$x^2 + y^2 \\le R^2$',
    ];
    for (const s of samples) {
      const plain = formatSvgMathPlainText(s);
      expect(plain).not.toContain('$');
      expect(plain).not.toContain('\\');
    }
  });
});

describe('formatMathLabelForKaTeX: HTML legend & title auto-math normalization', () => {
  test('wraps ASCII math formulas for KaTeX while preserving Russian prose and existing $...$', () => {
    expect(formatMathLabelForKaTeX('Касательная')).toBe('Касательная');
    expect(formatMathLabelForKaTeX('График $y = x^3$')).toBe('График $y = x^3$');
    expect(formatMathLabelForKaTeX('y = x^3 - 3x')).toBe('$y = x^3 - 3x$');
    expect(formatMathLabelForKaTeX('y = log_2(x)')).toBe('$y = \\log_2(x)$');
    expect(formatMathLabelForKaTeX('y = 2e^(kx)')).toBe('$y = 2e^{kx}$');
    expect(formatMathLabelForKaTeX('y = -b*sqrt(1 - x^2/a^2)')).toBe(
      '$y = -b \\sqrt{1 - x^2/a^2}$',
    );
    expect(formatMathLabelForKaTeX('y = x^2 (x >= 0)')).toBe('$y = x^2$ ($x \\ge 0$)');
    expect(formatMathLabelForKaTeX('y = x^3 (нечётная)')).toBe('$y = x^3$ (нечётная)');
    expect(formatMathLabelForKaTeX('Плотность Exp(0,5): y = 0,5e^(-0,5x)')).toBe(
      'Плотность Exp(0,5): $y = 0{,}5e^{-0{,}5x}$',
    );
    expect(formatMathLabelForKaTeX('Функция y = x^3 - 3x и касательная в точке (1; -2)')).toBe(
      'Функция $y = x^3 - 3x$ и касательная в точке (1; -2)',
    );
    expect(formatMathLabelForKaTeX('Система x^2 + y^2 <= 4, x + y >= 1')).toBe(
      'Система $x^2 + y^2 \\le 4$, $x + y \\ge 1$',
    );

    const katexInputs = [
      'y = x^3 - 3x',
      'y = log_2(x)',
      'y = 2e^(kx)',
      'y = -b*sqrt(1 - x^2/a^2)',
      'F(x) = 1 - e^(-λx)',
      'Плотность f(x) = λe^(-λx)',
      'Графики y = sqrt(x+4) и y = x^2 - 2',
    ];
    for (const raw of katexInputs) {
      const normalized = formatMathLabelForKaTeX(raw);
      const mathSegments = Array.from(normalized.matchAll(/\$([^$]+)\$/g));
      expect(mathSegments.length).toBeGreaterThanOrEqual(1);
      for (const seg of mathSegments) {
        expect(() => katex.renderToString(seg[1], { throwOnError: true, strict: false })).not.toThrow();
      }
    }
  });
});

describe('SvgMathLabel & ExploreBlockView SSR rendering and collision avoidance', () => {
  test('SvgMathLabel renders pure React <tspan> with balanced dy resets, halo, and zero dangerouslySetInnerHTML', async () => {
    const labelSrc = readFileSync(path.resolve('src/math/diagram-svg/SvgMathLabel.tsx'), 'utf8');
    const formatSrc = readFileSync(path.resolve('src/math/diagram-svg/svgMathFormat.ts'), 'utf8');
    expect(labelSrc).not.toContain('dangerouslySetInnerHTML');
    expect(labelSrc).not.toContain('foreignObject');
    expect(formatSrc).not.toContain('dangerouslySetInnerHTML');

    const modPath = ['..', 'src', 'math', 'diagram-svg', 'SvgMathLabel.tsx'].join('/');
    const { SvgMathLabel } = (await import(modPath)) as {
      SvgMathLabel: React.ComponentType<{
        text: string;
        x: number;
        y: number;
        fontSize?: number;
      }>;
    };

    const htmlPoint = renderToStaticMarkup(
      React.createElement(
        'svg',
        null,
        React.createElement(SvgMathLabel, { text: 'M(x_0; f(x_0))', x: 100, y: 100, fontSize: 12 }),
      ),
    );
    expect(htmlPoint).toContain('paint-order="stroke"');
    expect(htmlPoint).toContain('stroke="var(--surface)"');
    expect(htmlPoint).toContain('stroke-width="3.5"');
    expect(htmlPoint).toContain('dy="3.12"');
    expect(htmlPoint).toContain('dy="-3.12"');
    expect(htmlPoint).not.toContain('_0');

    const htmlVec = renderToStaticMarkup(
      React.createElement(
        'svg',
        null,
        React.createElement(SvgMathLabel, { text: '$\\vec{\\tau}$', x: 50, y: 50, fontSize: 12 }),
      ),
    );
    expect(htmlVec).toContain('τ\u20D7');
    expect(htmlVec).toContain('Cambria Math');
    expect(htmlVec).not.toContain('$');
    expect(htmlVec).not.toContain('\\vec');

    // aria-label strips raw $...$ math delimiters
    const modPathAria = ['..', 'src', 'math', 'MathInteractive.tsx'].join('/');
    const { MathInteractive: MIAria } = (await import(modPathAria)) as {
      MathInteractive: React.ComponentType<{ kind: 'explore'; source: string }>;
    };
    const ariaHtml = renderToStaticMarkup(
      React.createElement(MIAria, {
        kind: 'explore',
        source: JSON.stringify({
          title: 'Биномиальное распределение: влияние параметров $n$ и $p$',
          x: [0, 5],
          y: [0, 5],
          sliders: [{ name: 'a', label: '$n$', min: 1, max: 5, step: 1, default: 3 }],
          fns: [{ fn: 'a', label: '$y = a$' }],
        }),
      }),
    );
    expect(ariaHtml).toContain('aria-label="Биномиальное распределение: влияние параметров n и p"');
    expect(ariaHtml).not.toContain('aria-label="Биномиальное распределение: влияние параметров $n$ и $p$"');
  });

  test('ExploreBlockView fixes 11-algebra/03 screenshot bugs: clean math labels, KaTeX legend, and zero overlaps', async () => {
    const modPath = ['..', 'src', 'math', 'MathInteractive.tsx'].join('/');
    const { MathInteractive } = (await import(modPath)) as {
      MathInteractive: React.ComponentType<{ kind: 'explore'; source: string }>;
    };

    const source = JSON.stringify({
      title: 'Исследование касательной к кубической параболе',
      x: [-3, 3],
      y: [-4, 4],
      equalAxis: true,
      sliders: [{ name: 'a', label: 'Абсцисса точки касания $x_0$', min: -2, max: 2, step: 0.1, default: 0.5 }],
      fns: [
        { fn: 'x^3 - 3*x', label: 'y = x^3 - 3x' },
        { fn: '(3*a^2 - 3)*(x - a) + (a^3 - 3*a)', label: 'Касательная', dashed: true },
      ],
      points: [{ x: 'a', y: 'a^3 - 3*a', label: 'M(x_0; f(x_0))' }],
      segments: [
        { x1: 'a', y1: 0, x2: 'a', y2: 'a^3 - 3*a', dashed: true, color: 'muted' },
        { x1: 'a', y1: 'a^3 - 3*a', x2: 'a + 0.5', y2: 'a^3 - 3*a', color: 'teal', label: 'dx' },
        {
          x1: 'a + 0.5',
          y1: 'a^3 - 3*a',
          x2: 'a + 0.5',
          y2: 'a^3 - 3*a + 0.5*(3*a^2 - 3)',
          color: 'green',
          label: 'dy',
        },
      ],
      vectors: [
        {
          x1: 'a',
          y1: 'a^3 - 3*a',
          x2: 'a + 1 / sqrt(1 + (3*a^2 - 3)^2)',
          y2: 'a^3 - 3*a + (3*a^2 - 3) / sqrt(1 + (3*a^2 - 3)^2)',
          color: 'accent',
          label: '$\\vec{\\tau}$',
        },
      ],
    });

    const html = renderToStaticMarkup(React.createElement(MathInteractive, { kind: 'explore', source }));

    // Legend renders y = x^3 - 3x through KaTeX
    const legendMatch = html.match(/<div class="ix-explore-legend">[\s\S]*?<\/div>/);
    expect(legendMatch).not.toBeNull();
    expect(legendMatch?.[0]).toContain('katex');

    // Labels live in top-most .md-diagram__labels layer outside clipPath
    expect(html).toContain('class="md-diagram__labels"');

    const texts = extractSvgTexts(html);
    const labels = texts.filter((t) => t.className.includes('md-diagram__label'));
    expect(labels.length).toBe(4);

    // Zero raw LaTeX/delimiters in SVG <text>
    for (const lbl of labels) {
      expect(lbl.plain).not.toContain('$');
      expect(lbl.plain).not.toContain('\\');
      expect(lbl.plain).not.toContain('_0');
      expect(lbl.attrs).toContain('paint-order="stroke"');
      expect(lbl.attrs).toContain('stroke="var(--surface)"');
    }

    expect(labels.some((l) => l.plain === 'τ\u20D7')).toBe(true);
    expect(labels.some((l) => l.rawInner.includes('<tspan') && l.plain === 'M(x0; f(x0))')).toBe(true);

    // Strict bounds & zero pairwise overlaps
    const boxes = labels.map(approxBox);
    for (const b of boxes) {
      expect(b.x1).toBeGreaterThanOrEqual(47.5);
      expect(b.x2).toBeLessThanOrEqual(474.5);
      expect(b.y1).toBeGreaterThanOrEqual(23.5);
      expect(b.y2).toBeLessThanOrEqual(308.5);
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(rectOverlapArea(boxes[i], boxes[j], 0)).toBe(0);
      }
    }
  });

  test('placeExploreLabels separates short segments, vectors, points, circles, and polygons without overlap', () => {
    const placed = placeExploreLabels({
      plotWidth: 480,
      plotHeight: 320,
      padLeft: 44,
      padRight: 24,
      padTop: 20,
      padBottom: 34,
      axisX: 250,
      axisY: 153,
      xAxisVisible: true,
      yAxisVisible: true,
      xTickLabels: [],
      yTickLabels: [],
      curveSamples: [],
      points: [
        { idx: 0, sx: 250, sy: 153, label: '$O$' },
        { idx: 1, sx: 260, sy: 153, label: '$A_1$' },
      ],
      segments: [{ idx: 0, sx1: 250, sy1: 153, sx2: 260, sy2: 153, label: '$\\Delta x$' }],
      vectors: [{ idx: 0, sx1: 250, sy1: 153, sx2: 262, sy2: 141, label: '$\\vec{v}$' }],
      circles: [{ idx: 0, sx: 250, sy: 153, rx: 45, ry: 45, label: '$R = 1$' }],
      polygons: [
        {
          idx: 0,
          vertices: [
            { sx: 250, sy: 153 },
            { sx: 310, sy: 153 },
            { sx: 280, sy: 100 },
          ],
          label: '$\\triangle OAB$',
        },
      ],
      fontSize: 12,
    });

    const allBoxes = [
      ...placed.points.values(),
      ...placed.segments.values(),
      ...placed.vectors.values(),
      ...placed.circles.values(),
      ...placed.polygons.values(),
    ].map((p) => p.box);

    expect(allBoxes.length).toBe(6);
    for (let i = 0; i < allBoxes.length; i += 1) {
      for (let j = i + 1; j < allBoxes.length; j += 1) {
        expect(rectOverlapArea(allBoxes[i], allBoxes[j], 0)).toBe(0);
      }
    }
  });

  test('PlotSvg, GeometrySvg, NumberLineSvg, and ChartSvg render math labels without raw LaTeX leaks', async () => {
    const modPath = ['..', 'src', 'math', 'MathDiagram.tsx'].join('/');
    const { MathDiagram } = (await import(modPath)) as {
      MathDiagram: React.ComponentType<{
        kind: 'plot' | 'geometry' | 'numberline' | 'chart';
        source: string;
      }>;
    };

    const plotHtml = renderToStaticMarkup(
      React.createElement(MathDiagram, {
        kind: 'plot',
        source: 'title: График функции y = x^3\nx: -3..3\ny: -4..4\nfn: x^3 - 3*x "y = x^3 - 3x"\npoint: (1, -2) "S_1 = -2"',
      }),
    );
    expect(plotHtml).toContain('katex');
    const plotTexts = extractSvgTexts(plotHtml).filter((t) => t.className.includes('md-diagram__label'));
    expect(plotTexts.length).toBe(1);
    expect(plotTexts[0].rawInner).toContain('<tspan');
    expect(plotTexts[0].plain).toBe('S1 = -2');

    const geomHtml = renderToStaticMarkup(
      React.createElement(MathDiagram, {
        kind: 'geometry',
        source: 'point: A 0 0 "$A_1$"\npoint: B 100 0 "$B_1$"\npoint: C 0 80 "$C_1$"\nsegment: A B "$\\vec{a}$"\nangle: B A C "$\\alpha$"',
      }),
    );
    const geomTexts = extractSvgTexts(geomHtml).filter((t) => t.className.includes('md-diagram__label'));
    expect(geomTexts.length).toBe(5);
    for (const t of geomTexts) {
      expect(t.plain).not.toContain('$');
      expect(t.plain).not.toContain('\\');
    }
    expect(geomTexts.some((t) => t.plain === 'a\u20D7')).toBe(true);
    expect(geomTexts.some((t) => t.plain === 'α')).toBe(true);

    const nlHtml = renderToStaticMarkup(
      React.createElement(MathDiagram, {
        kind: 'numberline',
        source: 'range: -3..3\ninterval: (-1, 2] "$x \\in (-1; 2]$"\npoint: 0 "$x_0$"',
      }),
    );
    const nlTexts = extractSvgTexts(nlHtml).filter((t) => t.className.includes('md-diagram__label'));
    expect(nlTexts.some((t) => t.plain === 'x ∈ (−1; 2]')).toBe(true);
    expect(nlTexts.some((t) => t.plain === 'x0' && t.rawInner.includes('<tspan'))).toBe(true);

    const chartHtml = renderToStaticMarkup(
      React.createElement(MathDiagram, {
        kind: 'chart',
        source: 'type: bar\nx-label: Индекс $x_i$\ny-label: Частота $n_i$\nbar: "$A_1$" 5\nbar: "$A_2$" 8',
      }),
    );
    const chartTexts = extractSvgTexts(chartHtml);
    for (const t of chartTexts) {
      expect(t.plain).not.toContain('$');
      expect(t.plain).not.toContain('\\');
    }
    expect(chartTexts.some((t) => t.plain === 'Индекс xi')).toBe(true);
    expect(chartTexts.some((t) => t.plain === 'Частота ni')).toBe(true);
  });
});
