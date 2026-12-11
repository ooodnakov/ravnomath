export const GEOMETRY_CONSTRUCTIONS = [
  'triangle-altitudes',
  'pythagorean-squares',
  'similar-triangles',
  'inscribed-angle',
  'right-triangle-leg-5',
  'circle-sector-area',
  'supplementary-vertical-angles',
  'triangle-congruence-sas',
  'isosceles-triangle',
  'parallel-lines-transversal',
  'triangle-inequality',
  'right-triangle-30-deg',
  'perpendicular-bisector-compass',
  'segment-midpoint-measure',
  'parallel-interior-angles',
  'exterior-angle-triangle',
  'perpendicular-and-oblique',
  'angle-bisector-locus',
  'triangle-sss-construction',
  'axial-symmetry',
  'chord-perpendicular-radius',
  'parallelogram-diagonals',
  'rhombus-diagonals',
  'trapezoid-midline',
  'cyclic-quadrilateral',
  'isosceles-trapezoid-height',
  'triangle-area-shear',
  'angle-bisector-theorem',
  'similar-areas-ratio',
  'right-triangle-trig',
  'two-tangents-circle',
  'median-doubling',
  'vector-addition',
  'coordinate-distance-midpoint',
  'unit-semicircle-trig',
  'law-of-cosines',
  'dot-product-angle',
  'regular-polygon-inscribed',
  'circle-sector-arc',
  'vector-triangle-median',
  'circle-equation-radius',
  'triangle-area-sine',
  'circular-segment-area',
  'intersecting-chords',
  'homothety-scaling',
  'polygon-similarity-scale',
  'two-circles-intersection',
  'space-axioms-plane',
  'parallel-planes-section',
  'tetrahedron-cross-section',
  'three-perpendiculars-theorem',
  'dihedral-angle-3d',
  'pyramid-height-apothem',
  'line-and-point-plane',
  'skew-lines-angle',
  'parallel-projection-ratio',
  'orthogonal-projection-area',
  'trace-method-cube',
  'prism-lateral-unfold',
  'parallelepiped-diagonal-3d',
  'euler-polyhedron-prism',
  'vectors-3d-parallelepiped',
  'coordinates-3d-distance',
  'cylinder-cone-axial',
  'sphere-plane-section',
  'cavalieri-prism-volume',
  'plane-normal-distance',
  'cone-parallel-section',
  'sphere-tangent-plane',
  'pyramid-prism-volume-ratio',
  'revolution-cone-cylinder',
  'homothety-3d-volume',
  'sphere-inscribed-cube',
  'line-3d-parametric',
] as const;

export type GeometryConstructionId = (typeof GEOMETRY_CONSTRUCTIONS)[number];

function isGeometryConstruction(value: unknown): value is GeometryConstructionId {
  return GEOMETRY_CONSTRUCTIONS.some((id) => id === value);
}

export interface GeometryBlockSpec {
  construction: GeometryConstructionId;
  title?: string;
  prompt?: string;
}

type GeometryParseResult =
  | { ok: true; value: GeometryBlockSpec }
  | { ok: false; error: string };

const TEXT_LIMITS = { title: 120, prompt: 500 } as const;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

export function parseGeometryBlock(source: string): GeometryParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { ok: false, error: 'Укажите настройки построения в формате JSON' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Настройки построения должны быть объектом JSON' };
  }

  const data = parsed as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'construction' && key !== 'title' && key !== 'prompt')) {
    return { ok: false, error: 'Разрешены только поля «construction», «title» и «prompt»' };
  }
  if (!isGeometryConstruction(data.construction)) {
    return { ok: false, error: `Допустимые значения «construction»: ${GEOMETRY_CONSTRUCTIONS.join(', ')}` };
  }

  const value: GeometryBlockSpec = { construction: data.construction };
  for (const key of ['title', 'prompt'] as const) {
    const raw = data[key];
    if (raw === undefined) continue;
    const text = typeof raw === 'string' ? raw.trim() : '';
    const limit = TEXT_LIMITS[key];
    if (!text || text.length > limit || CONTROL_CHARACTERS.test(text)) {
      return { ok: false, error: `Поле «${key}» должно содержать от 1 до ${limit} символов в одной строке` };
    }
    value[key] = text;
  }

  return { ok: true, value };
}
