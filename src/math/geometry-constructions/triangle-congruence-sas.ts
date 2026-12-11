import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 25;
const MAX = 135;
const STEP = 1;
const INITIAL = 60;
const SIDE_AB = 3.0;
const SIDE_AC = 2.4;
const SHIFT_X = 4.5;
const DEG = Math.PI / 180;

const fmt = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

function thirdVertex(originX: number, angleDeg: number): [number, number] {
  return [originX + SIDE_AC * Math.cos(angleDeg * DEG), SIDE_AC * Math.sin(angleDeg * DEG)];
}

const construction = {
  title: 'Первый признак равенства треугольников (СУС)',
  instruction: 'Перетащите точку C, чтобы изменить угол между равными сторонами.',
  prompt: 'Совпадает ли длина третьей стороны BC и B₁C₁ при любом значении угла A?',
  controlLabel: 'Угол ∠A = ∠A₁',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.2, 3.1, 8.1, -0.9] as [number, number, number, number],
  describe(value: number) {
    const [cx, cy] = thirdVertex(0, value);
    const bc = Math.hypot(SIDE_AB - cx, cy);
    return `∠A = ∠A₁ = ${Math.round(value)}° · AB = A₁B₁ = 3, AC = A₁C₁ = 2,4 · BC = B₁C₁ = ${fmt(bc)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angle = INITIAL;
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [0, 0], { ...vertex, name: 'A', label: { ...label, offset: [-14, -14] } });
    const b = board.create('point', [SIDE_AB, 0], { ...vertex, name: 'B', label: { ...label, offset: [8, -14] } });

    const arcStart = board.create('point', thirdVertex(0, MIN), hidden);
    const arcEnd = board.create('point', thirdVertex(0, MAX), hidden);
    const guideArc = board.create('arc', [a, arcStart, arcEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const c = board.create('glider', [...thirdVertex(0, INITIAL), guideArc], {
      name: 'C', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-6, 12] },
    });

    board.create('segment', [a, b], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [a, c], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('nonreflexangle', [b, a, c], {
      name: 'α', radius: 0.55, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false, label: { ...label, strokeColor: colors.accent },
    });

    const a1 = board.create('point', [SHIFT_X, 0], { ...vertex, name: 'A₁', label: { ...label, offset: [-14, -14] } });
    const b1 = board.create('point', [SHIFT_X + SIDE_AB, 0], { ...vertex, name: 'B₁', label: { ...label, offset: [8, -14] } });
    const c1 = board.create('point', [
      () => thirdVertex(SHIFT_X, angle)[0],
      () => thirdVertex(SHIFT_X, angle)[1],
    ], {
      ...vertex, name: 'C₁', strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-6, 12] },
    });

    board.create('segment', [a1, b1], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [a1, c1], { strokeColor: colors.accent, strokeWidth: 2.5, highlight: false });
    board.create('segment', [b1, c1], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('nonreflexangle', [b1, a1, c1], {
      name: 'α', radius: 0.55, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false, label: { ...label, strokeColor: colors.accent },
    });

    const apply = (value: number) => {
      angle = value;
      c.setPosition(JXG.COORDS_BY_USER, thirdVertex(0, value));
      board.update();
    };
    c.on('drag', () => {
      const raw = Math.atan2(c.Y(), c.X()) / DEG;
      const clamped = Math.max(MIN, Math.min(MAX, raw < 0 ? (c.X() >= 0 ? MIN : MAX) : raw));
      angle = clamped;
      onDrag(clamped);
    });
    return apply;
  },
} satisfies GeometryConstruction;

export default construction;
