import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_K = 0.5;
const MAX_K = 2.2;
const STEP = 0.1;
const INITIAL_K = 1.6;
const RAIL_START = 0.5;
const RAIL_WIDTH = 4.0;
const RAIL_Y = -0.8;

const BASE_A: [number, number] = [1.5, 0.5];
const BASE_B: [number, number] = [2.6, 0.7];
const BASE_C: [number, number] = [1.8, 1.9];

const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

const homothetyScaling: GeometryConstruction = {
  title: 'Гомотетия треугольника с коэффициентом k',
  instruction: 'Перетащите точку на шкале или измените коэффициент k ползунком.',
  prompt: 'Как изменяются расстояния от центра O и площадь образа при изменении коэффициента k?',
  controlLabel: 'Коэффициент гомотетии k',
  min: MIN_K,
  max: MAX_K,
  step: STEP,
  initial: INITIAL_K,
  boundingBox: [-0.6, 4.7, 6.4, -1.5],
  describe(value: number) {
    return `k = ${numFormat.format(value)} · OA₁ / OA = ${numFormat.format(value)} · S(A₁B₁C₁) / S(ABC) = ${numFormat.format(value * value)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let k = INITIAL_K;
    const current = () => k;

    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    const center = board.create('point', [0, 0], {
      ...vertex,
      name: 'O',
      label: { ...label, offset: [-16, -14] },
    });

    const a = board.create('point', BASE_A, { ...vertex, name: 'A', label: { ...label, offset: [-16, -12] } });
    const b = board.create('point', BASE_B, { ...vertex, name: 'B', label: { ...label, offset: [8, -12] } });
    const c = board.create('point', BASE_C, { ...vertex, name: 'C', label: { ...label, offset: [-6, 12] } });

    const a1 = board.create('point', [() => BASE_A[0] * current(), () => BASE_A[1] * current()], {
      ...vertex,
      name: 'A₁',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-18, -14] },
    });

    const b1 = board.create('point', [() => BASE_B[0] * current(), () => BASE_B[1] * current()], {
      ...vertex,
      name: 'B₁',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, -12] },
    });

    const c1 = board.create('point', [() => BASE_C[0] * current(), () => BASE_C[1] * current()], {
      ...vertex,
      name: 'C₁',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-6, 12] },
    });

    const rayEndA = board.create('point', [() => BASE_A[0] * Math.max(1, current()), () => BASE_A[1] * Math.max(1, current())], hidden);
    const rayEndB = board.create('point', [() => BASE_B[0] * Math.max(1, current()), () => BASE_B[1] * Math.max(1, current())], hidden);
    const rayEndC = board.create('point', [() => BASE_C[0] * Math.max(1, current()), () => BASE_C[1] * Math.max(1, current())], hidden);

    const rayStyle = { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false };
    board.create('segment', [center, rayEndA], rayStyle);
    board.create('segment', [center, rayEndB], rayStyle);
    board.create('segment', [center, rayEndC], rayStyle);

    board.create('polygon', [a1, b1, c1], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    board.create('polygon', [a, b, c], {
      fillColor: colors.paper,
      fillOpacity: 0.5,
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    const railStart = board.create('point', [RAIL_START, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_START + RAIL_WIDTH, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 2,
      highlight: false,
    });

    const slider = board.create('glider', [RAIL_START + RAIL_WIDTH * ((INITIAL_K - MIN_K) / (MAX_K - MIN_K)), RAIL_Y, rail], {
      name: '',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });

    board.create('text', [RAIL_START, RAIL_Y - 0.3, 'k'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.muted,
    });

    const apply = (next: number) => {
      k = next;
      slider.setPosition(JXG.COORDS_BY_USER, [RAIL_START + RAIL_WIDTH * ((k - MIN_K) / (MAX_K - MIN_K)), RAIL_Y]);
      board.update();
    };

    slider.on('drag', () => {
      const raw = MIN_K + ((slider.X() - RAIL_START) / RAIL_WIDTH) * (MAX_K - MIN_K);
      onDrag(raw);
    });

    return apply;
  },
} satisfies GeometryConstruction;

export default homothetyScaling;
