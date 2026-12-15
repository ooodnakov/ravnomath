import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 1;
const MAX = 4;
const STEP = 0.1;
const INITIAL = 2.8;
const HALF_BASE = 2.5;
const DEG = Math.PI / 180;

const fmt = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

const construction = {
  title: 'Свойства равнобедренного треугольника',
  instruction: 'Перетащите вершину C вверх или вниз, чтобы изменить высоту треугольника.',
  prompt: 'Что происходит с углами при основании и отрезком CD при изменении высоты?',
  controlLabel: 'Высота CD',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-3.2, 4.7, 3.2, -0.8] as [number, number, number, number],
  describe(value: number) {
    const side = Math.hypot(HALF_BASE, value);
    const baseAngle = Math.atan2(value, HALF_BASE) / DEG;
    return `CD = ${fmt(value)} · AC = BC = ${fmt(side)} · ∠A = ∠B = ${fmt(baseAngle)}°`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [-HALF_BASE, 0], { ...vertex, name: 'A', label: { ...label, offset: [-16, -14] } });
    const b = board.create('point', [HALF_BASE, 0], { ...vertex, name: 'B', label: { ...label, offset: [8, -14] } });
    const d = board.create('point', [0, 0], { ...vertex, name: 'D', label: { ...label, offset: [-6, -20] } });

    const railStart = board.create('point', [0, MIN], hidden);
    const railEnd = board.create('point', [0, MAX], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const c = board.create('glider', [0, INITIAL, rail], {
      name: 'C', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-5, 16] },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [a, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [b, c], { strokeColor: colors.ink, strokeWidth: 2, highlight: false });
    board.create('segment', [c, d], { strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false });

    board.create('angle', [b, d, c], {
      type: 'square', orthoType: 'square', radius: 0.28,
      fillColor: colors.accentSoft, fillOpacity: 0.45, strokeColor: colors.muted, highlight: false,
      name: '',
    });

    board.create('nonreflexangle', [b, a, c], {
      name: 'α', radius: 0.64, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false, label: { ...label, strokeColor: colors.accent },
    });
    board.create('nonreflexangle', [c, b, a], {
      name: 'α', radius: 0.64, fillColor: colors.accentSoft, fillOpacity: 0.55,
      strokeColor: colors.accent, highlight: false, label: { ...label, strokeColor: colors.accent },
    });

    const apply = (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [0, value]);
      board.update();
    };
    c.on('drag', () => {
      onDrag(Math.max(MIN, Math.min(MAX, c.Y())));
    });
    return apply;
  },
} satisfies GeometryConstruction;

export default construction;
