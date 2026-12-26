import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  isQuestionGroup,
  sanitizeHomework,
  validateHomework,
  type HomeworkData,
} from '../lib.ts';
import { validateBankItem } from '../scripts/bank/validate.ts';
import { BankQuestionSchema } from '../shared/contracts/bank.ts';
import { QuestionVisualSchema } from '../shared/contracts/homework.ts';
import {
  isDiagramKind,
  parseChartDiagram,
  parseDiagram,
  parseGeometryDiagram,
  parseNumberLineDiagram,
  parsePlotDiagram,
  type DiagramKind,
} from '../shared/math/diagram.ts';
import { parseMarkdown } from '../shared/math/markdown.ts';
import type { QuestionVisual } from '../lib.ts';

async function loadMathDiagramComponent(): Promise<
  React.ComponentType<{ kind: DiagramKind; source: string }>
> {
  const modPath = '../src/math/MathDiagram.tsx';
  const mod = (await import(modPath)) as {
    MathDiagram: React.ComponentType<{ kind: DiagramKind; source: string }>;
  };
  return mod.MathDiagram;
}

interface VisualDraftShape {
  kind: '' | 'plot' | 'geometry' | 'numberline' | 'chart' | 'image';
  spec: string;
  url: string;
  alt: string;
  caption: string;
}

async function loadVisualDraftHelpers(): Promise<{
  visualToDraft: (visual?: QuestionVisual | null) => VisualDraftShape;
  previewVisualFromDraft: (draft: VisualDraftShape) => QuestionVisual | null;
  draftToVisual: (
    draft: VisualDraftShape,
  ) => { ok: true; visual: QuestionVisual | undefined } | { ok: false; error: string };
}> {
  const modPath = '../src/math/QuestionVisualBlock.tsx';
  const mod = (await import(modPath)) as {
    visualToDraft: (visual?: QuestionVisual | null) => VisualDraftShape;
    previewVisualFromDraft: (draft: VisualDraftShape) => QuestionVisual | null;
    draftToVisual: (
      draft: VisualDraftShape,
    ) => { ok: true; visual: QuestionVisual | undefined } | { ok: false; error: string };
  };
  return mod;
}

