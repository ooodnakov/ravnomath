import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_A = 1.0;
const MAX_A = 2.8;
const STEP = 0.1;
const INITIAL_A = 2.0;

const RAIL_X = -2.2;
const RAIL_W = 4.4;
const RAIL_Y = -3.05;

const ALPHA = 0.45;
const BETA = 0.32;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

// Orthonormal 3D -> 2D projection so every vertex of the cube lies inside the sphere silhouette of radius R = a*sqrt(3)/2
function projectCube(x: number, y: number, z: number): [number, number] {
  const px = x * Math.cos(ALPHA) - z * Math.sin(ALPHA);
  const py = x * Math.sin(ALPHA) * Math.sin(BETA) + y * Math.cos(BETA) + z * Math.cos(ALPHA) * Math.sin(BETA);
  return [px, py];
}

export default {
  title: 'Куб, вписанный в сферу',
  instruction: 'Передвигайте точку на шкале или меняйте ребро куба a ползунком.',
  prompt: 'Как радиус описанной сферы R связан с ребром вписанного куба a и его пространственной диагональю?',
  controlLabel: 'Ребро куба a',
  min: MIN_A,
  max: MAX_A,
  step: STEP,
  initial: INITIAL_A,
  boundingBox: [-3.3, 3.1, 3.3, -3.7],
  describe(value: number) {
    const diag = value * Math.sqrt(3);
    const radius = diag / 2;
    return `a = ${format(value)} · d = a√3 = ${format(diag)} · R = a√3/2 = ${format(radius)}`;
  },
  setup(board, colors, onDrag) {
    let a = INITIAL_A;
    const half = () => a / 2;
    const radius = () => (a * Math.sqrt(3)) / 2;

    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const o = board.create('point', [0, 0], {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      name: 'O',
      label: { ...label, offset: [8, -14] },
    });

    // Circumscribed sphere
    board.create('circle', [o, radius], {
      strokeColor: colors.muted,
      strokeWidth: 1.6,
      fillColor: colors.accentSoft,
      fillOpacity: 0.14,
      highlight: false,
    });

    // Equator ellipse on sphere
    board.create(
      'curve',
      [(t: number) => radius() * Math.cos(t), (t: number) => radius() * 0.25 * Math.sin(t), Math.PI, 2 * Math.PI],
      { strokeColor: colors.muted, strokeWidth: 1, highlight: false },
    );
    board.create(
      'curve',
      [(t: number) => radius() * Math.cos(t), (t: number) => radius() * 0.25 * Math.sin(t), 0, Math.PI],
      { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false },
    );

    const signs: [number, number, number][] = [
      [-1, -1, 1], // 0: front-bottom-left (A)
      [1, -1, 1],  // 1: front-bottom-right
      [1, 1, 1],   // 2: front-top-right
      [-1, 1, 1],  // 3: front-top-left
      [-1, -1, -1], // 4: back-bottom-left
      [1, -1, -1],  // 5: back-bottom-right
      [1, 1, -1],   // 6: back-top-right (C1)
      [-1, 1, -1],  // 7: back-top-left
    ];

    const v = signs.map(([sx, sy, sz]) =>
      board.create(
        'point',
        [
          () => projectCube(sx * half(), sy * half(), sz * half())[0],
          () => projectCube(sx * half(), sy * half(), sz * half())[1],
        ],
        hidden,
      ) as JXG.Point,
    );

    // Visible cube edges
    const edge = { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false };
    const dashEdge = { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false };

    const visiblePairs: [number, number][] = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [1, 5], [5, 6], [6, 2], [6, 7], [7, 3],
    ];
    for (const [i, j] of visiblePairs) {
      board.create('segment', [v[i], v[j]], edge);
    }

    // Back hidden edges meeting at vertex 4 (-1, -1, -1)
    for (const j of [0, 5, 7]) {
      board.create('segment', [v[4], v[j]], dashEdge);
    }

    // Space diagonal A - C1 through O
    const pA = board.create('point', [() => v[0].X(), () => v[0].Y()], {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      name: 'A',
      label: { ...label, strokeColor: colors.accent, offset: [-16, -12] },
    });
    const pC1 = board.create('point', [() => v[6].X(), () => v[6].Y()], {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      name: 'C₁',
      label: { ...label, strokeColor: colors.accent, offset: [8, 8] },
    });
    board.create('segment', [pA, pC1], {
      strokeColor: colors.accent,
      strokeWidth: 2.2,
      highlight: false,
    });

    // Slider rail at bottom
    const railStart = board.create('point', [RAIL_X, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_X + RAIL_W, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted,
      strokeWidth: 2,
      highlight: false,
    });

    const slider = board.create('glider', [RAIL_X + RAIL_W * ((INITIAL_A - MIN_A) / (MAX_A - MIN_A)), RAIL_Y, rail], {
      name: '',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });

    board.create('text', [RAIL_X - 0.35, RAIL_Y - 0.05, 'a'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 14,
      strokeColor: colors.muted,
    });

    slider.on('drag', () => {
      const raw = MIN_A + ((slider.X() - RAIL_X) / RAIL_W) * (MAX_A - MIN_A);
      a = raw;
      onDrag(raw);
    });

    return (value: number) => {
      a = value;
      slider.setPosition(JXG.COORDS_BY_USER, [RAIL_X + RAIL_W * ((value - MIN_A) / (MAX_A - MIN_A)), RAIL_Y]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
