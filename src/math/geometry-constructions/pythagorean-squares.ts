import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN = 1.2;
const MAX = 3.2;
const STEP = 0.1;
const B = 2.4;
const INITIAL = 2.4;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

const construction = {
  title: 'Квадраты на сторонах прямоугольного треугольника',
  instruction: 'Перетащите синюю точку, чтобы изменить длину катета a.',
  prompt: 'Сравните площади квадратов на катетах и гипотенузе.',
  controlLabel: 'Длина катета a',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.0, 6.0, 6.1, -3.6] as [number, number, number, number],
  describe(value: number) {
    return `a² + b² = c² · ${format(value ** 2)} + ${format(B ** 2)} = ${format(value ** 2 + B ** 2)} кв. ед.`;
  },
  setup(board: JXG.Board, colors: { ink: string; muted: string; accent: string; paper: string; accentSoft: string }, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const start = board.create('point', [MIN, 0], hidden);
    const end = board.create('point', [MAX, 0], hidden);
    const rail = board.create('segment', [start, end], { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false });
    const a = board.create('glider', [INITIAL, 0, rail], {
      name: '', size: 6, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });
    const x = () => a.X();
    const pt = (px: () => number, py: () => number) => board.create('point', [px, py], hidden);
    const b = pt(() => 0, () => 0);
    const c = pt(() => 0, () => B);

    // The leg squares extend away from the triangle; the hypotenuse square extends outward.
    const a2 = pt(x, () => -x());
    const a3 = pt(() => 0, () => -x());
    const b2 = pt(() => -B, () => B);
    const b3 = pt(() => -B, () => 0);
    const h1 = pt(() => B, () => B + x());
    const h2 = pt(() => x() + B, x);
    const squareStyle = (fillColor: string, fillOpacity: number, strokeColor: string) => ({
      fillColor, fillOpacity, fixed: true, highlight: false, vertices: { visible: false },
      borders: { strokeColor, strokeWidth: 1.5, highlight: false },
    });
    board.create('polygon', [b, a, a2, a3], squareStyle(colors.accentSoft, 0.72, colors.accent));
    board.create('polygon', [b, c, b2, b3], squareStyle(colors.paper, 0.9, colors.muted));
    board.create('polygon', [a, c, h1, h2], squareStyle(colors.accent, 0.14, colors.accent));
    const sideStyle = { strokeColor: colors.ink, strokeWidth: 2, highlight: false };
    board.create('segment', [b, a], sideStyle);
    board.create('segment', [b, c], sideStyle);
    board.create('segment', [a, c], sideStyle);
    const label = {
      anchorX: 'middle' as const, anchorY: 'middle' as const, display: 'internal' as const,
      fixed: true, fontSize: 15, strokeColor: colors.accent,
    };
    const center = () => (x() + B) / 2;
    board.create('text', [() => x() / 2, () => -x() / 2, 'a²'], label);
    board.create('text', [-B / 2, B / 2, 'b²'], { ...label, strokeColor: colors.ink });
    board.create('text', [center, center, 'c²'], label);

    const update = (value: number) => {
      a.setPosition(JXG.COORDS_BY_USER, [value, 0]);
      board.update();
    };
    a.on('drag', () => onDrag(a.X()));
    return update;
  },
} satisfies GeometryConstruction;

export default construction;
