import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 3;
const MAX = 12;
const STEP = 1;
const INITIAL = 6;
const RADIUS = 2.15;
const RAIL_START = -1.75;
const RAIL_WIDTH = 3.5;
const RAIL_Y = -2.8;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function vertexCoords(n: number, index: number): [number, number] {
  // Start symmetrically at the bottom so the highlighted side AB is horizontal at the bottom.
  const startAngle = -Math.PI / 2 - Math.PI / n;
  const angle = startAngle + (2 * Math.PI * index) / n;
  return [RADIUS * Math.cos(angle), RADIUS * Math.sin(angle)];
}

const regularPolygonInscribed: GeometryConstruction = {
  title: 'Правильный многоугольник в окружности',
  instruction: 'Перетащите точку на шкале или измените число сторон n с клавиатуры.',
  prompt: 'Как меняются сторона a и апофема r правильного многоугольника при увеличении числа сторон n?',
  controlLabel: 'Число сторон n',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.9, 2.75, 2.9, -3.35],
  describe(value: number) {
    const n = Math.round(value);
    const halfAngle = Math.PI / n;
    const sideRatio = 2 * Math.sin(halfAngle);
    const apothemRatio = Math.cos(halfAngle);
    const centralDeg = Math.round(360 / n);
    return `n = ${n}: сторона a ≈ ${numFormat.format(sideRatio)}·R, апофема r ≈ ${numFormat.format(apothemRatio)}·R, центральный угол ${centralDeg}°`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let n = INITIAL;
    const currentN = () => n;
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-6, 12] },
    });

    board.create('circle', [center, RADIUS], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });

    board.create('circle', [center, () => RADIUS * Math.cos(Math.PI / currentN())], {
      strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false,
    });

    const polyCurve = board.create('curve', [[], []], {
      strokeColor: colors.ink, strokeWidth: 2, fillColor: colors.accentSoft, fillOpacity: 0.35, highlight: false,
    });
    polyCurve.updateDataArray = function () {
      const count = currentN();
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= count; i += 1) {
        const [x, y] = vertexCoords(count, i % count);
        xs.push(x);
        ys.push(y);
      }
      this.dataX = xs;
      this.dataY = ys;
    };

    const pointA = board.create('point', [() => vertexCoords(currentN(), 0)[0], () => vertexCoords(currentN(), 0)[1]], {
      name: 'A', fixed: true, size: 3, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-16, -14] },
    });
    const pointB = board.create('point', [() => vertexCoords(currentN(), 1)[0], () => vertexCoords(currentN(), 1)[1]], {
      name: 'B', fixed: true, size: 3, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, -14] },
    });
    const midpoint = board.create('point', [0, () => -RADIUS * Math.cos(Math.PI / currentN())], {
      name: '', fixed: true, size: 2.5, strokeColor: colors.accent, fillColor: colors.accent, highlight: false,
    });

    board.create('segment', [center, pointA], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
      label: { ...label, strokeColor: colors.muted, offset: [-14, 4] },
      name: 'R', withLabel: true,
    });
    board.create('segment', [center, pointB], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });
    board.create('segment', [center, midpoint], {
      strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false,
      name: 'r', withLabel: true, label: { ...label, strokeColor: colors.accent, offset: [8, 0] },
    });
    board.create('segment', [pointA, pointB], {
      strokeColor: colors.accent, strokeWidth: 2.5, highlight: false,
      name: 'a', withLabel: true, label: { ...label, strokeColor: colors.accent, offset: [0, -16] },
    });

    const railStart = board.create('point', [RAIL_START, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_START + RAIL_WIDTH, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 2, highlight: false,
    });
    const slider = board.create('glider', [RAIL_START + RAIL_WIDTH * ((INITIAL - MIN) / (MAX - MIN)), RAIL_Y, rail], {
      name: '', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });
    board.create('text', [RAIL_START, RAIL_Y - 0.28, 'n = 3'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 13, strokeColor: colors.muted,
    });
    board.create('text', [RAIL_START + RAIL_WIDTH - 0.55, RAIL_Y - 0.28, 'n = 12'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 13, strokeColor: colors.muted,
    });

    const apply = (next: number) => {
      n = Math.max(MIN, Math.min(MAX, Math.round(next)));
      slider.setPosition(JXG.COORDS_BY_USER, [RAIL_START + RAIL_WIDTH * ((n - MIN) / (MAX - MIN)), RAIL_Y]);
      board.update();
    };
    slider.on('drag', () => {
      const raw = MIN + ((slider.X() - RAIL_START) / RAIL_WIDTH) * (MAX - MIN);
      onDrag(Math.round(raw));
    });

    return apply;
  },
};

export default regularPolygonInscribed;
