import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 1;
const MAX = 5;
const STEP = 0.5;
const INITIAL = 3;
const SIDE = 2;
const PERIMETER = 3 * SIDE;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

export default {
  title: 'Развёртка боковой поверхности прямой призмы',
  instruction: 'Перетаскивайте вершину призмы вверх и вниз или используйте ползунок высоты H.',
  prompt: 'Как меняется площадь развёртки боковой поверхности Sбок при увеличении высоты прямой призмы H?',
  controlLabel: 'Высота призмы H',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-5.1, 6.7, 6.3, -1.25],
  describe(value: number) {
    const h = Math.max(MIN, Math.min(MAX, value));
    const area = PERIMETER * h;
    return `Основание: правильный треугольник (a = ${SIDE}, P = ${PERIMETER}) · H = ${fmt.format(h)} · Sбок = P · H = ${fmt.format(area)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let height = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    // Left: 3D oblique view of a right triangular prism
    const baseA = board.create('point', [-4.3, 0], {
      name: 'A', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-14, -14] },
    });
    const baseB = board.create('point', [-2.3, 0], {
      name: 'B', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [6, -14] },
    });
    const baseC = board.create('point', [-3.1, 0.85], {
      name: 'C', fixed: true, highlight: false, size: 3, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [-14, 8] },
    });

    const topA = board.create('point', [-4.3, () => height], {
      name: 'A₁', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-18, 10] },
    });
    const topC = board.create('point', [-3.1, () => 0.85 + height], {
      name: 'C₁', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-14, 12] },
    });

    const railBottom = board.create('point', [-2.3, MIN], hidden);
    const railTop = board.create('point', [-2.3, MAX], hidden);
    const rail = board.create('segment', [railBottom, railTop], { visible: false });

    const topB = board.create('glider', [-2.3, INITIAL, rail], {
      name: 'B₁', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 6] },
    });

    // Base and top edges
    board.create('segment', [baseA, baseB], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [baseA, baseC], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [baseB, baseC], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    board.create('polygon', [topA, topB, topC], {
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
      fillColor: colors.accentSoft, fillOpacity: 0.25, highlight: false,
      vertices: { visible: false },
    });

    // Lateral edges
    board.create('segment', [baseA, topA], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [baseB, topB], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [baseC, topC], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    board.create('text', [-3.3, -0.45, 'a = 2'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.ink,
    });
    board.create('text', [-2.05, () => height / 2, () => `H = ${fmt.format(height)}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.accent,
    });

    // Right: unfolded lateral surface rectangle of width P = 6 and height H
    const u0 = -0.3;
    const u1 = u0 + SIDE;
    const u2 = u0 + 2 * SIDE;
    const u3 = u0 + PERIMETER;

    const rBL = board.create('point', [u0, 0], hidden);
    const rBR = board.create('point', [u3, 0], hidden);
    const rTR = board.create('point', [u3, () => height], hidden);
    const rTL = board.create('point', [u0, () => height], hidden);

    board.create('polygon', [rBL, rBR, rTR, rTL], {
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      fillColor: colors.accentSoft, fillOpacity: 0.35, highlight: false,
      vertices: { visible: false },
    });

    const f1B = board.create('point', [u1, 0], hidden);
    const f1T = board.create('point', [u1, () => height], hidden);
    const f2B = board.create('point', [u2, 0], hidden);
    const f2T = board.create('point', [u2, () => height], hidden);

    board.create('segment', [f1B, f1T], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [f2B, f2T], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    board.create('text', [(u0 + u1) / 2 - 0.15, -0.45, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });
    board.create('text', [(u1 + u2) / 2 - 0.15, -0.45, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });
    board.create('text', [(u2 + u3) / 2 - 0.15, -0.45, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });
    board.create('text', [(u0 + u3) / 2 - 0.75, -0.82, `P = ${PERIMETER}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.ink,
    });
    board.create('text', [(u0 + u3) / 2, () => height / 2, () => `Sбок = ${fmt.format(PERIMETER * height)}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent, anchorX: 'middle',
    });

    const apply = (value: number) => {
      height = Math.max(MIN, Math.min(MAX, value));
      topB.setPosition(JXG.COORDS_BY_USER, [-2.3, height]);
      board.update();
    };

    topB.on('drag', () => {
      const clamped = Math.max(MIN, Math.min(MAX, topB.Y()));
      height = clamped;
      onDrag(clamped);
    });

    return apply;
  },
} satisfies GeometryConstruction;
