import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const LINE_Y = -1.2;
const PY = 2.0;
const PH = PY - LINE_Y;
const MIN_X = -3.2;
const MAX_X = 3.2;
const INITIAL_X = 2.4;

const construction: GeometryConstruction = {
  title: 'Перпендикуляр и наклонная к прямой',
  instruction: 'Перемещайте основание наклонной A вдоль прямой и сравнивайте длины PH и PA.',
  prompt: 'Когда длина наклонной PA становится минимальной и как она соотносится с перпендикуляром PH?',
  controlLabel: 'Положение точки A на прямой',
  min: MIN_X,
  max: MAX_X,
  step: 0.1,
  initial: INITIAL_X,
  boundingBox: [-4.1, 2.75, 4.1, -2.05],
  describe(value: number) {
    const proj = Math.abs(value);
    const pa = Math.hypot(proj, PH);
    if (proj < 0.05) {
      return `A совпадает с H · PA = PH = ${PH.toFixed(1)}`;
    }
    return `Перпендикуляр PH = ${PH.toFixed(1)} · Наклонная PA = ${pa.toFixed(2)} · Проекция HA = ${proj.toFixed(1)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const lineLeft = board.create('point', [-3.9, LINE_Y], hidden);
    const lineRight = board.create('point', [3.9, LINE_Y], hidden);
    board.create('segment', [lineLeft, lineRight], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
    });
    board.create('text', [-3.75, LINE_Y - 0.35, 'l'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.muted,
    });

    const p = board.create('point', [0, PY], {
      ...fixedVertex, name: 'P', label: { ...label, offset: [-6, 15] },
    });
    const h = board.create('point', [0, LINE_Y], {
      ...fixedVertex, name: 'H', label: { ...label, offset: [-14, -18] },
    });

    const railStart = board.create('point', [MIN_X, LINE_Y], hidden);
    const railEnd = board.create('point', [MAX_X, LINE_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const a = board.create('glider', [INITIAL_X, LINE_Y, rail], {
      name: 'A',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, -16] },
    });

    board.create('segment', [p, h], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
    });
    board.create('segment', [p, a], {
      strokeColor: colors.accent, strokeWidth: 2.2, highlight: false,
    });

    // Right-angle marker at H
    const sq = 0.28;
    const sq1 = board.create('point', [sq, LINE_Y], hidden);
    const sq2 = board.create('point', [sq, LINE_Y + sq], hidden);
    const sq3 = board.create('point', [0, LINE_Y + sq], hidden);
    board.create('segment', [sq1, sq2], { strokeColor: colors.muted, strokeWidth: 1.5, highlight: false });
    board.create('segment', [sq2, sq3], { strokeColor: colors.muted, strokeWidth: 1.5, highlight: false });

    const apply = (next: number) => {
      a.setPosition(JXG.COORDS_BY_USER, [next, LINE_Y]);
      board.update();
    };

    a.on('drag', () => onDrag(a.X()));

    return apply;
  },
};

export default construction;
