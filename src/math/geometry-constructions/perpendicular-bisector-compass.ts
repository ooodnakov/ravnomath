import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const HALF_AB = 2.0;
const MIN_R = 1.4;
const MAX_R = 3.4;
const INITIAL_R = 2.6;

function intersectY(r: number): number | null {
  const diff = r * r - HALF_AB * HALF_AB;
  return diff > 1e-6 ? Math.sqrt(diff) : null;
}

export default {
  title: 'Построение серединного перпендикуляра циркулем',
  instruction: 'Перемещайте точку R на отрезке или двигайте ползунок, меняя радиус обеих окружностей.',
  prompt: 'Почему для построения серединного перпендикуляра радиус окружностей должен быть строго больше половины отрезка AB?',
  controlLabel: 'Радиус окружностей r',
  min: MIN_R,
  max: MAX_R,
  step: 0.1,
  initial: INITIAL_R,
  boundingBox: [-5.8, 3.8, 5.8, -3.8],
  describe(value: number) {
    const r = Number(value.toFixed(1));
    if (r < HALF_AB - 0.05) {
      return `r = ${r.toFixed(1)} < AB/2 (2.0) · окружности не пересекаются`;
    }
    if (Math.abs(r - HALF_AB) <= 0.05) {
      return 'r = 2.0 = AB/2 · окружности касаются в единственной точке M';
    }
    return `r = ${r.toFixed(1)} > AB/2 (2.0) · прямая PQ — серединный перпендикуляр к AB`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const a = board.create('point', [-HALF_AB, 0], {
      name: 'A',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [HALF_AB, 0], {
      name: 'B',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [8, -14] },
    });
    const m = board.create('point', [0, 0], {
      name: 'M',
      fixed: true,
      size: 3,
      strokeColor: colors.muted,
      fillColor: colors.paper,
      highlight: false,
      label: { ...label, strokeColor: colors.muted, offset: [8, -16] },
    });

    board.create('segment', [a, b], {
      strokeColor: colors.ink,
      strokeWidth: 2.2,
      highlight: false,
    });

    const railStart = board.create('point', [-HALF_AB + MIN_R, 0], hidden);
    const railEnd = board.create('point', [-HALF_AB + MAX_R, 0], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const rCtrl = board.create('glider', [-HALF_AB + INITIAL_R, 0, rail], {
      name: 'R',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-6, 14] },
    });

    const radius = () => rCtrl.X() + HALF_AB;

    board.create('circle', [a, radius], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
    });
    board.create('circle', [b, radius], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
    });

    const p = board.create('point', [0, () => intersectY(radius()) ?? 0], {
      name: 'P',
      fixed: true,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      highlight: false,
      visible: () => intersectY(radius()) !== null,
      label: { ...label, strokeColor: colors.accent, offset: [10, 6] },
    });
    const q = board.create('point', [0, () => -(intersectY(radius()) ?? 0)], {
      name: 'Q',
      fixed: true,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      highlight: false,
      visible: () => intersectY(radius()) !== null,
      label: { ...label, strokeColor: colors.accent, offset: [10, -10] },
    });

    board.create('line', [q, p], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectY(radius()) !== null,
    });

    board.create('angle', [b, m, p], {
      radius: 0.3,
      type: 'square',
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      strokeColor: colors.accent,
      name: '',
      withLabel: false,
      visible: () => intersectY(radius()) !== null,
    });

    rCtrl.on('drag', () => {
      onDrag(Number(radius().toFixed(1)));
    });

    return (value: number) => {
      rCtrl.setPosition(JXG.COORDS_BY_USER, [-HALF_AB + value, 0]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
