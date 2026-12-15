import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

// Plane direction u = (0.8, 0.6), unit normal n = (-0.6, 0.8)
const UX = 0.8;
const UY = 0.6;
const NX = -0.6;
const NY = 0.8;

const MIN_T = -3.0;
const MAX_T = 3.5;
const STEP = 0.25;
const INITIAL_T = 2.5;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Нормаль и расстояние от точки до плоскости',
  instruction: 'Передвигайте точку M вдоль прямой, перпендикулярной плоскости α.',
  prompt: 'Как расстояние от точки M до плоскости связано с проекцией на вектор нормали n?',
  controlLabel: 'Смещение t вдоль нормали',
  min: MIN_T,
  max: MAX_T,
  step: STEP,
  initial: INITIAL_T,
  boundingBox: [-4.4, 4.2, 4.8, -3.4],
  describe(value: number) {
    if (Math.abs(value) < 0.01) {
      return 't = 0 · точка M лежит в плоскости α, расстояние d = 0';
    }
    return `t = ${format(value)} · расстояние до плоскости d = |t| = ${format(Math.abs(value))}`;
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
      label,
    };

    // Tilted plane strip around P0(0, 0)
    const dx = 1.1;
    const dy = -0.45;
    const pl1 = board.create('point', [-3.4 * UX - dx, -3.4 * UY - dy], hidden);
    const pl2 = board.create('point', [3.4 * UX - dx, 3.4 * UY - dy], hidden);
    const pl3 = board.create('point', [3.4 * UX + dx, 3.4 * UY + dy], hidden);
    const pl4 = board.create('point', [-3.4 * UX + dx, -3.4 * UY + dy], hidden);
    board.create('polygon', [pl1, pl2, pl3, pl4], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.2,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.muted, strokeWidth: 1.5, highlight: false },
    });

    // Plane trace line through P0
    const trL = board.create('point', [-3.4 * UX, -3.4 * UY], hidden);
    const trR = board.create('point', [3.4 * UX, 3.4 * UY], hidden);
    board.create('segment', [trL, trR], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });

    const p0 = board.create('point', [0, 0], {
      ...fixedPt,
      name: 'P₀',
      label: { ...label, offset: [-24, -18] },
    });

    const a = board.create('point', [2.5 * UX, 2.5 * UY], {
      ...fixedPt,
      name: 'A',
      label: { ...label, offset: [8, -14] },
    });

    // Normal vector arrow n
    const nTip = board.create('point', [1.5 * NX, 1.5 * NY], hidden);
    board.create('arrow', [p0, nTip], {
      strokeColor: colors.ink,
      strokeWidth: 2.2,
      highlight: false,
      name: 'n',
      withLabel: true,
      label: { ...label, offset: [-24, -4] },
    });

    const railStart = board.create('point', [MIN_T * NX, MIN_T * NY], hidden);
    const railEnd = board.create('point', [MAX_T * NX, MAX_T * NY], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1,
      dash: 3,
      highlight: false,
    });

    const m = board.create('glider', [INITIAL_T * NX, INITIAL_T * NY, rail], {
      name: 'M',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [12, 10] },
    });

    board.create('segment', [p0, m], {
      strokeColor: colors.accent,
      strokeWidth: 2.6,
      highlight: false,
      name: () => (Math.hypot(m.X(), m.Y()) > 0.35 ? 'd' : ''),
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [14, 6] },
    });

    board.create('segment', [a, m], {
      strokeColor: colors.muted,
      strokeWidth: 1.4,
      dash: 2,
      highlight: false,
    });

    // Right angle marker at P0
    const sq = 0.28;
    const r1 = board.create('point', [sq * UX, sq * UY], hidden);
    const r2 = board.create('point', [sq * UX + sq * NX, sq * UY + sq * NY], hidden);
    const r3 = board.create('point', [sq * NX, sq * NY], hidden);
    board.create('segment', [r1, r2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [r2, r3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    m.on('drag', () => {
      const t = m.X() * NX + m.Y() * NY;
      onDrag(Math.max(MIN_T, Math.min(MAX_T, t)));
    });

    return (value: number) => {
      m.setPosition(JXG.COORDS_BY_USER, [value * NX, value * NY]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
