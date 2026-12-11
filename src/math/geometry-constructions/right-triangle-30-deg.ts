import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE_Y = -0.8;
const RADIUS = 2.0;
const MIN_ALPHA = 15;
const MAX_ALPHA = 75;
const INITIAL_ALPHA = 30;
const DEG = Math.PI / 180;

function pointCFromAlpha(alpha: number): [number, number] {
  const rad = 2 * alpha * DEG;
  return [RADIUS * Math.cos(rad), BASE_Y + RADIUS * Math.sin(rad)];
}

function alphaFromC(cx: number, cy: number): number {
  const raw = (Math.atan2(Math.max(0, cy - BASE_Y), cx) / DEG) / 2;
  return Math.max(MIN_ALPHA, Math.min(MAX_ALPHA, Math.round(raw)));
}

export default {
  title: 'Катет против угла 30 градусов',
  instruction: 'Перемещайте вершину прямого угла C по полуокружности или меняйте угол ползунком.',
  prompt: 'Какую долю гипотенузы AB составляет катет BC, когда угол A равен 30°?',
  controlLabel: 'Острый угол A (°)',
  min: MIN_ALPHA,
  max: MAX_ALPHA,
  step: 1,
  initial: INITIAL_ALPHA,
  boundingBox: [-2.8, 1.85, 2.8, -1.45],
  describe(value: number) {
    const a = Math.round(value);
    const bc = (2 * RADIUS * Math.sin(a * DEG)).toFixed(2);
    const note = a === 30 ? ' (ровно половина AB)' : '';
    return `∠A = ${a}°, ∠B = ${90 - a}°, AB = 4.00, BC = ${bc}${note}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const m = board.create('point', [0, BASE_Y], hidden);
    const a = board.create('point', [-RADIUS, BASE_Y], {
      name: 'A',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [RADIUS, BASE_Y], {
      name: 'B',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [8, -14] },
    });

    const arcStart = board.create('point', pointCFromAlpha(MIN_ALPHA), hidden);
    const arcEnd = board.create('point', pointCFromAlpha(MAX_ALPHA), hidden);
    const arc = board.create('arc', [m, arcStart, arcEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1.3,
      dash: 2,
      highlight: false,
    });

    const c = board.create('glider', [...pointCFromAlpha(INITIAL_ALPHA), arc], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    board.create('segment', [a, b], {
      strokeColor: colors.ink,
      strokeWidth: 2.2,
      highlight: false,
      name: 'AB = 4,00',
      withLabel: true,
      label: { ...label, position: 'bot', offset: [0, -14] },
    });

    board.create('segment', [a, c], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      highlight: false,
    });

    board.create('segment', [b, c], {
      strokeColor: colors.accent,
      strokeWidth: 2.4,
      highlight: false,
      name: () => `BC = ${(2 * RADIUS * Math.sin(alphaFromC(c.X(), c.Y()) * DEG)).toFixed(2)}`,
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [14, 6] },
    });

    board.create('angle', [a, c, b], {
      radius: 0.28,
      type: 'square',
      fillColor: colors.paper,
      fillOpacity: 0.4,
      strokeColor: colors.muted,
      name: '',
      withLabel: false,
    });

    board.create('nonreflexangle', [b, a, c], {
      name: () => `${alphaFromC(c.X(), c.Y())}°`,
      radius: 0.55,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    c.on('drag', () => {
      onDrag(alphaFromC(c.X(), c.Y()));
    });

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, pointCFromAlpha(value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
