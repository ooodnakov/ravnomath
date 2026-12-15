import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 20;
const MAX = 160;
const STEP = 1;
const INITIAL = 55;
const RADIUS = 2.4;
const DEG = Math.PI / 180;

function pointOnCircle(angleDeg: number): [number, number] {
  return [RADIUS * Math.cos(angleDeg * DEG), RADIUS * Math.sin(angleDeg * DEG)];
}

const construction = {
  title: 'Смежные и вертикальные углы',
  instruction: 'Перетащите точку C, чтобы повернуть секущую прямую.',
  prompt: 'Как связаны градусные меры смежных и вертикальных углов при повороте прямой?',
  controlLabel: 'Угол наклона прямой',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.4, 3.1, 3.4, -3.1] as [number, number, number, number],
  describe(value: number) {
    const a1 = Math.round(value);
    const a2 = 180 - a1;
    return `∠1 = ∠3 = ${a1}° · ∠2 = ∠4 = ${a2}° · ∠1 + ∠2 = 180°`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-8, -22] },
    });
    const aPt = board.create('point', [-2.8, 0], {
      name: 'A', fixed: true, size: 2.5, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });
    const bPt = board.create('point', [2.8, 0], {
      name: 'B', fixed: true, size: 2.5, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [8, -14] },
    });

    const arcStart = board.create('point', pointOnCircle(MIN), hidden);
    const arcEnd = board.create('point', pointOnCircle(MAX), hidden);
    const guideArc = board.create('arc', [center, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const cPt = board.create('glider', [...pointOnCircle(INITIAL), guideArc], {
      name: 'C', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 12] },
    });
    const dPt = board.create('point', [() => -cPt.X(), () => -cPt.Y()], {
      name: 'D', fixed: true, size: 2.5, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-18, -16] },
    });

    board.create('segment', [aPt, bPt], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [cPt, dPt], { strokeColor: colors.accent, strokeWidth: 2, highlight: false });

    board.create('nonreflexangle', [bPt, center, cPt], {
      name: '∠1', radius: 0.82, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false,
      label: { ...label, strokeColor: colors.accent },
    });
    board.create('nonreflexangle', [cPt, center, aPt], {
      name: '∠2', radius: 0.66, fillColor: colors.paper, fillOpacity: 0.55,
      strokeColor: colors.muted, highlight: false,
      label: { ...label, strokeColor: colors.muted },
    });
    board.create('nonreflexangle', [aPt, center, dPt], {
      name: '∠3', radius: 0.82, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false,
      label: { ...label, strokeColor: colors.accent },
    });
    board.create('nonreflexangle', [dPt, center, bPt], {
      name: '∠4', radius: 0.66, fillColor: colors.paper, fillOpacity: 0.55,
      strokeColor: colors.muted, highlight: false,
      label: { ...label, strokeColor: colors.muted },
    });

    const apply = (value: number) => {
      cPt.setPosition(JXG.COORDS_BY_USER, pointOnCircle(value));
      board.update();
    };
    cPt.on('drag', () => {
      const raw = Math.atan2(cPt.Y(), cPt.X()) / DEG;
      const clamped = Math.max(MIN, Math.min(MAX, raw < 0 ? (cPt.X() >= 0 ? MIN : MAX) : raw));
      onDrag(clamped);
    });
    return apply;
  },
} satisfies GeometryConstruction;

export default construction;
