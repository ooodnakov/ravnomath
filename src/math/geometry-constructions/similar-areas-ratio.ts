import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const AX = 0;
const AY = 0;
const BX = 5;
const BY = 0;
const CX = 2.2;
const CY = 4.0;
const MIN_K = 0.2;
const MAX_K = 1.0;
const INITIAL_K = 0.5;
const STEP = 0.05;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function lerp(p1: [number, number], p2: [number, number], k: number): [number, number] {
  return [p1[0] + k * (p2[0] - p1[0]), p1[1] + k * (p2[1] - p1[1])];
}

export default {
  title: 'Отношение площадей подобных треугольников',
  instruction: 'Перемещайте точку M по стороне CA, меняя коэффициент подобия k.',
  prompt: 'Во сколько раз меняется площадь отсечённого треугольника CMN при увеличении коэффициента k в 2 раза?',
  controlLabel: 'Коэффициент подобия k = CM / CA',
  min: MIN_K,
  max: MAX_K,
  step: STEP,
  initial: INITIAL_K,
  boundingBox: [-0.8, 4.7, 5.8, -0.8],
  describe(value: number) {
    const k2 = value * value;
    const pct = Math.round(k2 * 100);
    return `k = ${numFormat.format(value)}, k² = ${numFormat.format(k2)} · S(△CMN) = ${pct}% от S(△ABC)`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [AX, AY], { ...vertex, name: 'A', label: { ...label, offset: [-14, -14] } });
    const b = board.create('point', [BX, BY], { ...vertex, name: 'B', label: { ...label, offset: [8, -14] } });
    const c = board.create('point', [CX, CY], { ...vertex, name: 'C', label: { ...label, offset: [-4, 12] } });

    const railStart = board.create('point', lerp([CX, CY], [AX, AY], MIN_K), hidden);
    const railEnd = board.create('point', [AX, AY], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    let currentK = INITIAL_K;
    const m = board.create('glider', [...lerp([CX, CY], [AX, AY], INITIAL_K), rail], {
      name: 'M',
      size: 7,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-20, 4] },
    });

    const n = board.create('point', [
      () => CX + currentK * (BX - CX),
      () => CY + currentK * (BY - CY),
    ], {
      ...vertex,
      name: 'N',
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [10, 4] },
    });

    board.create('polygon', [c, m, n], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      highlight: false,
      borders: { strokeWidth: 0, highlight: false },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [c, a], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [m, n], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });

    m.on('drag', () => {
      const distCM = Math.hypot(m.X() - CX, m.Y() - CY);
      const distCA = Math.hypot(AX - CX, AY - CY);
      const rawK = Math.max(MIN_K, Math.min(MAX_K, distCM / distCA));
      currentK = rawK;
      onDrag(rawK);
    });

    return (value: number) => {
      currentK = value;
      m.setPosition(JXG.COORDS_BY_USER, lerp([CX, CY], [AX, AY], value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
