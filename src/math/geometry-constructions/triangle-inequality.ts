import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const AX = -2.6;
const BASE_Y = -0.6;
const SIDE_B = 2.6;
const SIDE_A = 2.2;
const MIN_C = 1.0;
const MAX_C = 6.0;
const INITIAL_C = 4.0;
const fmt = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function intersectionC(c: number): [number, number] | null {
  if (c >= SIDE_A + SIDE_B - 1e-6 || c <= Math.abs(SIDE_B - SIDE_A) + 1e-6) {
    return null;
  }
  const dx = (c * c + SIDE_B * SIDE_B - SIDE_A * SIDE_A) / (2 * c);
  const dySq = SIDE_B * SIDE_B - dx * dx;
  if (dySq <= 0) return null;
  return [AX + dx, BASE_Y + Math.sqrt(dySq)];
}

export default {
  title: 'Неравенство треугольника',
  instruction: 'Перемещайте точку B вдоль прямой, меняя длину стороны AB при фиксированных сторонах b = 2,6 и a = 2,2.',
  prompt: 'При каком значении длины c окружности перестают пересекаться и треугольник больше нельзя построить?',
  controlLabel: 'Длина стороны c = AB',
  min: MIN_C,
  max: MAX_C,
  step: 0.1,
  initial: INITIAL_C,
  boundingBox: [-5.5, 2.6, 5.9, -3.5],
  describe(value: number) {
    const c = Number(value.toFixed(1));
    const sum = SIDE_A + SIDE_B;
    if (c < sum - 0.05) {
      return `a + b = ${fmt.format(sum)} > ${fmt.format(c)} · треугольник существует`;
    }
    if (Math.abs(c - sum) <= 0.05) {
      return `a + b = ${fmt.format(sum)} = ${fmt.format(c)} · вырожденный случай, точки на одной прямой`;
    }
    return `a + b = ${fmt.format(sum)} < ${fmt.format(c)} · окружности не пересекаются, треугольник не существует`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const a = board.create('point', [AX, BASE_Y], {
      name: 'A',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [-16, -16] },
    });

    const railStart = board.create('point', [AX + MIN_C, BASE_Y], hidden);
    const railEnd = board.create('point', [AX + MAX_C, BASE_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1,
      dash: 3,
      highlight: false,
    });

    const b = board.create('glider', [AX + INITIAL_C, BASE_Y, rail], {
      name: 'B',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, -16] },
    });

    board.create('circle', [a, SIDE_B], {
      strokeColor: colors.muted,
      strokeWidth: 1.4,
      dash: 2,
      highlight: false,
    });
    board.create('circle', [b, SIDE_A], {
      strokeColor: colors.muted,
      strokeWidth: 1.4,
      dash: 2,
      highlight: false,
    });

    board.create('segment', [a, b], {
      strokeColor: colors.ink,
      strokeWidth: 2.2,
      highlight: false,
    });
    board.create('text', [
      () => (AX + b.X()) / 2,
      BASE_Y - 0.62,
      () => `c = ${fmt.format(b.X() - AX)}`,
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.ink,
      anchorX: 'middle',
      anchorY: 'middle',
    });

    const c = board.create('point', [
      () => intersectionC(b.X() - AX)?.[0] ?? AX,
      () => intersectionC(b.X() - AX)?.[1] ?? BASE_Y,
    ], {
      name: 'C',
      fixed: true,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      highlight: false,
      visible: () => intersectionC(b.X() - AX) !== null,
      label: { ...label, strokeColor: colors.accent, offset: [-6, 14] },
    });

    board.create('segment', [a, c], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectionC(b.X() - AX) !== null,
    });
    board.create('text', [
      () => (AX + c.X()) / 2 - 0.28,
      () => (BASE_Y + c.Y()) / 2 + 0.24,
      'b = 2,6',
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.accent,
      anchorX: 'right',
      anchorY: 'middle',
      visible: () => intersectionC(b.X() - AX) !== null,
    });

    board.create('segment', [b, c], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectionC(b.X() - AX) !== null,
    });
    board.create('text', [
      () => (b.X() + c.X()) / 2 + 0.28,
      () => (BASE_Y + c.Y()) / 2 + 0.24,
      'a = 2,2',
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.accent,
      anchorX: 'left',
      anchorY: 'middle',
      visible: () => intersectionC(b.X() - AX) !== null,
    });

    b.on('drag', () => {
      onDrag(Number((b.X() - AX).toFixed(1)));
    });

    return (value: number) => {
      b.setPosition(JXG.COORDS_BY_USER, [AX + value, BASE_Y]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
