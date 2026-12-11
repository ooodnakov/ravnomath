import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 1;
const MAX = 5;
const STEP = 0.1;
const INITIAL = 3;
const BASE_B = 4;
const DEG = Math.PI / 180;

const fmt = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

const construction = {
  title: 'Прямоугольный треугольник и теорема Пифагора',
  instruction: 'Перетащите точку B по вертикальному катету, чтобы изменить его длину.',
  prompt: 'Как меняется гипотенуза c и синус угла α при изменении длины катета a?',
  controlLabel: 'Длина катета a',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-1.1, 5.7, 5.1, -0.9] as [number, number, number, number],
  describe(value: number) {
    const hyp = Math.hypot(value, BASE_B);
    const sinA = value / hyp;
    return `a = ${fmt(value)}, b = ${BASE_B}, c = ${fmt(hyp)} · sin α = ${fmt(sinA)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const cPt = board.create('point', [0, 0], {
      name: 'C', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });
    const aPt = board.create('point', [BASE_B, 0], {
      name: 'A', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [8, -14] },
    });

    const railStart = board.create('point', [0, MIN], hidden);
    const railEnd = board.create('point', [0, MAX], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const bPt = board.create('glider', [0, INITIAL, rail], {
      name: 'B', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-18, 6] },
    });

    board.create('segment', [cPt, aPt], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [cPt, bPt], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [aPt, bPt], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });

    board.create('angle', [aPt, cPt, bPt], {
      type: 'square', orthoType: 'square', radius: 0.35,
      fillColor: colors.accentSoft, fillOpacity: 0.45, strokeColor: colors.muted, highlight: false,
      name: '',
    });

    board.create('nonreflexangle', [bPt, aPt, cPt], {
      name: 'α', radius: 0.65, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false,
      label: { ...label, strokeColor: colors.accent },
    });

    board.create('text', [BASE_B / 2, -0.35, `b = ${BASE_B}`], {
      ...label, anchorX: 'middle', anchorY: 'middle', fixed: true, highlight: false,
    });
    board.create('text', [-0.45, () => bPt.Y() / 2, () => `a = ${fmt(bPt.Y())}`], {
      ...label, strokeColor: colors.accent, anchorX: 'right', anchorY: 'middle', fixed: true, highlight: false,
    });
    board.create('text', [
      () => BASE_B / 2 + 0.25,
      () => bPt.Y() / 2 + 0.25,
      () => {
        const deg = Math.round((Math.atan2(bPt.Y(), BASE_B) / DEG));
        return `c = ${fmt(Math.hypot(bPt.Y(), BASE_B))} (${deg}°)`;
      },
    ], {
      ...label, anchorX: 'left', anchorY: 'bottom', fixed: true, highlight: false,
    });

    const apply = (value: number) => {
      bPt.setPosition(JXG.COORDS_BY_USER, [0, value]);
      board.update();
    };
    bPt.on('drag', () => {
      onDrag(Math.max(MIN, Math.min(MAX, bPt.Y())));
    });
    return apply;
  },
} satisfies GeometryConstruction;

export default construction;