describe('Geometry DSL enhancements (grid, ticks, arrow, polygon fill, dashed circle)', () => {
  test('parses grid, segment ticks/arrow, polygon fill, and dashed circle cleanly', () => {
    const spec = [
      'title: Треугольник на клетчатой бумаге',
      'grid: 1',
      'point: A 1 1',
      'point: B 5 1',
      'point: C 3 4',
      'point: O 3 2',
      'polygon: A B C fill',
      'segment: A B ticks=2 "a"',
      'segment: A C ticks=1 arrow "v"',
      'segment: B C dashed ticks=3',
      'circle: O 1.5 dashed "r"',
    ].join('\n');

    const parsed = parseGeometryDiagram(spec);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.grid).toBe(1);
    // Triangle (x: 1..5, y: 1..4) + circle at (3, 2) r=1.5 (y: 0.5..3.5) -> snapped to whole grid cells + 1-cell pad
    expect(parsed.viewBox).toEqual([0, -1, 6, 6]);
    expect(parsed.polygons).toHaveLength(1);
    expect(parsed.polygons[0].fill).toBe(true);
    expect(parsed.polygons[0].vertices).toEqual(['A', 'B', 'C']);

    expect(parsed.segments).toHaveLength(3);
    expect(parsed.segments[0]).toMatchObject({ from: 'A', to: 'B', ticks: 2, label: 'a' });
    expect(parsed.segments[1]).toMatchObject({
      from: 'A',
      to: 'C',
      ticks: 1,
      arrow: true,
      label: 'v',
    });
    expect(parsed.segments[2]).toMatchObject({
      from: 'B',
      to: 'C',
      dashed: true,
      ticks: 3,
    });

    expect(parsed.circles).toHaveLength(1);
    expect(parsed.circles[0]).toMatchObject({
      centerName: 'O',
      cx: 3,
      cy: 2,
      r: 1.5,
      dashed: true,
      label: 'r',
    });
  });

  test('supports grid: true, grid: 0.5, vector alias, and JSON geometry enhancements', () => {
    const gTrue = parseGeometryDiagram('grid: true\npoint: A 0 0\npoint: B 2 0\nvector: A B "a"');
    expect(gTrue.ok).toBe(true);
    if (gTrue.ok) {
      expect(gTrue.grid).toBe(1);
      expect(gTrue.segments[0].arrow).toBe(true);
    }

    const gHalf = parseGeometryDiagram('grid: 0.5\npoint: A 0 0\npoint: B 1.5 1');
    expect(gHalf.ok).toBe(true);
    if (gHalf.ok) {
      expect(gHalf.grid).toBe(0.5);
    }

    const gJson = parseGeometryDiagram(
      JSON.stringify({
        grid: 0.5,
        points: [
          { name: 'A', x: 0, y: 0 },
          { name: 'B', x: 3, y: 0 },
          { name: 'C', x: 0, y: 2 },
        ],
        polygons: [{ vertices: ['A', 'B', 'C'], fill: true }],
        segments: [{ from: 'A', to: 'B', ticks: 2, arrow: true }],
        circles: [{ cx: 1, cy: 1, r: 0.5, dashed: true }],
      }),
    );
    expect(gJson.ok).toBe(true);
    if (gJson.ok) {
      expect(gJson.grid).toBe(0.5);
      expect(gJson.polygons[0].fill).toBe(true);
      expect(gJson.segments[0].ticks).toBe(2);
      expect(gJson.segments[0].arrow).toBe(true);
      expect(gJson.circles[0].dashed).toBe(true);
    }
  });

  test('rejects invalid grid, segment modifiers, and unknown keys in plot/geometry calmly', () => {
    expect(parseGeometryDiagram('grid: -1\npoint: A 0 0').ok).toBe(false);
    expect(parseGeometryDiagram('grid: nope\npoint: A 0 0').ok).toBe(false);
    expect(parseGeometryDiagram('point: A 0 0\npoint: B 1 0\nsegment: A B ticks=4').ok).toBe(false);
    expect(parseGeometryDiagram('point: A 0 0\npoint: B 1 0\nsegment: A B ticks=0').ok).toBe(false);
    expect(parseGeometryDiagram('point: A 0 0\npoint: B 1 0\nsegment: A B unknownmod').ok).toBe(false);
    // Regression: unknown keys leaked into plot/geometry spec (e.g. `segment:` in plot, `alt:` in geometry) MUST fail
    expect(parseGeometryDiagram('point: A 0 0\nalt: leaked field').ok).toBe(false);
    expect(
      parseDiagram('plot', 'x: 0..9\ny: 0..7\npoint: (2, 4) "A"\nsegment: (2, 4) (8, 6) arrow').ok,
    ).toBe(false);
  });

  test('renders pure React SVG for grid, ticks, arrow, polygon fill, and dashed circle', async () => {
    const MathDiagram = await loadMathDiagramComponent();
    const spec = [
      'grid: 1',
      'point: A 1 1',
      'point: B 5 1',
      'point: C 3 4',
      'polygon: A B C fill',
      'segment: A B ticks=2',
      'segment: A C arrow',
      'circle: 3 2 1 dashed',
    ].join('\n');
    const html = renderToStaticMarkup(
      React.createElement(MathDiagram, { kind: 'geometry', source: spec }),
    );

    expect(html).toContain('md-diagram__svg--geometry');
    expect(html).toContain('md-diagram__grid');
    expect(html).toContain('rgba(var(--accent-rgb), 0.08)');
    expect(html).toContain('md-diagram__arrow');
    expect(html.match(/md-diagram__seg-tick/g)?.length).toBe(2);
    expect(html).toContain('stroke-dasharray');
    expect(html).not.toContain('<linearGradient');
    expect(html).not.toContain('<radialGradient');
  });
});

