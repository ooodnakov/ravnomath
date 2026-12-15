import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const R = 3.0;
const MIN_D = 0.0;
const MAX_D = 3.0;
const STEP = 0.1;
const INITIAL_D = 1.8;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Сечение шара и касательная плоскость',
  instruction: 'Передвигайте центр сечения O₁ вдоль вертикального радиуса или используйте ползунок.',
  prompt: 'Что происходит с радиусом сечения r, когда расстояние d приближается к радиусу шара R?',
  controlLabel: 'Расстояние d от центра до плоскости',
  min: MIN_D,
  max: MAX_D,
  step: STEP,
  initial: INITIAL_D,
  boundingBox: [-4.5, 4.2, 4.5, -3.6],
  describe(value: number) {
    const r = Math.sqrt(Math.max(0, R * R - value * value));
    const status = Math.abs(value - R) < 0.05 ? ' · касание' : '';
    return `R = ${format(R)} · d = ${format(value)} · r = ${format(r)}${status}`;
  },
  setup(board, colors, onDrag) {
    let d = INITIAL_D;
    const currentD = () => d;
    const currentR = () => Math.sqrt(Math.max(0, R * R - d * d));

    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    const o = board.create('point', [0, 0], {
      ...fixedPt,
      name: 'O',
      label: { ...label, offset: [-16, -16] },
    });

    // Sphere silhouette
    board.create('circle', [o, R], {
      strokeColor: colors.ink,
      strokeWidth: 1.8,
      highlight: false,
    });

    // Equator ellipse (front solid, back dashed)
    board.create(
      'curve',
      [
        (t: number) => R * Math.cos(t),
        (t: number) => R * 0.28 * Math.sin(t),
        Math.PI,
        2 * Math.PI,
      ],
      { strokeColor: colors.muted, strokeWidth: 1.2, highlight: false },
    );
    board.create(
      'curve',
      [
        (t: number) => R * Math.cos(t),
        (t: number) => R * 0.28 * Math.sin(t),
        0,
        Math.PI,
      ],
      { strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false },
    );

    // Fixed tangent plane at y = R
    const pw = 3.5;
    const pdx = 0.8;
    const pdy = 0.45;
    const t1 = board.create('point', [-pw + pdx, R + pdy], hidden);
    const t2 = board.create('point', [pw + pdx, R + pdy], hidden);
    const t3 = board.create('point', [pw - pdx, R - pdy], hidden);
    const t4 = board.create('point', [-pw - pdx, R - pdy], hidden);
    board.create('polygon', [t1, t2, t3, t4], {
      fillColor: colors.paper,
      fillOpacity: 0.2,
      borders: { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    board.create('point', [0, R], {
      ...fixedPt,
      size: 3,
      name: 'T',
      label: { ...label, offset: [10, 10] },
    });

    // Movable secant plane at y = d
    const s1 = board.create('point', [-pw + pdx, () => currentD() + pdy], hidden);
    const s2 = board.create('point', [pw + pdx, () => currentD() + pdy], hidden);
    const s3 = board.create('point', [pw - pdx, () => currentD() - pdy], hidden);
    const s4 = board.create('point', [-pw - pdx, () => currentD() - pdy], hidden);
    board.create('polygon', [s1, s2, s3, s4], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.22,
      borders: { strokeColor: colors.accent, strokeWidth: 1.4, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });

    // Section circle ellipse at height d
    board.create(
      'curve',
      [
        (t: number) => currentR() * Math.cos(t),
        (t: number) => currentD() + currentR() * 0.28 * Math.sin(t),
        0,
        2 * Math.PI,
      ],
      {
        strokeColor: colors.accent,
        strokeWidth: 2.2,
        fillColor: colors.accentSoft,
        fillOpacity: 0.45,
        highlight: false,
      },
    );

    // Rail for glider O1
    const railStart = board.create('point', [0, MIN_D], hidden);
    const railEnd = board.create('point', [0, MAX_D], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.ink,
      strokeWidth: 1.5,
      highlight: false,
    });

    const o1 = board.create('glider', [0, INITIAL_D, rail], {
      name: 'O₁',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-26, 8] },
    });

    const hasSection = () => currentR() > 0.15;

    const a = board.create('point', [() => currentR(), () => currentD()], {
      ...fixedPt,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      name: 'A',
      visible: hasSection,
      label: { ...label, strokeColor: colors.accent, offset: [10, -14] },
    });

    // Right triangle O - O1 - A
    board.create('segment', [o1, a], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      visible: hasSection,
    });
    board.create('segment', [o, a], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
    });

    // Right angle marker at O1 (when r > 0.35 and d > 0.35)
    const sq = 0.22;
    const r1 = board.create('point', [() => (currentR() > 0.35 && currentD() > 0.35 ? sq : 0), () => currentD()], hidden);
    const r2 = board.create(
      'point',
      [() => (currentR() > 0.35 && currentD() > 0.35 ? sq : 0), () => (currentR() > 0.35 && currentD() > 0.35 ? currentD() - sq : currentD())],
      hidden,
    );
    const r3 = board.create(
      'point',
      [0, () => (currentR() > 0.35 && currentD() > 0.35 ? currentD() - sq : currentD())],
      hidden,
    );
    board.create('segment', [r1, r2], { strokeColor: colors.muted, strokeWidth: 1.2, highlight: false });
    board.create('segment', [r2, r3], { strokeColor: colors.muted, strokeWidth: 1.2, highlight: false });

    o1.on('drag', () => {
      d = o1.Y();
      onDrag(d);
    });

    return (value: number) => {
      d = value;
      o1.setPosition(JXG.COORDS_BY_USER, [0, value]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
