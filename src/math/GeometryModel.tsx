import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import JXG from 'jsxgraph';
import { RotateCcw } from 'lucide-react';
import type { GeometryBlockSpec } from './geometry';
import type { GeometryConstruction } from './geometry-constructions/types';
import triangleAltitudes from './geometry-constructions/triangle-altitudes';
import pythagoreanSquares from './geometry-constructions/pythagorean-squares';
import similarTriangles from './geometry-constructions/similar-triangles';
import inscribedAngle from './geometry-constructions/inscribed-angle';
import rightTriangleLeg5 from './geometry-constructions/right-triangle-leg-5';
import circleSectorArea from './geometry-constructions/circle-sector-area';
import supplementaryVerticalAngles from './geometry-constructions/supplementary-vertical-angles';
import triangleCongruenceSas from './geometry-constructions/triangle-congruence-sas';
import isoscelesTriangle from './geometry-constructions/isosceles-triangle';
import parallelLinesTransversal from './geometry-constructions/parallel-lines-transversal';
import triangleInequality from './geometry-constructions/triangle-inequality';
import rightTriangle30Deg from './geometry-constructions/right-triangle-30-deg';
import perpendicularBisectorCompass from './geometry-constructions/perpendicular-bisector-compass';
import segmentMidpointMeasure from './geometry-constructions/segment-midpoint-measure';
import parallelInteriorAngles from './geometry-constructions/parallel-interior-angles';
import exteriorAngleTriangle from './geometry-constructions/exterior-angle-triangle';
import perpendicularAndOblique from './geometry-constructions/perpendicular-and-oblique';
import angleBisectorLocus from './geometry-constructions/angle-bisector-locus';
import triangleSssConstruction from './geometry-constructions/triangle-sss-construction';
import axialSymmetry from './geometry-constructions/axial-symmetry';
import chordPerpendicularRadius from './geometry-constructions/chord-perpendicular-radius';
import parallelogramDiagonals from './geometry-constructions/parallelogram-diagonals';
import rhombusDiagonals from './geometry-constructions/rhombus-diagonals';
import trapezoidMidline from './geometry-constructions/trapezoid-midline';
import cyclicQuadrilateral from './geometry-constructions/cyclic-quadrilateral';
import isoscelesTrapezoidHeight from './geometry-constructions/isosceles-trapezoid-height';
import triangleAreaShear from './geometry-constructions/triangle-area-shear';
import angleBisectorTheorem from './geometry-constructions/angle-bisector-theorem';
import similarAreasRatio from './geometry-constructions/similar-areas-ratio';
import rightTriangleTrig from './geometry-constructions/right-triangle-trig';
import twoTangentsCircle from './geometry-constructions/two-tangents-circle';
import medianDoubling from './geometry-constructions/median-doubling';
import vectorAddition from './geometry-constructions/vector-addition';
import coordinateDistanceMidpoint from './geometry-constructions/coordinate-distance-midpoint';
import unitSemicircleTrig from './geometry-constructions/unit-semicircle-trig';
import lawOfCosines from './geometry-constructions/law-of-cosines';
import dotProductAngle from './geometry-constructions/dot-product-angle';
import regularPolygonInscribed from './geometry-constructions/regular-polygon-inscribed';
import circleSectorArc from './geometry-constructions/circle-sector-arc';
import vectorTriangleMedian from './geometry-constructions/vector-triangle-median';
import circleEquationRadius from './geometry-constructions/circle-equation-radius';
import triangleAreaSine from './geometry-constructions/triangle-area-sine';
import circularSegmentArea from './geometry-constructions/circular-segment-area';
import intersectingChords from './geometry-constructions/intersecting-chords';
import homothetyScaling from './geometry-constructions/homothety-scaling';
import polygonSimilarityScale from './geometry-constructions/polygon-similarity-scale';
import twoCirclesIntersection from './geometry-constructions/two-circles-intersection';
import spaceAxiomsPlane from './geometry-constructions/space-axioms-plane';
import parallelPlanesSection from './geometry-constructions/parallel-planes-section';
import tetrahedronCrossSection from './geometry-constructions/tetrahedron-cross-section';
import threePerpendicularsTheorem from './geometry-constructions/three-perpendiculars-theorem';
import dihedralAngle3d from './geometry-constructions/dihedral-angle-3d';
import pyramidHeightApothem from './geometry-constructions/pyramid-height-apothem';
import lineAndPointPlane from './geometry-constructions/line-and-point-plane';
import skewLinesAngle from './geometry-constructions/skew-lines-angle';
import parallelProjectionRatio from './geometry-constructions/parallel-projection-ratio';
import orthogonalProjectionArea from './geometry-constructions/orthogonal-projection-area';
import traceMethodCube from './geometry-constructions/trace-method-cube';
import prismLateralUnfold from './geometry-constructions/prism-lateral-unfold';
import parallelepipedDiagonal3d from './geometry-constructions/parallelepiped-diagonal-3d';
import eulerPolyhedronPrism from './geometry-constructions/euler-polyhedron-prism';
import vectors3dParallelepiped from './geometry-constructions/vectors-3d-parallelepiped';
import coordinates3dDistance from './geometry-constructions/coordinates-3d-distance';
import cylinderConeAxial from './geometry-constructions/cylinder-cone-axial';
import spherePlaneSection from './geometry-constructions/sphere-plane-section';
import cavalieriPrismVolume from './geometry-constructions/cavalieri-prism-volume';
import planeNormalDistance from './geometry-constructions/plane-normal-distance';
import coneParallelSection from './geometry-constructions/cone-parallel-section';
import sphereTangentPlane from './geometry-constructions/sphere-tangent-plane';
import pyramidPrismVolumeRatio from './geometry-constructions/pyramid-prism-volume-ratio';
import revolutionConeCylinder from './geometry-constructions/revolution-cone-cylinder';
import homothety3dVolume from './geometry-constructions/homothety-3d-volume';
import sphereInscribedCube from './geometry-constructions/sphere-inscribed-cube';
import line3dParametric from './geometry-constructions/line-3d-parametric';
import './geometry-lesson.css';

