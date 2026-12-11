import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_K = 0.15;
const MAX_K = 0.85;
const INITIAL_K = 0.5;
const STEP_K = 0.05;

const A_3D: [number, number, number] = [-1.2, 0.2, 1.25];
const B_3D: [number, number, number] = [1.6, 0.3, 0.75];
const DIR_3D: [number, number, number] = [-0.25, -0.15, -1.0];
const PLANE_Z = -0.9;

function project3d(x: number, y: number, z: number): [number, number] {
  return [x + 0.45 * y, z + 0.3 * y];
}

function projectToPlane(p: [number, number, number]): [number, number, number] {
  const s = (PLANE_Z - p[2]) / DIR_3D[2];
  return [p[0] + s * DIR_3D[0], p[1] + s * DIR_3D[1], PLANE_Z];
}

function lerp3d(p1: [number, number, number], p2: [number, number, number], k: number): [number, number, number] {
  return [
    p1[0] + k * (p2[0] - p1[0]),
    p1[1] + k * (p2[1] - p1[1]),
    p1[2] + k * (p2[2] - p1[2]),
  ];
}

export default {
  title: 'Сохранение отношения отрезков при параллельном проектировании',
  instruction: 'Перемещайте точку M по отрезку AB и наблюдайте за положением её параллельной проекции M′.',
  prompt: 'Как соотносятся отношения AM : MB и A′M′ : M′B′ при изменении положения точки M?',
  controlLabel: 'Отношение k = AM / AB',
  min: MIN_K,
  max: MAX_K,
  step: STEP_K,
  initial: INITIAL_K,
  boundingBox: [-3.35, 1.95, 3.35, -1.65],
  describe(value: number) {
    const ratio = value / (1 - value);
    return `AM / AB = ${value.toFixed(2)} · A′M′ / A′B′ = ${value.toFixed(2)} · AM : MB = A′M′ : M′B′ = ${ratio.toFixed(2)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label,
    };

    // Projection plane pi at z = PLANE_Z
    const pl1 = board.create('point', project3d(-2.45, -0.85, PLANE_Z), hidden);
    const pl2 = board.create('point', project3d(2.45, -0.85, PLANE_Z), hidden);
    const pl3 = board.create('point', project3d(2.45, 0.85, PLANE_Z), hidden);
    const pl4 = board.create('point', project3d(-2.45, 0.85, PLANE_Z), hidden);
    board.create('polygon', [pl1, pl2, pl3, pl4], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.25,
      highlight: false,
      borders: { strokeColor: colors.muted, strokeWidth: 1.4, highlight: false },
    });
    const piLabelPos = project3d(-2.2, 0.65, PLANE_Z);
    board.create('text', [piLabelPos[0], piLabelPos[1], 'π'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.muted,
    });

    const a2d = project3d(...A_3D);
    const b2d = project3d(...B_3D);
    const ap3d = projectToPlane(A_3D);
    const bp3d = projectToPlane(B_3D);
    const ap2d = project3d(...ap3d);
    const bp2d = project3d(...bp3d);

    const a = board.create('point', a2d, { ...vertex, name: 'A', label: { ...label, offset: [-14, 10] } });
    const b = board.create('point', b2d, { ...vertex, name: 'B', label: { ...label, offset: [8, 10] } });
    const ap = board.create('point', ap2d, { ...vertex, name: 'A′', label: { ...label, offset: [-18, -16] } });
    const bp = board.create('point', bp2d, { ...vertex, name: 'B′', label: { ...label, offset: [8, -16] } });

    const abSeg = board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.4, highlight: false });
    board.create('segment', [ap, bp], { strokeColor: colors.ink, strokeWidth: 2.4, highlight: false });

    // Parallel projection rays AA' and BB'
    const rayStyle = { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false };
    board.create('segment', [a, ap], rayStyle);
    board.create('segment', [b, bp], rayStyle);

    let currentK = INITIAL_K;
    const initM2d = project3d(...lerp3d(A_3D, B_3D, INITIAL_K));

    const m = board.create('glider', [initM2d[0], initM2d[1], abSeg], {
      name: 'M',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [2, 12] },
    });

    const mp = board.create('point', [
      () => ap2d[0] + currentK * (bp2d[0] - ap2d[0]),
      () => ap2d[1] + currentK * (bp2d[1] - ap2d[1]),
    ], {
      fixed: true,
      highlight: false,
      size: 4.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      name: 'M′',
      label: { ...label, strokeColor: colors.accent, offset: [4, -18] },
    });

    board.create('segment', [m, mp], {
      strokeColor: colors.accent,
      strokeWidth: 1.8,
      dash: 2,
      highlight: false,
    });

    m.on('drag', () => {
      const dx = b2d[0] - a2d[0];
      const dy = b2d[1] - a2d[1];
      const len2 = dx * dx + dy * dy;
      const rawK = len2 > 0 ? ((m.X() - a2d[0]) * dx + (m.Y() - a2d[1]) * dy) / len2 : INITIAL_K;
      const clamped = Math.max(MIN_K, Math.min(MAX_K, rawK));
      currentK = clamped;
      if (rawK !== clamped) {
        m.setPosition(JXG.COORDS_BY_USER, [a2d[0] + clamped * dx, a2d[1] + clamped * dy]);
      }
      onDrag(clamped);
    });

    return (value: number) => {
      currentK = Math.max(MIN_K, Math.min(MAX_K, value));
      m.setPosition(JXG.COORDS_BY_USER, [
        a2d[0] + currentK * (b2d[0] - a2d[0]),
        a2d[1] + currentK * (b2d[1] - a2d[1]),
      ]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
