import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const RADIUS = 2.5;
const A_ANGLE = 210;
const B_ANGLE = 125;
const C_ANGLE = 35;
const MIN_D = -130;
const MAX_D = 15;
const STEP = 1;
const INITIAL_D = -60;
const DEG = Math.PI / 180;

function pointOnCircle(angle: number): [number, number] {
  return [RADIUS * Math.cos(angle * DEG), RADIUS * Math.sin(angle * DEG)];
}

function vertexAngle(p1: number, vertex: number, p2: number): number {
  const [x1, y1] = pointOnCircle(p1);
  const [vx, vy] = pointOnCircle(vertex);
  const [x2, y2] = pointOnCircle(p2);
  const u = [x1 - vx, y1 - vy];
  const v = [x2 - vx, y2 - vy];
  const cos = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v));
  return Math.acos(Math.max(-1, Math.min(1, cos))) / DEG;
}

export default {
  title: 'Вписанный четырёхугольник',
  instruction: 'Передвигайте вершину D по нижней дуге окружности.',
  prompt: 'Чему равна сумма противоположных углов ∠B и ∠D вписанного четырёхугольника?',
  controlLabel: 'Положение вершины D на окружности',
  min: MIN_D,
  max: MAX_D,
  step: STEP,
  initial: INITIAL_D,
  boundingBox: [-3.2, 3.1, 3.2, -3.2],
  describe(value: number) {
    const angleB = Math.round(vertexAngle(A_ANGLE, B_ANGLE, C_ANGLE));
    const angleD = Math.round(vertexAngle(C_ANGLE, value, A_ANGLE));
    return `∠B = ${angleB}°, ∠D = ${angleD}° · ∠B + ∠D = ${angleB + angleD}°`;
  },
  setup(board, colors, onDrag) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const o = board.create('point', [0, 0], {
      ...fixedPt, name: 'O', label: { ...label, offset: [-14, -12] },
    });
    const circle = board.create('circle', [o, RADIUS], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });

    const a = board.create('point', pointOnCircle(A_ANGLE), {
      ...fixedPt, name: 'A', label: { ...label, offset: [-18, -10] },
    });
    const b = board.create('point', pointOnCircle(B_ANGLE), {
      ...fixedPt, name: 'B', label: { ...label, offset: [-10, 12] },
    });
    const c = board.create('point', pointOnCircle(C_ANGLE), {
      ...fixedPt, name: 'C', label: { ...label, offset: [10, 10] },
    });

    const d = board.create('glider', [...pointOnCircle(INITIAL_D), circle], {
      name: 'D',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, -14] },
    });

    board.create('polygon', [a, b, c, d], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.2,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    });

    board.create('nonreflexangle', [a, b, c], {
      name: '', radius: 0.45, fillColor: colors.accentSoft, fillOpacity: 0.6,
      strokeColor: colors.accent, highlight: false,
    });
    board.create('nonreflexangle', [c, d, a], {
      name: '', radius: 0.45, fillColor: colors.accentSoft, fillOpacity: 0.6,
      strokeColor: colors.accent, highlight: false,
    });

    d.on('drag', () => {
      let raw = Math.atan2(d.Y(), d.X()) / DEG;
      if (raw > 100) raw -= 360;
      const clamped = Math.max(MIN_D, Math.min(MAX_D, raw));
      if (clamped !== raw) {
        d.setPosition(JXG.COORDS_BY_USER, pointOnCircle(clamped));
      }
      onDrag(clamped);
    });

    return (value: number) => {
      d.setPosition(JXG.COORDS_BY_USER, pointOnCircle(value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