describe('Number line DSL (kind: numberline)', () => {
  test('parses range, explicit/nice ticks, open/closed points, and finite/infinite intervals', () => {
    const spec = [
      'title: Решение неравенства $x \\le 2$',
      'range: -5..5',
      'ticks: -4, -2, 0, 2, 4',
      'interval: (-inf..2]',
      'interval: [1..4) "B"',
      'point: -1 open "A"',
      'point: 3 closed "C"',
    ].join('\n');

    const parsed = parseDiagram('numberline', spec);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.kind !== 'numberline') return;

    expect(parsed.title).toBe('Решение неравенства $x \\le 2$');
    expect(parsed.range).toEqual([-5, 5]);
    expect(parsed.ticks).toEqual([-4, -2, 0, 2, 4]);
    expect(parsed.intervals).toEqual([
      { from: null, to: 2, fromOpen: true, toOpen: false },
      { from: 1, to: 4, fromOpen: false, toOpen: true, label: 'B' },
    ]);
    expect(parsed.points).toEqual([
      { x: -1, open: true, label: 'A' },
      { x: 3, open: false, label: 'C' },
    ]);
  });

  test('supports auto-range, unicode infinities, semicolons, decimal commas, and JSON specs', () => {
    const auto = parseNumberLineDiagram('interval: (-2; 3,5]\npoint: 0 open');
    expect(auto.ok).toBe(true);
    if (auto.ok) {
      expect(auto.range[0]).toBeLessThan(-2);
      expect(auto.range[1]).toBeGreaterThan(3.5);
      expect(auto.ticks.length).toBeGreaterThan(0);
      expect(auto.intervals[0]).toEqual({ from: -2, to: 3.5, fromOpen: true, toOpen: false });
    }

    const allReals = parseNumberLineDiagram('interval: (-∞..+∞)');
    expect(allReals.ok).toBe(true);
    if (allReals.ok) {
      expect(allReals.range).toEqual([-5, 5]);
      expect(allReals.intervals[0]).toEqual({ from: null, to: null, fromOpen: true, toOpen: true });
    }

    const fromJson = parseNumberLineDiagram(
      JSON.stringify({
        title: 'JSON прямая',
        range: [-3, 6],
        points: [{ x: 2, open: true, label: 'M' }],
        intervals: ['[0..+inf)'],
      }),
    );
    expect(fromJson.ok).toBe(true);
    if (fromJson.ok) {
      expect(fromJson.points[0]).toEqual({ x: 2, open: true, label: 'M' });
      expect(fromJson.intervals[0]).toEqual({ from: 0, to: null, fromOpen: false, toOpen: true });
    }
  });

  test('rejects invalid numberline ranges, closed infinities, inverted intervals, and unknown keys', () => {
    const badSpecs = [
      '',
      'title: Только заголовок',
      'range: 5..-5',
      'range: 2..2',
      'range: abc..5',
      'interval: [-inf..2]',
      'interval: [1..+inf]',
      'interval: (+inf..2]',
      'interval: [2..-inf)',
      'interval: [4..1]',
      'interval: (2..2)',
      'interval: 1..4',
      'point: 2 triangle "A"',
      'point: notnum open',
      'ticks: a, b, c',
      'unknown: 123',
      'bare line without colon',
    ];
    for (const bad of badSpecs) {
      const res = parseNumberLineDiagram(bad);
      expect(res.ok).toBe(false);
    }
  });

  test('renders pure React SVG for numberline with hatch pattern, infinity arrow, and open/closed circles', async () => {
    const MathDiagram = await loadMathDiagramComponent();
    const spec = [
      'title: Числовой луч',
      'range: -4..6',
      'interval: (-inf..2]',
      'point: 4 open "D"',
    ].join('\n');
    const html = renderToStaticMarkup(
      React.createElement(MathDiagram, { kind: 'numberline', source: spec }),
    );

    expect(html).toContain('md-diagram__svg--numberline');
    expect(html).toContain('<pattern');
    expect(html).toContain('nl-hatch');
    expect(html).toContain('fill="var(--surface)"');
    expect(html).toContain('fill="var(--accent)"');
    expect(html).toContain('Числовой луч');
  });
});

