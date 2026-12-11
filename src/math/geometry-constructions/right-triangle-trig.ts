import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const HYP = 4;
const MIN_DEG = 15;
const MAX_DEG = 75;
const INITIAL_DEG = 35;
const STEP = 1;
const DEG = Math.PI / 180;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function pointAtAngle(deg: number): [number, number] {
  return [HYP * Math.cos(deg * DEG), HYP * Math.sin(deg * DEG)];
}

export default {
  title: 'Тригонометрические функции в прямоугольном треугольнике',
  instruction: 'Перемещайте вершину B по дуге окружности, меняя острый угол α.',
  prompt: 'Как меняются sin α, cos α и tg α при увеличении острого угла α при неизменной гипотенузе AB?',
  controlLabel: 'Острый угол α (в градусах)',
  min: MIN_DEG,
  max: MAX_DEG,
  step: STEP,
  initial: INITIAL_DEG,
  boundingBox: [-0.8, 4.5, 4.8, -0.8],
  describe(value: number) {
    const rad = value * DEG;
    const s = Math.sin(rad);
    const c = Math.cos(rad);
    const t = Math.tan(rad);
    return `α = ${Math.round(value)}° · sin α = ${numFormat.format(s)}, cos α = ${numFormat.format(c)}, tg α = ${numFormat.format(t)}`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [0, 0], { ...vertex, name: 'A', label: { ...label, offset: [-14, -14] } });
    const arcStart = board.create('point', pointAtAngle(MIN_DEG), hidden);
    const arcEnd = board.create('point', pointAtAngle(MAX_DEG), hidden);
    const arc = board.create('arc', [a, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 3, highlight: false,
    });

    const b = board.create('glider', [...pointAtAngle(INITIAL_DEG), arc], {
      name: 'B',
      size: 7,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    const c = board.create('point', [() => b.X(), 0], {
      ...vertex,
      name: 'C',
      label: { ...label, offset: [6, -15] },
    });

    board.create('polygon', [a, c, b], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.35,
      highlight: false,
      borders: { strokeWidth: 0, highlight: false },
    });

    board.create('segment', [a, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });

    const sq1 = board.create('point', [() => b.X() - 0.24, 0], hidden);
    const sq2 = board.create('point', [() => b.X() - 0.24, 0.24], hidden);
    const sq3 = board.create('point', [() => b.X(), 0.24], hidden);
    board.create('segment', [sq1, sq2], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
    board.create('segment', [sq2, sq3], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });

    board.create('nonreflexangle', [c, a, b], {
      name: 'α', radius: 0.65, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, label: { ...label, strokeColor: colors.accent },
    });

    b.on('drag', () => {
      const deg = Math.atan2(b.Y(), b.X()) / DEG;
      const clamped = Math.max(MIN_DEG, Math.min(MAX_DEG, deg));
      onDrag(clamped);
    });

    return (value: number) => {
      b.setPosition(JXG.COORDS_BY_USER, pointAtAngle(value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
