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
  boundingBox: [-4.3, 2.8, 4.3, -2.7],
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
      label: { ...label, offset: [-22, 14] },
    });

    const cTop = board.create('point', [
      () => p.X() + (p.X() - q.X()),
      () => HALF_GAP + 2 * HALF_GAP,
    ], hidden);

    board.create('line', [q, p], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
    });

    board.create('text', [
      () => {
        const ang = angleFromQx(q.X()) * DEG;
        const xAtTop = p.X() + 1.0 / Math.tan(ang);
        return xAtTop + (ang < Math.PI / 2 ? -0.35 : 0.35);
      },
      HALF_GAP + 1.05,
      'c',
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.accent,
      anchorX: 'middle',
      anchorY: 'middle',
    });

    board.create('nonreflexangle', [aRight, p, cTop], {
      name: '',
      radius: 0.52,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
    });
    board.create('text', [
      () => p.X() + 0.92 * Math.cos((angleFromQx(q.X()) * DEG) / 2),
      () => HALF_GAP + 0.92 * Math.sin((angleFromQx(q.X()) * DEG) / 2),
      () => `${angleFromQx(q.X())}°`,
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.accent,
      anchorX: 'middle',
      anchorY: 'middle',
    });

    board.create('nonreflexangle', [bRight, q, p], {
      name: '',
      radius: 0.52,
      fillColor: colors.accentSoft,
      fillOpacity: 0.55,
      strokeColor: colors.accent,
    });
    board.create('text', [
      () => q.X() + 0.92 * Math.cos((angleFromQx(q.X()) * DEG) / 2),
      () => -HALF_GAP + 0.92 * Math.sin((angleFromQx(q.X()) * DEG) / 2),
      () => `${angleFromQx(q.X())}°`,
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.accent,
      anchorX: 'middle',
      anchorY: 'middle',
    });

    board.create('nonreflexangle', [aLeft, p, q], {
      name: '',
      radius: 0.52,
      fillColor: colors.paper,
      fillOpacity: 0.25,
      strokeColor: colors.muted,
    });
    board.create('text', [
      () => p.X() - 0.96 * Math.cos((angleFromQx(q.X()) * DEG) / 2),
      () => HALF_GAP - 0.96 * Math.sin((angleFromQx(q.X()) * DEG) / 2),
      () => `${angleFromQx(q.X())}°`,
    ], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.muted,
      anchorX: 'middle',
      anchorY: 'middle',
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