describe('Chart DSL (kind: chart — bar & line)', () => {
  test('parses bar chart with explicit y-range, labels, and values', () => {
    const spec = [
      'title: Количество осадков',
      'chart: bar',
      'x-label: Месяц',
      'y-label: Осадки, мм',
      'y-range: 0..25',
      'values: true',
      'bar: "Янв", 12',
      'bar: "Фев", 18',
      'bar: "Мар", 15,5',
    ].join('\n');

    const parsed = parseDiagram('chart', spec);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.kind !== 'chart') return;

    expect(parsed.chartType).toBe('bar');
    expect(parsed.title).toBe('Количество осадков');
    expect(parsed.xLabel).toBe('Месяц');
    expect(parsed.yLabel).toBe('Осадки, мм');
    expect(parsed.yRange).toEqual([0, 25]);
    expect(parsed.showValues).toBe(true);
    expect(parsed.items).toEqual([
      { label: 'Янв', value: 12 },
      { label: 'Фев', value: 18 },
      { label: 'Мар', value: 15.5 },
    ]);
  });

  test('parses line chart with auto-range, tuple data syntax, and JSON specs', () => {
    const lineSpec = [
      'chart: line',
      'values: true',
      'point: "Пн", 5',
      'point: "Вт", 9',
      'point: "Ср", 7',
      'point: "Чт", 12',
    ].join('\n');

    const parsed = parseChartDiagram(lineSpec);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.chartType).toBe('line');
      expect(parsed.yRange[0]).toBeLessThanOrEqual(5);
      expect(parsed.yRange[1]).toBeGreaterThanOrEqual(12);
      expect(parsed.yTicks.length).toBeGreaterThan(0);
    }

    const tupleSpec = 'data: ("Янв", 12), ("Фев", 18), ("Мар", 9)';
    const tuples = parseChartDiagram(tupleSpec);
    expect(tuples.ok).toBe(true);
    if (tuples.ok) {
      expect(tuples.chartType).toBe('bar');
      expect(tuples.items).toHaveLength(3);
      expect(tuples.yRange[0]).toBe(0);
      expect(tuples.yRange[1]).toBeGreaterThanOrEqual(18);
    }

    const jsonChart = parseChartDiagram(
      JSON.stringify({
        chart: 'line',
        title: 'Температура',
        values: true,
        data: [
          { label: '08:00', value: -3 },
          { label: '12:00', value: 4 },
          { label: '16:00', value: 6 },
        ],
      }),
    );
    expect(jsonChart.ok).toBe(true);
    if (jsonChart.ok) {
      expect(jsonChart.yRange[0]).toBeLessThan(-3);
      expect(jsonChart.yRange[1]).toBeGreaterThan(6);
    }
  });

  test('rejects invalid chart specs calmly', () => {
    const badSpecs = [
      '',
      'title: Пустая диаграмма',
      'chart: pie\nbar: "А", 10',
      'y-range: 20..0\nbar: "А", 10',
      'values: maybe\nbar: "А", 10',
      'bar: "А", notnum',
      'data: ("А", 10',
      'unknown: 1\nbar: "А", 10',
    ];
    for (const bad of badSpecs) {
      expect(parseChartDiagram(bad).ok).toBe(false);
    }
  });

  test('renders pure React SVG for bar and line charts without gradients', async () => {
    const MathDiagram = await loadMathDiagramComponent();
    const barHtml = renderToStaticMarkup(
      React.createElement(MathDiagram, {
        kind: 'chart',
        source: 'title: Баллы\nvalues: true\nbar: "А", 10\nbar: "Б", 14',
      }),
    );
    expect(barHtml).toContain('md-diagram__svg--chart');
    expect(barHtml).toContain('fill="var(--accent)"');
    expect(barHtml).toContain('>10<');
    expect(barHtml).toContain('>14<');
    expect(barHtml).not.toContain('Gradient');

    const lineHtml = renderToStaticMarkup(
      React.createElement(MathDiagram, {
        kind: 'chart',
        source: 'chart: line\nx-label: День\ny-label: Градусы\npoint: "Пн", 5\npoint: "Вт", 8',
      }),
    );
    expect(lineHtml).toContain('<polyline');
    expect(lineHtml).toContain('День');
    expect(lineHtml).toContain('Градусы');
  });
});

