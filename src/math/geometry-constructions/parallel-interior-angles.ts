import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const LINE_Y = 1.6;
const X_LIMIT = 3.8;
const MIN_ANGLE = 35;
const MAX_ANGLE = 145;
const INITIAL_ANGLE = 60;
const DEG = Math.PI / 180;

function xAtAngle(angleDeg: number): number {
  return LINE_Y / Math.tan(angleDeg * DEG);
}

const construction: GeometryConstruction = {
  title: 'Односторонние углы при параллельных прямых',
  instruction: 'Перетащите точку A вдоль верхней прямой или измените угол ползунком.',
  prompt: 'Как меняется сумма внутренних односторонних углов при повороте секущей?',
  controlLabel: 'Угол наклона секущей',
  min: MIN_ANGLE,
  max: MAX_ANGLE,
  step: 1,
  initial: INITIAL_ANGLE,
  boundingBox: [-4.1, 2.75, 4.1, -2.75],
  describe(value: number) {
    const alpha = Math.round(value);
    const beta = 180 - alpha;
    return `Внутренние односторонние углы: ${alpha}° и ${beta}° · Сумма: ${alpha}° + ${beta}° = 180°`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let angle = INITIAL_ANGLE;
    const current = () => angle;
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const lineStyle = { strokeColor: colors.ink, strokeWidth: 2, highlight: false };

    const aLeft = board.create('point', [-X_LIMIT, LINE_Y], hidden);
    const aRight = board.create('point', [X_LIMIT, LINE_Y], hidden);
    const bLeft = board.create('point', [-X_LIMIT, -LINE_Y], hidden);
    const bRight = board.create('point', [X_LIMIT, -LINE_Y], hidden);

    board.create('segment', [aLeft, aRight], lineStyle);
    board.create('segment', [bLeft, bRight], lineStyle);

    board.create('text', [-3.65, LINE_Y + 0.28, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.muted,
    });
    board.create('text', [-3.65, -LINE_Y - 0.35, 'b'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.muted,
    });

    const railStart = board.create('point', [xAtAngle(MAX_ANGLE), LINE_Y], hidden);
    const railEnd = board.create('point', [xAtAngle(MIN_ANGLE), LINE_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const a = board.create('glider', [xAtAngle(INITIAL_ANGLE), LINE_Y, rail], {
      name: 'A',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-6, 16] },
    });

    const b = board.create('point', [() => -a.X(), -LINE_Y], {
      name: 'B',
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label: { ...label, offset: [-6, -18] },
    });

    board.create('line', [b, a], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
    });

    board.create('nonreflexangle', [bRight, b, a], {
      name: () => `${Math.round(current())}°`,
      radius: 0.65,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    board.create('nonreflexangle', [b, a, aRight], {
      name: () => `${180 - Math.round(current())}°`,
      radius: 0.65,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    const apply = (next: number) => {
      angle = next;
      a.setPosition(JXG.COORDS_BY_USER, [xAtAngle(next), LINE_Y]);
      board.update();
    };

    a.on('drag', () => {
      const deg = Math.atan2(LINE_Y, a.X()) / DEG;
      const clamped = Math.max(MIN_ANGLE, Math.min(MAX_ANGLE, deg));
      angle = clamped;
      onDrag(clamped);
    });

    return apply;
  },
};

export default construction;
