import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_Z = 0.4;
const MAX_Z = 2.6;
const INITIAL_Z = 1.6;
const STEP = 0.1;
const HEIGHT = 3.0;

const numFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function proj(x: number, y: number, z: number): [number, number] {
  return [x + 0.55 * y, z + 0.32 * y];
}

export default {
  title: 'Параллельные плоскости и сечение призмы',
  instruction: 'Перемещайте точку M по ребру AA₁, меняя высоту секущей плоскости.',
  prompt: 'Как связаны стороны сечения MNKL со сторонами оснований ABCD и A₁B₁C₁D₁?',
  controlLabel: 'Высота секущей плоскости',
  min: MIN_Z,
  max: MAX_Z,
  step: STEP,
  initial: INITIAL_Z,
  boundingBox: [-2.9, 4.1, 3.8, -0.7],
  describe(value: number) {
    const ratio = value / HEIGHT;
    return `z = ${numFormat.format(value)} · z / H = ${numFormat.format(ratio)} · сечение MNKL ∥ ABCD ∥ A₁B₁C₁D₁`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const A = board.create('point', proj(-2, 0, 0), { ...fixedPt, name: 'A', label: { ...label, offset: [-16, -12] } });
    const B = board.create('point', proj(2, 0, 0), { ...fixedPt, name: 'B', label: { ...label, offset: [8, -12] } });
    const C = board.create('point', proj(2, 2, 0), { ...fixedPt, name: 'C', label: { ...label, offset: [8, -4] } });
    const D = board.create('point', proj(-2, 2, 0), { ...fixedPt, name: 'D', label: { ...label, offset: [-18, 4] } });

    const A1 = board.create('point', proj(-2, 0, HEIGHT), { ...fixedPt, name: 'A₁', label: { ...label, offset: [-20, 8] } });
    const B1 = board.create('point', proj(2, 0, HEIGHT), { ...fixedPt, name: 'B₁', label: { ...label, offset: [8, 8] } });
    const C1 = board.create('point', proj(2, 2, HEIGHT), { ...fixedPt, name: 'C₁', label: { ...label, offset: [8, 8] } });
    const D1 = board.create('point', proj(-2, 2, HEIGHT), { ...fixedPt, name: 'D₁', label: { ...label, offset: [-20, 8] } });

    const edge = { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false };
    const hiddenEdge = { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false };

    board.create('segment', [A, B], edge);
    board.create('segment', [B, C], edge);
    board.create('segment', [C, D], hiddenEdge);
    board.create('segment', [D, A], hiddenEdge);

    board.create('segment', [A1, B1], edge);
    board.create('segment', [B1, C1], edge);
    board.create('segment', [C1, D1], edge);
    board.create('segment', [D1, A1], edge);

    board.create('segment', [A, A1], edge);
    board.create('segment', [B, B1], edge);
    board.create('segment', [C, C1], edge);
    board.create('segment', [D, D1], hiddenEdge);

    const railStart = board.create('point', proj(-2, 0, MIN_Z), hidden);
    const railEnd = board.create('point', proj(-2, 0, MAX_Z), hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const m = board.create('glider', [...proj(-2, 0, INITIAL_Z), rail], {
      name: 'M',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-20, 4] },
    });

    const secPt = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2, label: { ...label, strokeColor: colors.accent },
    };

    const n = board.create('point', [() => proj(2, 0, m.Y())[0], () => proj(2, 0, m.Y())[1]], {
      ...secPt, name: 'N', label: { ...label, strokeColor: colors.accent, offset: [8, -4] },
    });
    const k = board.create('point', [() => proj(2, 2, m.Y())[0], () => proj(2, 2, m.Y())[1]], {
      ...secPt, name: 'K', label: { ...label, strokeColor: colors.accent, offset: [8, 4] },
    });
    const l = board.create('point', [() => proj(-2, 2, m.Y())[0], () => proj(-2, 2, m.Y())[1]], {
      ...secPt, name: 'L', label: { ...label, strokeColor: colors.accent, offset: [-16, 6] },
    });

    board.create('polygon', [m, n, k, l], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      borders: { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false },
      highlight: false,
    });

    m.on('drag', () => {
      const clamped = Math.max(MIN_Z, Math.min(MAX_Z, m.Y()));
      onDrag(clamped);
    });

    return (value: number) => {
      m.setPosition(JXG.COORDS_BY_USER, proj(-2, 0, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
