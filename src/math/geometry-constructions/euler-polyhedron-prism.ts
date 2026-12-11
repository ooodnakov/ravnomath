import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 3;
const MAX = 8;
const STEP = 1;
const INITIAL = 5;
const RX = 2.05;
const RY = 0.72;
const Y_BOT = -0.95;
const Y_TOP = 1.45;
const RAIL_START = -1.75;
const RAIL_WIDTH = 3.5;
const RAIL_Y = -2.35;

function baseVertex(n: number, index: number, centerY: number): [number, number] {
  const startAngle = -Math.PI / 2 - Math.PI / n;
  const angle = startAngle + (2 * Math.PI * index) / n;
  return [RX * Math.cos(angle), centerY + RY * Math.sin(angle)];
}

export default {
  title: 'Теорема Эйлера для n-угольной призмы',
  instruction: 'Перетащите точку на шкале или измените число сторон основания n с клавиатуры.',
  prompt: 'Почему для любой n-угольной призмы выражение V − E + F всегда остаётся равным 2 при росте n?',
  controlLabel: 'Число сторон основания n',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.8, 2.7, 2.8, -2.95],
  describe(value: number) {
    const n = Math.max(MIN, Math.min(MAX, Math.round(value)));
    const v = 2 * n;
    const e = 3 * n;
    const f = n + 2;
    return `n = ${n}: V = ${v}, E = ${e}, F = ${f} · V − E + F = ${v} − ${e} + ${f} = 2`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let n = INITIAL;
    const currentN = () => n;
    const hidden = { visible: false, fixed: true, name: '' };

    // Bottom base polygon
    const bottomPoly = board.create('curve', [[], []], {
      strokeColor: colors.muted, strokeWidth: 1.6, dash: 2, highlight: false,
    });
    bottomPoly.updateDataArray = function () {
      const count = currentN();
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i <= count; i += 1) {
        const [x, y] = baseVertex(count, i % count, Y_BOT);
        xs.push(x);
        ys.push(y);
      }
      this.dataX = xs;
      this.dataY = ys;
    };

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

    // Lateral edges and vertices for i = 0..MAX-1
    for (let i = 0; i < MAX; i += 1) {
      const idx = i;
      const isVisible = () => idx < currentN();
      const botPt = board.create('point', [
        () => baseVertex(currentN(), idx % currentN(), Y_BOT)[0],
        () => baseVertex(currentN(), idx % currentN(), Y_BOT)[1],
      ], {
        name: '', fixed: true, highlight: false, size: 2.5,
        strokeColor: colors.ink, fillColor: colors.ink, visible: isVisible,
      });
      const topPt = board.create('point', [
        () => baseVertex(currentN(), idx % currentN(), Y_TOP)[0],
        () => baseVertex(currentN(), idx % currentN(), Y_TOP)[1],
      ], {
        name: '', fixed: true, highlight: false, size: 3,
        strokeColor: colors.accent, fillColor: colors.accent, visible: isVisible,
      });
      board.create('segment', [botPt, topPt], {
        strokeColor: colors.ink, strokeWidth: 1.8, highlight: false, visible: isVisible,
      });
    }

    board.create('text', [-1.85, 2.38, () => {
      const k = currentN();
      return `V = ${2 * k},  E = ${3 * k},  F = ${k + 2},  V − E + F = 2`;
    }], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.accent,
    });

    // Horizontal rail slider for integer n
    const railStart = board.create('point', [RAIL_START, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_START + RAIL_WIDTH, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 2, highlight: false,
    });
    const slider = board.create('glider', [RAIL_START + RAIL_WIDTH * ((INITIAL - MIN) / (MAX - MIN)), RAIL_Y, rail], {
      name: '', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });
    board.create('text', [RAIL_START - 0.15, RAIL_Y - 0.3, 'n = 3'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 13, strokeColor: colors.muted,
    });
    board.create('text', [RAIL_START + RAIL_WIDTH - 0.45, RAIL_Y - 0.3, 'n = 8'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 13, strokeColor: colors.muted,
    });

    const apply = (next: number) => {
      n = Math.max(MIN, Math.min(MAX, Math.round(next)));
      slider.setPosition(JXG.COORDS_BY_USER, [RAIL_START + RAIL_WIDTH * ((n - MIN) / (MAX - MIN)), RAIL_Y]);
      board.update();
    };

    slider.on('drag', () => {
      const raw = MIN + ((slider.X() - RAIL_START) / RAIL_WIDTH) * (MAX - MIN);
      const rounded = Math.max(MIN, Math.min(MAX, Math.round(raw)));
      n = rounded;
      onDrag(rounded);
    });

    return apply;
  },
} satisfies GeometryConstruction;
