import type JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const MIN_K = 0.5;
const MAX_K = 2.2;
const STEP = 0.1;
const INITIAL_K = 1.6;

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

// 3D oblique projection of a unit-like box starting at (0.8, 0.4, 0.3)
const BASE_ORIGIN: [number, number, number] = [1.0, 0.3, 0.4];
const BOX_SIZE: [number, number, number] = [1.1, 1.0, 0.8];

function project3D(x: number, y: number, z: number): [number, number] {
  return [x + 0.48 * z, y + 0.34 * z];
}

export default {
  title: 'Гомотетия в пространстве: площадь и объём',
  instruction: 'Меняйте коэффициент подобия k ползунком и сравнивайте площадь поверхности и объём.',
  prompt: 'Как изменяются площадь поверхности и объём призмы при увеличении линейных размеров в k раз?',
  controlLabel: 'Коэффициент подобия k',
  min: MIN_K,
  max: MAX_K,
  step: STEP,
  initial: INITIAL_K,
  boundingBox: [-0.8, 4.9, 6.2, -0.7],
  describe(value: number) {
    return `k = ${format(value)} · рёбра ×${format(value)} · площадь S ×${format(value * value)} · объём V ×${format(value * value * value)}`;
  },
  setup(board, colors) {
    let k = INITIAL_K;
    const curK = () => k;

    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      name: 'O',
      label: { ...label, offset: [-16, -14] },
    });

    const boxVertices = (scale: () => number) => {
      const [ox, oy, oz] = BASE_ORIGIN;
      const [dx, dy, dz] = BOX_SIZE;
      const coords: [number, number, number][] = [
        [ox, oy, oz],
        [ox + dx, oy, oz],
        [ox + dx, oy + dy, oz],
        [ox, oy + dy, oz],
        [ox, oy, oz + dz],
        [ox + dx, oy, oz + dz],
        [ox + dx, oy + dy, oz + dz],
        [ox, oy + dy, oz + dz],
      ];
      return coords.map(([x, y, z]) =>
        board.create(
          'point',
          [
            () => project3D(x * scale(), y * scale(), z * scale())[0],
            () => project3D(x * scale(), y * scale(), z * scale())[1],
          ],
          hidden,
        ) as JXG.Point,
      );
    };

    const drawBox = (pts: JXG.Point[], strokeColor: string, fillColor: string, opacity: number, strokeWidth: number) => {
      // Front face 0-1-2-3
      board.create('polygon', [pts[0], pts[1], pts[2], pts[3]], {
        fillColor,
        fillOpacity: opacity,
        borders: { strokeColor, strokeWidth, highlight: false },
        vertices: { visible: false },
        highlight: false,
      });
      // Top face 3-2-6-7
      board.create('polygon', [pts[3], pts[2], pts[6], pts[7]], {
        fillColor,
        fillOpacity: opacity * 0.75,
        borders: { strokeColor, strokeWidth, highlight: false },
        vertices: { visible: false },
        highlight: false,
      });
      // Right face 1-5-6-2
      board.create('polygon', [pts[1], pts[5], pts[6], pts[2]], {
        fillColor,
        fillOpacity: opacity * 0.55,
        borders: { strokeColor, strokeWidth, highlight: false },
        vertices: { visible: false },
        highlight: false,
      });
      // Back hidden edges from vertex 4
      const dashStyle = { strokeColor, strokeWidth: strokeWidth * 0.75, dash: 2, highlight: false };
      board.create('segment', [pts[0], pts[4]], dashStyle);
      board.create('segment', [pts[4], pts[5]], dashStyle);
      board.create('segment', [pts[4], pts[7]], dashStyle);
    };

    const scaledPts = boxVertices(curK);
    const basePts = boxVertices(() => 1);

    // Homothety rays from O to outer corners
    const rayStyle = { strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false };
    for (const idx of [1, 2, 3, 6, 7]) {
      const rayEnd = board.create(
        'point',
        [
          () => (curK() >= 1 ? scaledPts[idx].X() : basePts[idx].X()),
          () => (curK() >= 1 ? scaledPts[idx].Y() : basePts[idx].Y()),
        ],
        hidden,
      );
      board.create('segment', [center, rayEnd], rayStyle);
    }

    drawBox(scaledPts, colors.accent, colors.accentSoft, 0.42, 2);
    drawBox(basePts, colors.ink, colors.paper, 0.35, 1.6);

    return (value: number) => {
      k = Math.max(MIN_K, Math.min(MAX_K, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
