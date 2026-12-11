import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const HALF_AB = 2.5;
const CY = 2.4;
const MIN_X = -2.0;
const MAX_X = 2.0;
const INITIAL_X = -1.0;
const STEP = 0.1;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default {
  title: 'Метод удвоения медианы',
  instruction: 'Перемещайте вершину C и наблюдайте, как удвоение медианы CM достраивает треугольник до параллелограмма.',
  prompt: 'Почему четырёхугольник ACBD всегда является параллелограммом независимо от положения вершины C?',
  controlLabel: 'Положение вершины C',
  min: MIN_X,
  max: MAX_X,
  step: STEP,
  initial: INITIAL_X,
  boundingBox: [-3.3, 3.1, 3.3, -3.1],
  describe(value: number) {
    const cm = Math.hypot(value, CY);
    const ac = Math.hypot(value + HALF_AB, CY);
    const bc = Math.hypot(value - HALF_AB, CY);
    return `CM = MD = ${numFormat.format(cm)}, AD = BC = ${numFormat.format(bc)}, BD = AC = ${numFormat.format(ac)} · ACBD — параллелограмм`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [-HALF_AB, 0], { ...vertex, name: 'A', label: { ...label, offset: [-16, -12] } });
    const b = board.create('point', [HALF_AB, 0], { ...vertex, name: 'B', label: { ...label, offset: [10, -12] } });
    const m = board.create('point', [0, 0], {
      ...vertex,
      name: 'M',
      size: 3.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [6, -15] },
    });

    const railStart = board.create('point', [MIN_X, CY], hidden);
    const railEnd = board.create('point', [MAX_X, CY], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 3, highlight: false,
    });

    const c = board.create('glider', [INITIAL_X, CY, rail], {
      name: 'C',
      size: 7,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    const d = board.create('point', [() => -c.X(), () => -c.Y()], {
      ...vertex,
      name: 'D',
      size: 4,
      strokeColor: colors.muted,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.muted, offset: [-10, -16] },
    });

    board.create('polygon', [a, b, c], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.35,
      highlight: false,
      borders: { strokeWidth: 0, highlight: false },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [c, a], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });

    board.create('segment', [c, m], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [m, d], { strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false });
    board.create('segment', [a, d], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [b, d], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    c.on('drag', () => {
      const clamped = Math.max(MIN_X, Math.min(MAX_X, c.X()));
      onDrag(clamped);
    });

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [value, CY]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
