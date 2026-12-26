import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import JXG from 'jsxgraph';
import { RotateCcw } from 'lucide-react';
import type { GeometryBlockSpec } from '../../shared/math/geometry';
import type { GeometryConstruction } from './geometry-constructions/types';
import { formatMathLabelForKaTeX } from './diagram-svg/svgMathFormat.ts';
import { MathText } from './MathText';
import './geometry-lesson.css';

type GeometryConstructionKey = GeometryBlockSpec['construction'];
type GeometryConstructionLoader = () => Promise<{ default: GeometryConstruction }>;

const constructionLoaders: Record<GeometryConstructionKey, GeometryConstructionLoader> = {
  'triangle-altitudes': () => import('./geometry-constructions/triangle-altitudes'),
  'pythagorean-squares': () => import('./geometry-constructions/pythagorean-squares'),
  'similar-triangles': () => import('./geometry-constructions/similar-triangles'),
  'inscribed-angle': () => import('./geometry-constructions/inscribed-angle'),
  'right-triangle-leg-5': () => import('./geometry-constructions/right-triangle-leg-5'),
  'circle-sector-area': () => import('./geometry-constructions/circle-sector-area'),
  'supplementary-vertical-angles': () => import('./geometry-constructions/supplementary-vertical-angles'),
  'triangle-congruence-sas': () => import('./geometry-constructions/triangle-congruence-sas'),
  'isosceles-triangle': () => import('./geometry-constructions/isosceles-triangle'),
  'parallel-lines-transversal': () => import('./geometry-constructions/parallel-lines-transversal'),
  'triangle-inequality': () => import('./geometry-constructions/triangle-inequality'),
  'right-triangle-30-deg': () => import('./geometry-constructions/right-triangle-30-deg'),
  'perpendicular-bisector-compass': () => import('./geometry-constructions/perpendicular-bisector-compass'),
  'segment-midpoint-measure': () => import('./geometry-constructions/segment-midpoint-measure'),
  'parallel-interior-angles': () => import('./geometry-constructions/parallel-interior-angles'),
  'exterior-angle-triangle': () => import('./geometry-constructions/exterior-angle-triangle'),
  'perpendicular-and-oblique': () => import('./geometry-constructions/perpendicular-and-oblique'),
  'angle-bisector-locus': () => import('./geometry-constructions/angle-bisector-locus'),
  'triangle-sss-construction': () => import('./geometry-constructions/triangle-sss-construction'),
  'axial-symmetry': () => import('./geometry-constructions/axial-symmetry'),
  'chord-perpendicular-radius': () => import('./geometry-constructions/chord-perpendicular-radius'),
  'parallelogram-diagonals': () => import('./geometry-constructions/parallelogram-diagonals'),
  'rhombus-diagonals': () => import('./geometry-constructions/rhombus-diagonals'),
  'trapezoid-midline': () => import('./geometry-constructions/trapezoid-midline'),
  'cyclic-quadrilateral': () => import('./geometry-constructions/cyclic-quadrilateral'),
  'isosceles-trapezoid-height': () => import('./geometry-constructions/isosceles-trapezoid-height'),
  'triangle-area-shear': () => import('./geometry-constructions/triangle-area-shear'),
  'angle-bisector-theorem': () => import('./geometry-constructions/angle-bisector-theorem'),
  'similar-areas-ratio': () => import('./geometry-constructions/similar-areas-ratio'),
  'right-triangle-trig': () => import('./geometry-constructions/right-triangle-trig'),
  'two-tangents-circle': () => import('./geometry-constructions/two-tangents-circle'),
  'median-doubling': () => import('./geometry-constructions/median-doubling'),
  'vector-addition': () => import('./geometry-constructions/vector-addition'),
  'coordinate-distance-midpoint': () => import('./geometry-constructions/coordinate-distance-midpoint'),
  'unit-semicircle-trig': () => import('./geometry-constructions/unit-semicircle-trig'),
  'law-of-cosines': () => import('./geometry-constructions/law-of-cosines'),
  'dot-product-angle': () => import('./geometry-constructions/dot-product-angle'),
  'regular-polygon-inscribed': () => import('./geometry-constructions/regular-polygon-inscribed'),
  'circle-sector-arc': () => import('./geometry-constructions/circle-sector-arc'),
  'vector-triangle-median': () => import('./geometry-constructions/vector-triangle-median'),
  'circle-equation-radius': () => import('./geometry-constructions/circle-equation-radius'),
  'triangle-area-sine': () => import('./geometry-constructions/triangle-area-sine'),
  'circular-segment-area': () => import('./geometry-constructions/circular-segment-area'),
  'intersecting-chords': () => import('./geometry-constructions/intersecting-chords'),
  'homothety-scaling': () => import('./geometry-constructions/homothety-scaling'),
  'polygon-similarity-scale': () => import('./geometry-constructions/polygon-similarity-scale'),
  'two-circles-intersection': () => import('./geometry-constructions/two-circles-intersection'),
  'space-axioms-plane': () => import('./geometry-constructions/space-axioms-plane'),
  'parallel-planes-section': () => import('./geometry-constructions/parallel-planes-section'),
  'tetrahedron-cross-section': () => import('./geometry-constructions/tetrahedron-cross-section'),
  'three-perpendiculars-theorem': () => import('./geometry-constructions/three-perpendiculars-theorem'),
  'dihedral-angle-3d': () => import('./geometry-constructions/dihedral-angle-3d'),
  'pyramid-height-apothem': () => import('./geometry-constructions/pyramid-height-apothem'),
  'line-and-point-plane': () => import('./geometry-constructions/line-and-point-plane'),
  'skew-lines-angle': () => import('./geometry-constructions/skew-lines-angle'),
  'parallel-projection-ratio': () => import('./geometry-constructions/parallel-projection-ratio'),
  'orthogonal-projection-area': () => import('./geometry-constructions/orthogonal-projection-area'),
  'trace-method-cube': () => import('./geometry-constructions/trace-method-cube'),
  'prism-lateral-unfold': () => import('./geometry-constructions/prism-lateral-unfold'),
  'parallelepiped-diagonal-3d': () => import('./geometry-constructions/parallelepiped-diagonal-3d'),
  'euler-polyhedron-prism': () => import('./geometry-constructions/euler-polyhedron-prism'),
  'vectors-3d-parallelepiped': () => import('./geometry-constructions/vectors-3d-parallelepiped'),
  'coordinates-3d-distance': () => import('./geometry-constructions/coordinates-3d-distance'),
  'cylinder-cone-axial': () => import('./geometry-constructions/cylinder-cone-axial'),
  'sphere-plane-section': () => import('./geometry-constructions/sphere-plane-section'),
  'cavalieri-prism-volume': () => import('./geometry-constructions/cavalieri-prism-volume'),
  'plane-normal-distance': () => import('./geometry-constructions/plane-normal-distance'),
  'cone-parallel-section': () => import('./geometry-constructions/cone-parallel-section'),
  'sphere-tangent-plane': () => import('./geometry-constructions/sphere-tangent-plane'),
  'pyramid-prism-volume-ratio': () => import('./geometry-constructions/pyramid-prism-volume-ratio'),
  'revolution-cone-cylinder': () => import('./geometry-constructions/revolution-cone-cylinder'),
  'homothety-3d-volume': () => import('./geometry-constructions/homothety-3d-volume'),
  'sphere-inscribed-cube': () => import('./geometry-constructions/sphere-inscribed-cube'),
  'line-3d-parametric': () => import('./geometry-constructions/line-3d-parametric'),
};

