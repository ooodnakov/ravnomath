import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_K = 0.5;
const MAX_K = 2.0;
const STEP = 0.1;
const INITIAL_K = 1.5;
const OFFSET_X = 3.2;
const RAIL_START = 2.0;
const RAIL_WIDTH = 3.5;
const RAIL_Y = -0.75;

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
  instruction: 'Перетащите точку на шкале или измените коэффициент подобия ползунком.',
  prompt: 'Во сколько раз изменяются периметр и площадь многоугольника при увеличении сторон в k раз?',
  controlLabel: 'Коэффициент подобия k',
  min: MIN_K,
  max: MAX_K,
  step: STEP,
  initial: INITIAL_K,
  boundingBox: [-0.6, 3.4, 7.8, -1.4],
  describe(value: number) {
    const p2 = BASE_P * value;
    const s2 = BASE_S * value * value;
    return `k = ${numFormat.format(value)} · P₂ / P₁ = ${numFormat.format(p2 / BASE_P)} · S₂ / S₁ = k² = ${numFormat.format(s2 / BASE_S)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let k = INITIAL_K;
    const current = () => k;

    const hidden = { visible: false, fixed: true, name: '' };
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
      [-14, -14],
      [6, -14],
      [6, 10],
      [-14, 10],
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
    const pts2 = VERTS.map(([x, y], i) =>
      board.create('point', [() => OFFSET_X + x * current(), () => y * current()], {
        ...vertex,
        name: names2[i],
        strokeColor: colors.accent,
        fillColor: colors.accent,
        label: { ...label, strokeColor: colors.accent, offset: offsets1[i] },
      }),
    );

    board.create('polygon', pts2, {
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    const railStart = board.create('point', [RAIL_START, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_START + RAIL_WIDTH, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 2,
      highlight: false,
    });

    const slider = board.create('glider', [RAIL_START + RAIL_WIDTH * ((INITIAL_K - MIN_K) / (MAX_K - MIN_K)), RAIL_Y, rail], {
      name: '',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });

    board.create('text', [RAIL_START, RAIL_Y - 0.3, 'k'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.muted,
    });

    const apply = (next: number) => {
      k = next;
      slider.setPosition(JXG.COORDS_BY_USER, [RAIL_START + RAIL_WIDTH * ((k - MIN_K) / (MAX_K - MIN_K)), RAIL_Y]);
      board.update();
    };

    slider.on('drag', () => {
      const raw = MIN_K + ((slider.X() - RAIL_START) / RAIL_WIDTH) * (MAX_K - MIN_K);
      onDrag(raw);
    });

    return apply;
  },
} satisfies GeometryConstruction;

export default polygonSimilarityScale;
