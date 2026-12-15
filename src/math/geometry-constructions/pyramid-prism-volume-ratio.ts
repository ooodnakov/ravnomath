import type { GeometryConstruction } from './types';

const MIN_H = 1.2;
const MAX_H = 4.4;
const STEP = 0.1;
const INITIAL_H = 3.0;
const BASE_AREA = 12;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export default {
  title: 'Пирамида внутри призмы с общим основанием и высотой',
  instruction: 'Меняйте общую высоту H ползунком и сравнивайте объёмы призмы и вписанной пирамиды.',
  prompt: 'Как соотносятся объёмы призмы и вписанной в неё пирамиды при изменении высоты H?',
  controlLabel: 'Общая высота H',
  min: MIN_H,
  max: MAX_H,
  step: STEP,
  initial: INITIAL_H,
  boundingBox: [-3.0, 5.7, 2.5, -1.4],
  describe(value: number) {
    const vPrism = BASE_AREA * value;
    const vPyr = vPrism / 3;
    return `S = ${BASE_AREA} · H = ${format(value)} · Vпризмы = ${format(vPrism)} · Vпирамиды = ${format(vPyr)}`;
  },
  setup(board, colors) {
    let h = INITIAL_H;
    const curH = () => h;

    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true,
      highlight: false,
      size: 2.8,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    // Base triangle A, B, C in 2.5D oblique projection
    const A = board.create('point', [-2.2, -0.5], { ...fixedPt, name: 'A', label: { ...label, offset: [-16, -12] } });
    const B = board.create('point', [1.4, -0.8], { ...fixedPt, name: 'B', label: { ...label, offset: [8, -12] } });
    const C = board.create('point', [0.3, 0.5], { ...fixedPt, name: 'C', label: { ...label, offset: [8, 6] } });

    // Top base of prism A1, B1, C1
    const A1 = board.create('point', [-2.2, () => -0.5 + curH()], { ...fixedPt, name: 'A₁', label: { ...label, offset: [-18, 6] } });
    const B1 = board.create('point', [1.4, () => -0.8 + curH()], { ...fixedPt, name: 'B₁', label: { ...label, offset: [8, 6] } });
    const C1 = board.create('point', [0.3, () => 0.5 + curH()], { ...fixedPt, name: 'C₁', label: { ...label, offset: [8, 8] } });

    // Apex S of pyramid on top base (centroid of A1B1C1)
    const sx = (-2.2 + 1.4 + 0.3) / 3;
    const syBase = (-0.5 - 0.8 + 0.5) / 3;
    const S = board.create('point', [sx, () => syBase + curH()], {
      ...fixedPt,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      name: 'S',
      label: { ...label, strokeColor: colors.accent, offset: [-6, 12] },
    });

    // Base fill
    board.create('polygon', [A, B, C], {
      fillColor: colors.paper,
      fillOpacity: 0.4,
      borders: { visible: false },
      vertices: { visible: false },
      highlight: false,
    });

    // Pyramid faces (front two visible faces)
    board.create('polygon', [A, B, S], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      borders: { strokeColor: colors.accent, strokeWidth: 2, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });
    board.create('polygon', [B, C, S], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.3,
      borders: { strokeColor: colors.accent, strokeWidth: 1.8, highlight: false },
      vertices: { visible: false },
      highlight: false,
    });
    board.create('segment', [C, S], { strokeColor: colors.accent, strokeWidth: 1.6, dash: 2, highlight: false });

    // Base edges
    board.create('segment', [A, B], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [B, C], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [A, C], { strokeColor: colors.muted, strokeWidth: 1.4, dash: 2, highlight: false });

    // Prism vertical & top edges
    const prismStyle = { strokeColor: colors.muted, strokeWidth: 1.4, highlight: false };
    const prismDash = { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false };
    board.create('segment', [A, A1], prismStyle);
    board.create('segment', [B, B1], prismStyle);
    board.create('segment', [C, C1], prismDash);
    board.create('segment', [A1, B1], prismStyle);
    board.create('segment', [B1, C1], prismStyle);
    board.create('segment', [A1, C1], prismStyle);

    return (value: number) => {
      h = Math.max(MIN_H, Math.min(MAX_H, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
