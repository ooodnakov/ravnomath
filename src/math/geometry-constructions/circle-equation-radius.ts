import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 1;
const MAX = 4;
const STEP = 0.25;
const INITIAL = 2.5;
const CX = 1;
const CY = 1;
const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

const circleEquationRadius: GeometryConstruction = {
  title: 'Уравнение окружности и радиус R',
  instruction: 'Перетащите точку P на луче радиуса или измените значение R ползунком.',
  prompt: 'Как изменяется правая часть уравнения (x - 1)² + (y - 1)² = R² при изменении радиуса R?',
  controlLabel: 'Радиус R',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-4.2, 6.0, 6.2, -3.8],
  describe(value: number) {
    const rSq = value * value;
    return `(x - 1)² + (y - 1)² = ${numFormat.format(rSq)} · центр C(1; 1), R = ${numFormat.format(value)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let radius = INITIAL;
    const currentR = () => radius;
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    // Coordinate axes and ticks
    board.create('axis', [[0, 0], [1, 0]], {
      strokeColor: colors.muted, strokeWidth: 1, highlight: false,
      ticks: { strokeColor: colors.muted, minorTicks: 0, label: { strokeColor: colors.muted, fontSize: 11 } },
    });
    board.create('axis', [[0, 0], [0, 1]], {
      strokeColor: colors.muted, strokeWidth: 1, highlight: false,
      ticks: { strokeColor: colors.muted, minorTicks: 0, label: { strokeColor: colors.muted, fontSize: 11 } },
    });

    const center = board.create('point', [CX, CY], {
      name: 'C(1; 1)', fixed: true, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-26, -16] },
    });

    board.create('circle', [center, currentR], {
      strokeColor: colors.accent, strokeWidth: 2.5, fillColor: colors.accentSoft, fillOpacity: 0.2, highlight: false,
    });

    const rayStart = board.create('point', [CX + MIN, CY], hidden);
    const rayEnd = board.create('point', [CX + MAX, CY], hidden);
    const rail = board.create('segment', [rayStart, rayEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const pointP = board.create('glider', [CX + INITIAL, CY, rail], {
      name: 'P', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    board.create('segment', [center, pointP], {
      strokeColor: colors.accent, strokeWidth: 2, highlight: false,
      name: 'R', withLabel: true, label: { ...label, strokeColor: colors.accent, offset: [0, 12] },
    });

    const apply = (next: number) => {
      radius = Math.max(MIN, Math.min(MAX, next));
      pointP.setPosition(JXG.COORDS_BY_USER, [CX + radius, CY]);
      board.update();
    };
    pointP.on('drag', () => {
      const raw = pointP.X() - CX;
      onDrag(Math.max(MIN, Math.min(MAX, raw)));
    });

    return apply;
  },
};

export default circleEquationRadius;
