import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const SIDE_A = 4;
const SIDE_B = 3;
const MIN = 20;
const MAX = 160;
const INITIAL = 60;
const DEG = Math.PI / 180;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function vertexA(gamma: number): [number, number] {
  const rad = gamma * DEG;
  return [SIDE_B * Math.cos(rad), SIDE_B * Math.sin(rad)];
}

const lawOfCosines: GeometryConstruction = {
  title: 'Теорема косинусов: зависимость стороны c от угла γ',
  instruction: 'Перемещайте вершину A по дуге или изменяйте угол γ ползунком.',
  prompt: 'Как меняется c² относительно суммы a² + b², когда угол γ меньше, равен или больше 90°?',
  controlLabel: 'Угол γ между сторонами a и b',
  min: MIN,
  max: MAX,
  step: 5,
  initial: INITIAL,
  boundingBox: [-3.5, 3.6, 4.7, -0.9],
  describe(value: number) {
    const rad = value * DEG;
    const c2 = SIDE_A * SIDE_A + SIDE_B * SIDE_B - 2 * SIDE_A * SIDE_B * Math.cos(rad);
    const c = Math.sqrt(Math.max(0, c2));
    return `γ = ${Math.round(value)}°, a = 4, b = 3 · c ≈ ${fmt.format(c)}, c² ≈ ${fmt.format(c2)} (a² + b² = 25)`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let gamma = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const cPt = board.create('point', [0, 0], {
      name: 'C', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-14, -14] },
    });
    const bPt = board.create('point', [SIDE_A, 0], {
      name: 'B', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [8, -14] },
    });

    const arcStart = board.create('point', vertexA(MIN), hidden);
    const arcEnd = board.create('point', vertexA(MAX), hidden);
    const arc = board.create('arc', [cPt, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const aPt = board.create('glider', [...vertexA(INITIAL), arc], {
      name: 'A', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-6, 14] },
    });

    board.create('segment', [cPt, bPt], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [cPt, aPt], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [aPt, bPt], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });

    board.create('nonreflexangle', [bPt, cPt, aPt], {
      name: 'γ', radius: 0.65, fillColor: colors.accentSoft, fillOpacity: 0.5,
      strokeColor: colors.accent, label: { ...label, strokeColor: colors.accent },
    });

    board.create('text', [SIDE_A / 2, -0.35, 'a = 4'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.ink,
    });
    board.create('text', [
      () => (SIDE_B * Math.cos(gamma * DEG)) / 2 - 0.55,
      () => (SIDE_B * Math.sin(gamma * DEG)) / 2 + 0.15,
      'b = 3',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.ink,
    });
    board.create('text', [
      () => (SIDE_A + SIDE_B * Math.cos(gamma * DEG)) / 2 + 0.15,
      () => (SIDE_B * Math.sin(gamma * DEG)) / 2 + 0.15,
      'c',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
    });

    const apply = (value: number) => {
      gamma = Math.max(MIN, Math.min(MAX, value));
      aPt.setPosition(JXG.COORDS_BY_USER, vertexA(gamma));
      board.update();
    };

    aPt.on('drag', () => {
      const raw = Math.atan2(aPt.Y(), aPt.X()) / DEG;
      const clamped = aPt.Y() < 0 ? (aPt.X() >= 0 ? MIN : MAX) : Math.max(MIN, Math.min(MAX, raw));
      gamma = clamped;
      onDrag(clamped);
    });

    return apply;
  },
};

export default lawOfCosines;
