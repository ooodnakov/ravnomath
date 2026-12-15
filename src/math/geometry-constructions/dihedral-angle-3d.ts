import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_DEG = 20;
const MAX_DEG = 150;
const INITIAL_DEG = 60;
const STEP = 5;
const ARM = 2.0;

const numFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

function proj(x: number, y: number, z: number): [number, number] {
  return [x + 0.5 * y, z + 0.35 * y];
}

function rad(deg: number) {
  return (deg * Math.PI) / 180;
}

export default {
  title: 'Двугранный угол и его линейный угол',
  instruction: 'Перемещайте точку C по дуге, изменяя раствор двугранного угла между полуплоскостями α и β.',
  prompt: 'Почему лучи OC и OD в гранях образуют линейный угол, равный двугранному углу?',
  controlLabel: 'Величина двугранного угла φ (°)',
  min: MIN_DEG,
  max: MAX_DEG,
  step: STEP,
  initial: INITIAL_DEG,
  boundingBox: [-3.1, 3.4, 3.9, -1.4],
  describe(value: number) {
    const kind = value < 90 ? 'острый' : value === 90 ? 'прямой' : 'тупой';
    return `φ = ∠COD = ${numFormat.format(value)}° (${kind} двугранный угол)`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', proj(0, -1.5, 0), { ...fixedPt, name: 'A', label: { ...label, offset: [-14, -14] } });
    const b = board.create('point', proj(0, 2.0, 0), { ...fixedPt, name: 'B', label: { ...label, offset: [-14, 10] } });
    const o = board.create('point', proj(0, 0.25, 0), { ...fixedPt, name: 'O', label: { ...label, offset: [-16, -8] } });
    const d = board.create('point', proj(ARM, 0.25, 0), { ...fixedPt, name: 'D', label: { ...label, offset: [8, -12] } });

    const a1 = board.create('point', proj(2.5, -1.5, 0), hidden);
    const b1 = board.create('point', proj(2.5, 2.0, 0), hidden);
    board.create('polygon', [a, b, b1, a1], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.25,
      borders: { strokeColor: colors.muted, strokeWidth: 1.4, highlight: false },
      highlight: false,
    });

    const arcStart = board.create('point', proj(ARM * Math.cos(rad(MIN_DEG)), 0.25, ARM * Math.sin(rad(MIN_DEG))), hidden);
    const arcEnd = board.create('point', proj(ARM * Math.cos(rad(MAX_DEG)), 0.25, ARM * Math.sin(rad(MAX_DEG))), hidden);
    const arcRail = board.create('arc', [o, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false,
    });

    const initR = rad(INITIAL_DEG);
    const c = board.create('glider', [...proj(ARM * Math.cos(initR), 0.25, ARM * Math.sin(initR)), arcRail], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [6, 10] },
    });

    const getPhi = () => {
      const dx = c.X() - o.X();
      const dz = c.Y() - o.Y();
      const deg = (Math.atan2(dz, dx) * 180) / Math.PI;
      return Math.max(MIN_DEG, Math.min(MAX_DEG, deg));
    };

    const a2 = board.create('point', [
      () => proj(2.5 * Math.cos(rad(getPhi())), -1.5, 2.5 * Math.sin(rad(getPhi())))[0],
      () => proj(2.5 * Math.cos(rad(getPhi())), -1.5, 2.5 * Math.sin(rad(getPhi())))[1],
    ], hidden);
    const b2 = board.create('point', [
      () => proj(2.5 * Math.cos(rad(getPhi())), 2.0, 2.5 * Math.sin(rad(getPhi())))[0],
      () => proj(2.5 * Math.cos(rad(getPhi())), 2.0, 2.5 * Math.sin(rad(getPhi())))[1],
    ], hidden);

    board.create('polygon', [a, b, b2, a2], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.4,
      borders: { strokeColor: colors.ink, strokeWidth: 1.5, highlight: false },
      highlight: false,
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.5, highlight: false });
    board.create('segment', [o, d], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });
    board.create('segment', [o, c], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });

    board.create('nonreflexangle', [d, o, c], {
      name: '',
      radius: 0.78,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
      highlight: false,
    });

    const phiLabelPos = (): [number, number] => {
      const phi = getPhi();
      if (phi <= 35) {
        const ang = rad(phi * 0.5);
        return [o.X() + 1.0 * Math.cos(ang), o.Y() + 1.0 * Math.sin(ang)];
      }
      if (phi < 100) {
        const ang = rad(17);
        return [o.X() + 0.52 * Math.cos(ang), o.Y() + 0.52 * Math.sin(ang)];
      }
      const ang = rad(phi * 0.62);
      return [o.X() + 0.48 * Math.cos(ang), o.Y() + 0.48 * Math.sin(ang)];
    };

    board.create('text', [() => phiLabelPos()[0], () => phiLabelPos()[1], 'φ'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.accent,
      anchorX: 'middle',
      anchorY: 'middle',
    });

    c.on('drag', () => onDrag(getPhi()));

    return (value: number) => {
      const r = rad(value);
      c.setPosition(JXG.COORDS_BY_USER, proj(ARM * Math.cos(r), 0.25, ARM * Math.sin(r)));
      board.update();
    };
  },
} satisfies GeometryConstruction;
