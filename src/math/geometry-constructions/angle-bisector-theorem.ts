import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const AX = -3;
const BX = 3;
const CY = 3.2;
const MIN_X = -2.4;
const MAX_X = 2.4;
const INITIAL_X = -1.2;
const STEP = 0.1;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function metrics(cx: number) {
  const ac = Math.hypot(cx - AX, CY);
  const bc = Math.hypot(cx - BX, CY);
  const ab = BX - AX;
  const ad = (ab * ac) / (ac + bc);
  const bd = (ab * bc) / (ac + bc);
  const dx = AX + ad;
  const ratio = ac / bc;
  return { ac, bc, ad, bd, dx, ratio };
}

export default {
  title: 'Свойство биссектрисы треугольника',
  instruction: 'Перемещайте вершину C и наблюдайте за отрезками AD и BD на стороне AB.',
  prompt: 'Как отношение отрезков AD и BD связано с отношением прилежащих сторон AC и BC?',
  controlLabel: 'Положение вершины C',
  min: MIN_X,
  max: MAX_X,
  step: STEP,
  initial: INITIAL_X,
  boundingBox: [-3.8, 4.1, 3.8, -0.9],
  describe(value: number) {
    const { ac, bc, ad, bd, ratio } = metrics(value);
    return `AC = ${numFormat.format(ac)}, BC = ${numFormat.format(bc)}, AC/BC = ${numFormat.format(ratio)} · AD = ${numFormat.format(ad)}, BD = ${numFormat.format(bd)}, AD/BD = ${numFormat.format(ratio)}`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [AX, 0], { ...vertex, name: 'A', label: { ...label, offset: [-14, -15] } });
    const b = board.create('point', [BX, 0], { ...vertex, name: 'B', label: { ...label, offset: [8, -15] } });

    const railStart = board.create('point', [MIN_X, CY], hidden);
    const railEnd = board.create('point', [MAX_X, CY], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 3, highlight: false,
    });

    const c = board.create('glider', [INITIAL_X, CY, rail], {
      name: 'C',
      size: 7,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    const d = board.create('point', [() => metrics(c.X()).dx, 0], {
      ...vertex,
      name: 'D',
      size: 4.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [-4, -18] },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [a, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [c, d], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });

    board.create('nonreflexangle', [a, c, d], {
      name: '', radius: 0.45, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false,
    });
    board.create('nonreflexangle', [d, c, b], {
      name: '', radius: 0.55, fillColor: colors.accentSoft, fillOpacity: 0.4,
      strokeColor: colors.accent, highlight: false,
    });

    c.on('drag', () => {
      const clamped = Math.max(MIN_X, Math.min(MAX_X, c.X()));
      onDrag(clamped);
    });

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [value, CY]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