const constructions: Record<GeometryBlockSpec['construction'], GeometryConstruction> = {
  'triangle-altitudes': triangleAltitudes,
  'pythagorean-squares': pythagoreanSquares,
  'similar-triangles': similarTriangles,
  'inscribed-angle': inscribedAngle,
  'right-triangle-leg-5': rightTriangleLeg5,
  'circle-sector-area': circleSectorArea,
  'supplementary-vertical-angles': supplementaryVerticalAngles,
  'triangle-congruence-sas': triangleCongruenceSas,
  'isosceles-triangle': isoscelesTriangle,
  'parallel-lines-transversal': parallelLinesTransversal,
  'triangle-inequality': triangleInequality,
  'right-triangle-30-deg': rightTriangle30Deg,
  'perpendicular-bisector-compass': perpendicularBisectorCompass,
  'segment-midpoint-measure': segmentMidpointMeasure,
  'parallel-interior-angles': parallelInteriorAngles,
  'exterior-angle-triangle': exteriorAngleTriangle,
  'perpendicular-and-oblique': perpendicularAndOblique,
  'angle-bisector-locus': angleBisectorLocus,
  'triangle-sss-construction': triangleSssConstruction,
  'axial-symmetry': axialSymmetry,
  'chord-perpendicular-radius': chordPerpendicularRadius,
  'parallelogram-diagonals': parallelogramDiagonals,
  'rhombus-diagonals': rhombusDiagonals,
  'trapezoid-midline': trapezoidMidline,
  'cyclic-quadrilateral': cyclicQuadrilateral,
  'isosceles-trapezoid-height': isoscelesTrapezoidHeight,
  'triangle-area-shear': triangleAreaShear,
  'angle-bisector-theorem': angleBisectorTheorem,
  'similar-areas-ratio': similarAreasRatio,
  'right-triangle-trig': rightTriangleTrig,
  'two-tangents-circle': twoTangentsCircle,
  'median-doubling': medianDoubling,
  'vector-addition': vectorAddition,
  'coordinate-distance-midpoint': coordinateDistanceMidpoint,
  'unit-semicircle-trig': unitSemicircleTrig,
  'law-of-cosines': lawOfCosines,
  'dot-product-angle': dotProductAngle,
  'regular-polygon-inscribed': regularPolygonInscribed,
  'circle-sector-arc': circleSectorArc,
  'vector-triangle-median': vectorTriangleMedian,
  'circle-equation-radius': circleEquationRadius,
  'triangle-area-sine': triangleAreaSine,
  'circular-segment-area': circularSegmentArea,
  'intersecting-chords': intersectingChords,
  'homothety-scaling': homothetyScaling,
  'polygon-similarity-scale': polygonSimilarityScale,
  'two-circles-intersection': twoCirclesIntersection,
  'space-axioms-plane': spaceAxiomsPlane,
  'parallel-planes-section': parallelPlanesSection,
  'tetrahedron-cross-section': tetrahedronCrossSection,
  'three-perpendiculars-theorem': threePerpendicularsTheorem,
  'dihedral-angle-3d': dihedralAngle3d,
  'pyramid-height-apothem': pyramidHeightApothem,
  'line-and-point-plane': lineAndPointPlane,
  'skew-lines-angle': skewLinesAngle,
  'parallel-projection-ratio': parallelProjectionRatio,
  'orthogonal-projection-area': orthogonalProjectionArea,
  'trace-method-cube': traceMethodCube,
  'prism-lateral-unfold': prismLateralUnfold,
  'parallelepiped-diagonal-3d': parallelepipedDiagonal3d,
  'euler-polyhedron-prism': eulerPolyhedronPrism,
  'vectors-3d-parallelepiped': vectors3dParallelepiped,
  'coordinates-3d-distance': coordinates3dDistance,
  'cylinder-cone-axial': cylinderConeAxial,
  'sphere-plane-section': spherePlaneSection,
  'cavalieri-prism-volume': cavalieriPrismVolume,
  'plane-normal-distance': planeNormalDistance,
  'cone-parallel-section': coneParallelSection,
  'sphere-tangent-plane': sphereTangentPlane,
  'pyramid-prism-volume-ratio': pyramidPrismVolumeRatio,
  'revolution-cone-cylinder': revolutionConeCylinder,
  'homothety-3d-volume': homothety3dVolume,
  'sphere-inscribed-cube': sphereInscribedCube,
  'line-3d-parametric': line3dParametric,
};

