import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const AX = -2;
const AY = -1;
const BY = 2;
const MIN = -5;
const MAX = 5;
const INITIAL = 2;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

const coordinateDistanceMidpoint: GeometryConstruction = {
  title: 'Расстояние между точками и середина отрезка',
  instruction: 'Перемещайте точку B вдоль горизонтальной прямой y = 2 или используйте ползунок.',
  prompt: 'При каком значении x₂ расстояние |AB| становится равным 5 (египетский треугольник со сторонами 3, 4, 5)?',
  controlLabel: 'Координата x₂ точки B',
  min: MIN,
  max: MAX,
  step: 0.5,
  initial: INITIAL,
  boundingBox: [-5.8, 3.2, 5.8, -2.2],
  describe(value: number) {
    const mx = (AX + value) / 2;
    const my = (AY + BY) / 2;
    const dist = Math.hypot(value - AX, BY - AY);
    return `A(-2; -1), B(${fmt.format(value)}; 2) · Середина M(${fmt.format(mx)}; ${fmt.format(my)}) · |AB| ≈ ${fmt.format(dist)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let bx = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    // Coordinate axes
    const xLeft = board.create('point', [-5.5, 0], hidden);
    const xRight = board.create('point', [5.5, 0], hidden);
    const yBottom = board.create('point', [0, -1.9], hidden);
    const yTop = board.create('point', [0, 2.9], hidden);
    board.create('arrow', [xLeft, xRight], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
    board.create('arrow', [yBottom, yTop], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
    board.create('text', [5.25, -0.28, 'x'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });
    board.create('text', [0.18, 2.7, 'y'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });

    const railLeft = board.create('point', [MIN, BY], hidden);
    const railRight = board.create('point', [MAX, BY], hidden);
    const rail = board.create('segment', [railLeft, railRight], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const a = board.create('point', [AX, AY], {
      name: 'A(-2; -1)', fixed: true, highlight: false, size: 4, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-18, -18] },
    });

    const b = board.create('glider', [INITIAL, BY, rail], {
      name: 'B', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    const c = board.create('point', [() => bx, AY], {
      name: '', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
    });

    const m = board.create('point', [() => (AX + bx) / 2, (AY + BY) / 2], {
      name: 'M', fixed: true, highlight: false, size: 4, strokeColor: colors.accent, fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [-16, 12] },
    });

    board.create('segment', [a, c], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [c, b], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.2, highlight: false });
    board.create('segment', [a, m], { visible: false });

    const apply = (value: number) => {
      bx = Math.max(MIN, Math.min(MAX, value));
      b.setPosition(JXG.COORDS_BY_USER, [bx, BY]);
      board.update();
    };

    b.on('drag', () => {
      const clamped = Math.max(MIN, Math.min(MAX, b.X()));
      bx = clamped;
      onDrag(clamped);
    });

    return apply;
  },
};

export default coordinateDistanceMidpoint;
