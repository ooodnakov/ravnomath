import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const HALF_GAP = 1.2;
const MIN_ANGLE = 35;
const MAX_ANGLE = 145;
const INITIAL_ANGLE = 60;
const DEG = Math.PI / 180;

function qxFromAngle(angle: number): number {
  return -HALF_GAP / Math.tan(angle * DEG);
}

function angleFromQx(qx: number): number {
  const raw = Math.atan2(HALF_GAP, -qx) / DEG;
  return Math.max(MIN_ANGLE, Math.min(MAX_ANGLE, Math.round(raw)));
}

export default {
  title: 'Параллельные прямые и секущая',
  instruction: 'Перемещайте точку Q по прямой b или используйте ползунок, чтобы менять угол наклона секущей.',
  prompt: 'Как меняются соответственные и внутренние односторонние углы при повороте секущей?',
  controlLabel: 'Угол наклона секущей (°)',
  min: MIN_ANGLE,
  max: MAX_ANGLE,
  step: 1,
  initial: INITIAL_ANGLE,
  boundingBox: [-3.8, 2.5, 3.8, -2.5],
  describe(value: number) {
    const a = Math.round(value);
    return `Соответственные углы = ${a}°, накрест лежащие = ${a}°, односторонние: ${a}° + ${180 - a}° = 180°`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const lineStyle = { strokeColor: colors.ink, strokeWidth: 2, highlight: false };

    const aLeft = board.create('point', [-3.4, HALF_GAP], hidden);
    const aRight = board.create('point', [3.4, HALF_GAP], hidden);
    const bLeft = board.create('point', [-3.4, -HALF_GAP], hidden);
    const bRight = board.create('point', [3.4, -HALF_GAP], hidden);

    board.create('line', [aLeft, aRight], { ...lineStyle, name: 'a', withLabel: true, label: { ...label, position: 'rt', offset: [-16, 12] } });
    board.create('line', [bLeft, bRight], { ...lineStyle, name: 'b', withLabel: true, label: { ...label, position: 'rt', offset: [-16, 12] } });

    const railStart = board.create('point', [qxFromAngle(MIN_ANGLE), -HALF_GAP], hidden);
    const railEnd = board.create('point', [qxFromAngle(MAX_ANGLE), -HALF_GAP], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const q = board.create('glider', [qxFromAngle(INITIAL_ANGLE), -HALF_GAP, rail], {
      name: 'Q',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-18, -18] },
    });

    const p = board.create('point', [() => -q.X(), HALF_GAP], {
      name: 'P',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [-18, 12] },
    });

    const cTop = board.create('point', [
      () => p.X() + (p.X() - q.X()),
      () => HALF_GAP + 2 * HALF_GAP,
    ], hidden);

    board.create('line', [q, p], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      name: 'c',
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, position: 'rt', offset: [10, -14] },
    });

    board.create('nonreflexangle', [aRight, p, cTop], {
      name: () => `${angleFromQx(q.X())}°`,
      radius: 0.45,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    board.create('nonreflexangle', [bRight, q, p], {
      name: () => `${angleFromQx(q.X())}°`,
      radius: 0.45,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
      label: { ...label, strokeColor: colors.accent },
    });

    board.create('nonreflexangle', [aLeft, p, q], {
      name: () => `${angleFromQx(q.X())}°`,
      radius: 0.38,
      fillColor: colors.paper,
      fillOpacity: 0.25,
      strokeColor: colors.muted,
      label: { ...label, strokeColor: colors.muted },
    });

    q.on('drag', () => {
      onDrag(angleFromQx(q.X()));
    });

    return (value: number) => {
      q.setPosition(JXG.COORDS_BY_USER, [qxFromAngle(value), -HALF_GAP]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
