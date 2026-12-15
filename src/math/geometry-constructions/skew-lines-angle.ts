import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const HALF = 1.2;
const MIN_T = 0;
const MAX_T = 1;
const INITIAL_T = 0.36;
const STEP_T = 0.02;

function project3d(x: number, y: number, z: number): [number, number] {
  return [x + 0.48 * y, z + 0.32 * y];
}

export default {
  title: 'Угол между скрещивающимися прямыми в кубе',
  instruction: 'Перемещайте точку P₁ вниз по ребру B₁B, перенося диагональ B₁D₁ параллельно самой себе.',
  prompt: 'Какой угол образует перенесённая диагональ BD с ребром AB в основании куба?',
  controlLabel: 'Положение параллельного переноса t',
  min: MIN_T,
  max: MAX_T,
  step: STEP_T,
  initial: INITIAL_T,
  boundingBox: [-2.75, 2.15, 2.75, -2.05],
  describe(value: number) {
    const pct = Math.round(value * 100);
    if (value >= 0.96) {
      return 't = 1,00 · Прямая B₁D₁ перенесена в BD · ∠ABD = 45°';
    }
    return `Сдвиг t = ${value.toFixed(2)} (${pct}%) · P₁P₂ ∥ B₁D₁ и скрещивается с AB`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label,
    };

    const pA = project3d(-HALF, -HALF, -HALF);
    const pB = project3d(HALF, -HALF, -HALF);
    const pC = project3d(HALF, HALF, -HALF);
    const pD = project3d(-HALF, HALF, -HALF);
    const pA1 = project3d(-HALF, -HALF, HALF);
    const pB1 = project3d(HALF, -HALF, HALF);
    const pC1 = project3d(HALF, HALF, HALF);
    const pD1 = project3d(-HALF, HALF, HALF);

    const a = board.create('point', pA, { ...vertex, name: 'A', label: { ...label, offset: [-18, -14] } });
    const b = board.create('point', pB, { ...vertex, name: 'B', label: { ...label, offset: [10, -16] } });
    const c = board.create('point', pC, { ...vertex, name: 'C', label: { ...label, offset: [10, -4] } });
    const d = board.create('point', pD, { ...vertex, name: 'D', label: { ...label, offset: [-22, -14] } });
    const a1 = board.create('point', pA1, { ...vertex, name: 'A₁', label: { ...label, offset: [-24, 4] } });
    const b1 = board.create('point', pB1, { ...vertex, name: 'B₁', label: { ...label, offset: [-22, 12] } });
    const c1 = board.create('point', pC1, { ...vertex, name: 'C₁', label: { ...label, offset: [10, 6] } });
    const d1 = board.create('point', pD1, { ...vertex, name: 'D₁', label: { ...label, offset: [-24, 12] } });

    // Hidden cube edges (dashed)
    const dashedEdge = { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false };
    board.create('segment', [a, d], dashedEdge);
    board.create('segment', [d, c], dashedEdge);
    board.create('segment', [d, d1], dashedEdge);

    // Visible cube edges
    const solidEdge = { strokeColor: colors.ink, strokeWidth: 1.7, highlight: false };
    board.create('segment', [b, c], solidEdge);
    board.create('segment', [c, c1], solidEdge);
    board.create('segment', [a, a1], solidEdge);
    board.create('segment', [b, b1], solidEdge);
    board.create('segment', [a1, b1], solidEdge);
    board.create('segment', [b1, c1], solidEdge);
    board.create('segment', [c1, d1], solidEdge);
    board.create('segment', [d1, a1], solidEdge);

    // Highlighted base edge AB
    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.8, highlight: false });

    // Original top diagonal B1D1
    board.create('segment', [b1, d1], { strokeColor: colors.muted, strokeWidth: 1.8, dash: 2, highlight: false });

    // Bottom diagonal BD (shown faintly as target)
    board.create('segment', [b, d], { strokeColor: colors.muted, strokeWidth: 1.4, dash: 3, highlight: false });

    let currentT = INITIAL_T;

    // Rail along vertical edge B1B
    const p1 = board.create('glider', [
      pB1[0] + INITIAL_T * (pB[0] - pB1[0]),
      pB1[1] + INITIAL_T * (pB[1] - pB1[1]),
      board.create('segment', [b1, b], hidden),
    ], {
      name: 'P₁',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [12, 8] },
    });

    const p2 = board.create('point', [
      () => pD1[0] + currentT * (pD[0] - pD1[0]),
      () => pD1[1] + currentT * (pD[1] - pD1[1]),
    ], {
      fixed: true,
      highlight: false,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      name: 'P₂',
      label: { ...label, strokeColor: colors.accent, offset: [12, 10] },
    });

    // Sliding parallel copy P1P2
    board.create('segment', [p1, p2], {
      strokeColor: colors.accent,
      strokeWidth: 2.6,
      highlight: false,
    });

    // Angle label shown when P1 reaches B
    board.create('text', [
      pB[0] - 0.55,
      pB[1] + 0.14,
      () => (currentT >= 0.96 ? '45°' : ''),
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.accent,
    });

    p1.on('drag', () => {
      const totalDy = pB[1] - pB1[1];
      const rawT = totalDy !== 0 ? (p1.Y() - pB1[1]) / totalDy : 0;
      currentT = Math.max(MIN_T, Math.min(MAX_T, rawT));
      onDrag(currentT);
    });

    return (value: number) => {
      currentT = Math.max(MIN_T, Math.min(MAX_T, value));
      p1.setPosition(JXG.COORDS_BY_USER, [
        pB1[0] + currentT * (pB[0] - pB1[0]),
        pB1[1] + currentT * (pB[1] - pB1[1]),
      ]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
