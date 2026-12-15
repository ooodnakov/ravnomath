import type JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_A = 1.0;
const MAX_A = 2.8;
const STEP = 0.1;
const INITIAL_A = 2.0;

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
  instruction: 'Меняйте ребро куба a ползунком и наблюдайте, как изменяется описанная сфера.',
  prompt: 'Как радиус описанной сферы R связан с ребром вписанного куба a и его пространственной диагональю?',
  controlLabel: 'Ребро куба a',
  min: MIN_A,
  max: MAX_A,
  step: STEP,
  initial: INITIAL_A,
  boundingBox: [-3.0, 3.0, 3.0, -3.0],
  describe(value: number) {
    const diag = value * Math.sqrt(3);
    const radius = diag / 2;
    return `a = ${format(value)} · d = a√3 = ${format(diag)} · R = a√3/2 = ${format(radius)}`;
  },
  setup(board, colors) {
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
      [-1, -1, 1], // 0: left-bottom (A)
      [1, -1, 1],  // 1: back-bottom-right (hidden)
      [1, 1, 1],   // 2: back-top-right
      [-1, 1, 1],  // 3: back-top-left
      [-1, -1, -1], // 4: front-bottom (lowest visible corner)
      [1, -1, -1],  // 5: right-bottom
      [1, 1, -1],   // 6: right-top (C1)
      [-1, 1, -1],  // 7: front-top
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

    // Back hidden edges meeting at vertex 1 (+1, -1, +1) — drawn first underneath visible edges
    const edge = { strokeColor: colors.ink, strokeWidth: 1.8, highlight: false };
    const dashEdge = { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false };

    for (const j of [0, 5, 2]) {
      board.create('segment', [v[1], v[j]], dashEdge);
    }

    // Visible cube edges (top face 2-3-7-6, front verticals 0-3, 4-7, 5-6, front bottom edges 0-4, 4-5)
    const visiblePairs: [number, number][] = [
      [2, 3], [3, 7], [7, 6], [6, 2],
      [0, 3], [4, 7], [5, 6],
      [0, 4], [4, 5],
    ];
    for (const [i, j] of visiblePairs) {
      board.create('segment', [v[i], v[j]], edge);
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

    return (value: number) => {
      a = Math.max(MIN_A, Math.min(MAX_A, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
