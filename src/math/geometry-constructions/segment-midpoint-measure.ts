import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const LENGTH = 10;
const INITIAL_X = 3.0;

export default {
  title: 'Измерение отрезков и середина отрезка',
  instruction: 'Перемещайте точку C вдоль отрезка AB и следите за суммами длин частей.',
  prompt: 'Чему всегда равна сумма длин AC + CB и при каком положении точки C отрезки AC и CB равны?',
  controlLabel: 'Положение точки C (длина AC)',
  min: 0,
  max: LENGTH,
  step: 0.5,
  initial: INITIAL_X,
  boundingBox: [-0.8, 1.75, 10.8, -1.45],
  describe(value: number) {
    const ac = Number(value.toFixed(1));
    const cb = Number((LENGTH - ac).toFixed(1));
    const mid = Math.abs(ac - LENGTH / 2) < 0.05 ? ' · C — середина отрезка AB' : '';
    return `AC = ${ac.toFixed(1)}, CB = ${cb.toFixed(1)}, AC + CB = ${LENGTH}.0${mid}`;
  },
  setup(board, colors, onDrag) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    for (let x = 0; x <= LENGTH; x += 1) {
      const tickHeight = x % 5 === 0 ? 0.26 : 0.14;
      const p1 = board.create('point', [x, -0.35], { visible: false, fixed: true, name: '' });
      const p2 = board.create('point', [x, -0.35 - tickHeight], { visible: false, fixed: true, name: '' });
      board.create('segment', [p1, p2], { strokeColor: colors.muted, strokeWidth: 1.2, highlight: false });
      if (x % 5 === 0) {
        board.create('text', [x, -0.92, String(x)], {
          anchorX: 'middle',
          strokeColor: colors.muted,
          fontSize: 13,
          fixed: true,
          highlight: false,
        });
      }
    }

    const a = board.create('point', [0, 0], {
      name: 'A',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [-14, 14] },
    });
    const b = board.create('point', [LENGTH, 0], {
      name: 'B',
      fixed: true,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      highlight: false,
      label: { ...label, offset: [6, 14] },
    });
    board.create('point', [LENGTH / 2, 0], {
      name: 'M',
      fixed: true,
      size: 3,
      strokeColor: colors.muted,
      fillColor: colors.paper,
      highlight: false,
      label: { ...label, strokeColor: colors.muted, offset: [-6, -20] },
    });

    const rail = board.create('segment', [a, b], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      highlight: false,
    });

    const c = board.create('glider', [INITIAL_X, 0, rail], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-6, 16] },
    });

    board.create('segment', [a, c], {
      strokeColor: colors.accent,
      strokeWidth: 3.5,
      highlight: false,
      name: () => `AC = ${c.X().toFixed(1)}`,
      withLabel: true,
      label: { ...label, strokeColor: colors.accent, position: 'top', offset: [0, 14] },
    });

    board.create('segment', [c, b], {
      strokeColor: colors.ink,
      strokeWidth: 2.4,
      highlight: false,
      name: () => `CB = ${(LENGTH - c.X()).toFixed(1)}`,
      withLabel: true,
      label: { ...label, position: 'top', offset: [0, 14] },
    });

    c.on('drag', () => {
      onDrag(Number(c.X().toFixed(1)));
    });

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [value, 0]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
