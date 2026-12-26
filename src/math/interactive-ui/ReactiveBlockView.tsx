import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Minus, Plus, RotateCcw } from 'lucide-react';
import {
  clampSliderValue,
  evaluateExploreGoal,
  evaluateExploreReadout,
  formatExploreNumber,
  getDefaultSliderValues,
} from '../../../shared/math/interactive/exploreEngine.ts';
import { evaluateReactiveCases, renderReactiveTemplate } from '../../../shared/math/interactive/reactive.ts';
import type { ParsedReactiveBlock, ReactiveCaseTone } from '../../../shared/math/interactive/types.ts';
import { MathFormula, MathText } from '../MathText';
import { KIND_LABELS, RichMathText } from './shared';

/**
 * Splits interpolated reactive prose into paragraphs on blank lines while keeping
 * multi-line `$$...$$` display formulas intact.
 */
function splitReactiveParagraphs(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const paragraphs: string[] = [];
  let buffer: string[] = [];
  let inDisplayMath = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inDisplayMath && trimmed === '') {
      if (buffer.length > 0) {
        paragraphs.push(buffer.join('\n').trim());
        buffer = [];
      }
      continue;
    }

    buffer.push(line);

    const dollarPairs = trimmed.match(/\$\$/g);
    if (dollarPairs && dollarPairs.length % 2 === 1) {
      inDisplayMath = !inDisplayMath;
    }
  }

  if (buffer.length > 0) {
    const tail = buffer.join('\n').trim();
    if (tail) paragraphs.push(tail);
  }

  return paragraphs;
}

function extractStandaloneDisplayMath(paragraph: string): string | null {
  const trimmed = paragraph.trim();
  if (!trimmed.startsWith('$$') || !trimmed.endsWith('$$') || trimmed.length <= 4) {
    return null;
  }
  const inner = trimmed.slice(2, -2);
  if (inner.includes('$$')) return null;
  const clean = inner.trim();
  return clean ? clean : null;
}

function caseCalloutClass(tone?: ReactiveCaseTone): string {
  if (tone === 'ok') return 'ix-callout ix-callout--correct';
  if (tone === 'warn') return 'ix-callout ix-callout--warn';
  return 'ix-callout';
}

