import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 20;
const MAX = 140;
const STEP = 2;
const INITIAL = 76;
const AX = 3.6;
const AY = 0.4;
const RADIUS_B = 3.2;
const DEG = Math.PI / 180;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function coordsB(angleDeg: number): [number, number] {
  const rad = angleDeg * DEG;
  return [RADIUS_B * Math.cos(rad), RADIUS_B * Math.sin(rad)];
}

const vectorTriangleMedian: GeometryConstruction = {
  title: 'Вектор медианы треугольника',
  instruction: 'Перемещайте вершину B по дуге или меняйте угол ползунком.',
  prompt: 'Почему вектор медианы OM равен полусумме векторов OA и OB?',
  controlLabel: 'Положение вершины B (угол, °)',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.55, 4.3, 7.4, -3.55],
  describe(value: number) {
    const [bx, by] = coordsB(value);
    const mx = (AX + bx) / 2;
    const my = (AY + by) / 2;
    const len = Math.hypot(mx, my);
    return `M(${numFormat.format(mx)}; ${numFormat.format(my)}), |OM| = ${numFormat.format(len)}, OM = ½(OA + OB)`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angleDeg = INITIAL;
    const currentDeg = () => angleDeg;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const origin = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });
    const pointA = board.create('point', [AX, AY], {
      name: 'A', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [8, -14] },
    });

    const guideCircle = board.create('circle', [origin, RADIUS_B], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, strokeOpacity: 0.45, highlight: false,
    });
    const pointB = board.create('glider', [...coordsB(INITIAL), guideCircle], {
      name: 'B', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-12, 12] },
    });

    const pointM = board.create('point', [
      () => (AX + coordsB(currentDeg())[0]) / 2,
      () => (AY + coordsB(currentDeg())[1]) / 2,
    ], {
      name: 'M', fixed: true, size: 4, strokeColor: colors.accent, fillColor: colors.paper,
      strokeWidth: 2, label: { ...label, strokeColor: colors.accent, offset: [8, 8] },
    });

    const pointP = board.create('point', [
      () => AX + coordsB(currentDeg())[0],
      () => AY + coordsB(currentDeg())[1],
    ], {
      name: 'A+B', fixed: true, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [8, 8], fontSize: 13 },
    });

    board.create('polygon', [origin, pointA, pointB], {
      fillColor: colors.accentSoft, fillOpacity: 0.25, highlight: false,
      borders: { strokeWidth: 0 },
    });

    board.create('segment', [origin, pointA], {
      strokeColor: colors.ink, strokeWidth: 2, lastArrow: true, highlight: false,
    });
    board.create('segment', [origin, pointB], {
      strokeColor: colors.ink, strokeWidth: 2, lastArrow: true, highlight: false,
    });
    board.create('segment', [pointA, pointB], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });
    board.create('segment', [pointA, pointP], {
      strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false,
    });
    board.create('segment', [pointB, pointP], {
      strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false,
    });
    board.create('segment', [origin, pointP], {
      strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, lastArrow: true, highlight: false,
    });
    board.create('segment', [origin, pointM], {
      strokeColor: colors.accent, strokeWidth: 2.5, lastArrow: true, highlight: false,
    });

    const apply = (next: number) => {
      angleDeg = Math.max(MIN, Math.min(MAX, next));
      pointB.setPosition(JXG.COORDS_BY_USER, coordsB(angleDeg));
      board.update();
    };
    pointB.on('drag', () => {
      let raw = Math.atan2(pointB.Y(), pointB.X()) / DEG;
      if (raw < -90) raw += 360;
      const clamped = Math.max(MIN, Math.min(MAX, raw));
      onDrag(clamped);
    });

    return apply;
  },
};

export default vectorTriangleMedian;