describe('Cross-stack wiring (markdown, lib.ts, contracts, QuestionVisualBlock, bank validate)', () => {
  test('isDiagramKind and markdown parser recognize all four diagram kinds', () => {
    expect(isDiagramKind('plot')).toBe(true);
    expect(isDiagramKind('geometry')).toBe(true);
    expect(isDiagramKind('numberline')).toBe(true);
    expect(isDiagramKind('chart')).toBe(true);
    expect(isDiagramKind('image')).toBe(false);

    const md = [
      '```numberline',
      'range: -5..5',
      'interval: (-inf..2]',
      '```',
      '',
      '```chart',
      'chart: bar',
      'bar: "Янв", 10',
      '```',
    ].join('\n');
    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ type: 'diagram', kind: 'numberline' });
    expect(blocks[1]).toMatchObject({ type: 'diagram', kind: 'chart' });
  });

  test('lib.ts validateHomework & sanitizeHomework accept valid numberline/chart and reject broken specs', () => {
    const hw: HomeworkData = {
      title: 'Неравенства и диаграммы',
      questions: [
        {
          id: 'nl1',
          type: 'interval',
          prompt: 'Запишите промежуток, изображённый на числовой прямой.',
          answer: '(-inf; 2]',
          solution: 'Точка $2$ закрашена, штриховка идёт влево.',
          visual: {
            kind: 'numberline',
            spec: 'range: -5..5\ninterval: (-inf..2]',
            caption: 'Числовая прямая',
          },
        },
        {
          id: 'ch1',
          type: 'number',
          prompt: 'Определите по диаграмме значение за февраль.',
          answer: 18,
          visual: {
            kind: 'chart',
            spec: 'chart: bar\nvalues: true\nbar: "Янв", 12\nbar: "Фев", 18',
            alt: 'Столбчатая диаграмма по месяцам',
          },
        },
      ],
    };

    expect(validateHomework(hw)).toBeNull();

    const clean = sanitizeHomework(hw);
    expect(JSON.stringify(clean)).not.toContain('"answer"');
    expect(JSON.stringify(clean)).not.toContain('"solution"');
    const q0 = clean.questions[0];
    const q1 = clean.questions[1];
    expect(!isQuestionGroup(q0) && q0.visual?.kind).toBe('numberline');
    expect(!isQuestionGroup(q1) && q1.visual?.kind).toBe('chart');

    // Broken numberline / chart / geometry specs rejected by validateHomework
    const badNumberline: HomeworkData = {
      title: 'Ошибка прямой',
      questions: [
        {
          id: 'b1',
          type: 'number',
          prompt: 'Найдите значение.',
          answer: 1,
          visual: { kind: 'numberline', spec: 'interval: [-inf..2]' },
        },
      ],
    };
    expect(validateHomework(badNumberline)).not.toBeNull();

    const badChart: HomeworkData = {
      title: 'Ошибка диаграммы',
      questions: [
        {
          id: 'b2',
          type: 'number',
          prompt: 'Найдите значение.',
          answer: 1,
          visual: { kind: 'chart', spec: 'chart: pie\nbar: "А", 5' },
        },
      ],
    };
    expect(validateHomework(badChart)).not.toBeNull();
  });

  test('Zod contracts, QuestionVisualBlock draft helpers, and scripts/bank/validate.ts handle numberline & chart', async () => {
    const { draftToVisual, previewVisualFromDraft, visualToDraft } =
      await loadVisualDraftHelpers();
    expect(
      QuestionVisualSchema.safeParse({
        kind: 'numberline',
        spec: 'range: -3..3\npoint: 1 open "A"',
      }).success,
    ).toBe(true);
    expect(
      QuestionVisualSchema.safeParse({
        kind: 'chart',
        spec: 'chart: line\npoint: "Пн", 3\npoint: "Вт", 5',
      }).success,
    ).toBe(true);
    expect(
      BankQuestionSchema.safeParse({
        id: 'q1',
        type: 'number',
        prompt: 'По диаграмме найдите максимум.',
        answer: 5,
        visual: { kind: 'chart', spec: 'bar: "А", 5' },
      }).success,
    ).toBe(true);

    // QuestionVisualBlock draft helpers round-trip
    const nlDraft = visualToDraft({
      kind: 'numberline',
      spec: 'range: -2..4\ninterval: (-1..3]',
      caption: 'Рис. 1',
    });
    expect(previewVisualFromDraft(nlDraft)?.kind).toBe('numberline');
    expect(draftToVisual(nlDraft).ok).toBe(true);
    expect(
      draftToVisual({ kind: 'chart', spec: 'chart: invalid', url: '', alt: '', caption: '' }).ok,
    ).toBe(false);

    // scripts/bank/validate.ts accepts valid numberline & chart items
    const validNlItem = validateBankItem({
      id: 'qb-nl-001',
      topic: 'Линейные неравенства',
      difficulty: 2,
      grade: 8,
      subject: 'Алгебра',
      question: {
        id: 'qb-nl-001',
        type: 'interval',
        prompt: 'Запишите промежуток, изображённый на рисунке.',
        answer: '(-inf; 2]',
        visual: {
          kind: 'numberline',
          spec: 'range: -5..5\ninterval: (-inf..2]',
          alt: 'Числовая прямая с лучом до 2',
        },
      },
    });
    expect(validNlItem.ok).toBe(true);

    const validChartItem = validateBankItem({
      id: 'qb-ch-001',
      topic: 'Таблицы и диаграммы',
      difficulty: 1,
      grade: 6,
      subject: 'Математика',
      question: {
        id: 'qb-ch-001',
        type: 'number',
        prompt: 'Определите наибольшее значение на рисунке.',
        answer: 18,
        visual: {
          kind: 'chart',
          spec: 'chart: bar\nvalues: true\nbar: "Янв", 12\nbar: "Фев", 18',
          caption: 'Столбчатая диаграмма',
        },
      },
    });
    expect(validChartItem.ok).toBe(true);

    // scripts/bank/validate.ts rejects broken numberline/chart specs
    const brokenNlItem = validateBankItem({
      id: 'qb-nl-bad',
      topic: 'Линейные неравенства',
      difficulty: 2,
      question: {
        id: 'qb-nl-bad',
        type: 'number',
        prompt: 'Найдите значение.',
        answer: 2,
        visual: { kind: 'numberline', spec: 'range: 5..-5\ninterval: [3..1]' },
      },
    });
    expect(brokenNlItem.ok).toBe(false);
    expect(brokenNlItem.issues.some((i) => i.code === 'invalid_visual_diagram')).toBe(true);

    const brokenChartItem = validateBankItem({
      id: 'qb-ch-bad',
      topic: 'Таблицы и диаграммы',
      difficulty: 1,
      question: {
        id: 'qb-ch-bad',
        type: 'number',
        prompt: 'Найдите значение.',
        answer: 5,
        visual: { kind: 'chart', spec: 'title: Без данных' },
      },
    });
    expect(brokenChartItem.ok).toBe(false);
    expect(brokenChartItem.issues.some((i) => i.code === 'invalid_visual_diagram')).toBe(true);
  });

  test('security invariant: MathDiagram.tsx uses pure React SVG with zero dangerouslySetInnerHTML or eval', () => {
    const src = readFileSync(path.resolve('src/math/MathDiagram.tsx'), 'utf8');
    expect(src).not.toContain('dangerouslySetInnerHTML');
    expect(src).not.toMatch(/\beval\s*\(/);
    expect(src).not.toContain('new Function');
  });
});

