import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 15;
const MAX = 165;
const STEP = 5;
const INITIAL = 60;
const SIDE_A = 4;
const SIDE_B = 3;
const DEG = Math.PI / 180;
const numFormat = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function vertexA(gammaDeg: number): [number, number] {
  const rad = gammaDeg * DEG;
  return [SIDE_B * Math.cos(rad), SIDE_B * Math.sin(rad)];
}

const triangleAreaSine: GeometryConstruction = {
  title: 'Площадь треугольника через синус угла',
  instruction: 'Перемещайте вершину A по дуге или меняйте угол γ ползунком.',
  prompt: 'При каком значении угла γ между сторонами a и b площадь треугольника максимальна?',
  controlLabel: 'Угол γ (градусы)',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.6, 3.7, 4.7, -0.9],
  describe(value: number) {
    const rad = value * DEG;
    const height = SIDE_B * Math.sin(rad);
    const area = 0.5 * SIDE_A * height;
    return `a = ${SIDE_A}, b = ${SIDE_B}, γ = ${Math.round(value)}°, высота h = ${numFormat.format(height)}, площадь S = ${numFormat.format(area)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let gamma = INITIAL;
    const currentGamma = () => gamma;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const pointC = board.create('point', [0, 0], {
      name: 'C', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });
    const pointB = board.create('point', [SIDE_A, 0], {
      name: 'B', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [8, -14] },
    });

    const guideArc = board.create('circle', [pointC, SIDE_B], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, strokeOpacity: 0.45, highlight: false,
    });
    const pointA = board.create('glider', [...vertexA(INITIAL), guideArc], {
      name: 'A', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-6, 14] },
    });

    const pointH = board.create('point', [() => vertexA(currentGamma())[0], 0], {
      name: 'H', fixed: true, size: 2.5, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.muted, offset: [-6, -16], fontSize: 13 },
    });

    board.create('polygon', [pointC, pointB, pointA], {
      fillColor: colors.accentSoft, fillOpacity: 0.4, highlight: false,
      borders: { strokeWidth: 0 },
    });

    board.create('segment', [pointC, pointB], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
      name: 'a = 4', withLabel: true, label: { ...label, offset: [0, -16] },
    });
    board.create('segment', [pointC, pointA], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
      name: 'b = 3', withLabel: true, label: { ...label, offset: [-26, 6] },
    });
    board.create('segment', [pointA, pointB], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
    });
    board.create('segment', [pointA, pointH], {
      strokeColor: colors.accent, strokeWidth: 1.5, dash: 2, highlight: false,
      name: 'h', withLabel: true, label: { ...label, strokeColor: colors.accent, offset: [8, 0] },
    });

    const angleArc = board.create('curve', [[], []], {
      strokeColor: colors.accent, strokeWidth: 1.5, highlight: false,
    });
    angleArc.updateDataArray = function () {
      const steps = Math.max(6, Math.round(currentGamma() / 6));
      const r = 0.55;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const rad = ((currentGamma() * i) / steps) * DEG;
        xs.push(r * Math.cos(rad));
        ys.push(r * Math.sin(rad));
      }
      this.dataX = xs;
      this.dataY = ys;
    };
    board.create('text', [
      () => 0.78 * Math.cos((currentGamma() * 0.5) * DEG),
      () => 0.78 * Math.sin((currentGamma() * 0.5) * DEG),
      'γ',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
    });

    const apply = (next: number) => {
      gamma = Math.max(MIN, Math.min(MAX, next));
      pointA.setPosition(JXG.COORDS_BY_USER, vertexA(gamma));
      board.update();
    };
    pointA.on('drag', () => {
      let raw = Math.atan2(pointA.Y(), pointA.X()) / DEG;
      if (raw < -90) raw += 360;
      onDrag(Math.max(MIN, Math.min(MAX, raw)));
    });

    return apply;
  },
};

export default triangleAreaSine;
