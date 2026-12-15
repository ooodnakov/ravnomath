import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const HEIGHT = 4.0;
const MIN_R = 1.0;
const MAX_R = 4.5;
const STEP = 0.25;
const INITIAL_R = 3.0;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Осевое сечение цилиндра и конуса',
  instruction: 'Передвигайте точку B вдоль основания, изменяя радиус R.',
  prompt: 'Как связана образующая конуса l с радиусом основания R и высотой h цилиндра?',
  controlLabel: 'Радиус основания R',
  min: MIN_R,
  max: MAX_R,
  step: STEP,
  initial: INITIAL_R,
  boundingBox: [-5.3, 5.0, 5.3, -1.1],
  describe(value: number) {
    const lSq = value * value + HEIGHT * HEIGHT;
    const l = Math.sqrt(lSq);
    return `R = ${format(value)}, h = ${format(HEIGHT)} · l = √(R² + h²) = ${format(l)}, l² = ${format(lSq)}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label,
    };

    const o = board.create('point', [0, 0], {
      ...fixedPt,
      name: 'O',
      label: { ...label, offset: [-6, -20] },
    });
    const s = board.create('point', [0, HEIGHT], {
      ...fixedPt,
      name: 'S',
      label: { ...label, offset: [-6, 12] },
    });

    const railStart = board.create('point', [MIN_R, 0], hidden);
    const railEnd = board.create('point', [MAX_R, 0], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1,
      dash: 3,
      highlight: false,
    });

    const b = board.create('glider', [INITIAL_R, 0, rail], {
      name: 'B',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, -16] },
    });

    const a = board.create('point', [() => -b.X(), 0], {
      ...fixedPt,
      name: 'A',
      label: { ...label, offset: [-16, -14] },
    });
    const aTop = board.create('point', [() => -b.X(), HEIGHT], hidden);
    const bTop = board.create('point', [() => b.X(), HEIGHT], hidden);

    // Dashed axial section of cylinder of the same radius R and height h
    board.create('segment', [a, aTop], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [aTop, bTop], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [b, bTop], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    // Axial section of cone SAB
    board.create('polygon', [s, a, b], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.22,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    });

    // Right triangle SOB: height h, radius R, slant height l
    board.create('segment', [s, o], {
      strokeColor: colors.muted,
      strokeWidth: 1.8,
      dash: 2,
      highlight: false,
      name: 'h',
      withLabel: true,
      label: { ...label, strokeColor: colors.muted, offset: [-20, 0] },
    });
    board.create('segment', [o, b], {
      strokeColor: colors.accent,
      strokeWidth: 2.5,
      highlight: false,
      name: 'R',
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [-4, -22] },
    });
    board.create('segment', [s, b], {
      strokeColor: colors.accent,
      strokeWidth: 2.5,
      highlight: false,
      name: 'l',
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [14, 10] },
    });

    // Right angle marker at O
    const sq = 0.28;
    const o1 = board.create('point', [sq, 0], hidden);
    const o2 = board.create('point', [sq, sq], hidden);
    const o3 = board.create('point', [0, sq], hidden);
    board.create('segment', [o1, o2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [o2, o3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    b.on('drag', () => onDrag(b.X()));

    return (value: number) => {
      b.setPosition(JXG.COORDS_BY_USER, [value, 0]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
