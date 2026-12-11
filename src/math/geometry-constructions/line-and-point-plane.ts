import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_ANGLE = 0;
const MAX_ANGLE = 180;
const INITIAL_ANGLE = 25;
const TARGET_ANGLE = 55;
const R_M = 1.55;
const X_M = 0.4;
const RAIL_Y = -1.75;
const RAIL_LEFT = -2.4;
const RAIL_RIGHT = 2.4;

function project3d(x: number, y: number, z: number): [number, number] {
  return [x + 0.42 * y, z + 0.28 * y];
}

function angleToRailX(deg: number): number {
  return RAIL_LEFT + ((deg - MIN_ANGLE) / (MAX_ANGLE - MIN_ANGLE)) * (RAIL_RIGHT - RAIL_LEFT);
}

function railXToAngle(rx: number): number {
  const t = Math.max(0, Math.min(1, (rx - RAIL_LEFT) / (RAIL_RIGHT - RAIL_LEFT)));
  return Math.round(MIN_ANGLE + t * (MAX_ANGLE - MIN_ANGLE));
}

export default {
  title: 'Прямая и не лежащая на ней точка задают плоскость',
  instruction: 'Вращайте плоскость α вокруг прямой l с помощью ползунка и найдите положение, в котором она проходит через точку M.',
  prompt: 'Сколько различных плоскостей можно провести через прямую l и не лежащую на ней точку M?',
  controlLabel: 'Угол поворота плоскости α вокруг прямой l (°)',
  min: MIN_ANGLE,
  max: MAX_ANGLE,
  step: 1,
  initial: INITIAL_ANGLE,
  boundingBox: [-3.6, 2.75, 3.6, -2.35],
  describe(value: number) {
    const diff = Math.abs(value - TARGET_ANGLE);
    if (diff <= 1.5) {
      return `α = ${Math.round(value)}° · Точка M принадлежит плоскости α (единственное положение)`;
    }
    return `α = ${Math.round(value)}° · Точка M не лежит в плоскости α (нужно ${TARGET_ANGLE}°)`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    let currentDeg = INITIAL_ANGLE;
    const rad = () => (currentDeg * Math.PI) / 180;
    const hitsM = () => Math.abs(currentDeg - TARGET_ANGLE) <= 1.5;

    // Rotating plane corners in 3D: x in [-2.2, 2.2], s in [-0.95, 1.85]
    const planePt = (x: number, s: number): [number, number] => {
      const r = rad();
      return project3d(x, s * Math.cos(r), s * Math.sin(r));
    };

    const c1 = board.create('point', [() => planePt(-2.2, -0.95)[0], () => planePt(-2.2, -0.95)[1]], hidden);
    const c2 = board.create('point', [() => planePt(2.2, -0.95)[0], () => planePt(2.2, -0.95)[1]], hidden);
    const c3 = board.create('point', [() => planePt(2.2, 1.85)[0], () => planePt(2.2, 1.85)[1]], hidden);
    const c4 = board.create('point', [() => planePt(-2.2, 1.85)[0], () => planePt(-2.2, 1.85)[1]], hidden);

    board.create('polygon', [c1, c2, c3, c4], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      highlight: false,
      borders: {
        strokeColor: colors.accent,
        strokeWidth: 1.6,
        highlight: false,
      },
    });

    // Plane label alpha
    board.create('text', [
      () => planePt(-1.85, 1.55)[0],
      () => planePt(-1.85, 1.55)[1],
      'α',
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.accent,
    });

    // Fixed line l along x-axis
    const lLeft = board.create('point', project3d(-2.9, 0, 0), hidden);
    const lRight = board.create('point', project3d(2.9, 0, 0), hidden);
    board.create('segment', [lLeft, lRight], {
      strokeColor: colors.ink,
      strokeWidth: 2.4,
      highlight: false,
    });
    board.create('text', [-2.85, 0.25, 'l'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.ink,
    });

    // Projection of M onto l
    const mFoot = board.create('point', project3d(X_M, 0, 0), {
      fixed: true,
      highlight: false,
      size: 2.5,
      strokeColor: colors.muted,
      fillColor: colors.muted,
      name: '',
    });

    // External fixed point M at TARGET_ANGLE
    const targetRad = (TARGET_ANGLE * Math.PI) / 180;
    const mCoords = project3d(X_M, R_M * Math.cos(targetRad), R_M * Math.sin(targetRad));
    const mPt = board.create('point', mCoords, {
      fixed: true,
      highlight: false,
      size: 5,
      strokeColor: colors.ink,
      fillColor: () => (hitsM() ? colors.accent : colors.paper),
      strokeWidth: 2,
      name: 'M',
      label: { ...label, offset: [10, 6] },
    });

    // Dashed guide from line l to M
    board.create('segment', [mFoot, mPt], {
      strokeColor: colors.muted,
      strokeWidth: 1.4,
      dash: 2,
      highlight: false,
    });

    // Control rail at bottom
    const railStart = board.create('point', [RAIL_LEFT, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_RIGHT, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 2,
      highlight: false,
    });

    const targetTick = board.create('point', [angleToRailX(TARGET_ANGLE), RAIL_Y], {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.muted,
      fillColor: colors.paper,
      strokeWidth: 1.5,
      name: '',
    });
    void targetTick;

    const slider = board.create('glider', [angleToRailX(INITIAL_ANGLE), RAIL_Y, rail], {
      name: 'α',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-5, -18] },
    });

    slider.on('drag', () => {
      const next = railXToAngle(slider.X());
      currentDeg = next;
      onDrag(next);
    });

    return (value: number) => {
      currentDeg = Math.max(MIN_ANGLE, Math.min(MAX_ANGLE, value));
      slider.setPosition(JXG.COORDS_BY_USER, [angleToRailX(currentDeg), RAIL_Y]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
