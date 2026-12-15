import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const LEN_A = 3;
const LEN_B = 2;
const MIN = 0;
const MAX = 180;
const INITIAL = 60;
const DEG = Math.PI / 180;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function tipB(angle: number): [number, number] {
  const rad = angle * DEG;
  return [LEN_B * Math.cos(rad), LEN_B * Math.sin(rad)];
}

const vectorAddition: GeometryConstruction = {
  title: 'Сложение векторов по правилам треугольника и параллелограмма',
  instruction: 'Перемещайте конец вектора b по полуокружности или меняйте угол ползунком.',
  prompt: 'Как меняется длина суммы a + b при изменении угла между векторами от 0° до 180°?',
  controlLabel: 'Угол между векторами a и b',
  min: MIN,
  max: MAX,
  step: 5,
  initial: INITIAL,
  boundingBox: [-2.6, 2.8, 5.6, -0.9],
  describe(value: number) {
    const rad = value * DEG;
    const sumLen = Math.hypot(LEN_A + LEN_B * Math.cos(rad), LEN_B * Math.sin(rad));
    return `Угол = ${Math.round(value)}°, |a| = ${LEN_A}, |b| = ${LEN_B} · |a + b| ≈ ${fmt.format(sumLen)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angle = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const origin = board.create('point', [0, 0], {
      name: 'O', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-14, -14] },
    });
    const tipA = board.create('point', [LEN_A, 0], {
      name: 'A', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [6, -14] },
    });
    const arcStart = board.create('point', [LEN_B, 0], hidden);
    const arcEnd = board.create('point', [-LEN_B, 0], hidden);
    const arc = board.create('arc', [origin, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const tipC = board.create('glider', [...tipB(INITIAL), arc], {
      name: 'C', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-14, 12] },
    });

    const tipSum = board.create('point', [
      () => LEN_A + LEN_B * Math.cos(angle * DEG),
      () => LEN_B * Math.sin(angle * DEG),
    ], {
      name: 'B', fixed: true, highlight: false, size: 3, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    board.create('arrow', [origin, tipA], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('arrow', [origin, tipC], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('arrow', [origin, tipSum], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });

    board.create('segment', [tipA, tipSum], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });
    board.create('segment', [tipC, tipSum], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });

    board.create('text', [LEN_A / 2, -0.38, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.ink,
    });
    board.create('text', [
      () => (LEN_B * Math.cos(angle * DEG)) / 2 - 0.32,
      () => (LEN_B * Math.sin(angle * DEG)) / 2 + 0.26,
      'b',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.ink,
    });
    board.create('text', [
      () => (LEN_A + LEN_B * Math.cos(angle * DEG)) * 0.52,
      () => (LEN_B * Math.sin(angle * DEG)) * 0.52 + 0.34,
      'a + b',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
      anchorX: 'right',
    });

    const apply = (value: number) => {
      angle = Math.max(MIN, Math.min(MAX, value));
      tipC.setPosition(JXG.COORDS_BY_USER, tipB(angle));
      board.update();
    };

    tipC.on('drag', () => {
      const raw = Math.atan2(tipC.Y(), tipC.X()) / DEG;
      const clamped = tipC.Y() < 0 ? (tipC.X() >= 0 ? MIN : MAX) : Math.max(MIN, Math.min(MAX, raw));
      angle = clamped;
      onDrag(clamped);
    });

    return apply;
  },
};

export default vectorAddition;
