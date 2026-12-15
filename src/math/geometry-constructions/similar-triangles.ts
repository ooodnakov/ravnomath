import type JXG from 'jsxgraph';
import type { GeometryConstruction, GeometryColors } from './types';

const MIN = 0.6;
const MAX = 1.5;
const STEP = 0.1;
const INITIAL = 1;
const ratioFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });

const similarTriangles: GeometryConstruction = {
  title: 'Подобные треугольники',
  instruction: 'Меняйте коэффициент подобия k ползунком и сравнивайте соответствующие стороны.',
  prompt: 'Как меняются соответствующие стороны при изменении коэффициента подобия?',
  controlLabel: 'Коэффициент подобия k',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-0.7, 4.65, 9.7, -0.85],
  describe(value) {
    const ratio = ratioFormat.format(value);
    return `AB / A₁B₁ = AC / A₁C₁ = ${ratio}`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
    let value = INITIAL;
    const current = () => value;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink,
      fillColor: colors.ink, label,
    };
    const edge = { strokeColor: colors.ink, strokeWidth: 2, highlight: false };
    const a = board.create('point', [0, 0], { ...vertex, name: 'A', label: { ...label, offset: [-16, -16] } });
    const b = board.create('point', [3, 0], { ...vertex, name: 'B', label: { ...label, offset: [4, -18] } });
    const c = board.create('point', [1, 2.4], { ...vertex, name: 'C', label: { ...label, offset: [-6, 14] } });
    board.create('segment', [a, b], edge);
    board.create('segment', [b, c], edge);
    board.create('segment', [c, a], edge);

    const a1 = board.create('point', [4, 0], { ...vertex, name: 'A₁', label: { ...label, offset: [-14, -18] } });
    const b1 = board.create('point', [() => 4 + 3 / current(), 0], {
      ...vertex, name: 'B₁', strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, -18] },
    });
    const c1 = board.create('point', [() => 4 + 1 / current(), () => 2.4 / current()], {
      ...vertex, name: 'C₁', strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-6, 14] },
    });
    board.create('segment', [a1, b1], { ...edge, strokeColor: colors.accent });
    board.create('segment', [b1, c1], { ...edge, strokeColor: colors.accent });
    board.create('segment', [c1, a1], { ...edge, strokeColor: colors.accent });

    return (next: number) => {
      value = Math.max(MIN, Math.min(MAX, next));
      board.update();
    };
  },
};

export default similarTriangles;