const loadedConstructions = new Map<GeometryConstructionKey, GeometryConstruction>();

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
  const headingId = useId();
  const isStandalone = Boolean(standalone || backLink);
  const Heading = isStandalone ? 'h1' : 'h3';
  const containerRef = useRef<HTMLDivElement>(null);
  const moveRef = useRef<((x: number) => void) | null>(null);

  const [loadedEntry, setLoadedEntry] = useState<{
    key: GeometryConstructionKey;
    model: GeometryConstruction;
  } | null>(() => {
    const cached = loadedConstructions.get(construction);
    return cached ? { key: construction, model: cached } : null;
  });
  const [loadError, setLoadError] = useState(false);

  const model =
    loadedEntry?.key === construction
      ? loadedEntry.model
      : (loadedConstructions.get(construction) ?? null);

  const valueRef = useRef<{ key: GeometryConstructionKey; value: number } | null>(
    model ? { key: construction, value: model.initial } : null,
  );
  const [valueState, setValueState] = useState<{
    key: GeometryConstructionKey;
    value: number;
  } | null>(() => (model ? { key: construction, value: model.initial } : null));
  const [themeVersion, setThemeVersion] = useState(0);

  useEffect(() => {
    const cached = loadedConstructions.get(construction);
    if (cached) {
      setLoadedEntry({ key: construction, model: cached });
      setLoadError(false);
      return;
    }

    let cancelled = false;
    setLoadError(false);
    void constructionLoaders[construction]()
      .then((mod) => {
        loadedConstructions.set(construction, mod.default);
        if (!cancelled) {
          setLoadedEntry({ key: construction, model: mod.default });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [construction]);

  useEffect(() => {
    if (!model) return;
    if (valueRef.current?.key !== construction) {
      valueRef.current = { key: construction, value: model.initial };
      setValueState({ key: construction, value: model.initial });
    }
  }, [construction, model]);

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
    if (!container || !model) return;

    const theme = getComputedStyle(container);
    const ink = theme.getPropertyValue('--ink').trim();
    const accent =
      theme.getPropertyValue('--accent-ink').trim() ||
      theme.getPropertyValue('--accent-strong').trim() ||
      theme.getPropertyValue('--accent').trim();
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
      valueRef.current = { key: construction, value: next };
      update(next);
      setValueState({ key: construction, value: next });
    };
    // A theme-driven rebuild starts from the construction's initial position.
    const current =
      valueRef.current?.key === construction ? valueRef.current.value : model.initial;
    valueRef.current = { key: construction, value: current };
    if (Math.abs(current - model.initial) > 1e-12) update(current);

    let lastWidth = Math.round(container.clientWidth);
    let lastHeight = Math.round(container.clientHeight);
    let resizeRaf = 0;

    const scheduleResize = (nextWidth: number, nextHeight: number) => {
      const width = Math.round(nextWidth);
      const height = Math.round(nextHeight);
      if (width <= 0 || height <= 0) return;
      if (width === lastWidth && height === lastHeight) return;
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        lastWidth = width;
        lastHeight = height;
        board.resizeContainer(width, height, true, true);
        board.setBoundingBox(model.boundingBox, true);
      });
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        scheduleResize(entry.contentRect.width, entry.contentRect.height);
      });
      resizeObserver.observe(container);
    }

    return () => {
      if (resizeObserver) resizeObserver.disconnect();
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      moveRef.current = null;
      JXG.JSXGraph.freeBoard(board);
    };
  }, [construction, model, themeVersion]);

  if (!model) {
    return (
      <section
        className={isStandalone ? 'geometry-lesson' : 'geometry-lesson geometry-lesson--embedded'}
        aria-labelledby={headingId}
      >
        <div className="geometry-lesson__header">
          <div className="geometry-lesson__header-copy">
            <Heading id={headingId} className="geometry-lesson__title">
              <MathText text={formatMathLabelForKaTeX(title ?? 'Интерактивная модель')} />
            </Heading>
          </div>
          {backLink}
        </div>
        <div className="geometry-lesson__model">
          <div className="geometry-lesson__board geometry-lesson__board--loading">
            <p className="geometry-lesson__status" role="status" aria-live="polite">
              {loadError
                ? 'Не получилось загрузить модель. Обновите страницу.'
                : 'Загружаем интерактивную модель…'}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const value = valueState?.key === construction ? valueState.value : model.initial;
  const description = model.describe(value);

  return (
    <section
      className={isStandalone ? 'geometry-lesson' : 'geometry-lesson geometry-lesson--embedded'}
      aria-labelledby={headingId}
    >
      <div className="geometry-lesson__header">
        <div className="geometry-lesson__header-copy">
          <Heading id={headingId} className="geometry-lesson__title">
            <MathText text={formatMathLabelForKaTeX(title ?? model.title)} />
          </Heading>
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
            <p className="geometry-lesson__question-text">
              <MathText text={formatMathLabelForKaTeX(prompt ?? model.prompt)} />
            </p>
          </div>
        </aside>
      </div>
    </section>
  );
}
