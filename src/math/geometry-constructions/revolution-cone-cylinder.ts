import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const H = 3.4;
const MIN_R = 0.8;
const MAX_R = 2.6;
const STEP = 0.1;
const INITIAL_R = 1.7;

const CYL_X = -2.7;
const CONE_X = 2.7;
const ELLIPSE_RATIO = 0.28;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Вращение прямоугольника и прямоугольного треугольника',
  instruction: 'Передвигайте точку R на основании конуса или используйте ползунок.',
  prompt: 'Во сколько раз объём цилиндра больше объёма конуса при одинаковых радиусе R и высоте H?',
  controlLabel: 'Радиус основания R',
  min: MIN_R,
  max: MAX_R,
  step: STEP,
  initial: INITIAL_R,
  boundingBox: [-5.9, 4.4, 5.9, -1.5],
  describe(value: number) {
    const vCyl = Math.PI * value * value * H;
    const vCone = vCyl / 3;
    return `H = ${format(H)} · R = ${format(value)} · V_цил = ${format(vCyl)} · V_кон = ${format(vCone)}`;
  },
  setup(board, colors, onDrag) {
    let r = INITIAL_R;
    const curR = () => r;

    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true,
      highlight: false,
      size: 2.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    // --- Left: Cylinder (rotation of rectangle) ---
    const cylO = board.create('point', [CYL_X, 0], { ...fixedPt, name: 'O₁', label: { ...label, offset: [-22, -12] } });
    const cylTop = board.create('point', [CYL_X, H], { ...fixedPt, name: '' });
    board.create('segment', [cylO, cylTop], { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false });

    // Cylinder bottom & top ellipses
    board.create(
      'curve',
      [(t: number) => CYL_X + curR() * Math.cos(t), (t: number) => curR() * ELLIPSE_RATIO * Math.sin(t), Math.PI, 2 * Math.PI],
      { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false },
    );
    board.create(
      'curve',
      [(t: number) => CYL_X + curR() * Math.cos(t), (t: number) => curR() * ELLIPSE_RATIO * Math.sin(t), 0, Math.PI],
      { strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false },
    );
    board.create(
      'curve',
      [(t: number) => CYL_X + curR() * Math.cos(t), (t: number) => H + curR() * ELLIPSE_RATIO * Math.sin(t), 0, 2 * Math.PI],
      { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false },
    );

    // Cylinder side walls
    const cylL0 = board.create('point', [() => CYL_X - curR(), 0], hidden);
    const cylL1 = board.create('point', [() => CYL_X - curR(), H], hidden);
    const cylR0 = board.create('point', [() => CYL_X + curR(), 0], hidden);
    const cylR1 = board.create('point', [() => CYL_X + curR(), H], hidden);
    board.create('segment', [cylL0, cylL1], { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false });
    board.create('segment', [cylR0, cylR1], { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false });

    // Generating rectangle highlight
    board.create('polygon', [cylO, cylR0, cylR1, cylTop], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.4,
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    // --- Right: Cone (rotation of right triangle) ---
    const coneO = board.create('point', [CONE_X, 0], { ...fixedPt, name: 'O₂', label: { ...label, offset: [-22, -12] } });
    const coneTop = board.create('point', [CONE_X, H], { ...fixedPt, name: 'S', label: { ...label, offset: [8, 8] } });
    board.create('segment', [coneO, coneTop], { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false });

    // Cone base ellipse
    board.create(
      'curve',
      [(t: number) => CONE_X + curR() * Math.cos(t), (t: number) => curR() * ELLIPSE_RATIO * Math.sin(t), Math.PI, 2 * Math.PI],
      { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false },
    );
    board.create(
      'curve',
      [(t: number) => CONE_X + curR() * Math.cos(t), (t: number) => curR() * ELLIPSE_RATIO * Math.sin(t), 0, Math.PI],
      { strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false },
    );

    const coneL0 = board.create('point', [() => CONE_X - curR(), 0], hidden);
    board.create('segment', [coneL0, coneTop], { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false });

    // Rail for R on cone base
    const railStart = board.create('point', [CONE_X + MIN_R, 0], hidden);
    const railEnd = board.create('point', [CONE_X + MAX_R, 0], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const rHandle = board.create('glider', [CONE_X + INITIAL_R, 0, rail], {
      name: 'R',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, -14] },
    });

    // Generating right triangle highlight
    board.create('polygon', [coneO, rHandle, coneTop], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    rHandle.on('drag', () => {
      r = rHandle.X() - CONE_X;
      onDrag(r);
    });

    return (value: number) => {
      r = value;
      rHandle.setPosition(JXG.COORDS_BY_USER, [CONE_X + value, 0]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
