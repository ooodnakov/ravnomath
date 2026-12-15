import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_T = 0.2;
const MAX_T = 0.9;
const INITIAL_T = 0.5;
const STEP_T = 0.02;

// Map unit cube [0,1]^3 to centered [-1.2, 1.2]^3 and project to 2D
function cubeProj(x: number, y: number, z: number): [number, number] {
  const cx = (x - 0.5) * 2.4;
  const cy = (y - 0.5) * 2.4;
  const cz = (z - 0.5) * 2.4;
  return [cx + 0.45 * cy, cz + 0.3 * cy];
}

export default {
  title: 'Построение сечения куба методом следов',
  instruction: 'Перемещайте точку K по ребру BB₁ и наблюдайте, как след MNX определяет сечение куба.',
  prompt: 'При каких значениях отношения BK / BB₁ сечение куба плоскостью MNK является шестиугольником?',
  controlLabel: 'Положение точки K на ребре BB₁ (t = BK / BB₁)',
  min: MIN_T,
  max: MAX_T,
  step: STEP_T,
  initial: INITIAL_T,
  boundingBox: [-2.6, 2.15, 2.6, -2.45],
  describe(value: number) {
    if (value <= 1 / 3 + 0.01) {
      return `t = ${value.toFixed(2)} · Луч XK пересекает ребро CC₁ · Сечение — пятиугольник`;
    }
    return `t = ${value.toFixed(2)} · Луч XK пересекает ребро B₁C₁ · Сечение — шестиугольник`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true,
      highlight: false,
      size: 2.8,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label,
    };

    const pA = cubeProj(0, 0, 0);
    const pB = cubeProj(1, 0, 0);
    const pC = cubeProj(1, 1, 0);
    const pD = cubeProj(0, 1, 0);
    const pA1 = cubeProj(0, 0, 1);
    const pB1 = cubeProj(1, 0, 1);
    const pC1 = cubeProj(1, 1, 1);
    const pD1 = cubeProj(0, 1, 1);

    const a = board.create('point', pA, { ...vertex, name: 'A', label: { ...label, offset: [-16, -14] } });
    const b = board.create('point', pB, { ...vertex, name: 'B', label: { ...label, offset: [10, -16] } });
    const c = board.create('point', pC, { ...vertex, name: 'C', label: { ...label, offset: [10, -4] } });
    const d = board.create('point', pD, { ...vertex, name: 'D', label: { ...label, offset: [-18, -14] } });
    const a1 = board.create('point', pA1, { ...vertex, name: 'A₁', label: { ...label, offset: [-22, 4] } });
    const b1 = board.create('point', pB1, { ...vertex, name: 'B₁', label: { ...label, offset: [-26, 8] } });
    const c1 = board.create('point', pC1, { ...vertex, name: 'C₁', label: { ...label, offset: [10, 6] } });
    const d1 = board.create('point', pD1, { ...vertex, name: 'D₁', label: { ...label, offset: [-26, 12] } });

    const dashedEdge = { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false };
    board.create('segment', [a, d], dashedEdge);
    board.create('segment', [d, c], dashedEdge);
    board.create('segment', [d, d1], dashedEdge);

    const solidEdge = { strokeColor: colors.ink, strokeWidth: 1.6, highlight: false };
    board.create('segment', [a, b], solidEdge);
    board.create('segment', [b, c], solidEdge);
    board.create('segment', [c, c1], solidEdge);
    board.create('segment', [a, a1], solidEdge);
    board.create('segment', [b, b1], solidEdge);
    board.create('segment', [a1, b1], solidEdge);
    board.create('segment', [b1, c1], solidEdge);
    board.create('segment', [c1, d1], solidEdge);
    board.create('segment', [d1, a1], solidEdge);

    // Fixed midpoints M on AB, N on AD, and trace intersection X on CB extended
    const mPt = board.create('point', cubeProj(0.5, 0, 0), {
      ...vertex,
      size: 3.5,
      name: 'M',
      label: { ...label, offset: [-6, -16] },
    });
    const nPt = board.create('point', cubeProj(0, 0.5, 0), {
      ...vertex,
      size: 3.5,
      name: 'N',
      label: { ...label, offset: [-18, 2] },
    });
    const xPt = board.create('point', cubeProj(1, -0.5, 0), {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.muted,
      fillColor: colors.paper,
      strokeWidth: 1.8,
      name: 'X',
      label: { ...label, strokeColor: colors.muted, offset: [8, -10] },
    });

    // Base trace line N -> M -> X and extension of CB to X
    board.create('segment', [nPt, xPt], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [b, xPt], { strokeColor: colors.muted, strokeWidth: 1.2, dash: 3, highlight: false });

    let currentT = INITIAL_T;

    // Draggable glider K on BB1 (clamped to [MIN_T, MAX_T])
    const railBB1 = board.create('segment', [b, b1], hidden);
    const kInit = cubeProj(1, 0, INITIAL_T);
    const kPt = board.create('glider', [kInit[0], kInit[1], railBB1], {
      name: 'K',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [12, -10] },
    });

    // Dynamic section vertices P, Q, L
    const pCoords = () => (currentT <= 1 / 3 ? cubeProj(1, 1, 3 * currentT) : cubeProj(1, 1 / (2 * currentT) - 0.5, 1));
    const qCoords = () => (currentT <= 1 / 3 ? cubeProj(1, 1, 3 * currentT) : cubeProj(1 / (2 * currentT) - 0.5, 1, 1));
    const lCoords = () => cubeProj(0, 1, currentT);

    const pPt = board.create('point', [() => pCoords()[0], () => pCoords()[1]], {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      name: 'P',
      label: { ...label, strokeColor: colors.accent, offset: [14, 10] },
    });
    const qPt = board.create('point', [() => qCoords()[0], () => qCoords()[1]], {
      fixed: true,
      highlight: false,
      size: () => (currentT <= 1 / 3 ? 0 : 3.5),
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      name: () => (currentT <= 1 / 3 ? '' : 'Q'),
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });
    const lPt = board.create('point', [() => lCoords()[0], () => lCoords()[1]], {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      name: 'L',
      label: { ...label, strokeColor: colors.accent, offset: [-20, -14] },
    });

    // Section polygon MKPQLN (when t <= 1/3, P and Q coincide on CC1)
    board.create('polygon', [mPt, kPt, pPt, qPt, lPt, nPt], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      highlight: false,
      borders: { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false },
    });

    // Trace construction line from X through K to P
    board.create('segment', [xPt, kPt], {
      strokeColor: colors.muted,
      strokeWidth: 1.4,
      dash: 2,
      highlight: false,
    });

    kPt.on('drag', () => {
      const totalDy = pB1[1] - pB[1];
      const rawT = totalDy !== 0 ? (kPt.Y() - pB[1]) / totalDy : INITIAL_T;
      const clamped = Math.max(MIN_T, Math.min(MAX_T, rawT));
      currentT = clamped;
      if (rawT !== clamped) {
        kPt.setPosition(JXG.COORDS_BY_USER, cubeProj(1, 0, clamped));
      }
      onDrag(clamped);
    });

    return (value: number) => {
      currentT = Math.max(MIN_T, Math.min(MAX_T, value));
      kPt.setPosition(JXG.COORDS_BY_USER, cubeProj(1, 0, currentT));
      board.update();
    };
  },
} satisfies GeometryConstruction;
