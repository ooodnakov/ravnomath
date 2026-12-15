import type JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_PHI = 0;
const MAX_PHI = 90;
const INITIAL_PHI = 45;
const AREA_S = 12;
const H_3D = 2.1;
const BASE_Y = -0.6;
const APEX_X = 0.2;

function project3d(x: number, y: number, z: number): [number, number] {
  return [x + 0.45 * y, z + 0.3 * y];
}

export default {
  title: 'Площадь ортогональной проекции треугольника',
  instruction: 'Меняйте угол наклона φ треугольника ABC к плоскости α и сравнивайте площади S и Sпр.',
  prompt: 'При каком угле φ площадь ортогональной проекции равна половине площади треугольника?',
  controlLabel: 'Угол между плоскостями φ (°)',
  min: MIN_PHI,
  max: MAX_PHI,
  step: 1,
  initial: INITIAL_PHI,
  boundingBox: [-3.2, 2.55, 3.2, -1.15],
  describe(value: number) {
    const cosPhi = Math.cos((value * Math.PI) / 180);
    const sProj = AREA_S * cosPhi;
    return `φ = ${Math.round(value)}° · cos φ = ${cosPhi.toFixed(2)} · S = ${AREA_S.toFixed(1)} · Sпр = ${sProj.toFixed(2)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const vertex = {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label,
    };

    let currentPhi = INITIAL_PHI;
    const rad = () => (currentPhi * Math.PI) / 180;

    // Base plane alpha at z = 0
    const pl1 = board.create('point', project3d(-2.25, -1.0, 0), hidden);
    const pl2 = board.create('point', project3d(2.25, -1.0, 0), hidden);
    const pl3 = board.create('point', project3d(2.25, 1.75, 0), hidden);
    const pl4 = board.create('point', project3d(-2.25, 1.75, 0), hidden);
    board.create('polygon', [pl1, pl2, pl3, pl4], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.2,
      highlight: false,
      borders: { strokeColor: colors.muted, strokeWidth: 1.4, highlight: false },
    });
    const alphaPos = project3d(-2.0, 1.45, 0);
    board.create('text', [alphaPos[0], alphaPos[1], 'α'], {
      display: 'internal',
      fixed: true,
      highlight: false,
      fontSize: 15,
      strokeColor: colors.muted,
    });

    const a = board.create('point', project3d(-1.5, BASE_Y, 0), {
      ...vertex,
      name: 'A',
      label: { ...label, offset: [-16, -12] },
    });
    const b = board.create('point', project3d(1.5, BASE_Y, 0), {
      ...vertex,
      name: 'B',
      label: { ...label, offset: [8, -12] },
    });
    const hPt = board.create('point', project3d(APEX_X, BASE_Y, 0), {
      fixed: true,
      highlight: false,
      size: 2.5,
      strokeColor: colors.muted,
      fillColor: colors.muted,
      name: 'H',
      label: { ...label, strokeColor: colors.muted, offset: [-6, -16] },
    });

    const cProjPos = () => project3d(APEX_X, BASE_Y + H_3D * Math.cos(rad()), 0);
    const cPos = () => project3d(APEX_X, BASE_Y + H_3D * Math.cos(rad()), H_3D * Math.sin(rad()));

    const cProj = board.create('point', [() => cProjPos()[0], () => cProjPos()[1]], {
      fixed: true,
      highlight: false,
      size: 3.5,
      strokeColor: colors.muted,
      fillColor: colors.paper,
      strokeWidth: 1.8,
      name: 'C′',
      label: { ...label, strokeColor: colors.muted, offset: [8, -8] },
    });

    // Projected triangle ABC'
    board.create('polygon', [a, b, cProj], {
      fillColor: colors.muted,
      fillOpacity: 0.18,
      highlight: false,
      borders: { strokeColor: colors.muted, strokeWidth: 1.6, dash: 2, highlight: false },
    });

    const c = board.create('point', [() => cPos()[0], () => cPos()[1]], {
      fixed: true,
      highlight: false,
      size: 4.5,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      name: 'C',
      label: { ...label, strokeColor: colors.accent, offset: [8, 8] },
    });

    // Tilted triangle ABC
    board.create('polygon', [a, b, c], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.5,
      highlight: false,
      borders: { strokeColor: colors.accent, strokeWidth: 2.2, highlight: false },
    });

    // Altitude HC, its projection HC', and perpendicular CC'
    board.create('segment', [hPt, c], { strokeColor: colors.accent, strokeWidth: 1.6, dash: 2, highlight: false });
    board.create('segment', [hPt, cProj], { strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false });
    board.create('segment', [c, cProj], { strokeColor: colors.ink, strokeWidth: 1.5, dash: 2, highlight: false });

    return (value: number) => {
      currentPhi = Math.max(MIN_PHI, Math.min(MAX_PHI, value));
      board.update();
    };
  },
} satisfies GeometryConstruction;
