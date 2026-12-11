import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE = 4;
const HEIGHT = 3;
const MIN_X = -1.2;
const MAX_X = 6.2;
const INITIAL_X = 2.0;
const STEP = 0.2;
const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });

export default {
  title: 'Площадь треугольника при сдвиге вершины',
  instruction: 'Перемещайте вершину C по прямой, параллельной основанию AB.',
  prompt: 'Почему площадь треугольника ABC остаётся неизменной при движении вершины C вдоль этой прямой?',
  controlLabel: 'Положение вершины C (координата x)',
  min: MIN_X,
  max: MAX_X,
  step: STEP,
  initial: INITIAL_X,
  boundingBox: [-1.9, 4.0, 6.9, -0.9],
  describe(value: number) {
    const area = (BASE * HEIGHT) / 2;
    return `AB = ${BASE}, h = ${HEIGHT}, S = ${area} · x(C) = ${numFormat.format(value)}`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [0, 0], { ...vertex, name: 'A', label: { ...label, offset: [-14, -15] } });
    const b = board.create('point', [BASE, 0], { ...vertex, name: 'B', label: { ...label, offset: [8, -15] } });

    const railStart = board.create('point', [MIN_X, HEIGHT], hidden);
    const railEnd = board.create('point', [MAX_X, HEIGHT], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 3, highlight: false,
    });

    const c = board.create('glider', [INITIAL_X, HEIGHT, rail], {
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

    board.create('polygon', [a, b, c], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      highlight: false,
      borders: { strokeWidth: 0, highlight: false },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.5, highlight: false });
    board.create('segment', [a, c], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });

    const hFoot = board.create('point', [() => c.X(), 0], {
      ...vertex,
      name: 'H',
      size: 2.5,
      strokeColor: colors.muted,
      fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [-5, -16] },
    });

    board.create('segment', [c, hFoot], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });

    const extLeft = board.create('point', [() => Math.min(0, c.X()), 0], hidden);
    const extRight = board.create('point', [() => Math.max(BASE, c.X()), 0], hidden);
    board.create('segment', [extLeft, a], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false, visible: () => c.X() < 0,
    });
    board.create('segment', [b, extRight], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false, visible: () => c.X() > BASE,
    });

    const sq1 = board.create('point', [() => c.X() + 0.22, 0], hidden);
    const sq2 = board.create('point', [() => c.X() + 0.22, 0.22], hidden);
    const sq3 = board.create('point', [() => c.X(), 0.22], hidden);
    board.create('segment', [sq1, sq2], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
    board.create('segment', [sq2, sq3], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });

    c.on('drag', () => {
      const clamped = Math.max(MIN_X, Math.min(MAX_X, c.X()));
      onDrag(clamped);
    });

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [value, HEIGHT]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
