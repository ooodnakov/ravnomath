import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_T = -1.5;
const MAX_T = 2.0;
const STEP = 0.1;
const INITIAL_T = 1.0;

// M0 = (1, 1, 1), s = (-1, 1, 0.5)
const M0: [number, number, number] = [1, 1, 1];
const S_VEC: [number, number, number] = [-1, 1, 0.5];

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

function project3D(x: number, y: number, z: number): [number, number] {
  return [y - 0.65 * x, z - 0.42 * x];
}

function linePoint(t: number): [number, number] {
  return project3D(M0[0] + t * S_VEC[0], M0[1] + t * S_VEC[1], M0[2] + t * S_VEC[2]);
}

export default {
  title: 'Параметрическое уравнение прямой в пространстве',
  instruction: 'Передвигайте точку M вдоль прямой или меняйте параметр t ползунком.',
  prompt: 'Как меняется положение точки M(t) относительно опорной точки M₀ при изменении параметра t?',
  controlLabel: 'Параметр t',
  min: MIN_T,
  max: MAX_T,
  step: STEP,
  initial: INITIAL_T,
  boundingBox: [-3.2, 3.2, 4.4, -2.4],
  describe(value: number) {
    const x = M0[0] + value * S_VEC[0];
    const y = M0[1] + value * S_VEC[1];
    const z = M0[2] + value * S_VEC[2];
    return `t = ${format(value)} · M(${format(x)}; ${format(y)}; ${format(z)})`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    const o = board.create('point', [0, 0], {
      ...fixedPt,
      name: 'O',
      label: { ...label, offset: [-16, -12] },
    });

    // Coordinate axes Ox, Oy, Oz
    const axXPos = project3D(3.2, 0, 0);
    const axYPos = project3D(0, 3.6, 0);
    const axZPos = project3D(0, 0, 2.8);
    const axX = board.create('point', axXPos, hidden);
    const axY = board.create('point', axYPos, hidden);
    const axZ = board.create('point', axZPos, hidden);
    const axisStyle = { strokeColor: colors.muted, strokeWidth: 1.3, lastArrow: true, highlight: false };
    board.create('segment', [o, axX], axisStyle);
    board.create('segment', [o, axY], axisStyle);
    board.create('segment', [o, axZ], axisStyle);

    board.create('text', [axXPos[0] - 0.2, axXPos[1] - 0.25, 'x'], { display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted });
    board.create('text', [axYPos[0] - 0.1, axYPos[1] - 0.25, 'y'], { display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted });
    board.create('text', [axZPos[0] + 0.12, axZPos[1] - 0.1, 'z'], { display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted });

    // Extended line backdrop
    const extStart = board.create('point', linePoint(MIN_T - 0.35), hidden);
    const extEnd = board.create('point', linePoint(MAX_T + 0.35), hidden);
    board.create('segment', [extStart, extEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
    });

    // Rail for glider M
    const railStart = board.create('point', linePoint(MIN_T), hidden);
    const railEnd = board.create('point', linePoint(MAX_T), hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 2,
      highlight: false,
    });

    const m0 = board.create('point', linePoint(0), {
      ...fixedPt,
      size: 3.5,
      name: 'M₀',
      label: { ...label, offset: [-6, 14] },
    });

    // Position vector r0 = OM0
    board.create('segment', [o, m0], {
      strokeColor: colors.ink,
      strokeWidth: 1.6,
      lastArrow: true,
      highlight: false,
    });

    // Unit direction vector s from M0
    const sTip = board.create('point', linePoint(1), hidden);
    board.create('segment', [m0, sTip], {
      strokeColor: colors.muted,
      strokeWidth: 1.6,
      lastArrow: true,
      highlight: false,
    });

    const m = board.create('glider', [...linePoint(INITIAL_T), rail], {
      name: 'M',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    // Vector t*s from M0 to M
    board.create('segment', [m0, m], {
      strokeColor: colors.accent,
      strokeWidth: 2.2,
      lastArrow: true,
      highlight: false,
    });

    const pStart = linePoint(MIN_T);
    const pEnd = linePoint(MAX_T);
    const dx = pEnd[0] - pStart[0];

    m.on('drag', () => {
      const frac = (m.X() - pStart[0]) / dx;
      const tVal = MIN_T + frac * (MAX_T - MIN_T);
      onDrag(tVal);
    });

    return (value: number) => {
      m.setPosition(JXG.COORDS_BY_USER, linePoint(value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
