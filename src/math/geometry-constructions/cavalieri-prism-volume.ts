import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE_W = 2.4;
const HEIGHT = 3.0;
const BASE_AREA = 6.0;
const DEPTH_X = 0.65;
const DEPTH_Y = 0.5;
const MIN_SHIFT = 0.0;
const MAX_SHIFT = 2.4;
const STEP = 0.2;
const INITIAL_SHIFT = 1.4;

const LEFT_X = -4.2;
const RIGHT_X = 0.2;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Принцип Кавальери для призм',
  instruction: 'Передвигайте верхнее основание наклонной призмы по горизонтали.',
  prompt: 'Почему объём наклонной призмы равен объёму прямой призмы с тем же основанием и высотой?',
  controlLabel: 'Сдвиг верхнего основания',
  min: MIN_SHIFT,
  max: MAX_SHIFT,
  step: STEP,
  initial: INITIAL_SHIFT,
  boundingBox: [-4.8, 4.3, 6.4, -0.9],
  describe(value: number) {
    return `Sосн = ${format(BASE_AREA)}, h = ${format(HEIGHT)}, сдвиг = ${format(value)} · V₁ = V₂ = Sосн · h = ${format(BASE_AREA * HEIGHT)}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true,
      highlight: false,
      size: 2.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label,
    };

    // Common height guide lines
    const gBotL = board.create('point', [LEFT_X - 0.3, 0], hidden);
    const gBotR = board.create('point', [RIGHT_X + BASE_W + DEPTH_X + 0.3, 0], hidden);
    board.create('segment', [gBotL, gBotR], { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false });

    const gTopL = board.create('point', [LEFT_X - 0.3, HEIGHT], hidden);
    const gTopR = board.create('point', [RIGHT_X + BASE_W + MAX_SHIFT + DEPTH_X + 0.3, HEIGHT], hidden);
    board.create('segment', [gTopL, gTopR], { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false });

    // Left: Right prism
    const lA = board.create('point', [LEFT_X, 0], { ...fixedPt, name: '' });
    const lB = board.create('point', [LEFT_X + BASE_W, 0], { ...fixedPt, name: '' });
    const lC = board.create('point', [LEFT_X + BASE_W, HEIGHT], { ...fixedPt, name: '' });
    const lD = board.create('point', [LEFT_X, HEIGHT], { ...fixedPt, name: '' });
    const lB2 = board.create('point', [LEFT_X + BASE_W + DEPTH_X, DEPTH_Y], hidden);
    const lC2 = board.create('point', [LEFT_X + BASE_W + DEPTH_X, HEIGHT + DEPTH_Y], hidden);
    const lD2 = board.create('point', [LEFT_X + DEPTH_X, HEIGHT + DEPTH_Y], hidden);

    board.create('polygon', [lA, lB, lC, lD], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.16,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false },
    });
    board.create('segment', [lD, lD2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [lC, lC2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [lB, lB2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [lD2, lC2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [lC2, lB2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });

    // Mid-height cross-section slice on right prism
    const lS1 = board.create('point', [LEFT_X, HEIGHT / 2], hidden);
    const lS2 = board.create('point', [LEFT_X + BASE_W, HEIGHT / 2], hidden);
    const lS3 = board.create('point', [LEFT_X + BASE_W + DEPTH_X, HEIGHT / 2 + DEPTH_Y], hidden);
    const lS4 = board.create('point', [LEFT_X + DEPTH_X, HEIGHT / 2 + DEPTH_Y], hidden);
    board.create('polygon', [lS1, lS2, lS3, lS4], {
      fillColor: colors.accent,
      fillOpacity: 0.25,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.accent, strokeWidth: 1.5, highlight: false },
    });

    // Right: Oblique prism
    const rA = board.create('point', [RIGHT_X, 0], { ...fixedPt, name: 'A', label: { ...label, offset: [-14, -14] } });
    const rB = board.create('point', [RIGHT_X + BASE_W, 0], { ...fixedPt, name: 'B', label: { ...label, offset: [6, -14] } });

    const railStart = board.create('point', [RIGHT_X + BASE_W + MIN_SHIFT, HEIGHT], hidden);
    const railEnd = board.create('point', [RIGHT_X + BASE_W + MAX_SHIFT, HEIGHT], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1,
      dash: 3,
      highlight: false,
    });

    const rC = board.create('glider', [RIGHT_X + BASE_W + INITIAL_SHIFT, HEIGHT, rail], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [14, -12] },
    });

    const shift = () => rC.X() - (RIGHT_X + BASE_W);
    const rD = board.create('point', [() => RIGHT_X + shift(), HEIGHT], {
      ...fixedPt,
      name: 'D',
      label: { ...label, offset: [-18, 10] },
    });
    const rB2 = board.create('point', [RIGHT_X + BASE_W + DEPTH_X, DEPTH_Y], hidden);
    const rC2 = board.create('point', [() => rC.X() + DEPTH_X, HEIGHT + DEPTH_Y], hidden);
    const rD2 = board.create('point', [() => rD.X() + DEPTH_X, HEIGHT + DEPTH_Y], hidden);

    board.create('polygon', [rA, rB, rC, rD], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.16,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false },
    });
    board.create('segment', [rD, rD2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [rC, rC2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [rB, rB2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [rD2, rC2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });
    board.create('segment', [rC2, rB2], { strokeColor: colors.ink, strokeWidth: 1.4, highlight: false });

    // Mid-height cross-section slice on oblique prism
    const rS1 = board.create('point', [() => RIGHT_X + shift() / 2, HEIGHT / 2], hidden);
    const rS2 = board.create('point', [() => RIGHT_X + BASE_W + shift() / 2, HEIGHT / 2], hidden);
    const rS3 = board.create('point', [() => RIGHT_X + BASE_W + shift() / 2 + DEPTH_X, HEIGHT / 2 + DEPTH_Y], hidden);
    const rS4 = board.create('point', [() => RIGHT_X + shift() / 2 + DEPTH_X, HEIGHT / 2 + DEPTH_Y], hidden);
    board.create('polygon', [rS1, rS2, rS3, rS4], {
      fillColor: colors.accent,
      fillOpacity: 0.25,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.accent, strokeWidth: 1.5, highlight: false },
    });

    // Height h segment
    const hTop = board.create('point', [() => rD.X(), HEIGHT], hidden);
    const hBot = board.create('point', [() => rD.X(), 0], hidden);
    board.create('segment', [hTop, hBot], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
      name: 'h',
      withLabel: true,
      label: { ...label, strokeColor: colors.muted, offset: [-20, 0] },
    });

    rC.on('drag', () => onDrag(shift()));

    return (value: number) => {
      rC.setPosition(JXG.COORDS_BY_USER, [RIGHT_X + BASE_W + value, HEIGHT]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
