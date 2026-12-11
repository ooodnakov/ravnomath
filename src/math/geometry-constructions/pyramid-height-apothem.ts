import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const HALF_SIDE = 2.0;
const MIN_H = 1.0;
const MAX_H = 4.0;
const INITIAL_H = 2.6;
const STEP = 0.1;

const numFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function proj(x: number, y: number, z: number): [number, number] {
  return [x + 0.45 * y, z + 0.32 * y];
}

export default {
  title: 'Высота и апофема правильной пирамиды',
  instruction: 'Перемещайте вершину S по вертикали, меняя высоту пирамиды SO.',
  prompt: 'Как связаны высота SO, апофема SM и радиус вписанной окружности OM в правильной четырёхугольной пирамиде?',
  controlLabel: 'Высота пирамиды H',
  min: MIN_H,
  max: MAX_H,
  step: STEP,
  initial: INITIAL_H,
  boundingBox: [-3.2, 4.7, 3.6, -1.2],
  describe(value: number) {
    const apothem = Math.hypot(value, HALF_SIDE);
    const latEdge = Math.hypot(value, HALF_SIDE * Math.SQRT2);
    return `a = 4 · H = ${numFormat.format(value)} · апофема SM = ${numFormat.format(apothem)} · боковое ребро = ${numFormat.format(latEdge)}`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', proj(-HALF_SIDE, -HALF_SIDE, 0), { ...fixedPt, name: 'A', label: { ...label, offset: [-16, -12] } });
    const b = board.create('point', proj(HALF_SIDE, -HALF_SIDE, 0), { ...fixedPt, name: 'B', label: { ...label, offset: [8, -12] } });
    const c = board.create('point', proj(HALF_SIDE, HALF_SIDE, 0), { ...fixedPt, name: 'C', label: { ...label, offset: [8, 4] } });
    const d = board.create('point', proj(-HALF_SIDE, HALF_SIDE, 0), { ...fixedPt, name: 'D', label: { ...label, offset: [-16, 6] } });
    const o = board.create('point', proj(0, 0, 0), { ...fixedPt, name: 'O', label: { ...label, offset: [-16, -10] } });
    const m = board.create('point', proj(HALF_SIDE, 0, 0), {
      ...fixedPt, name: 'M', strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [8, -4] },
    });

    const railStart = board.create('point', proj(0, 0, MIN_H), hidden);
    const railEnd = board.create('point', proj(0, 0, MAX_H), hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false,
    });

    const s = board.create('glider', [...proj(0, 0, INITIAL_H), rail], {
      name: 'S',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 8] },
    });

    const edge = { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false };
    const hiddenEdge = { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false };

    board.create('segment', [a, b], edge);
    board.create('segment', [b, c], edge);
    board.create('segment', [c, d], hiddenEdge);
    board.create('segment', [d, a], hiddenEdge);

    board.create('segment', [s, a], edge);
    board.create('segment', [s, b], edge);
    board.create('segment', [s, c], edge);
    board.create('segment', [s, d], hiddenEdge);

    board.create('segment', [s, o], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });
    board.create('segment', [s, m], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });
    board.create('segment', [o, m], { strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false });

    const sq = 0.2;
    const r1 = board.create('point', [sq, 0], hidden);
    const r2 = board.create('point', [sq, sq], hidden);
    const r3 = board.create('point', [0, sq], hidden);
    board.create('segment', [r1, r2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [r2, r3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    s.on('drag', () => {
      const clamped = Math.max(MIN_H, Math.min(MAX_H, s.Y()));
      onDrag(clamped);
    });

    return (value: number) => {
      s.setPosition(JXG.COORDS_BY_USER, proj(0, 0, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