interface ParsedSvgText {
  text: string;
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  fontSize: number;
  className: string;
}

function extractSvgTexts(html: string): ParsedSvgText[] {
  const out: ParsedSvgText[] = [];
  const regex = /<text\b([^>]*)>([^<]*)<\/text>/g;
  for (const match of html.matchAll(regex)) {
    const attrs = match[1] ?? '';
    const text = (match[2] ?? '').trim();
    const xMatch = attrs.match(/\bx="([^"]+)"/);
    const yMatch = attrs.match(/\by="([^"]+)"/);
    const anchorMatch = attrs.match(/\btext-anchor="([^"]+)"/);
    const sizeMatch = attrs.match(/\bfont-size="([^"]+)"/);
    const clsMatch = attrs.match(/\bclass="([^"]+)"/);
    const anchorRaw = anchorMatch?.[1];
    const anchor: 'start' | 'middle' | 'end' =
      anchorRaw === 'end' || anchorRaw === 'middle' ? anchorRaw : 'start';
    out.push({
      text,
      x: Number(xMatch?.[1] ?? 0),
      y: Number(yMatch?.[1] ?? 0),
      anchor,
      fontSize: Number(sizeMatch?.[1] ?? 11),
      className: clsMatch?.[1] ?? '',
    });
  }
  return out;
}

function approxTextBox(t: ParsedSvgText): { x1: number; y1: number; x2: number; y2: number } {
  const scale = t.fontSize / 11;
  const w = Math.max(t.fontSize * 0.9, t.text.length * 6.6 * scale + 6 * scale);
  const h = t.fontSize * 1.18;
  const descent = t.fontSize * 0.32;
  const x1 = t.anchor === 'start' ? t.x : t.anchor === 'end' ? t.x - w : t.x - w / 2;
  return { x1, y1: t.y + descent - h, x2: x1 + w, y2: t.y + descent };
}

function boxesOverlap(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number },
): boolean {
  return Math.min(a.x2, b.x2) > Math.max(a.x1, b.x1) && Math.min(a.y2, b.y2) > Math.max(a.y1, b.y1);
}

