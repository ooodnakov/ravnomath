import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const AX = 3.2;
const AY = 0;
const BX = 1.4;
const BY = 1.1;
const CX = 0.25;
const MIN = 0;
const MAX = 3.5;
const STEP = 0.25;
const INITIAL = 2.25;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

export default {
  title: 'Правило параллелепипеда для суммы трёх векторов',
  instruction: 'Перетаскивайте конец C вектора c по вертикали или меняйте высоту вектора c ползунком.',
  prompt: 'Что происходит с параллелепипедом и суммой a + b + c, когда вектор c опускается в плоскость векторов a и b?',
  controlLabel: 'Высота вектора c',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-0.9, 5.2, 5.8, -0.7],
  describe(value: number) {
    const cz = Math.max(MIN, Math.min(MAX, value));
    const status = cz === 0 ? 'векторы a, b, c компланарны (параллелепипед выродился)' : 'векторы некомпланарны';
    return `Высота вектора c = ${fmt.format(cz)} · ${status} · Диагональ OD = a + b + c`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let cz = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const pO = board.create('point', [0, 0], {
      name: 'O', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -16] },
    });
    const pA = board.create('point', [AX, AY], {
      name: 'A', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [6, -14] },
    });
    const pB = board.create('point', [BX, BY], {
      name: 'B', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-18, 8] },
    });
    const pE = board.create('point', [AX + BX, AY + BY], {
      name: 'E', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [6, -16] },
    });

    const railBot = board.create('point', [CX, MIN], hidden);
    const railTop = board.create('point', [CX, MAX], hidden);
    const rail = board.create('segment', [railBot, railTop], { visible: false });

    const pC = board.create('glider', [CX, INITIAL, rail], {
      name: 'C', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-18, 14] },
    });

    const pA1 = board.create('point', [AX + CX, () => AY + cz], {
      name: '', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
    });
    const pB1 = board.create('point', [BX + CX, () => BY + cz], {
      name: '', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
    });
    const pD = board.create('point', [AX + BX + CX, () => AY + BY + cz], {
      name: 'D', fixed: true, highlight: false, size: 4, strokeColor: colors.accent, fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    // Base parallelogram
    board.create('segment', [pA, pE], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [pB, pE], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [pO, pE], { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false });

    // Top parallelogram and vertical edges
    board.create('polygon', [pC, pA1, pD, pB1], {
      borders: { strokeColor: colors.muted, strokeWidth: 1.5, highlight: false },
      fillColor: colors.accentSoft, fillOpacity: 0.22, highlight: false,
      vertices: { visible: false },
    });
    board.create('segment', [pA, pA1], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [pB, pB1], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [pE, pD], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });

    // Vectors a, b, c and diagonal a + b + c
    board.create('arrow', [pO, pA], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('arrow', [pO, pB], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('arrow', [pO, pC], { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false });
    board.create('arrow', [pO, pD], { strokeColor: colors.accent, strokeWidth: 2.8, highlight: false });

    board.create('text', [AX / 2, -0.32, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.ink,
    });
    board.create('text', [BX / 2 - 0.25, BY / 2 + 0.18, 'b'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.ink,
    });
    board.create('text', [CX - 0.34, () => cz / 2, 'c'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
      visible: () => cz >= 0.25,
    });
    board.create('text', [2.55, () => Math.max(1.65, (AY + BY + cz) * 0.58 + 0.65), 'a + b + c'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
      anchorX: 'right',
    });

    const apply = (value: number) => {
      cz = Math.max(MIN, Math.min(MAX, value));
      pC.setPosition(JXG.COORDS_BY_USER, [CX, cz]);
      board.update();
    };

    pC.on('drag', () => {
      const clamped = Math.max(MIN, Math.min(MAX, pC.Y()));
      cz = clamped;
      onDrag(clamped);
    });

    return apply;
  },
} satisfies GeometryConstruction;
