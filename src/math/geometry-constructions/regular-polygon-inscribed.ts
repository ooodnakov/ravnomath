import type JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 3;
const MAX = 12;
const STEP = 1;
const INITIAL = 6;
const RADIUS = 2.15;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function vertexCoords(n: number, index: number): [number, number] {
  // Start symmetrically at the bottom so the highlighted side AB is horizontal at the bottom.
  const startAngle = -Math.PI / 2 - Math.PI / n;
  const angle = startAngle + (2 * Math.PI * index) / n;
  return [RADIUS * Math.cos(angle), RADIUS * Math.sin(angle)];
}

const regularPolygonInscribed: GeometryConstruction = {
  title: 'Правильный многоугольник в окружности',
  instruction: 'Меняйте число сторон n ползунком и наблюдайте за стороной a и апофемой r.',
  prompt: 'Как меняются сторона a и апофема r правильного многоугольника при увеличении числа сторон n?',
  controlLabel: 'Число сторон n',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.8, 2.75, 2.8, -2.85],
  describe(value: number) {
    const n = Math.round(value);
    const halfAngle = Math.PI / n;
    const sideRatio = 2 * Math.sin(halfAngle);
    const apothemRatio = Math.cos(halfAngle);
    const centralDeg = Math.round(360 / n);
    return `n = ${n}: сторона a ≈ ${numFormat.format(sideRatio)}·R, апофема r ≈ ${numFormat.format(apothemRatio)}·R, центральный угол ${centralDeg}°`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
    let n = INITIAL;
    const currentN = () => n;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-6, 14] },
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
      label: { ...label, strokeColor: colors.accent, offset: [-18, -16] },
    });
    const pointB = board.create('point', [() => vertexCoords(currentN(), 1)[0], () => vertexCoords(currentN(), 1)[1]], {
      name: 'B', fixed: true, size: 3, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [10, -16] },
    });
    const midpoint = board.create('point', [0, () => -RADIUS * Math.cos(Math.PI / currentN())], {
      name: '', fixed: true, size: 2.5, strokeColor: colors.accent, fillColor: colors.accent, highlight: false,
    });

    board.create('segment', [center, pointA], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
      label: { ...label, strokeColor: colors.muted, offset: [-22, 4] },
      name: 'R', withLabel: true,
    });
    board.create('segment', [center, pointB], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });
    board.create('segment', [center, midpoint], {
      strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false,
      name: 'r', withLabel: true, label: { ...label, strokeColor: colors.accent, offset: [10, 4] },
    });
    board.create('segment', [pointA, pointB], {
      strokeColor: colors.accent, strokeWidth: 2.5, highlight: false,
      name: 'a', withLabel: true, label: { ...label, strokeColor: colors.accent, offset: [-4, -20] },
    });

    return (next: number) => {
      n = Math.max(MIN, Math.min(MAX, Math.round(next)));
      board.update();
    };
  },
};

export default regularPolygonInscribed;
