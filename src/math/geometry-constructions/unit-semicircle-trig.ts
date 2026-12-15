import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 0;
const MAX = 180;
const INITIAL = 60;
const DEG = Math.PI / 180;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function pointOnUnit(angle: number): [number, number] {
  const rad = angle * DEG;
  return [Math.cos(rad), Math.sin(rad)];
}

const unitSemicircleTrig: GeometryConstruction = {
  title: 'Синус и косинус на единичной полуокружности',
  instruction: 'Перемещайте точку M по единичной полуокружности или меняйте угол α ползунком.',
  prompt: 'Как меняются знаки cos α и sin α при переходе от острого угла к тупому?',
  controlLabel: 'Угол α (градусы)',
  min: MIN,
  max: MAX,
  step: 5,
  initial: INITIAL,
  boundingBox: [-1.58, 1.38, 1.58, -0.48],
  describe(value: number) {
    const rad = value * DEG;
    const cosVal = Math.cos(rad);
    const sinVal = Math.sin(rad);
    return `α = ${Math.round(value)}° · cos α ≈ ${fmt.format(cosVal)}, sin α ≈ ${fmt.format(sinVal)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angle = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const origin = board.create('point', [0, 0], {
      name: 'O', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -16] },
    });
    const xLeft = board.create('point', [-1.3, 0], hidden);
    const xRight = board.create('point', [1.3, 0], hidden);
    const yBottom = board.create('point', [0, -0.25], hidden);
    const yTop = board.create('point', [0, 1.25], hidden);
    board.create('arrow', [xLeft, xRight], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });
    board.create('arrow', [yBottom, yTop], { strokeColor: colors.muted, strokeWidth: 1, highlight: false });

    const a = board.create('point', [1, 0], {
      name: 'A(1; 0)', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, fontSize: 13, offset: [12, -18] },
    });
    const b = board.create('point', [-1, 0], {
      name: 'B(-1; 0)', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, fontSize: 13, offset: [-60, -18] },
    });

    const arc = board.create('arc', [origin, a, b], {
      strokeColor: colors.ink, strokeWidth: 1.8, highlight: false,
    });

    const m = board.create('glider', [...pointOnUnit(INITIAL), arc], {
      name: 'M', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    const h = board.create('point', [() => Math.cos(angle * DEG), 0], {
      name: 'H', fixed: true, highlight: false, size: 2.5, strokeColor: colors.ink, fillColor: colors.ink,
      visible: () => Math.abs(Math.sin(angle * DEG)) > 0.05,
      label: { ...label, offset: [-5, -20] },
    });

    board.create('segment', [origin, m], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });
    board.create('segment', [m, h], { strokeColor: colors.accent, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [origin, h], { strokeColor: colors.ink, strokeWidth: 2.5, highlight: false });

    board.create('nonreflexangle', [a, origin, m], {
      name: 'α', radius: 0.25, fillColor: colors.accentSoft, fillOpacity: 0.5,
      strokeColor: colors.accent, label: { ...label, strokeColor: colors.accent },
    });

    const apply = (value: number) => {
      angle = Math.max(MIN, Math.min(MAX, value));
      m.setPosition(JXG.COORDS_BY_USER, pointOnUnit(angle));
      board.update();
    };

    m.on('drag', () => {
      const raw = Math.atan2(m.Y(), m.X()) / DEG;
      const clamped = m.Y() < 0 ? (m.X() >= 0 ? MIN : MAX) : Math.max(MIN, Math.min(MAX, raw));
      angle = clamped;
      onDrag(clamped);
    });

    return apply;
  },
};

export default unitSemicircleTrig;
