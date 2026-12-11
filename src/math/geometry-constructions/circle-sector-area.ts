import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN = 0.5;
const MAX = 3.5;
const STEP = 0.1;
const INITIAL = 2;

const fmt = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

const construction = {
  title: 'Радиус, длина окружности и площадь круга',
  instruction: 'Перетащите точку A вдоль радиуса, чтобы изменить его длину.',
  prompt: 'Во сколько раз увеличивается площадь круга, если увеличить радиус в 2 раза?',
  controlLabel: 'Радиус r',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-4.1, 4.1, 4.1, -4.1] as [number, number, number, number],
  describe(value: number) {
    const circ = 2 * Math.PI * value;
    const area = Math.PI * value * value;
    return `r = ${fmt(value)} · C = 2πr ≈ ${fmt(circ)} · S = πr² ≈ ${fmt(area)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };

    const center = board.create('point', [0, 0], {
      name: 'O', fixed: true, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, -14] },
    });

    const railStart = board.create('point', [MIN, 0], hidden);
    const railEnd = board.create('point', [MAX, 0], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 2, highlight: false,
    });

    const edgePt = board.create('glider', [INITIAL, 0, rail], {
      name: 'A', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, -14] },
    });

    board.create('circle', [center, edgePt], {
      strokeColor: colors.accent, strokeWidth: 2,
      fillColor: colors.accentSoft, fillOpacity: 0.45, highlight: false,
    });

    board.create('segment', [center, edgePt], {
      strokeColor: colors.accent, strokeWidth: 2.5, highlight: false,
    });

    board.create('text', [() => edgePt.X() / 2, 0.28, () => `r = ${fmt(edgePt.X())}`], {
      ...label, strokeColor: colors.accent, anchorX: 'middle', anchorY: 'bottom', fixed: true, highlight: false,
    });

    board.create('text', [0, -0.55, () => `S ≈ ${fmt(Math.PI * edgePt.X() * edgePt.X())}`], {
      ...label, anchorX: 'middle', anchorY: 'top', fixed: true, highlight: false,
    });

    const apply = (value: number) => {
      edgePt.setPosition(JXG.COORDS_BY_USER, [value, 0]);
      board.update();
    };
    edgePt.on('drag', () => {
      onDrag(Math.max(MIN, Math.min(MAX, edgePt.X())));
    });
    return apply;
  },
} satisfies GeometryConstruction;

export default construction;
