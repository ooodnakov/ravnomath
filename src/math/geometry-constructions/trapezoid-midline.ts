import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE_A = 6.0;
const BX = 1.2;
const HEIGHT = 3.0;
const MIN_B = 1.0;
const MAX_B = 4.5;
const STEP = 0.1;
const INITIAL = 2.4;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Средняя линия трапеции',
  instruction: 'Перетаскивайте вершину C вдоль верхнего основания, меняя длину b.',
  prompt: 'Как длина средней линии MN связана с длиной оснований AD и BC?',
  controlLabel: 'Длина верхнего основания b',
  min: MIN_B,
  max: MAX_B,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-0.6, 3.8, 6.6, -0.7],
  describe(value: number) {
    return `a = ${format(BASE_A)}, b = ${format(value)} · MN = (${format(BASE_A)} + ${format(value)}) / 2 = ${format((BASE_A + value) / 2)}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [0, 0], {
      ...fixedPt, name: 'A', label: { ...label, offset: [-15, -14] },
    });
    const d = board.create('point', [BASE_A, 0], {
      ...fixedPt, name: 'D', label: { ...label, offset: [8, -14] },
    });
    const b = board.create('point', [BX, HEIGHT], {
      ...fixedPt, name: 'B', label: { ...label, offset: [-14, 10] },
    });

    const railStart = board.create('point', [BX + MIN_B, HEIGHT], hidden);
    const railEnd = board.create('point', [BX + MAX_B, HEIGHT], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 3, highlight: false,
    });

    const c = board.create('glider', [BX + INITIAL, HEIGHT, rail], {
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

    board.create('polygon', [a, b, c, d], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.22,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    });

    const m = board.create('point', [BX / 2, HEIGHT / 2], {
      ...fixedPt, name: 'M', size: 3.5, strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [-18, 2] },
    });
    const n = board.create('point', [() => (c.X() + BASE_A) / 2, HEIGHT / 2], {
      ...fixedPt, name: 'N', size: 3.5, strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [10, 2] },
    });

    board.create('segment', [m, n], {
      strokeColor: colors.accent, strokeWidth: 2.5, highlight: false,
    });

    c.on('drag', () => onDrag(c.X() - BX));

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [BX + value, HEIGHT]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
