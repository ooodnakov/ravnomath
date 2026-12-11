import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const RADIUS = 3.0;
const MIN = 0.4;
const MAX = 2.6;
const STEP = 0.1;
const INITIAL = 1.5;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Хорда и перпендикулярный радиус',
  instruction: 'Передвигайте точку H вдоль радиуса OM, меняя расстояние от центра до хорды.',
  prompt: 'Как меняется длина половин хорды AH и HB при движении хорды AB?',
  controlLabel: 'Расстояние OH от центра до хорды',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.6, 3.6, 3.6, -3.5],
  describe(value: number) {
    const halfChord = Math.sqrt(Math.max(0, RADIUS ** 2 - value ** 2));
    return `R = ${format(RADIUS)} · OH = ${format(value)} · AH = HB = ${format(halfChord)}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const o = board.create('point', [0, 0], {
      ...fixedPt, name: 'O', label: { ...label, offset: [-16, -12] },
    });
    board.create('circle', [o, RADIUS], {
      strokeColor: colors.muted, strokeWidth: 1.5, highlight: false,
    });
    const m = board.create('point', [0, RADIUS], {
      ...fixedPt, name: 'M', label: { ...label, offset: [8, 8] },
    });
    board.create('segment', [o, m], {
      strokeColor: colors.ink, strokeWidth: 1.5, highlight: false,
    });

    const railStart = board.create('point', [0, MIN], hidden);
    const railEnd = board.create('point', [0, MAX], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const h = board.create('glider', [0, INITIAL, rail], {
      name: 'H',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, -14] },
    });

    const halfX = () => Math.sqrt(Math.max(0, RADIUS ** 2 - h.Y() ** 2));
    const a = board.create('point', [() => -halfX(), () => h.Y()], {
      ...fixedPt, name: 'A', label: { ...label, offset: [-18, 6] },
    });
    const b = board.create('point', [() => halfX(), () => h.Y()], {
      ...fixedPt, name: 'B', label: { ...label, offset: [10, 6] },
    });

    board.create('segment', [o, a], { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false });
    board.create('segment', [o, b], { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false });
    board.create('segment', [a, b], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });

    const sq = 0.22;
    const r1 = board.create('point', [sq, () => h.Y()], hidden);
    const r2 = board.create('point', [sq, () => h.Y() + sq], hidden);
    const r3 = board.create('point', [0, () => h.Y() + sq], hidden);
    board.create('segment', [r1, r2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [r2, r3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    h.on('drag', () => onDrag(h.Y()));
    return (value: number) => {
      h.setPosition(JXG.COORDS_BY_USER, [0, value]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
