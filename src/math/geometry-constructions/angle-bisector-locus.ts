import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const OX = -2.8;
const OY = 0;
const HALF_ANGLE = 30 * (Math.PI / 180);
const RAY_LEN = 6.2;
const MIN_X = -1.6;
const MAX_X = 2.6;
const INITIAL_X = 1.0;

const COS = Math.cos(HALF_ANGLE);
const SIN = Math.sin(HALF_ANGLE);

const construction: GeometryConstruction = {
  title: 'Биссектриса угла как геометрическое место точек',
  instruction: 'Перемещайте точку P по биссектрисе угла и наблюдайте за расстояниями PM и PN.',
  prompt: 'Как соотносятся расстояния от любой точки биссектрисы до сторон угла?',
  controlLabel: 'Положение точки P на биссектрисе',
  min: MIN_X,
  max: MAX_X,
  step: 0.1,
  initial: INITIAL_X,
  boundingBox: [-3.5, 3.3, 3.6, -3.3],
  describe(value: number) {
    const op = value - OX;
    const dist = op * SIN;
    return `OP = ${op.toFixed(1)} · Расстояния до сторон угла: PM = PN = ${dist.toFixed(2)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const o = board.create('point', [OX, OY], {
      ...fixedVertex, name: 'O', label: { ...label, offset: [-16, -6] },
    });
    const ray1End = board.create('point', [OX + RAY_LEN * COS, RAY_LEN * SIN], {
      ...fixedVertex, name: 'A', size: 2.5, label: { ...label, offset: [6, 8] },
    });
    const ray2End = board.create('point', [OX + RAY_LEN * COS, -RAY_LEN * SIN], {
      ...fixedVertex, name: 'B', size: 2.5, label: { ...label, offset: [6, -14] },
    });

    board.create('segment', [o, ray1End], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [o, ray2End], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });

    const bisectorStart = board.create('point', [MIN_X, 0], hidden);
    const bisectorEnd = board.create('point', [MAX_X, 0], hidden);
    const bisectorVisEnd = board.create('point', [3.2, 0], hidden);
    board.create('segment', [o, bisectorVisEnd], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });
    const rail = board.create('segment', [bisectorStart, bisectorEnd], { visible: false, fixed: true });

    const p = board.create('glider', [INITIAL_X, 0, rail], {
      name: 'P',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    const m = board.create('point', [
      () => OX + (p.X() - OX) * COS * COS,
      () => (p.X() - OX) * COS * SIN,
    ], {
      ...fixedVertex, name: 'M', size: 3.5, strokeColor: colors.accent, fillColor: colors.paper,
      strokeWidth: 2, label: { ...label, strokeColor: colors.accent, offset: [-12, 14] },
    });

    const n = board.create('point', [
      () => OX + (p.X() - OX) * COS * COS,
      () => -(p.X() - OX) * COS * SIN,
    ], {
      ...fixedVertex, name: 'N', size: 3.5, strokeColor: colors.accent, fillColor: colors.paper,
      strokeWidth: 2, label: { ...label, strokeColor: colors.accent, offset: [-12, -18] },
    });

    board.create('segment', [p, m], {
      strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false,
    });
    board.create('segment', [p, n], {
      strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false,
    });

    board.create('nonreflexangle', [p, m, o], {
      name: '', radius: 0.25, fillColor: colors.accentSoft, fillOpacity: 0.5,
      strokeColor: colors.accent,
    });
    board.create('nonreflexangle', [o, n, p], {
      name: '', radius: 0.25, fillColor: colors.accentSoft, fillOpacity: 0.5,
      strokeColor: colors.accent,
    });

    const apply = (next: number) => {
      p.setPosition(JXG.COORDS_BY_USER, [next, 0]);
      board.update();
    };

    p.on('drag', () => onDrag(p.X()));

    return apply;
  },
};

export default construction;
