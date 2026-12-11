import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const FULL_H = 5.0;
const FULL_R = 3.0;
const MIN_H = 0.5;
const MAX_H = 5.0;
const STEP = 0.25;
const INITIAL_H = 2.5;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Параллельное сечение конуса',
  instruction: 'Передвигайте центр сечения O₁ вдоль высоты, изменяя расстояние h от вершины.',
  prompt: 'Как отношение площадей сечения и основания связано с отношением высот h / H?',
  controlLabel: 'Высота отсечённого конуса h',
  min: MIN_H,
  max: MAX_H,
  step: STEP,
  initial: INITIAL_H,
  boundingBox: [-4.0, 5.8, 4.0, -0.9],
  describe(value: number) {
    const ratio = value / FULL_H;
    const areaRatio = ratio * ratio;
    const r = FULL_R * ratio;
    return `h = ${format(value)}, H = ${format(FULL_H)} · r/R = h/H = ${format(ratio)}, r = ${format(r)}, Sсеч/Sосн = ${format(areaRatio)}`;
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

    const s = board.create('point', [0, FULL_H], {
      ...fixedPt,
      name: 'S',
      label: { ...label, offset: [-6, 12] },
    });
    const o = board.create('point', [0, 0], {
      ...fixedPt,
      name: 'O',
      label: { ...label, offset: [-6, -16] },
    });
    const a = board.create('point', [-FULL_R, 0], {
      ...fixedPt,
      name: 'A',
      label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [FULL_R, 0], {
      ...fixedPt,
      name: 'B',
      label: { ...label, offset: [8, -14] },
    });

    // Full cone axial section
    board.create('polygon', [s, a, b], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.14,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    });

    // Vertical height rail from y = FULL_H - MAX_H (0) to y = FULL_H - MIN_H (4.5)
    const railStart = board.create('point', [0, FULL_H - MAX_H], hidden);
    const railEnd = board.create('point', [0, FULL_H - MIN_H], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
    });

    const o1 = board.create('glider', [0, FULL_H - INITIAL_H, rail], {
      name: 'O₁',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-24, 0] },
    });

    const curH = () => FULL_H - o1.Y();
    const curR = () => FULL_R * (curH() / FULL_H);

    const a1 = board.create('point', [() => -curR(), () => o1.Y()], {
      ...fixedPt,
      name: 'A₁',
      label: { ...label, offset: [-22, 6] },
    });
    const b1 = board.create('point', [() => curR(), () => o1.Y()], {
      ...fixedPt,
      name: 'B₁',
      label: { ...label, offset: [8, 6] },
    });

    // Highlight upper similar cone
    board.create('polygon', [s, a1, b1], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.3,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.accent, strokeWidth: 1.8, highlight: false },
    });

    // Section radius r and base radius R
    board.create('segment', [o1, b1], {
      strokeColor: colors.accent,
      strokeWidth: 2.8,
      highlight: false,
      name: 'r',
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [0, 12] },
    });
    board.create('segment', [o, b], {
      strokeColor: colors.ink,
      strokeWidth: 2.2,
      highlight: false,
      name: 'R',
      withLabel: true,
      label: { ...label, offset: [0, -16] },
    });

    o1.on('drag', () => onDrag(FULL_H - o1.Y()));

    return (value: number) => {
      o1.setPosition(JXG.COORDS_BY_USER, [0, FULL_H - value]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
