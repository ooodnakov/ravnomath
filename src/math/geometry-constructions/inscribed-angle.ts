import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const RADIUS = 2;
const A_ANGLE = 140;
const B_ANGLE = 40;
const ARC_START = 200;
const ARC_END = 340;
const INITIAL = 270;
const DEG = Math.PI / 180;

function pointOnCircle(angle: number): [number, number] {
  return [RADIUS * Math.cos(angle * DEG), RADIUS * Math.sin(angle * DEG)];
}

function angleAtC(angle: number): number {
  const [ax, ay] = pointOnCircle(A_ANGLE);
  const [bx, by] = pointOnCircle(B_ANGLE);
  const [cx, cy] = pointOnCircle(angle);
  const u = [ax - cx, ay - cy];
  const v = [bx - cx, by - cy];
  const cosine = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v));
  return Math.acos(Math.max(-1, Math.min(1, cosine))) / DEG;
}

const construction = {
  title: 'Вписанный угол и центральный угол',
  instruction: 'Перемещайте точку C по большой дуге окружности.',
  prompt: 'Как связаны вписанный угол ACB и центральный угол AOB, опирающиеся на одну дугу AB?',
  controlLabel: 'Положение точки C на большой дуге',
  min: ARC_START,
  max: ARC_END,
  step: 1,
  initial: INITIAL,
  boundingBox: [-2.55, 2.45, 2.55, -2.65] as [number, number, number, number],
  describe(value: number) {
    return `∠AOB = 100°, ∠ACB = ${Math.round(angleAtC(value))}° · C прошла ${value - ARC_START}° от начала шкалы`;
  },
  setup(board: JXG.Board, colors: { ink: string; muted: string; accent: string; paper: string; accentSoft: string }, onDrag: (value: number) => void) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 16 };
    const center = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-18, -12] },
    });
    const circle = board.create('circle', [center, RADIUS], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });
    const a = board.create('point', pointOnCircle(A_ANGLE), {
      name: 'A', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-18, 8] },
    });
    const b = board.create('point', pointOnCircle(B_ANGLE), {
      name: 'B', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [10, 8] },
    });
    const c = board.create('glider', [...pointOnCircle(INITIAL), circle], {
      name: 'C', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [9, -15] },
    });
    board.create('segment', [center, a], { strokeColor: colors.ink, strokeWidth: 1.5, highlight: false });
    board.create('segment', [center, b], { strokeColor: colors.ink, strokeWidth: 1.5, highlight: false });
    board.create('segment', [a, c], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });
    board.create('nonreflexangle', [a, center, b], {
      name: '100°', radius: 0.55, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, label: { ...label, strokeColor: colors.accent },
    });
    board.create('nonreflexangle', [a, c, b], {
      name: '50°', radius: 0.36, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, label: { ...label, strokeColor: colors.accent },
    });
    const apply = (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, pointOnCircle(value));
      board.update();
    };
    c.on('drag', () => {
      const raw = Math.atan2(c.Y(), c.X()) / DEG;
      // Put the wrap point on the opposite arc so a slight overshoot stays at the closest endpoint.
      onDrag(raw < 90 ? raw + 360 : raw);
    });
    return apply;
  },
} satisfies GeometryConstruction;

export default construction;