describe('Diagram visual polish: equalAspect, PlotSvg/GeometrySvg label placement & CSS halos', () => {
  test('parses explicit equalAspect and auto-detects circle plots without false positives', () => {
    const explicitAspect = parsePlotDiagram('aspect: equal\nx: -4..4\ny: -4..4\nfn: x');
    expect(explicitAspect.ok && explicitAspect.equalAspect).toBe(true);

    const explicitFlag = parsePlotDiagram('equal-aspect: true\nx: -3..3\ny: -3..3\nfn: x^2');
    expect(explicitFlag.ok && explicitFlag.equalAspect).toBe(true);

    const explicitJson = parsePlotDiagram(JSON.stringify({ equalAspect: true, fn: 'x' }));
    expect(explicitJson.ok && explicitJson.equalAspect).toBe(true);

    // Explicit `aspect: auto` overrides circle auto-detection
    const overridden = parsePlotDiagram(
      'title: Окружность\naspect: auto\nx: -3..3\ny: -3..3\nfn: sqrt(4 - x^2)\nfn: -sqrt(4 - x^2)',
    );
    expect(overridden.ok).toBe(true);
    if (overridden.ok) expect(overridden.equalAspect).toBeUndefined();

    // Auto-detect semicircle pair (centered and shifted)
    const circleCentered = parsePlotDiagram('x: -3..3\ny: -3..3\nfn: sqrt(4 - x^2)\nfn: -sqrt(4 - x^2)');
    expect(circleCentered.ok && circleCentered.equalAspect).toBe(true);

    const circleShifted = parsePlotDiagram(
      'x: -3..5\ny: -2..6\nfn: 2 + sqrt(9 - (x - 1)^2)\nfn: 2 - sqrt(9 - (x - 1)^2)',
    );
    expect(circleShifted.ok && circleShifted.equalAspect).toBe(true);

    // Auto-detect Russian circle title
    const circleTitle = parsePlotDiagram('title: Уравнение окружности\nx: -3..3\ny: -3..3\npoint: (0, 0) "O"');
    expect(circleTitle.ok && circleTitle.equalAspect).toBe(true);

    const diskTitle = parsePlotDiagram('title: Центр круга\nx: -3..3\ny: -3..3\npoint: (0, 0) "O"');
    expect(diskTitle.ok && diskTitle.equalAspect).toBe(true);

    // Negative cases: sideways parabola and "Округление" must NOT trigger equalAspect
    const sidewaysParabola = parsePlotDiagram('x: 0..5\ny: -3..3\nfn: sqrt(x)\nfn: -sqrt(x)');
    expect(sidewaysParabola.ok).toBe(true);
    if (sidewaysParabola.ok) expect(sidewaysParabola.equalAspect).toBeUndefined();

    const roundingTitle = parsePlotDiagram('title: Округление значений\nx: -3..3\ny: -3..3\nfn: x');
    expect(roundingTitle.ok).toBe(true);
    if (roundingTitle.ok) expect(roundingTitle.equalAspect).toBeUndefined();

    // Invalid aspect values fail cleanly
    expect(parsePlotDiagram('aspect: diagonal\nfn: x').ok).toBe(false);
    expect(parsePlotDiagram('equal-aspect: maybe\nfn: x').ok).toBe(false);
  });

  test('PlotSvg renders circles with true 1:1 isotropic scaling (not 1.5:1 ellipses)', async () => {
    const MathDiagram = await loadMathDiagramComponent();
    const spec = [
      'title: Окружность радиуса 2',
      'x: -3..3',
      'y: -3..3',
      'fn: sqrt(4 - x^2)',
      'fn: -sqrt(4 - x^2)',
    ].join('\n');
    const html = renderToStaticMarkup(React.createElement(MathDiagram, { kind: 'plot', source: spec }));

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const m of html.matchAll(/<polyline[^>]*points="([^"]+)"/g)) {
      for (const pair of (m[1] ?? '').trim().split(/\s+/)) {
        const [xs, ys] = pair.split(',');
        const x = Number(xs);
        const y = Number(ys);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const width = maxX - minX;
    const height = maxY - minY;
    expect(width).toBeGreaterThan(100);
    expect(height).toBeGreaterThan(100);
    // True 1:1 circle (previous bug produced ~1.55)
    expect(Math.abs(width / height - 1)).toBeLessThan(0.03);
  });

  test('PlotSvg prevents right-edge clipping and resolves clustered point-label and tick overlaps', async () => {
    const MathDiagram = await loadMathDiagramComponent();
    const cases = [
      // Audit 074: long label near right edge
      [
        'title: Пересечение окружности и прямой',
        'x: -3..3',
        'y: -3..3',
        'fn: sqrt(5 - x^2)',
        'fn: -sqrt(5 - x^2)',
        'fn: x - 1',
        'point: (2, 1) "Точка пересечения 1"',
        'point: (-1, -2) "Точка пересечения 2"',
      ].join('\n'),
      // Audit 070: circle center & boundary point
      [
        'title: Круг радиуса 2',
        'x: -3..3',
        'y: -3..3',
        'fn: sqrt(4 - x^2)',
        'fn: -sqrt(4 - x^2)',
        'point: (0, 0) "Центр круга"',
        'point: (2, 0) "Точка на окружности"',
      ].join('\n'),
      // Audit 098: close sin/cos maxima
      [
        'x: -4..4',
        'y: -2..2',
        'fn: sin(x)',
        'fn: cos(x)',
        'point: (0, 1) "Максимум cos x"',
        'point: (1.57, 1) "Максимум sin x"',
      ].join('\n'),
      // Audit 069: close root & parabola vertex
      [
        'x: -1..6',
        'y: -2..5',
        'fn: (x - 2.5)^2 - 0.25',
        'point: (3, 0) "x₂ = 3"',
        'point: (2.5, -0.25) "Вершина (2,5; -0,25)"',
      ].join('\n'),
      // Audit 015 & 127: long labels near axis ticks
      [
        'x: -5..5',
        'y: -4..4',
        'fn: 0.5*x + 1',
        'point: (4, -1) "D(4; -1) — IV четверть"',
        'point: (-1.861, 2) "Пересечение при x ≈ −1,861"',
      ].join('\n'),
    ];

    for (const spec of cases) {
      const html = renderToStaticMarkup(React.createElement(MathDiagram, { kind: 'plot', source: spec }));
      const texts = extractSvgTexts(html);
      const pointLabels = texts.filter((t) => t.className.includes('md-diagram__label'));
      const tickLabels = texts.filter((t) => t.className.includes('md-diagram__tick'));
      expect(pointLabels.length).toBeGreaterThanOrEqual(2);

      // Every point label stays strictly inside [48, 474] x [24, 308]
      const boxes = pointLabels.map(approxTextBox);
      for (const box of boxes) {
        expect(box.x1).toBeGreaterThanOrEqual(47.5);
        expect(box.x2).toBeLessThanOrEqual(474.5);
        expect(box.y1).toBeGreaterThanOrEqual(23.5);
        expect(box.y2).toBeLessThanOrEqual(308.5);
      }

      // Zero pairwise overlaps between placed point labels
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          expect(boxesOverlap(boxes[i], boxes[j])).toBe(false);
        }
      }

      // Zero overlaps between placed point labels and tick labels
      for (const pBox of boxes) {
        for (const tick of tickLabels) {
          expect(boxesOverlap(pBox, approxTextBox(tick))).toBe(false);
        }
      }
    }
  });

  test('GeometrySvg offsets segment labels perpendicularly and de-overlaps all text within viewBox', async () => {
    const MathDiagram = await loadMathDiagramComponent();
    const spec = [
      'title: Перпендикуляр и наклонная',
      'point: A 40 200',
      'point: B 240 200',
      'point: C 40 40',
      'segment: A C "перпендикуляр"',
      'segment: C B "наклонная"',
      'segment: A B "проекция"',
      'right-angle: B A C',
      'angle: C B A "α"',
    ].join('\n');

    const html = renderToStaticMarkup(
      React.createElement(MathDiagram, { kind: 'geometry', source: spec }),
    );
    const vbMatch = html.match(/viewBox="([^"]+)"/);
    expect(vbMatch).not.toBeNull();
    const [vx, vy, vw, vh] = (vbMatch?.[1] ?? '0 0 360 240').split(/\s+/).map(Number);

    const labels = extractSvgTexts(html).filter((t) => t.className.includes('md-diagram__label'));
    expect(labels.length).toBe(7); // 3 vertices + 3 segments + 1 angle

    const boxes = labels.map(approxTextBox);

    // Every label strictly clamped inside viewBox
    for (const box of boxes) {
      expect(box.x1).toBeGreaterThanOrEqual(vx - 0.5);
      expect(box.x2).toBeLessThanOrEqual(vx + vw + 0.5);
      expect(box.y1).toBeGreaterThanOrEqual(vy - 0.5);
      expect(box.y2).toBeLessThanOrEqual(vy + vh + 0.5);
    }

    // Zero pairwise overlaps across vertices, angles, and segments
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i], boxes[j])).toBe(false);
      }
    }

    // Vertical segment A(40,200)-C(40,40) label "перпендикуляр" must sit completely clear of x=40
    const perpLabel = labels.find((l) => l.text === 'перпендикуляр');
    expect(perpLabel).toBeDefined();
    if (perpLabel) {
      const pBox = approxTextBox(perpLabel);
      const crossesVerticalSeg = pBox.x1 < 40 && pBox.x2 > 40 && pBox.y2 > 40 && pBox.y1 < 200;
      expect(crossesVerticalSeg).toBe(false);
    }
  });

  test('CSS enforces protective surface halo on all diagram text and horizontal inset on editorial charts', () => {
    const mdCss = readFileSync(path.resolve('src/math/markdown.css'), 'utf8');
    expect(mdCss).toMatch(/\.md-diagram__svg\s+text\s*\{[^}]*paint-order\s*:\s*stroke/s);
    expect(mdCss).toMatch(/\.md-diagram__svg\s+text\s*\{[^}]*stroke\s*:\s*var\(--surface\)/s);
    expect(mdCss).toMatch(/\.md-diagram__svg\s+text\s*\{[^}]*stroke-width\s*:\s*3\.5px/s);
    expect(mdCss).toMatch(/\.md-diagram__svg\s+text\s*\{[^}]*stroke-linejoin\s*:\s*round/s);

    const chartCss = readFileSync(path.resolve('src/components/editorial-charts.css'), 'utf8');
    expect(chartCss).toMatch(/\.ed-chart__meta-row\s*\{[^}]*padding-inline\s*:\s*2px/s);
  });
});
