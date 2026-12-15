import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const AX = -3.0;
const CX = 1.2;
const DX = 3.7;
const BASE_Y = -1.2;
const TOP_Y = 2.1;
const MIN_X = -2.4;
const MAX_X = 2.0;
const INITIAL_X = -0.7;
const DEG = Math.PI / 180;

function computeAngles(bx: number) {
  const angA = Math.atan2(TOP_Y - BASE_Y, bx - AX) / DEG;
  const extC = Math.atan2(TOP_Y - BASE_Y, bx - CX) / DEG;
  const angB = extC - angA;
  return { angA, angB, extC };
}

const construction: GeometryConstruction = {
  title: 'Внешний угол треугольника',
  instruction: 'Перемещайте вершину B вдоль верхней линии и сравните углы.',
  prompt: 'Как внешний угол BCD связан с двумя внутренними углами A и B, не смежными с ним?',
  controlLabel: 'Положение вершины B',
  min: MIN_X,
  max: MAX_X,
  step: 0.1,
  initial: INITIAL_X,
  boundingBox: [-3.9, 3.0, 4.3, -2.1],
  describe(value: number) {
    const { angA, angB } = computeAngles(value);
    const a = Math.round(angA);
    const b = Math.round(angB);
    return `∠A = ${a}°, ∠B = ${b}° · Внешний ∠BCD = ${a + b}°`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let bx = INITIAL_X;
    const current = () => computeAngles(bx);
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [AX, BASE_Y], {
      ...fixedVertex, name: 'A', label: { ...label, offset: [-16, -14] },
    });
    const c = board.create('point', [CX, BASE_Y], {
      ...fixedVertex, name: 'C', label: { ...label, offset: [-6, -20] },
    });
    const d = board.create('point', [DX, BASE_Y], {
      ...fixedVertex, name: 'D', size: 2.5, label: { ...label, offset: [8, -14] },
    });

    const railStart = board.create('point', [MIN_X, TOP_Y], hidden);
    const railEnd = board.create('point', [MAX_X, TOP_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 3, highlight: false,
    });

    const b = board.create('glider', [INITIAL_X, TOP_Y, rail], {
      name: 'B',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-4, 15] },
    });

    board.create('segment', [a, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [c, d], { strokeColor: colors.muted, strokeWidth: 2, dash: 2, highlight: false });

    board.create('nonreflexangle', [c, a, b], {
      name: () => `${Math.round(current().angA)}°`,
      radius: 0.74,
      fillColor: colors.accentSoft,
      fillOpacity: 0.4,
      strokeColor: colors.ink,
      label: { ...label, strokeColor: colors.ink },
    });

    board.create('nonreflexangle', [a, b, c], {
      name: () => `${Math.round(current().angB)}°`,
      radius: 0.74,
      fillColor: colors.accentSoft,
      fillOpacity: 0.4,
      strokeColor: colors.ink,
      label: { ...label, strokeColor: colors.ink },
    });

    board.create('nonreflexangle', [d, c, b], {
      name: () => `${Math.round(current().angA) + Math.round(current().angB)}°`,
      radius: 0.82,
      fillColor: colors.accentSoft,
      fillOpacity: 0.65,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    const apply = (next: number) => {
      bx = next;
      b.setPosition(JXG.COORDS_BY_USER, [next, TOP_Y]);
      board.update();
    };

    b.on('drag', () => {
      bx = b.X();
      onDrag(b.X());
    });

    return apply;
  },
};

export default construction;
