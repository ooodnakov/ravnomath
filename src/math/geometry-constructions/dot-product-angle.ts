import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const LEN_U = 3;
const LEN_V = 2;
const MIN = 0;
const MAX = 180;
const INITIAL = 60;
const DEG = Math.PI / 180;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function tipV(angle: number): [number, number] {
  const rad = angle * DEG;
  return [LEN_V * Math.cos(rad), LEN_V * Math.sin(rad)];
}

const dotProductAngle: GeometryConstruction = {
  title: 'Скалярное произведение векторов и угол между ними',
  instruction: 'Перемещайте конец вектора v по полуокружности или меняйте угол α ползунком.',
  prompt: 'При каком угле скалярное произведение u · v обращается в нуль и как меняется его знак?',
  controlLabel: 'Угол α между векторами u и v',
  min: MIN,
  max: MAX,
  step: 5,
  initial: INITIAL,
  boundingBox: [-2.6, 2.6, 3.6, -0.9],
  describe(value: number) {
    const dot = LEN_U * LEN_V * Math.cos(value * DEG);
    const kind = Math.abs(dot) < 1e-9
      ? 'векторы перпендикулярны'
      : dot > 0
        ? 'знак «+» (острый угол)'
        : 'знак «−» (тупой угол)';
    return `α = ${Math.round(value)}°, |u| = ${LEN_U}, |v| = ${LEN_V} · u · v ≈ ${fmt.format(dot)} (${kind})`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angle = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const origin = board.create('point', [0, 0], {
      name: 'O', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-14, -14] },
    });
    const aPt = board.create('point', [LEN_U, 0], {
      name: '', fixed: true, highlight: false, size: 2.5, strokeColor: colors.ink, fillColor: colors.ink,
    });

    const arcStart = board.create('point', [LEN_V, 0], hidden);
    const arcEnd = board.create('point', [-LEN_V, 0], hidden);
    const arc = board.create('arc', [origin, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const bPt = board.create('glider', [...tipV(INITIAL), arc], {
      name: '', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });

    const proj = board.create('point', [() => LEN_V * Math.cos(angle * DEG), 0], {
      name: 'H', fixed: true, highlight: false, size: 3, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-5, -16] },
    });

    board.create('segment', [origin, proj], { strokeColor: colors.accentSoft, strokeWidth: 5, highlight: false });
    board.create('segment', [bPt, proj], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    board.create('arrow', [origin, aPt], { strokeColor: colors.ink, strokeWidth: 2.2, highlight: false });
    board.create('arrow', [origin, bPt], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });

    board.create('nonreflexangle', [aPt, origin, bPt], {
      name: 'α', radius: 0.45, fillColor: colors.accentSoft, fillOpacity: 0.5,
      strokeColor: colors.accent, label: { ...label, strokeColor: colors.accent },
    });

    board.create('text', [LEN_U - 0.35, -0.32, 'u'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.ink,
    });
    board.create('text', [
      () => LEN_V * Math.cos(angle * DEG) + 0.12,
      () => LEN_V * Math.sin(angle * DEG) + 0.14,
      'v',
    ], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
    });

    const apply = (value: number) => {
      angle = Math.max(MIN, Math.min(MAX, value));
      bPt.setPosition(JXG.COORDS_BY_USER, tipV(angle));
      board.update();
    };

    bPt.on('drag', () => {
      const raw = Math.atan2(bPt.Y(), bPt.X()) / DEG;
      const clamped = bPt.Y() < 0 ? (bPt.X() >= 0 ? MIN : MAX) : Math.max(MIN, Math.min(MAX, raw));
      angle = clamped;
      onDrag(clamped);
    });

    return apply;
  },
};

export default dotProductAngle;
