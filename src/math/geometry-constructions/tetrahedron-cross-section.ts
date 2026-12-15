import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_T = 0.15;
const MAX_T = 0.85;
const INITIAL_T = 0.4;
const STEP = 0.05;

const numFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function proj(x: number, y: number, z: number): [number, number] {
  return [x + 0.45 * y, z + 0.35 * y];
}

const A3D: [number, number, number] = [-0.2, 0.2, 3.1];
const B3D: [number, number, number] = [-2.2, -0.2, 0];
const C3D: [number, number, number] = [0.2, -1.0, 0];
const D3D: [number, number, number] = [2.2, 0.8, 0];

function lerp3(p: [number, number, number], q: [number, number, number], t: number): [number, number] {
  return proj(
    p[0] * (1 - t) + q[0] * t,
    p[1] * (1 - t) + q[1] * t,
    p[2] * (1 - t) + q[2] * t,
  );
}

const A2 = proj(...A3D);
const B2 = proj(...B3D);

export default {
  title: 'Сечение тетраэдра параллельно скрещивающимся рёбрам',
  instruction: 'Передвигайте точку M вдоль ребра AB и наблюдайте за формой сечения MNKL.',
  prompt: 'Каким четырёхугольником всегда является сечение MNKL, если оно параллельно рёбрам AC и BD?',
  controlLabel: 'Отношение AM : AB',
  min: MIN_T,
  max: MAX_T,
  step: STEP,
  initial: INITIAL_T,
  boundingBox: [-3.0, 3.9, 3.3, -1.1],
  describe(value: number) {
    return `AM / AB = ${numFormat.format(value)} · MN / AC = ${numFormat.format(1 - value)} · NK / BD = ${numFormat.format(value)}`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', A2, { ...fixedPt, name: 'A', label: { ...label, offset: [0, 14] } });
    const b = board.create('point', B2, { ...fixedPt, name: 'B', label: { ...label, offset: [-20, 4] } });
    const c = board.create('point', proj(...C3D), { ...fixedPt, name: 'C', label: { ...label, offset: [-4, -22] } });
    const d = board.create('point', proj(...D3D), { ...fixedPt, name: 'D', label: { ...label, offset: [12, 4] } });

    const edge = { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false };
    board.create('segment', [b, d], { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false });
    board.create('segment', [a, b], edge);
    board.create('segment', [a, c], edge);
    board.create('segment', [a, d], edge);
    board.create('segment', [b, c], edge);
    board.create('segment', [c, d], edge);

    const railStart = board.create('point', lerp3(A3D, B3D, MIN_T), hidden);
    const railEnd = board.create('point', lerp3(A3D, B3D, MAX_T), hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const m = board.create('glider', [...lerp3(A3D, B3D, INITIAL_T), rail], {
      name: 'M',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-18, 6] },
    });

    const getT = () => {
      const dy = B2[1] - A2[1];
      const t = (m.Y() - A2[1]) / dy;
      return Math.max(MIN_T, Math.min(MAX_T, t));
    };

    const secPt = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.accent, fillColor: colors.paper, strokeWidth: 2,
    };

    const n = board.create('point', [() => lerp3(C3D, B3D, getT())[0], () => lerp3(C3D, B3D, getT())[1]], {
      ...secPt, name: 'N', label: { ...label, strokeColor: colors.accent, offset: [-10, -18] },
    });
    const k = board.create('point', [() => lerp3(C3D, D3D, getT())[0], () => lerp3(C3D, D3D, getT())[1]], {
      ...secPt, name: 'K', label: { ...label, strokeColor: colors.accent, offset: [10, -16] },
    });
    const l = board.create('point', [() => lerp3(A3D, D3D, getT())[0], () => lerp3(A3D, D3D, getT())[1]], {
      ...secPt, name: 'L', label: { ...label, strokeColor: colors.accent, offset: [10, 8] },
    });

    board.create('polygon', [m, n, k, l], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      borders: { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false },
      highlight: false,
    });

    m.on('drag', () => onDrag(getT()));

    return (value: number) => {
      m.setPosition(JXG.COORDS_BY_USER, lerp3(A3D, B3D, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
