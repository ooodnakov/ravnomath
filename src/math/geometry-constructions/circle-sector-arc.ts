import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 15;
const MAX = 330;
const STEP = 5;
const INITIAL = 90;
const RADIUS = 2;
const DEG = Math.PI / 180;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function pointOnCircle(angleDeg: number): [number, number] {
  const rad = angleDeg * DEG;
  return [RADIUS * Math.cos(rad), RADIUS * Math.sin(rad)];
}

const circleSectorArc: GeometryConstruction = {
  title: 'Длина дуги и площадь сектора',
  instruction: 'Перемещайте точку B по окружности или меняйте угол ползунком.',
  prompt: 'Как изменяются длина дуги l и площадь сектора S при увеличении центрального угла φ?',
  controlLabel: 'Центральный угол φ (градусы)',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.65, 2.65, 2.65, -2.65],
  describe(value: number) {
    const phi = value * DEG;
    const arcLen = phi * RADIUS;
    const area = 0.5 * phi * RADIUS * RADIUS;
    return `R = ${RADIUS}, φ = ${Math.round(value)}° (${numFormat.format(phi)} рад), дуга l = ${numFormat.format(arcLen)}, площадь S = ${numFormat.format(area)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angleDeg = INITIAL;
    const currentDeg = () => angleDeg;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });
    const circle = board.create('circle', [center, RADIUS], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });

    const sectorFill = board.create('curve', [[], []], {
      strokeWidth: 0, fillColor: colors.accentSoft, fillOpacity: 0.5, highlight: false,
    });
    sectorFill.updateDataArray = function () {
      const steps = Math.max(8, Math.round(currentDeg() / 4));
      const xs: number[] = [0];
      const ys: number[] = [0];
      for (let i = 0; i <= steps; i += 1) {
        const [x, y] = pointOnCircle((currentDeg() * i) / steps);
        xs.push(x);
        ys.push(y);
      }
      xs.push(0);
      ys.push(0);
      this.dataX = xs;
      this.dataY = ys;
    };

    const arcCurve = board.create('curve', [[], []], {
      strokeColor: colors.accent, strokeWidth: 3, highlight: false,
    });
    arcCurve.updateDataArray = function () {
      const steps = Math.max(8, Math.round(currentDeg() / 4));
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const [x, y] = pointOnCircle((currentDeg() * i) / steps);
        xs.push(x);
        ys.push(y);
      }
      this.dataX = xs;
      this.dataY = ys;
    };

    const angleArc = board.create('curve', [[], []], {
      strokeColor: colors.accent, strokeWidth: 1.5, highlight: false,
    });
    angleArc.updateDataArray = function () {
      const steps = Math.max(6, Math.round(currentDeg() / 8));
      const r = 0.48;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const rad = ((currentDeg() * i) / steps) * DEG;
        xs.push(r * Math.cos(rad));
        ys.push(r * Math.sin(rad));
      }
      this.dataX = xs;
      this.dataY = ys;
    };

    const pointA = board.create('point', pointOnCircle(0), {
      name: 'A', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [10, -4] },
    });
    const pointB = board.create('glider', [...pointOnCircle(INITIAL), circle], {
      name: 'B', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 10] },
    });

    board.create('segment', [center, pointA], {
      strokeColor: colors.ink, strokeWidth: 1.5, highlight: false,
      name: 'R', withLabel: true, label: { ...label, offset: [0, -14] },
    });
    board.create('segment', [center, pointB], {
      strokeColor: colors.accent, strokeWidth: 2, highlight: false,
    });
    board.create('text', [
      () => 0.7 * Math.cos((currentDeg() * 0.5) * DEG),
      () => 0.7 * Math.sin((currentDeg() * 0.5) * DEG),
      'φ',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
    });

    const apply = (next: number) => {
      angleDeg = Math.max(MIN, Math.min(MAX, next));
      pointB.setPosition(JXG.COORDS_BY_USER, pointOnCircle(angleDeg));
      board.update();
    };
    pointB.on('drag', () => {
      let raw = Math.atan2(pointB.Y(), pointB.X()) / DEG;
      if (raw < 0) raw += 360;
      const clamped = raw > 345 ? MAX : raw < MIN ? MIN : Math.min(MAX, raw);
      onDrag(clamped);
    });

    return apply;
  },
};

export default circleSectorArc;
