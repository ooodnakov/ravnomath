import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_XC = -0.4;
const MAX_XC = 2.4;
const INITIAL_XC = 1.0;
const STEP = 0.1;

const AX = -0.9;
const AY = 0.2;
const BX = 1.0;
const BY = 0.2;
const CY = 1.6;
const HEIGHT = 2.4;

const numFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

function proj(x: number, y: number, z: number): [number, number] {
  return [x + 0.45 * y, z + 0.35 * y];
}

function anglesDeg(xc: number) {
  const abx = AX - BX;
  const aby = AY - BY;
  const bcx = xc - BX;
  const bcy = CY - BY;
  const lenAB = Math.hypot(abx, aby);
  const lenBC = Math.hypot(bcx, bcy);
  const cosABC = (abx * bcx + aby * bcy) / (lenAB * lenBC);
  const angABC = (Math.acos(Math.max(-1, Math.min(1, cosABC))) * 180) / Math.PI;

  const bpx = AX - BX;
  const bpy = AY - BY;
  const bpz = HEIGHT;
  const lenBP = Math.hypot(bpx, bpy, bpz);
  const cosPBC = (bpx * bcx + bpy * bcy) / (lenBP * lenBC);
  const angPBC = (Math.acos(Math.max(-1, Math.min(1, cosPBC))) * 180) / Math.PI;

  return { angABC, angPBC };
}

export default {
  title: 'Теорема о трёх перпендикулярах',
  instruction: 'Перемещайте точку C в плоскости α, поворачивая прямую BC вокруг основания наклонной B.',
  prompt: 'При каком значении угла ∠ABC между прямой BC и проекцией AB угол ∠PBC между прямой BC и наклонной PB также равен 90°?',
  controlLabel: 'Положение точки C',
  min: MIN_XC,
  max: MAX_XC,
  step: STEP,
  initial: INITIAL_XC,
  boundingBox: [-3.3, 3.6, 3.7, -1.2],
  describe(value: number) {
    const { angABC, angPBC } = anglesDeg(value);
    return `∠ABC = ${numFormat.format(angABC)}° · ∠PBC = ${numFormat.format(angPBC)}°`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const planePts = [
      proj(-2.6, -1.2, 0),
      proj(2.8, -1.2, 0),
      proj(2.8, 2.2, 0),
      proj(-2.6, 2.2, 0),
    ].map((pt) => board.create('point', pt, hidden));

    board.create('polygon', planePts, {
      fillColor: colors.accentSoft,
      fillOpacity: 0.3,
      borders: { strokeColor: colors.muted, strokeWidth: 1.4, highlight: false },
      highlight: false,
    });

    board.create('text', [proj(-2.4, 1.9, 0)[0], proj(-2.4, 1.9, 0)[1], 'α'], {
      fontSize: 16, strokeColor: colors.muted, highlight: false, fixed: true,
    });

    const a = board.create('point', proj(AX, AY, 0), {
      ...fixedPt, name: 'A', label: { ...label, offset: [-16, -12] },
    });
    const b = board.create('point', proj(BX, BY, 0), {
      ...fixedPt, name: 'B', label: { ...label, offset: [8, -12] },
    });
    const p = board.create('point', proj(AX, AY, HEIGHT), {
      ...fixedPt, name: 'P', label: { ...label, offset: [-16, 8] },
    });

    const railStart = board.create('point', proj(MIN_XC, CY, 0), hidden);
    const railEnd = board.create('point', proj(MAX_XC, CY, 0), hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false,
    });

    const c = board.create('glider', [...proj(INITIAL_XC, CY, 0), rail], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 8] },
    });

    board.create('segment', [p, a], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [p, b], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });
    board.create('segment', [p, c], { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false });

    const sq = 0.2;
    const pa = proj(AX, AY, 0);
    const r1 = board.create('point', [pa[0] + sq, pa[1]], hidden);
    const r2 = board.create('point', [pa[0] + sq, pa[1] + sq], hidden);
    const r3 = board.create('point', [pa[0], pa[1] + sq], hidden);
    board.create('segment', [r1, r2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [r2, r3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    const getXC = () => {
      const xc = c.X() - 0.45 * CY;
      return Math.max(MIN_XC, Math.min(MAX_XC, xc));
    };

    c.on('drag', () => onDrag(getXC()));

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, proj(value, CY, 0));
      board.update();
    };
  },
} satisfies GeometryConstruction;
