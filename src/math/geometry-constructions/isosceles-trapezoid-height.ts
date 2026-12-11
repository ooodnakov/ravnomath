import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE_A = 7.0;
const HALF_A = BASE_A / 2;
const HEIGHT = 2.8;
const MIN_B = 1.0;
const MAX_B = 5.8;
const STEP = 0.2;
const INITIAL_B = 3.0;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Высоты равнобедренной трапеции',
  instruction: 'Передвигайте вершину C, меняя длину верхнего основания BC.',
  prompt: 'Как длина отрезка AH зависит от разности оснований a и b?',
  controlLabel: 'Длина верхнего основания b',
  min: MIN_B,
  max: MAX_B,
  step: STEP,
  initial: INITIAL_B,
  boundingBox: [-4.1, 3.5, 4.1, -0.8],
  describe(value: number) {
    const proj = (BASE_A - value) / 2;
    return `a = ${format(BASE_A)}, b = ${format(value)} · AH = KD = (${format(BASE_A)} − ${format(value)}) / 2 = ${format(proj)}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [-HALF_A, 0], {
      ...fixedPt, name: 'A', label: { ...label, offset: [-16, -14] },
    });
    const d = board.create('point', [HALF_A, 0], {
      ...fixedPt, name: 'D', label: { ...label, offset: [8, -14] },
    });

    const railStart = board.create('point', [MIN_B / 2, HEIGHT], hidden);
    const railEnd = board.create('point', [MAX_B / 2, HEIGHT], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 3, highlight: false,
    });

    const c = board.create('glider', [INITIAL_B / 2, HEIGHT, rail], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    const b = board.create('point', [() => -c.X(), HEIGHT], {
      ...fixedPt, name: 'B', label: { ...label, offset: [-16, 10] },
    });

    board.create('polygon', [a, b, c, d], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.22,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    });

    const h = board.create('point', [() => -c.X(), 0], {
      ...fixedPt, name: 'H', size: 3.5, strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [-6, -16] },
    });
    const k = board.create('point', [() => c.X(), 0], {
      ...fixedPt, name: 'K', size: 3.5, strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [-6, -16] },
    });

    board.create('segment', [b, h], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [c, k], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    board.create('segment', [a, h], { strokeColor: colors.accent, strokeWidth: 3, highlight: false });
    board.create('segment', [k, d], { strokeColor: colors.accent, strokeWidth: 3, highlight: false });

    const sq = 0.2;
    const h1 = board.create('point', [() => -c.X() + sq, 0], hidden);
    const h2 = board.create('point', [() => -c.X() + sq, sq], hidden);
    const h3 = board.create('point', [() => -c.X(), sq], hidden);
    board.create('segment', [h1, h2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [h2, h3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    const k1 = board.create('point', [() => c.X() - sq, 0], hidden);
    const k2 = board.create('point', [() => c.X() - sq, sq], hidden);
    const k3 = board.create('point', [() => c.X(), sq], hidden);
    board.create('segment', [k1, k2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [k2, k3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    c.on('drag', () => onDrag(2 * c.X()));

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [value / 2, HEIGHT]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
