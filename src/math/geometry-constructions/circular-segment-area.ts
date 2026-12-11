import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const RADIUS = 2;
const A_ANGLE = 0;
const MIN_ANGLE = 30;
const MAX_ANGLE = 160;
const INITIAL_ANGLE = 90;
const DEG = Math.PI / 180;

const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function pointOnCircle(angleDeg: number): [number, number] {
  return [RADIUS * Math.cos(angleDeg * DEG), RADIUS * Math.sin(angleDeg * DEG)];
}

const circularSegmentArea: GeometryConstruction = {
  title: 'Площадь кругового сектора и сегмента',
  instruction: 'Перемещайте точку B по окружности или меняйте угол ползунком.',
  prompt: 'Как меняется площадь кругового сегмента при увеличении центрального угла α?',
  controlLabel: 'Центральный угол α (в градусах)',
  min: MIN_ANGLE,
  max: MAX_ANGLE,
  step: 1,
  initial: INITIAL_ANGLE,
  boundingBox: [-2.5, 2.5, 2.5, -2.4],
  describe(value: number) {
    const alpha = Math.round(value);
    const sectorArea = (Math.PI * RADIUS * RADIUS * alpha) / 360;
    const triangleArea = 0.5 * RADIUS * RADIUS * Math.sin(alpha * DEG);
    const segmentArea = sectorArea - triangleArea;
    return `α = ${alpha}° · S_сект ≈ ${numFormat.format(sectorArea)}, S_△ ≈ ${numFormat.format(triangleArea)}, S_сегм ≈ ${numFormat.format(segmentArea)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      name: 'O',
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });

    const circle = board.create('circle', [center, RADIUS], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      highlight: false,
    });

    const a = board.create('point', pointOnCircle(A_ANGLE), {
      name: 'A',
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label: { ...label, offset: [10, -4] },
    });

    const b = board.create('glider', [...pointOnCircle(INITIAL_ANGLE), circle], {
      name: 'B',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    board.create('sector', [center, a, b], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.75,
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
    });

    board.create('polygon', [center, a, b], {
      fillColor: colors.paper,
      fillOpacity: 0.85,
      borders: { strokeColor: colors.ink, strokeWidth: 1.5, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    board.create('segment', [a, b], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
    });

    board.create('nonreflexangle', [a, center, b], {
      name: 'α',
      radius: 0.5,
      fillColor: colors.accentSoft,
      fillOpacity: 0.65,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    const apply = (value: number) => {
      b.setPosition(JXG.COORDS_BY_USER, pointOnCircle(value));
      board.update();
    };

    b.on('drag', () => {
      const raw = Math.atan2(b.Y(), b.X()) / DEG;
      onDrag(raw < -90 ? raw + 360 : raw);
    });

    return apply;
  },
} satisfies GeometryConstruction;

export default circularSegmentArea;
