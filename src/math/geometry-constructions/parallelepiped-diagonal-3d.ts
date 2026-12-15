import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const A = 3;
const B = 4;
const DX = 1.6;
const DY = 1.1;
const MIN = 1;
const MAX = 6;
const STEP = 0.5;
const INITIAL = 4;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

export default {
  title: 'Диагональ прямоугольного параллелепипеда',
  instruction: 'Перетаскивайте вершину C₁ по вертикальному ребру или меняйте высоту c ползунком.',
  prompt: 'Как меняется длина пространственной диагонали d = √(a² + b² + c²) при изменении высоты c?',
  controlLabel: 'Высота c',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-1.1, 7.8, 6.2, -0.9],
  describe(value: number) {
    const c = Math.max(MIN, Math.min(MAX, value));
    const d2 = A * A + B * B + c * c;
    const d = Math.sqrt(d2);
    return `a = ${A}, b = ${B}, c = ${fmt.format(c)} · d² = ${fmt.format(d2)} · d ≈ ${fmt.format(d)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let height = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const pA = board.create('point', [0, 0], {
      name: 'A', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });
    const pB = board.create('point', [A, 0], {
      name: 'B', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [6, -14] },
    });
    const pD = board.create('point', [DX, DY], {
      name: 'D', fixed: true, highlight: false, size: 3, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [-16, 8] },
    });
    const pC = board.create('point', [A + DX, DY], {
      name: 'C', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [8, -4] },
    });

    const pA1 = board.create('point', [0, () => height], {
      name: 'A₁', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-24, 10] },
    });
    const pB1 = board.create('point', [A, () => height], {
      name: 'B₁', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [10, -14] },
    });
    const pD1 = board.create('point', [DX, () => DY + height], {
      name: 'D₁', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-22, 12] },
    });

    const railBottom = board.create('point', [A + DX, DY + MIN], hidden);
    const railTop = board.create('point', [A + DX, DY + MAX], hidden);
    const rail = board.create('segment', [railBottom, railTop], { visible: false });

    const pC1 = board.create('glider', [A + DX, DY + INITIAL, rail], {
      name: 'C₁', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 8] },
    });

    // Base edges
    board.create('segment', [pA, pB], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [pB, pC], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [pA, pD], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [pD, pC], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    // Top face
    board.create('polygon', [pA1, pB1, pC1, pD1], {
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
      fillColor: colors.accentSoft, fillOpacity: 0.25, highlight: false,
      vertices: { visible: false },
    });

    // Vertical edges
    board.create('segment', [pA, pA1], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [pB, pB1], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [pD, pD1], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [pC, pC1], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });

    // Right triangle ACC1: base diagonal AC and space diagonal AC1
    board.create('segment', [pA, pC], { strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false });
    board.create('segment', [pA, pC1], { strokeColor: colors.accent, strokeWidth: 2.6, highlight: false });

    // Labels for a, b, c, d
    board.create('text', [A / 2 - 0.35, -0.4, `a = ${A}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.ink,
    });
    board.create('text', [A + DX / 2 + 0.32, DY / 2 - 0.24, `b = ${B}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.ink,
    });
    board.create('text', [A + DX + 0.25, () => DY + height / 2, () => `c = ${fmt.format(height)}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.accent,
    });
    board.create('text', [(A + DX) * 0.44, () => (DY + height) * 0.44 + 0.65, () => `d ≈ ${fmt.format(Math.hypot(A, B, height))}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.accent,
      anchorX: 'right',
    });

    const apply = (value: number) => {
      height = Math.max(MIN, Math.min(MAX, value));
      pC1.setPosition(JXG.COORDS_BY_USER, [A + DX, DY + height]);
      board.update();
    };

    pC1.on('drag', () => {
      const clamped = Math.max(MIN, Math.min(MAX, pC1.Y() - DY));
      height = clamped;
      onDrag(clamped);
    });

    return apply;
  },
} satisfies GeometryConstruction;
