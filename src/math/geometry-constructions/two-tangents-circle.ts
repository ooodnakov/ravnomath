import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const RADIUS = 2;
const MIN_D = 2.5;
const MAX_D = 6.0;
const INITIAL_D = 4.0;
const STEP = 0.1;
const numFormat1 = new Intl.NumberFormat('ru', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const numFormat2 = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function tangentPoint(d: number, sign: 1 | -1): [number, number] {
  const safeD = Math.max(MIN_D, d);
  const x = (RADIUS * RADIUS) / safeD;
  const y = sign * RADIUS * Math.sqrt(1 - (RADIUS * RADIUS) / (safeD * safeD));
  return [x, y];
}

export default {
  title: 'Отрезки касательных из одной точки',
  instruction: 'Перемещайте внешнюю точку P вдоль прямой, удаляя или приближая её к окружности.',
  prompt: 'Как связаны длины отрезков касательных PA и PB и углы OAP и OBP при любом положении точки P?',
  controlLabel: 'Расстояние OP от центра до точки P',
  min: MIN_D,
  max: MAX_D,
  step: STEP,
  initial: INITIAL_D,
  boundingBox: [-2.6, 2.8, 6.6, -2.8],
  describe(value: number) {
    const len = Math.sqrt(value * value - RADIUS * RADIUS);
    return `R = ${RADIUS}, OP = ${numFormat1.format(value)} · PA = PB = ${numFormat2.format(len)}, ∠OAP = ∠OBP = 90°`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const o = board.create('point', [0, 0], { ...vertex, name: 'O', label: { ...label, offset: [-16, -12] } });
    board.create('circle', [o, RADIUS], {
      strokeColor: colors.ink, strokeWidth: 1.8, highlight: false,
    });

    const railStart = board.create('point', [MIN_D, 0], hidden);
    const railEnd = board.create('point', [MAX_D, 0], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 3, highlight: false,
    });

    const p = board.create('glider', [INITIAL_D, 0, rail], {
      name: 'P',
      size: 7,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, -15] },
    });

    const a = board.create('point', [() => tangentPoint(p.X(), 1)[0], () => tangentPoint(p.X(), 1)[1]], {
      ...vertex, name: 'A', label: { ...label, offset: [-4, 12] },
    });
    const b = board.create('point', [() => tangentPoint(p.X(), -1)[0], () => tangentPoint(p.X(), -1)[1]], {
      ...vertex, name: 'B', label: { ...label, offset: [-4, -18] },
    });

    board.create('segment', [o, p], { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false });
    board.create('segment', [o, a], { strokeColor: colors.ink, strokeWidth: 1.5, highlight: false });
    board.create('segment', [o, b], { strokeColor: colors.ink, strokeWidth: 1.5, highlight: false });
    board.create('segment', [p, a], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [p, b], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });

    const addRightAngle = (sign: 1 | -1) => {
      const sqSize = 0.24;
      const p1 = board.create('point', [
        () => {
          const [ax] = tangentPoint(p.X(), sign);
          return ax - (ax / RADIUS) * sqSize;
        },
        () => {
          const [, ay] = tangentPoint(p.X(), sign);
          return ay - (ay / RADIUS) * sqSize;
        },
      ], hidden);
      const p2 = board.create('point', [
        () => {
          const [ax, ay] = tangentPoint(p.X(), sign);
          const dx = p.X() - ax;
          const dy = -ay;
          const len = Math.hypot(dx, dy);
          return ax - (ax / RADIUS) * sqSize + (dx / len) * sqSize;
        },
        () => {
          const [ax, ay] = tangentPoint(p.X(), sign);
          const dx = p.X() - ax;
          const dy = -ay;
          const len = Math.hypot(dx, dy);
          return ay - (ay / RADIUS) * sqSize + (dy / len) * sqSize;
        },
      ], hidden);
      const p3 = board.create('point', [
        () => {
          const [ax, ay] = tangentPoint(p.X(), sign);
          const dx = p.X() - ax;
          const dy = -ay;
          const len = Math.hypot(dx, dy);
          return ax + (dx / len) * sqSize;
        },
        () => {
          const [ax, ay] = tangentPoint(p.X(), sign);
          const dx = p.X() - ax;
          const dy = -ay;
          const len = Math.hypot(dx, dy);
          return ay + (dy / len) * sqSize;
        },
      ], hidden);
      board.create('segment', [p1, p2], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
      board.create('segment', [p2, p3], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
    };

    addRightAngle(1);
    addRightAngle(-1);

    p.on('drag', () => {
      const clamped = Math.max(MIN_D, Math.min(MAX_D, p.X()));
      onDrag(clamped);
    });

    return (value: number) => {
      p.setPosition(JXG.COORDS_BY_USER, [value, 0]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