export function ReactiveBlockView({
  spec,
  solved,
  onSolved,
}: {
  spec: ParsedReactiveBlock;
  solved: boolean;
  onSolved?: () => void;
}) {
  const uid = useId();
  const defaultValues = useMemo(() => getDefaultSliderValues(spec.sliders), [spec.sliders]);
  const [values, setValues] = useState<Record<string, number>>(defaultValues);
  const [goalReached, setGoalReached] = useState<boolean>(solved);
  const [interacted, setInteracted] = useState<boolean>(solved);

  const prevSpecRef = useRef(spec);
  useEffect(() => {
    if (prevSpecRef.current !== spec) {
      prevSpecRef.current = spec;
      setValues(defaultValues);
      setGoalReached(solved);
      setInteracted(solved);
    } else if (solved) {
      setGoalReached(true);
      setInteracted(true);
    }
  }, [spec, defaultValues, solved]);

  const currentGoalMatches = useMemo(
    () => (spec.goal ? evaluateExploreGoal(spec.goal, values) : false),
    [spec.goal, values],
  );

  const isAtDefaults = useMemo(
    () => spec.sliders.every((s) => Math.abs((values[s.name] ?? s.default) - s.default) < 1e-9),
    [spec.sliders, values],
  );

  const updateSlider = (name: string, nextRaw: number) => {
    const slider = spec.sliders.find((s) => s.name === name);
    if (!slider) return;
    const snapped = clampSliderValue(slider, nextRaw);
    const nextValues = { ...values, [name]: snapped };
    setValues(nextValues);

    if (!interacted) {
      setInteracted(true);
      if (!spec.goal) {
        onSolved?.();
      }
    }
    if (spec.goal && evaluateExploreGoal(spec.goal, nextValues)) {
      setGoalReached(true);
      onSolved?.();
    }
  };

  const handleReset = () => {
    setValues(defaultValues);
  };

  const renderedParagraphs = useMemo(() => {
    const interpolated = renderReactiveTemplate(spec.parsedTemplate, values);
    return splitReactiveParagraphs(interpolated);
  }, [spec.parsedTemplate, values]);

  const matchedCases = useMemo(
    () => evaluateReactiveCases(spec.cases, values),
    [spec.cases, values],
  );

  const evaluatedReadouts = useMemo(
    () =>
      spec.readouts.map((r) => ({
        ...r,
        formatted: formatExploreNumber(evaluateExploreReadout(r, values), r.precision),
      })),
    [spec.readouts, values],
  );

  const isComplete = solved || (spec.goal ? goalReached : interacted);

  return (
    <section
      className={isComplete ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.reactive}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isComplete ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isComplete ? <Check size={14} aria-hidden="true" /> : null}
            <span>{KIND_LABELS.reactive}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={spec.title} />
            </h3>
          ) : null}
        </div>
        {isComplete ? (
          <span className="ix-badge ix-badge--solved">
            {spec.goal ? 'Цель достигнута' : 'Изучено'}
          </span>
        ) : null}
      </div>

      {spec.prompt ? (
        <div className="ix-prompt">
          <RichMathText text={spec.prompt} />
        </div>
      ) : null}

      <div className="ix-reactive-output" aria-live="polite">
        {renderedParagraphs.map((para, idx) => {
          const standaloneFormula = extractStandaloneDisplayMath(para);
          if (standaloneFormula) {
            return (
              <div key={`rp-${idx}`} className="ix-reactive-formula">
                <MathFormula value={standaloneFormula} display />
              </div>
            );
          }
          return (
            <div key={`rp-${idx}`} className="ix-reactive-para">
              <MathText text={para} />
            </div>
          );
        })}
      </div>

      {matchedCases.length > 0 ? (
        <div className="ix-reactive-cases" role="status" aria-live="polite">
          {matchedCases.map((entry, idx) => (
            <div key={`rc-${idx}`} className={caseCalloutClass(entry.caseSpec.tone)}>
              <MathText text={entry.renderedText} />
            </div>
          ))}
        </div>
      ) : null}

      {evaluatedReadouts.length > 0 ? (
        <div className="ix-readouts">
          {evaluatedReadouts.map((r, idx) => (
            <div key={`ro-${idx}`} className="ix-readout">
              <span className="ix-readout__label">
                <MathText text={r.label} />
              </span>
              <span className="ix-readout__val">
                {r.formatted}
                {r.unit ? ` ${r.unit}` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="ix-sliders">
        {spec.sliders.map((slider) => {
          const val = values[slider.name] ?? slider.default;
          const sliderId = `${uid}-slider-${slider.name}`;
          const canDec = val > slider.min + 1e-12;
          const canInc = val < slider.max - 1e-12;

          return (
            <div key={slider.name} className="ix-slider-row">
              <div className="ix-slider-head">
                <label htmlFor={sliderId} className="ix-slider-label">
                  <MathText text={slider.label} />
                </label>
                <span className="ix-slider-value">
                  {formatExploreNumber(val)}
                  {slider.unit ? ` ${slider.unit}` : ''}
                </span>
              </div>
              <div className="ix-slider-controls">
                <button
                  type="button"
                  className="ix-btn ix-btn--icon"
                  aria-label={`Уменьшить параметр ${slider.name}`}
                  disabled={!canDec}
                  onClick={() => updateSlider(slider.name, val - slider.step)}
                >
                  <Minus size={16} aria-hidden="true" />
                </button>
                <input
                  id={sliderId}
                  type="range"
                  className="ix-range"
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={val}
                  onChange={(e) => updateSlider(slider.name, Number(e.target.value))}
                />
                <button
                  type="button"
                  className="ix-btn ix-btn--icon"
                  aria-label={`Увеличить параметр ${slider.name}`}
                  disabled={!canInc}
                  onClick={() => updateSlider(slider.name, val + slider.step)}
                >
                  <Plus size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {spec.goal ? (
        <div
          className={currentGoalMatches || goalReached ? 'ix-goal ix-goal--solved' : 'ix-goal'}
          role="status"
          aria-live="polite"
        >
          <div className="ix-goal__head">
            <span>
              {currentGoalMatches
                ? 'Цель достигнута'
                : goalReached
                  ? 'Цель выполнена'
                  : 'Мини-задание'}
            </span>
          </div>
          <div>
            <RichMathText text={spec.goal.prompt} />
          </div>
          {(currentGoalMatches || goalReached) && spec.goal.explain ? (
            <div>
              <RichMathText text={spec.goal.explain} />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="ix-actions">
        <button
          type="button"
          className="ix-btn ix-btn--ghost"
          disabled={isAtDefaults}
          onClick={handleReset}
        >
          <RotateCcw size={15} aria-hidden="true" />
          <span>Сбросить</span>
        </button>
      </div>
    </section>
  );
}
