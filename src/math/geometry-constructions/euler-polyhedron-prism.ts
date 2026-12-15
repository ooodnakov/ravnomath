import type JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 3;
const MAX = 8;
const STEP = 1;
const INITIAL = 5;
const RX = 2.05;
const RY = 0.72;
const Y_BOT = -1.25;
const Y_TOP = 1.05;

function vertexAngle(n: number, index: number): number {
  const azimuthOffset = n % 2 === 0 ? 0.22 : 0;
  const startAngle = -Math.PI / 2 - Math.PI / n + azimuthOffset;
  return startAngle + (2 * Math.PI * index) / n;
}

function baseVertex(n: number, index: number, centerY: number): [number, number] {
  const angle = vertexAngle(n, index);
  return [RX * Math.cos(angle), centerY + RY * Math.sin(angle)];
}

function isFrontFace(n: number, edgeIndex: number): boolean {
  const x0 = Math.cos(vertexAngle(n, edgeIndex));
  const x1 = Math.cos(vertexAngle(n, (edgeIndex + 1) % n));
  return x1 > x0;
}

function isVisibleLateralEdge(n: number, vertexIndex: number): boolean {
  const prevEdge = (vertexIndex - 1 + n) % n;
  return isFrontFace(n, prevEdge) || isFrontFace(n, vertexIndex);
}

export default {
  title: 'Теорема Эйлера для n-угольной призмы',
  instruction: 'Меняйте число сторон основания n ползунком и проверяйте соотношение Эйлера.',
  prompt: 'Почему для любой n-угольной призмы выражение V − E + F всегда остаётся равным 2 при росте n?',
  controlLabel: 'Число сторон основания n',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.8, 2.9, 2.8, -2.4],
  describe(value: number) {
    const n = Math.max(MIN, Math.min(MAX, Math.round(value)));
    const v = 2 * n;
    const e = 3 * n;
    const f = n + 2;
    return `n = ${n}: V = ${v}, E = ${e}, F = ${f} · V − E + F = ${v} − ${e} + ${f} = 2`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
    let n = INITIAL;
    const currentN = () => n;

    const botPts: JXG.Point[] = [];
    const topPts: JXG.Point[] = [];

    for (let i = 0; i < MAX; i += 1) {
      const idx = i;
      const isActive = () => idx < currentN();
      const botPt = board.create('point', [
        () => baseVertex(currentN(), idx % currentN(), Y_BOT)[0],
        () => baseVertex(currentN(), idx % currentN(), Y_BOT)[1],
      ], {
        name: '', fixed: true, highlight: false, size: 2.5,
        strokeColor: colors.ink, fillColor: colors.ink, visible: isActive,
      });
      const topPt = board.create('point', [
        () => baseVertex(currentN(), idx % currentN(), Y_TOP)[0],
        () => baseVertex(currentN(), idx % currentN(), Y_TOP)[1],
      ], {
        name: '', fixed: true, highlight: false, size: 3,
        strokeColor: colors.accent, fillColor: colors.accent, visible: isActive,
      });
      botPts.push(botPt);
      topPts.push(topPt);
    }

    // Bottom base edges: dashed in the back, solid in the front
    for (let i = 0; i < MAX; i += 1) {
      const idx = i;
      const nextPt = board.create('point', [
        () => baseVertex(currentN(), (idx + 1) % currentN(), Y_BOT)[0],
        () => baseVertex(currentN(), (idx + 1) % currentN(), Y_BOT)[1],
      ], { visible: false, fixed: true, name: '' });

      board.create('segment', [botPts[idx], nextPt], {
        strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
        visible: () => idx < currentN() && !isFrontFace(currentN(), idx),
      });
      board.create('segment', [botPts[idx], nextPt], {
        strokeColor: colors.ink, strokeWidth: 1.8, highlight: false,
        visible: () => idx < currentN() && isFrontFace(currentN(), idx),
      });
    }

    // Hidden back lateral edges (dashed) drawn before visible edges and top face
    for (let i = 0; i < MAX; i += 1) {
      const idx = i;
      board.create('segment', [botPts[idx], topPts[idx]], {
        strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
        visible: () => idx < currentN() && !isVisibleLateralEdge(currentN(), idx),
      });
    }

    // Visible front and silhouette lateral edges (solid)
    for (let i = 0; i < MAX; i += 1) {
      const idx = i;
      board.create('segment', [botPts[idx], topPts[idx]], {
        strokeColor: colors.ink, strokeWidth: 1.8, highlight: false,
        visible: () => idx < currentN() && isVisibleLateralEdge(currentN(), idx),
      });
    }

    // Top base polygon
    const topPoly = board.create('curve', [[], []], {
      strokeColor: colors.ink, strokeWidth: 2, fillColor: colors.accentSoft, fillOpacity: 0.35, highlight: false,
    });
    topPoly.updateDataArray = function () {
      const count = currentN();
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= count; i += 1) {
        const [x, y] = baseVertex(count, i % count, Y_TOP);
        xs.push(x);
        ys.push(y);
      }
      this.dataX = xs;
      this.dataY = ys;
    };

    board.create('text', [0, 2.38, () => {
      const k = currentN();
      return `V = ${2 * k},  E = ${3 * k},  F = ${k + 2},  V − E + F = 2`;
    }], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent, anchorX: 'middle',
    });

    return (next: number) => {
      n = Math.max(MIN, Math.min(MAX, Math.round(next)));
      board.update();
    };
  },
} satisfies GeometryConstruction;
