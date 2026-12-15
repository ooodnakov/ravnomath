import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const RADIUS = 5.0;
const MIN_D = 0.0;
const MAX_D = 5.0;
const STEP = 0.25;
const INITIAL_D = 3.0;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Сечение сферы плоскостью',
  instruction: 'Передвигайте точку P по вертикальной оси, меняя расстояние d до плоскости.',
  prompt: 'Как меняется радиус r окружности сечения при приближении плоскости к центру сферы?',
  controlLabel: 'Расстояние d от центра',
  min: MIN_D,
  max: MAX_D,
  step: STEP,
  initial: INITIAL_D,
  boundingBox: [-6.2, 6.0, 6.2, -5.8],
  describe(value: number) {
    if (value >= RADIUS) {
      return `R = ${format(RADIUS)}, d = ${format(value)} · r = 0 (касательная плоскость)`;
    }
    const r = Math.sqrt(RADIUS * RADIUS - value * value);
    return `R = ${format(RADIUS)}, d = ${format(value)} · r = √(R² − d²) = ${format(r)}`;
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
      label: { ...label, offset: [-16, -14] },
    });

    board.create('circle', [o, RADIUS], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      fillColor: colors.accentSoft,
      fillOpacity: 0.14,
      highlight: false,
      fixed: true,
    });

    const railStart = board.create('point', [0, MIN_D], hidden);
    const railEnd = board.create('point', [0, MAX_D], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1,
      dash: 3,
      highlight: false,
    });

    const p = board.create('glider', [0, INITIAL_D, rail], {
      name: 'P',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-18, 12] },
    });

    const halfWidth = () => Math.sqrt(Math.max(0, RADIUS * RADIUS - p.Y() * p.Y()));
    const hasSection = () => halfWidth() > 0.35;

    const planeLeft = board.create('point', [-RADIUS - 0.8, () => p.Y()], hidden);
    const planeRight = board.create('point', [RADIUS + 0.8, () => p.Y()], hidden);
    board.create('segment', [planeLeft, planeRight], {
      strokeColor: colors.muted,
      strokeWidth: 1.3,
      dash: 2,
      highlight: false,
    });

    const a = board.create('point', [() => -halfWidth(), () => p.Y()], {
      ...fixedPt,
      name: 'A',
      visible: hasSection,
      label: { ...label, offset: [-16, 10] },
    });
    const b = board.create('point', [() => halfWidth(), () => p.Y()], {
      ...fixedPt,
      name: 'B',
      visible: hasSection,
      label: { ...label, offset: [8, 10] },
    });

    board.create('segment', [a, p], { strokeColor: colors.ink, strokeWidth: 2, highlight: false, visible: hasSection });
    board.create('segment', [o, p], {
      strokeColor: colors.muted,
      strokeWidth: 2,
      highlight: false,
      name: () => (p.Y() > 0.4 ? 'd' : ''),
      withLabel: true,
      label: { ...label, strokeColor: colors.muted, offset: [-18, 0] },
    });
    board.create('segment', [p, b], {
      strokeColor: colors.accent,
      strokeWidth: 2.8,
      highlight: false,
      visible: hasSection,
      name: () => (hasSection() ? 'r' : ''),
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [0, 14] },
    });
    board.create('segment', [o, b], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      dash: 2,
      highlight: false,
      name: 'R',
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, offset: [10, -10] },
    });

    // Right angle marker at P
    const sq = 0.35;
    const p1 = board.create('point', [() => (halfWidth() > 0.5 && p.Y() > 0.5 ? sq : 0), () => p.Y()], hidden);
    const p2 = board.create(
      'point',
      [() => (halfWidth() > 0.5 && p.Y() > 0.5 ? sq : 0), () => (halfWidth() > 0.5 && p.Y() > 0.5 ? p.Y() - sq : p.Y())],
      hidden,
    );
    const p3 = board.create('point', [0, () => (halfWidth() > 0.5 && p.Y() > 0.5 ? p.Y() - sq : p.Y())], hidden);
    board.create('segment', [p1, p2], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('segment', [p2, p3], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    p.on('drag', () => onDrag(p.Y()));

    return (value: number) => {
      p.setPosition(JXG.COORDS_BY_USER, [0, value]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
