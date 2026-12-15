import type JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_K = 0.5;
const MAX_K = 2.0;
const STEP = 0.1;
const INITIAL_K = 1.5;
const OFFSET_X = 3.2;

const VERTS: [number, number][] = [
  [0, 0],
  [2.0, 0],
  [1.6, 1.4],
  [0.2, 1.2],
];

const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function polygonPerimeter(pts: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += Math.hypot(x2 - x1, y2 - y1);
  }
  return sum;
}

function polygonArea(pts: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

const BASE_P = polygonPerimeter(VERTS);
const BASE_S = polygonArea(VERTS);

const polygonSimilarityScale: GeometryConstruction = {
  title: 'Периметры и площади подобных многоугольников',
  instruction: 'Меняйте коэффициент подобия k ползунком и сравнивайте периметры и площади.',
  prompt: 'Во сколько раз изменяются периметр и площадь многоугольника при увеличении сторон в k раз?',
  controlLabel: 'Коэффициент подобия k',
  min: MIN_K,
  max: MAX_K,
  step: STEP,
  initial: INITIAL_K,
  boundingBox: [-0.6, 3.4, 7.8, -0.85],
  describe(value: number) {
    const p2 = BASE_P * value;
    const s2 = BASE_S * value * value;
    return `k = ${numFormat.format(value)} · P₂ / P₁ = ${numFormat.format(p2 / BASE_P)} · S₂ / S₁ = k² = ${numFormat.format(s2 / BASE_S)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
    let k = INITIAL_K;
    const current = () => k;

    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    const names1 = ['A', 'B', 'C', 'D'];
    const offsets1: [number, number][] = [
      [-16, -16],
      [6, -16],
      [8, 12],
      [-18, 12],
    ];
    const pts1 = VERTS.map(([x, y], i) =>
      board.create('point', [x, y], {
        ...vertex,
        name: names1[i],
        label: { ...label, offset: offsets1[i] },
      }),
    );

    board.create('polygon', pts1, {
      fillColor: colors.paper,
      fillOpacity: 0.5,
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    const names2 = ['A₁', 'B₁', 'C₁', 'D₁'];
    const offsets2: [number, number][] = [
      [-18, -16],
      [8, -16],
      [8, 12],
      [-22, 12],
    ];
    const pts2 = VERTS.map(([x, y], i) =>
      board.create('point', [() => OFFSET_X + x * current(), () => y * current()], {
        ...vertex,
        name: names2[i],
        strokeColor: colors.accent,
        fillColor: colors.accent,
        label: { ...label, strokeColor: colors.accent, offset: offsets2[i] },
      }),
    );

    board.create('polygon', pts2, {
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    return (next: number) => {
      k = Math.max(MIN_K, Math.min(MAX_K, next));
      board.update();
    };
  },
} satisfies GeometryConstruction;

export default polygonSimilarityScale;