interface GeometryModelProps extends GeometryBlockSpec {
  backLink?: ReactNode;
  standalone?: boolean;
}

export default function GeometryModel({
  construction,
  title,
  prompt,
  backLink,
  standalone,
}: GeometryModelProps) {
  const model = constructions[construction];
  const headingId = useId();
  const isStandalone = Boolean(standalone || backLink);
  const Heading = isStandalone ? 'h1' : 'h3';
  const containerRef = useRef<HTMLDivElement>(null);
  const moveRef = useRef<((x: number) => void) | null>(null);
  const valueRef = useRef(model.initial);
  const [value, setValue] = useState(model.initial);
  const [themeVersion, setThemeVersion] = useState(0);
  const description = model.describe(value);

  useEffect(() => {
    valueRef.current = model.initial;
    setValue(model.initial);
  }, [model]);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      setThemeVersion((version) => version + 1);
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const theme = getComputedStyle(container);
    const ink = theme.getPropertyValue('--ink').trim();
    const accent = theme.getPropertyValue('--accent').trim();
    const muted = theme.getPropertyValue('--ink-3').trim();
    const paper = theme.getPropertyValue('--surface').trim();
    const accentSoft = theme.getPropertyValue('--accent-soft').trim();
    // The JSXGraph declarations omit these two supported runtime flags.
    const options: Partial<JXG.BoardAttributes> & {
      keyboard: { enabled: boolean };
      zoom: JXG.ZoomOptions & { enabled: boolean };
    } = {
      boundingbox: model.boundingBox,
      keepaspectratio: true,
      showNavigation: false,
      showCopyright: false,
      showInfobox: false,
      keyboard: { enabled: false },
      pan: { enabled: false },
      zoom: { enabled: false, wheel: false },
    };
    const board = JXG.JSXGraph.initBoard(container, options);

    const update = model.setup(board, { ink, accent, muted, paper, accentSoft }, (position) => {
      const snapped = model.min + Math.round((position - model.min) / model.step) * model.step;
      const next = Number(Math.min(model.max, Math.max(model.min, snapped)).toFixed(8));
      moveRef.current?.(next);
    });
    moveRef.current = (next) => {
      valueRef.current = next;
      update(next);
      setValue(next);
    };
    // A theme-driven rebuild starts from the construction's initial position.
    const current = valueRef.current;
    if (Math.abs(current - model.initial) > 1e-12) update(current);
    return () => {
      moveRef.current = null;
      JXG.JSXGraph.freeBoard(board);
    };
  }, [model, themeVersion]);

  return (
    <section
      className={isStandalone ? 'geometry-lesson' : 'geometry-lesson geometry-lesson--embedded'}
      aria-labelledby={headingId}
    >
      <div className="geometry-lesson__header">
        <div className="geometry-lesson__header-copy">
          <Heading id={headingId} className="geometry-lesson__title">{title ?? model.title}</Heading>
          <p className="geometry-lesson__instruction">{model.instruction}</p>
        </div>
        {backLink}
      </div>

      <div className="geometry-lesson__layout">
        <div className="geometry-lesson__model">
          <div className="geometry-lesson__board jxgbox" ref={containerRef} aria-hidden="true" />
          <div className="geometry-lesson__controls">
            <div className="geometry-lesson__status-row">
              <p className="geometry-lesson__status" role="status">
                <span className="geometry-lesson__status-dot" aria-hidden="true" />
                <span>{description}</span>
              </p>
            </div>
            <div className="geometry-lesson__slider-row">
              <label className="geometry-lesson__slider-field">
                <span className="geometry-lesson__slider-label">{model.controlLabel}</span>
                <input
                  className="geometry-lesson__range"
                  type="range"
                  min={model.min}
                  max={model.max}
                  step={model.step}
                  value={value}
                  aria-valuetext={description}
                  onChange={(event) => moveRef.current?.(event.currentTarget.valueAsNumber)}
                />
              </label>
              <button
                type="button"
                className="btn btn--secondary geometry-lesson__reset"
                onClick={() => moveRef.current?.(model.initial)}
              >
                <RotateCcw size={16} aria-hidden="true" />
                <span>Сбросить</span>
              </button>
            </div>
          </div>
        </div>

        <aside className="geometry-lesson__notes" aria-label="Пояснение к модели">
          {isStandalone && construction === 'triangle-altitudes' ? (
            <div className="geometry-lesson__study">
              <h2 className="geometry-lesson__notes-title">Где окажется точка H?</h2>
              <p className="geometry-lesson__notes-text">
                Высота идёт из вершины под прямым углом к противоположной стороне или её продолжению.
                Точка пересечения высот H называется ортоцентром.
              </p>
              <dl className="geometry-lesson__legend">
                <div className="geometry-lesson__legend-row">
                  <dt>
                    <span className="geometry-lesson__swatch geometry-lesson__swatch--solid" aria-hidden="true" />
                    Стороны
                  </dt>
                  <dd>Треугольник ABC</dd>
                </div>
                <div className="geometry-lesson__legend-row">
                  <dt>
                    <span className="geometry-lesson__swatch geometry-lesson__swatch--dashed" aria-hidden="true" />
                    Высоты
                  </dt>
                  <dd>Перпендикуляры и продолжения</dd>
                </div>
              </dl>
            </div>
          ) : null}
          <div className="geometry-lesson__question">
            <span className="geometry-lesson__question-label">Наблюдение</span>
            <p className="geometry-lesson__question-text">{prompt ?? model.prompt}</p>
          </div>
        </aside>
      </div>
    </section>
  );
}
