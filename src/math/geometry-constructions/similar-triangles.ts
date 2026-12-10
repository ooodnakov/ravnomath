import JXG from 'jsxgraph';
import type { GeometryConstruction, GeometryColors } from './types';

const MIN = 0.6;
const MAX = 1.5;
const STEP = 0.1;
const INITIAL = 1;
const RAIL_START = 4;
const RAIL_WIDTH = 2.5;
const ratioFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });

const similarTriangles: GeometryConstruction = {
  title: 'Подобные треугольники',
  instruction: 'Перетащите точку на шкале или измените значение с клавиатуры.',
  prompt: 'Как меняются соответствующие стороны при изменении коэффициента подобия?',
  controlLabel: 'Коэффициент подобия k',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-0.65, 4.45, 9.7, -1.25],
  describe(value) {
    const ratio = ratioFormat.format(value);
    return `AB / A₁B₁ = AC / A₁C₁ = ${ratio}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let value = INITIAL;
    const current = () => value;
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink,
      fillColor: colors.ink, label,
    };
    const edge = { strokeColor: colors.ink, strokeWidth: 2, highlight: false };
    const a = board.create('point', [0, 0], { ...vertex, name: 'A', label: { ...label, offset: [-14, -14] } });
    const b = board.create('point', [3, 0], { ...vertex, name: 'B', label: { ...label, offset: [8, -14] } });
    const c = board.create('point', [1, 2.4], { ...vertex, name: 'C', label: { ...label, offset: [-5, 12] } });
    board.create('segment', [a, b], edge);
    board.create('segment', [b, c], edge);
    board.create('segment', [c, a], edge);

    const a1 = board.create('point', [4, 0], { ...vertex, name: 'A₁', label: { ...label, offset: [-14, -14] } });
    const b1 = board.create('point', [() => 4 + 3 / current(), 0], {
      ...vertex, name: 'B₁', strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, -14] },
    });
    const c1 = board.create('point', [() => 4 + 1 / current(), () => 2.4 / current()], {
      ...vertex, name: 'C₁', strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-5, 12] },
    });
    board.create('segment', [a1, b1], { ...edge, strokeColor: colors.accent });
    board.create('segment', [b1, c1], { ...edge, strokeColor: colors.accent });
    board.create('segment', [c1, a1], { ...edge, strokeColor: colors.accent });

    const railStart = board.create('point', [RAIL_START, -0.65], hidden);
    const railEnd = board.create('point', [RAIL_START + RAIL_WIDTH, -0.65], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 2, highlight: false,
    });
    const slider = board.create('glider', [RAIL_START + RAIL_WIDTH * (INITIAL - MIN) / (MAX - MIN), -0.65, rail], {
      name: '', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });
    board.create('text', [RAIL_START, -0.9, 'k'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });

    const apply = (next: number) => {
      value = next;
      slider.setPosition(JXG.COORDS_BY_USER, [RAIL_START + RAIL_WIDTH * (value - MIN) / (MAX - MIN), -0.65]);
      board.update();
    };
    slider.on('drag', () => {
      const raw = MIN + ((slider.X() - RAIL_START) / RAIL_WIDTH) * (MAX - MIN);
      onDrag(raw);
    });
    return apply;
  },
};

export default similarTriangles;
