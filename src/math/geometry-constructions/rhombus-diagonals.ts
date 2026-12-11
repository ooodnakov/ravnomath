import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const SIDE = 3.0;
const MIN_ANGLE = 30;
const MAX_ANGLE = 150;
const STEP = 1;
const INITIAL = 60;
const DEG = Math.PI / 180;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

function halfHeights(angle: number): [number, number] {
  const half = (angle / 2) * DEG;
  return [SIDE * Math.cos(half), SIDE * Math.sin(half)];
}

export default {
  title: 'Диагонали ромба',
  instruction: 'Передвигайте вершину B вверх или вниз, изменяя угол ромба при вершине A.',
  prompt: 'Как меняется угол между диагоналями AC и BD при изменении углов ромба?',
  controlLabel: 'Угол ∠DAB ромба',
  min: MIN_ANGLE,
  max: MAX_ANGLE,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.5, 3.4, 3.5, -3.4],
  describe(value: number) {
    const [hx, hy] = halfHeights(value);
    return `∠A = ${Math.round(value)}° · ∠AOB = 90° · AC = ${format(2 * hx)}, BD = ${format(2 * hy)}`;
  },
  setup(board, colors, onDrag) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const [, minY] = halfHeights(MIN_ANGLE);
    const [, maxY] = halfHeights(MAX_ANGLE);
    const [, initY] = halfHeights(INITIAL);

    const railStart = board.create('point', [0, minY], hidden);
    const railEnd = board.create('point', [0, maxY], hidden);
    const rail = board.create('segment', [railStart, railEnd], { visible: false, fixed: true });

    const b = board.create('glider', [0, initY, rail], {
      name: 'B',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 8] },
    });

    const halfX = () => Math.sqrt(Math.max(0, SIDE ** 2 - b.Y() ** 2));
    const a = board.create('point', [() => -halfX(), 0], {
      ...fixedPt, name: 'A', label: { ...label, offset: [-18, -12] },
    });
    const c = board.create('point', [() => halfX(), 0], {
      ...fixedPt, name: 'C', label: { ...label, offset: [10, -12] },
    });
    const d = board.create('point', [0, () => -b.Y()], {
      ...fixedPt, name: 'D', label: { ...label, offset: [10, -14] },
    });

    board.create('polygon', [a, b, c, d], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.25,
      fixed: true,
      highlight: false,
      vertices: { visible: false },
      borders: { strokeColor: colors.ink, strokeWidth: 2, highlight: false },
    });

    board.create('segment', [a, c], { strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false });
    board.create('segment', [b, d], { strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false });

    board.create('point', [0, 0], {
      ...fixedPt,
      name: 'O',
      size: 3.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [-16, -14] },
    });

    const sq = 0.22;
    const r1 = board.create('point', [sq, 0], hidden);
    const r2 = board.create('point', [sq, sq], hidden);
    const r3 = board.create('point', [0, sq], hidden);
    board.create('segment', [r1, r2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [r2, r3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    board.create('nonreflexangle', [d, a, b], {
      name: '', radius: 0.5, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false,
    });

    b.on('drag', () => {
      const angle = (2 * Math.asin(Math.min(1, Math.max(0, b.Y() / SIDE)))) / DEG;
      onDrag(angle);
    });

    return (value: number) => {
      const [, y] = halfHeights(value);
      b.setPosition(JXG.COORDS_BY_USER, [0, y]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
