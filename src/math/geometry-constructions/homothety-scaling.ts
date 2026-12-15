import type JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_K = 0.5;
const MAX_K = 2.2;
const STEP = 0.1;
const INITIAL_K = 1.7;

const BASE_A: [number, number] = [1.6, 0.5];
const BASE_B: [number, number] = [2.2, 0.5];
const BASE_C: [number, number] = [1.8, 1.6];

const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

const homothetyScaling: GeometryConstruction = {
  title: 'Гомотетия треугольника с коэффициентом k',
  instruction: 'Меняйте коэффициент гомотетии k ползунком и наблюдайте, как изменяется образ треугольника.',
  prompt: 'Как изменяются расстояния от центра O и площадь образа при изменении коэффициента k?',
  controlLabel: 'Коэффициент гомотетии k',
  min: MIN_K,
  max: MAX_K,
  step: STEP,
  initial: INITIAL_K,
  boundingBox: [-0.6, 4.2, 5.5, -0.6],
  describe(value: number) {
    return `k = ${numFormat.format(value)} · OA₁ / OA = ${numFormat.format(value)} · S(A₁B₁C₁) / S(ABC) = ${numFormat.format(value * value)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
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
      label: { ...label, offset: [-18, -14] },
    });

    const a = board.create('point', BASE_A, { ...vertex, name: 'A', label: { ...label, offset: [-18, -16] } });
    const b = board.create('point', BASE_B, { ...vertex, name: 'B', label: { ...label, offset: [6, -18] } });
    const c = board.create('point', BASE_C, { ...vertex, name: 'C', label: { ...label, offset: [-8, 14] } });

    const a1 = board.create('point', [() => BASE_A[0] * current(), () => BASE_A[1] * current()], {
      ...vertex,
      name: 'A₁',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-12, -20] },
    });

    const b1 = board.create('point', [() => BASE_B[0] * current(), () => BASE_B[1] * current()], {
      ...vertex,
      name: 'B₁',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, -18] },
    });

    const c1 = board.create('point', [() => BASE_C[0] * current(), () => BASE_C[1] * current()], {
      ...vertex,
      name: 'C₁',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-8, 16] },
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

    return (next: number) => {
      k = Math.max(MIN_K, Math.min(MAX_K, next));
      board.update();
    };
  },
};

export default homothetyScaling;
