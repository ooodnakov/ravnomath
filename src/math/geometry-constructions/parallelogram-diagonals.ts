import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE = 4.0;
const SIDE = 2.8;
const MIN_ANGLE = 40;
const MAX_ANGLE = 135;
const STEP = 1;
const INITIAL = 65;
const DEG = Math.PI / 180;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

function pointD(angle: number): [number, number] {
  return [SIDE * Math.cos(angle * DEG), SIDE * Math.sin(angle * DEG)];
}

export default {
  title: 'Диагонали параллелограмма',
  instruction: 'Перемещайте вершину D по дуге, меняя угол наклона стороны AD.',
  prompt: 'Как точка пересечения O делит диагонали AC и BD при любом угле параллелограмма?',
  controlLabel: 'Угол ∠DAB',
  min: MIN_ANGLE,
  max: MAX_ANGLE,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.15, 3.5, 6.9, -3.15],
  describe(value: number) {
    const [dx, dy] = pointD(value);
    const ac = Math.hypot(BASE + dx, dy);
    const bd = Math.hypot(BASE - dx, dy);
    return `∠A = ${Math.round(value)}° · AO = OC = ${format(ac / 2)} · BO = OD = ${format(bd / 2)}`;
  },
  setup(board, colors, onDrag) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [0, 0], {
      ...fixedPt, name: 'A', label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [BASE, 0], {
      ...fixedPt, name: 'B', label: { ...label, offset: [8, -14] },
    });
    const orbit = board.create('circle', [a, SIDE], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 3, highlight: false,
    });

    const d = board.create('glider', [...pointD(INITIAL), orbit], {
      name: 'D',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-16, 12] },
    });

    const c = board.create('point', [() => BASE + d.X(), () => d.Y()], {
      ...fixedPt, name: 'C', label: { ...label, offset: [8, 12] },
    });

    const polyStyle = {
      fillColor: colors.accentSoft,
      fillOpacity: 0.25,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    };
    board.create('polygon', [a, b, c, d], polyStyle);

    board.create('segment', [a, c], { strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false });
    board.create('segment', [b, d], { strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false });

    board.create('point', [() => (BASE + d.X()) / 2, () => d.Y() / 2], {
      ...fixedPt,
      name: 'O',
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [8, 10] },
    });

    board.create('nonreflexangle', [b, a, d], {
      name: '', radius: 0.55, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false,
    });

    d.on('drag', () => {
      let raw = Math.atan2(d.Y(), d.X()) / DEG;
      if (raw < -90) raw += 360;
      const clamped = Math.max(MIN_ANGLE, Math.min(MAX_ANGLE, raw));
      if (clamped !== raw) {
        d.setPosition(JXG.COORDS_BY_USER, pointD(clamped));
      }
      onDrag(clamped);
    });

    return (value: number) => {
      d.setPosition(JXG.COORDS_BY_USER, pointD(value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
