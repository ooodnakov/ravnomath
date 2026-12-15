import type JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const BASE_C = 4.0;
const SIDE_B = 2.8;
const AX = -2.0;
const BX = 2.0;
const BASE_Y = -0.5;
const MIN_A = 0.8;
const MAX_A = 6.2;
const INITIAL_A = 3.4;

function intersectUpper(aLen: number): { x: number; y: number } | null {
  const dx = (BASE_C * BASE_C + SIDE_B * SIDE_B - aLen * aLen) / (2 * BASE_C);
  const hSq = SIDE_B * SIDE_B - dx * dx;
  if (hSq <= 1e-6) return null;
  return { x: AX + dx, y: BASE_Y + Math.sqrt(hSq) };
}

const construction: GeometryConstruction = {
  title: 'Построение треугольника по трём сторонам',
  instruction: 'Меняйте длину стороны a ползунком и следите за пересечением окружностей.',
  prompt: 'При каком значении стороны a окружности с центрами A и B перестают пересекаться?',
  controlLabel: 'Длина стороны a (радиус из B)',
  min: MIN_A,
  max: MAX_A,
  step: 0.1,
  initial: INITIAL_A,
  boundingBox: [-5.4, 3.9, 8.6, -4.4],
  describe(value: number) {
    const a = Number(value.toFixed(1));
    if (a <= BASE_C - SIDE_B + 1e-6) {
      return `c = 4.0, b = 2.8, a = ${a.toFixed(1)} · Сумма a + b ≤ c, треугольник не существует`;
    }
    return `c = 4.0, b = 2.8, a = ${a.toFixed(1)} · Окружности пересекаются в точке C`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
    let sideA = INITIAL_A;
    const current = () => sideA;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [AX, BASE_Y], {
      ...fixedVertex, name: 'A', label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [BX, BASE_Y], {
      ...fixedVertex, name: 'B', label: { ...label, offset: [8, -14] },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.2, highlight: false });

    board.create('circle', [a, SIDE_B], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });
    board.create('circle', [b, () => current()], {
      strokeColor: colors.accent, strokeWidth: 1.5, dash: 2, highlight: false,
    });

    const c = board.create('point', [
      () => intersectUpper(current())?.x ?? AX,
      () => intersectUpper(current())?.y ?? BASE_Y,
    ], {
      ...fixedVertex,
      name: 'C',
      size: 4.5,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      visible: () => intersectUpper(current()) !== null,
      label: { ...label, strokeColor: colors.accent, offset: [-6, 15] },
    });

    board.create('segment', [a, c], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectUpper(current()) !== null,
    });
    board.create('segment', [b, c], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectUpper(current()) !== null,
    });

    return (next: number) => {
      sideA = Math.max(MIN_A, Math.min(MAX_A, next));
      board.update();
    };
  },
};

export default construction;
