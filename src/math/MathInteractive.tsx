import { Fragment, lazy, Suspense, useEffect, useId, useMemo, useState } from 'react';
import { expressionToLatex } from './expression';
import {
  checkOrderSequence,
  clampSliderValue,
  computeDeterministicShuffle,
  computeExploreTicks,
  evaluateExploreGoal,
  evaluateExplorePoint,
  evaluateExploreReadout,
  formatExploreNumber,
  formatExploreTick,
  getDefaultSliderValues,
  parseInteractiveBlock,
  sampleExploreFunction,
  verifyCheckAnswer,
} from './interactive';
import type {
  CheckCoreSpec,
  InteractiveKind,
  ParsedCheckBlock,
  ParsedExploreBlock,
  ParsedMatchBlock,
  ParsedOrderBlock,
  ParsedStepsBlock,
} from './interactive';
import { parseInline } from './markdown';
import type { InlineNode } from './markdown';
import { diagramColor } from './MathDiagram';
import { MathFormula, MathText } from './MathText';
import './interactive.css';

const GeometryModel = lazy(() => import('./GeometryModel'));

const KIND_LABELS: Record<InteractiveKind, string> = {
  check: 'Проверь себя',
  steps: 'Пошаговый разбор',
  explore: 'Исследуй модель',
  order: 'Собери по порядку',
  match: 'Сопоставь пары',
  'geometry-interactive': 'Интерактивное построение',
};

const CHOICE_KEYS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З'] as const;

const PLOT_WIDTH = 480;
const PLOT_HEIGHT = 320;
const PLOT_PAD_LEFT = 44;
const PLOT_PAD_RIGHT = 24;
const PLOT_PAD_TOP = 20;
const PLOT_PAD_BOTTOM = 34;

// ---------------------------------------------------------------------------
// Safe rich inline text renderer (KaTeX exclusively via MathFormula / MathText)
// ---------------------------------------------------------------------------

function renderRichNodes(nodes: InlineNode[]): React.ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={index}>{node.value}</Fragment>;
      case 'break':
        return <br key={index} />;
      case 'math':
        return <MathFormula key={index} value={node.value} display={node.display} />;
      case 'code':
        return (
          <code key={index} className="md-code">
            {node.value}
          </code>
        );
      case 'strong':
        return <strong key={index}>{renderRichNodes(node.children)}</strong>;
      case 'em':
        return <em key={index}>{renderRichNodes(node.children)}</em>;
      case 'del':
        return <del key={index}>{renderRichNodes(node.children)}</del>;
      case 'link': {
        const external = /^https?:\/\//i.test(node.href);
        return (
          <a
            key={index}
            href={node.href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
          >
            {renderRichNodes(node.children)}
          </a>
        );
      }
    }
  });
}

function RichMathText({ text, className }: { text: string; className?: string }) {
  const nodes = useMemo(() => parseInline(text), [text]);
  return <span className={className}>{renderRichNodes(nodes)}</span>;
}

// ---------------------------------------------------------------------------
// Monochrome inline SVG icons (zero emoji)
// ---------------------------------------------------------------------------

function CheckIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.2 8.4L6.4 11.6L12.8 4.8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowUpIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M9 14V4M9 4L4.8 8.2M9 4L13.2 8.2"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowDownIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M9 4V14M9 14L4.8 9.8M9 14L13.2 9.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8H12.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 3.5V12.5M3.5 8H12.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ResetIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.2 6.5A5.2 5.2 0 1 1 4.4 11.4M3.2 3.2V6.5H6.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Reusable CheckWidget (for ```check and step micro-checks)
// ---------------------------------------------------------------------------

interface CheckWidgetProps {
  spec: CheckCoreSpec;
  initialSolved?: boolean;
  onSolved?: () => void;
  showPrompt?: boolean;
}

function CheckAnswerDisplay({ spec }: { spec: CheckCoreSpec }) {
  if (spec.type === 'expression') {
    const latex = expressionToLatex(spec.displayAnswer);
    return <MathFormula value={latex || spec.displayAnswer} />;
  }
  if (spec.type === 'choice') {
    return <MathText text={spec.displayAnswer} />;
  }
  if (spec.type === 'fraction' && spec.displayAnswer.includes('\\')) {
    return <MathFormula value={spec.displayAnswer.replace(/^\$+|\$+$/g, '')} />;
  }
  return <span className="num">{spec.displayAnswer}</span>;
}

function CheckWidget({
  spec,
  initialSolved = false,
  onSolved,
  showPrompt = true,
}: CheckWidgetProps) {
  const inputId = useId();
  const [input, setInput] = useState<string>(initialSolved ? spec.displayAnswer : '');
  const [status, setStatus] = useState<'idle' | 'correct' | 'incorrect' | 'revealed'>(
    initialSolved ? 'correct' : 'idle',
  );
  const [feedback, setFeedback] = useState<string>(initialSolved ? 'Верно.' : '');
  const [hintOpen, setHintOpen] = useState(false);
  const [explainOpen, setExplainOpen] = useState(initialSolved);

  useEffect(() => {
    if (initialSolved) {
      setInput((prev) => prev || spec.displayAnswer);
      setStatus((prev) => (prev === 'idle' ? 'correct' : prev));
      setFeedback((prev) => prev || 'Верно.');
      setExplainOpen(true);
    }
  }, [initialSolved, spec.displayAnswer]);

  const liveLatex = useMemo(() => {
    if (spec.type !== 'expression') return '';
    return expressionToLatex(input);
  }, [spec.type, input]);

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const res = verifyCheckAnswer(spec, input);
    setFeedback(res.feedback);
    if (res.correct) {
      setStatus('correct');
      if (spec.explain) setExplainOpen(true);
      onSolved?.();
    } else {
      setStatus('incorrect');
    }
  };

  const handleRetry = () => {
    setInput('');
    setStatus('idle');
    setFeedback('');
    setExplainOpen(false);
  };

  const handleReveal = () => {
    setStatus('revealed');
    setExplainOpen(true);
    setFeedback('');
  };

  const placeholder =
    spec.type === 'number'
      ? 'Например, 2,5 или -3'
      : spec.type === 'fraction'
        ? 'Например, 3/4 или 1 1/2'
        : 'Например, 2x + 4';

  const isLocked = status === 'correct' || status === 'revealed';

  return (
    <>
      {showPrompt ? (
        <div className="ix-prompt">
          <RichMathText text={spec.prompt} />
        </div>
      ) : null}

      {spec.type === 'choice' && spec.options ? (
        <div className="ix-choices" role="radiogroup" aria-label="Варианты ответа">
          {spec.options.map((opt, idx) => {
            const selected = input === opt;
            const isAnswer = opt === String(spec.answer);
            let cls = 'ix-choice';
            if (status === 'correct' && selected) {
              cls += ' ix-choice--correct';
            } else if (status === 'revealed' && isAnswer) {
              cls += ' ix-choice--correct';
            } else if (status === 'incorrect' && selected) {
              cls += ' ix-choice--incorrect';
            } else if (selected) {
              cls += ' ix-choice--selected';
            }

            return (
              <button
                key={opt}
                type="button"
                role="radio"
                aria-checked={selected}
                className={cls}
                disabled={isLocked}
                onClick={() => {
                  setInput(opt);
                  if (status === 'incorrect') {
                    setStatus('idle');
                    setFeedback('');
                  }
                }}
              >
                <span className="ix-choice__key">{CHOICE_KEYS[idx] ?? String(idx + 1)}</span>
                <span className="ix-choice__label">
                  <MathText text={opt} />
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <form className="ix-input-row" onSubmit={handleSubmit}>
          <label htmlFor={inputId} className="sr-only">
            Ваш ответ
          </label>
          <input
            id={inputId}
            type="text"
            inputMode={spec.type === 'number' ? 'decimal' : 'text'}
            autoComplete="off"
            spellCheck={false}
            disabled={isLocked}
            className={
              status === 'correct'
                ? 'ix-input ix-input--correct'
                : status === 'incorrect'
                  ? 'ix-input ix-input--incorrect'
                  : 'ix-input'
            }
            placeholder={placeholder}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (status === 'incorrect') {
                setStatus('idle');
                setFeedback('');
              }
            }}
          />
          {!isLocked ? (
            <button type="submit" className="ix-btn ix-btn--primary">
              Проверить
            </button>
          ) : null}
        </form>
      )}

      {spec.type === 'expression' && (spec.variables?.length || liveLatex) ? (
        <div className="ix-input-meta">
          {spec.variables?.length ? (
            <span>Переменные: {spec.variables.join(', ')}</span>
          ) : (
            <span />
          )}
          {liveLatex ? (
            <span className="ix-expr-preview">
              <span>Запись:</span>
              <MathFormula value={liveLatex} />
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="ix-actions">
        {spec.type === 'choice' && !isLocked ? (
          <button
            type="button"
            className="ix-btn ix-btn--primary"
            onClick={() => handleSubmit()}
          >
            Проверить
          </button>
        ) : null}

        {status !== 'idle' ? (
          <button type="button" className="ix-btn" onClick={handleRetry}>
            Попробовать снова
          </button>
        ) : null}

        {spec.hint ? (
          <button
            type="button"
            className="ix-btn ix-btn--ghost"
            aria-expanded={hintOpen}
            onClick={() => setHintOpen((prev) => !prev)}
          >
            {hintOpen ? 'Скрыть подсказку' : 'Подсказка'}
          </button>
        ) : null}

        {!isLocked ? (
          <button type="button" className="ix-btn ix-btn--ghost" onClick={handleReveal}>
            {spec.explain ? 'Показать разбор' : 'Показать ответ'}
          </button>
        ) : null}
      </div>

      {hintOpen && spec.hint ? (
        <div className="ix-callout ix-callout--hint">
          <div className="ix-callout__head">Подсказка</div>
          <div>
            <RichMathText text={spec.hint} />
          </div>
        </div>
      ) : null}

      {status === 'incorrect' && feedback ? (
        <div className="ix-callout ix-callout--incorrect" role="status" aria-live="polite">
          <div className="ix-callout__head">Проверьте ответ</div>
          <div>{feedback}</div>
        </div>
      ) : null}

      {status === 'correct' ? (
        <div className="ix-callout ix-callout--correct" role="status" aria-live="polite">
          <div className="ix-callout__head">{feedback || 'Верно.'}</div>
          {explainOpen && spec.explain ? (
            <div>
              <RichMathText text={spec.explain} />
            </div>
          ) : null}
        </div>
      ) : null}

      {status === 'revealed' ? (
        <div className="ix-callout" role="status" aria-live="polite">
          <div className="ix-callout__head">
            Правильный ответ: <CheckAnswerDisplay spec={spec} />
          </div>
          {spec.explain ? (
            <div>
              <RichMathText text={spec.explain} />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// 1. ```check — Inline Self-Check
// ---------------------------------------------------------------------------

function CheckBlockView({
  spec,
  solved,
  onSolved,
}: {
  spec: ParsedCheckBlock;
  solved: boolean;
  onSolved?: () => void;
}) {
  return (
    <section
      className={solved ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.check}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={solved ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {solved ? <CheckIcon size={14} /> : null}
            <span>{KIND_LABELS.check}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={spec.title} />
            </h3>
          ) : null}
        </div>
        {solved ? <span className="ix-badge ix-badge--solved">Решено</span> : null}
      </div>

      <CheckWidget spec={spec} initialSolved={solved} onSolved={onSolved} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// 2. ```steps — Guided Step-by-Step Solution
// ---------------------------------------------------------------------------

function StepsBlockView({
  spec,
  solved,
  onSolved,
}: {
  spec: ParsedStepsBlock;
  solved: boolean;
  onSolved?: () => void;
}) {
  const total = spec.steps.length;
  const [revealedCount, setRevealedCount] = useState<number>(solved ? total : 1);
  const [solvedChecks, setSolvedChecks] = useState<Record<number, boolean>>(() => {
    if (!solved) return {};
    const map: Record<number, boolean> = {};
    spec.steps.forEach((step, idx) => {
      if (step.check) map[idx] = true;
    });
    return map;
  });
  const [finished, setFinished] = useState<boolean>(solved);
  const [attemptKey, setAttemptKey] = useState(0);

  const activeIdx = revealedCount - 1;
  const activeStep = spec.steps[activeIdx];
  const hasPendingCheck = Boolean(activeStep?.check && !solvedChecks[activeIdx]);
  const isAtLast = revealedCount >= total;

  const advanceStep = () => {
    if (revealedCount < total) {
      const nextCount = revealedCount + 1;
      setRevealedCount(nextCount);
      const nextStep = spec.steps[nextCount - 1];
      if (nextCount === total && !nextStep.check) {
        setFinished(true);
        onSolved?.();
      }
    } else if (!finished) {
      setFinished(true);
      onSolved?.();
    }
  };

  const handleStepCheckSolved = (stepIdx: number) => {
    setSolvedChecks((prev) => ({ ...prev, [stepIdx]: true }));
    if (stepIdx === total - 1) {
      setFinished(true);
      onSolved?.();
    }
  };

  const handleRestart = () => {
    setRevealedCount(1);
    setSolvedChecks({});
    setFinished(false);
    setAttemptKey((k) => k + 1);
  };

  const isDone = solved || finished;

  return (
    <section
      className={isDone ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.steps}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isDone ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isDone ? <CheckIcon size={14} /> : null}
            <span>{KIND_LABELS.steps}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={spec.title} />
            </h3>
          ) : null}
        </div>
        <span className="ix-steps-counter">
          Шаг {revealedCount} из {total}
        </span>
      </div>

      {spec.prompt ? (
        <div className="ix-prompt">
          <RichMathText text={spec.prompt} />
        </div>
      ) : null}

      <div className="ix-steps-list">
        {spec.steps.slice(0, revealedCount).map((step, idx) => {
          const isCurrent = idx === activeIdx && !isDone;
          const stepPassed = idx < activeIdx || isDone || Boolean(step.check && solvedChecks[idx]);
          return (
            <div
              key={`${attemptKey}-${idx}`}
              className={isCurrent ? 'ix-step ix-step--active' : 'ix-step'}
            >
              <div className="ix-step__head">
                <span className={stepPassed ? 'ix-step__num ix-step__num--done' : 'ix-step__num'}>
                  {stepPassed ? <CheckIcon size={13} /> : idx + 1}
                </span>
                <span className="ix-step__title">
                  {step.title ? <MathText text={step.title} /> : `Шаг ${idx + 1}`}
                </span>
              </div>

              <div className="ix-step__body">
                <RichMathText text={step.body} />
              </div>

              {step.check ? (
                <div className="ix-step__check">
                  <CheckWidget
                    spec={step.check}
                    initialSolved={Boolean(solvedChecks[idx])}
                    onSolved={() => handleStepCheckSolved(idx)}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="ix-steps-footer">
        <div className="ix-actions">
          {!isAtLast ? (
            hasPendingCheck ? (
              <button type="button" className="ix-btn" onClick={advanceStep}>
                Показать шаг
              </button>
            ) : (
              <button type="button" className="ix-btn ix-btn--primary" onClick={advanceStep}>
                Следующий шаг
              </button>
            )
          ) : !isDone ? (
            <button type="button" className="ix-btn" onClick={advanceStep}>
              Показать шаг
            </button>
          ) : null}

          {revealedCount > 1 || isDone ? (
            <button type="button" className="ix-btn ix-btn--ghost" onClick={handleRestart}>
              <ResetIcon />
              <span>Начать сначала</span>
            </button>
          ) : null}
        </div>

        {isDone ? (
          <span className="ix-badge ix-badge--solved">Разбор пройден</span>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 3. ```explore — Parameter Sliders + Live Plot & Readouts
// ---------------------------------------------------------------------------

function ExploreBlockView({
  spec,
  solved,
  onSolved,
}: {
  spec: ParsedExploreBlock;
  solved: boolean;
  onSolved?: () => void;
}) {
  const uid = useId();
  const defaultValues = useMemo(() => getDefaultSliderValues(spec.sliders), [spec.sliders]);
  const [values, setValues] = useState<Record<string, number>>(defaultValues);
  const [goalReached, setGoalReached] = useState<boolean>(solved);
  const [interacted, setInteracted] = useState<boolean>(solved);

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

  const xTicks = useMemo(
    () => (spec.hasPlot ? computeExploreTicks(spec.xRange[0], spec.xRange[1]) : []),
    [spec.hasPlot, spec.xRange],
  );
  const yTicks = useMemo(
    () => (spec.hasPlot ? computeExploreTicks(spec.yRange[0], spec.yRange[1]) : []),
    [spec.hasPlot, spec.yRange],
  );

  const sampledFns = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.fns.map((fn) => ({
      ...fn,
      polylines: sampleExploreFunction(fn.ast, spec.xRange, spec.yRange, values),
    }));
  }, [spec.hasPlot, spec.fns, spec.xRange, spec.yRange, values]);

  const evaluatedPoints = useMemo(() => {
    if (!spec.hasPlot) return [];
    return spec.points
      .map((pt) => {
        const coords = evaluateExplorePoint(pt, values);
        return coords ? { ...coords, label: pt.label } : null;
      })
      .filter((pt): pt is { x: number; y: number; label: string | undefined } => pt !== null);
  }, [spec.hasPlot, spec.points, values]);

  const evaluatedReadouts = useMemo(
    () =>
      spec.readouts.map((r) => ({
        ...r,
        formatted: formatExploreNumber(evaluateExploreReadout(r, values), r.precision),
      })),
    [spec.readouts, values],
  );

  const [xMin, xMax] = spec.xRange;
  const [yMin, yMax] = spec.yRange;
  const innerW = PLOT_WIDTH - PLOT_PAD_LEFT - PLOT_PAD_RIGHT;
  const innerH = PLOT_HEIGHT - PLOT_PAD_TOP - PLOT_PAD_BOTTOM;
  const toSvgX = (x: number) => PLOT_PAD_LEFT + ((x - xMin) / (xMax - xMin)) * innerW;
  const toSvgY = (y: number) => PLOT_PAD_TOP + ((yMax - y) / (yMax - yMin)) * innerH;
  const xAxisVisible = yMin <= 0 && yMax >= 0;
  const yAxisVisible = xMin <= 0 && xMax >= 0;
  const axisY = xAxisVisible ? toSvgY(0) : PLOT_PAD_TOP + innerH;
  const axisX = yAxisVisible ? toSvgX(0) : PLOT_PAD_LEFT;
  const clipId = `${uid}-ix-clip`;
  const arrowId = `${uid}-ix-arrow`;

  const isComplete = solved || (spec.goal ? goalReached : interacted);

  return (
    <section
      className={isComplete ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.explore}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isComplete ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isComplete ? <CheckIcon size={14} /> : null}
            <span>{KIND_LABELS.explore}</span>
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

      {spec.hasPlot ? (
        <div className="ix-explore-plot">
          <div className="ix-explore-svg-wrap">
            <svg
              className="ix-explore-svg"
              viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
              role="img"
              aria-label={spec.title || 'Интерактивный график'}
            >
              <title>{spec.title || 'Интерактивный график'}</title>
              <defs>
                <clipPath id={clipId}>
                  <rect x={PLOT_PAD_LEFT} y={PLOT_PAD_TOP} width={innerW} height={innerH} />
                </clipPath>
                <marker
                  id={arrowId}
                  viewBox="0 0 8 8"
                  refX="6.5"
                  refY="4"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="rgba(var(--ink-rgb), 0.56)" />
                </marker>
              </defs>

              <rect
                x={PLOT_PAD_LEFT}
                y={PLOT_PAD_TOP}
                width={innerW}
                height={innerH}
                fill="var(--surface)"
                stroke="rgba(var(--ink-rgb), 0.1)"
                strokeWidth={1}
              />

              {xTicks.map((tx) => {
                const sx = toSvgX(tx);
                return (
                  <line
                    key={`gx-${tx}`}
                    x1={sx}
                    y1={PLOT_PAD_TOP}
                    x2={sx}
                    y2={PLOT_PAD_TOP + innerH}
                    stroke="rgba(var(--ink-rgb), 0.08)"
                    strokeWidth={1}
                  />
                );
              })}
              {yTicks.map((ty) => {
                const sy = toSvgY(ty);
                return (
                  <line
                    key={`gy-${ty}`}
                    x1={PLOT_PAD_LEFT}
                    y1={sy}
                    x2={PLOT_PAD_LEFT + innerW}
                    y2={sy}
                    stroke="rgba(var(--ink-rgb), 0.08)"
                    strokeWidth={1}
                  />
                );
              })}

              <line
                x1={PLOT_PAD_LEFT}
                y1={axisY}
                x2={PLOT_PAD_LEFT + innerW + 8}
                y2={axisY}
                stroke="rgba(var(--ink-rgb), 0.56)"
                strokeWidth={1.3}
                markerEnd={`url(#${arrowId})`}
              />
              <line
                x1={axisX}
                y1={PLOT_PAD_TOP + innerH}
                x2={axisX}
                y2={PLOT_PAD_TOP - 8}
                stroke="rgba(var(--ink-rgb), 0.56)"
                strokeWidth={1.3}
                markerEnd={`url(#${arrowId})`}
              />

              <text
                x={PLOT_PAD_LEFT + innerW + 12}
                y={axisY + 4}
                fontSize={12}
                fontStyle="italic"
                fill="var(--ink-2)"
              >
                x
              </text>
              <text
                x={axisX + 7}
                y={PLOT_PAD_TOP - 4}
                fontSize={12}
                fontStyle="italic"
                fill="var(--ink-2)"
              >
                y
              </text>

              {xTicks.map((tx) => {
                if (Math.abs(tx) < 1e-9 && xAxisVisible && yAxisVisible) return null;
                const sx = toSvgX(tx);
                const labelY = axisY > PLOT_PAD_TOP + innerH - 18 ? axisY + 15 : axisY + 16;
                return (
                  <g key={`tx-${tx}`}>
                    <line
                      x1={sx}
                      y1={axisY - 3}
                      x2={sx}
                      y2={axisY + 3}
                      stroke="rgba(var(--ink-rgb), 0.48)"
                      strokeWidth={1}
                    />
                    <text
                      x={sx}
                      y={Math.min(PLOT_HEIGHT - 8, labelY)}
                      textAnchor="middle"
                      fontSize={11}
                      fill="var(--ink-3)"
                      className="md-diagram__tick"
                    >
                      {formatExploreTick(tx)}
                    </text>
                  </g>
                );
              })}

              {yTicks.map((ty) => {
                if (Math.abs(ty) < 1e-9 && xAxisVisible && yAxisVisible) return null;
                const sy = toSvgY(ty);
                const labelX = axisX < PLOT_PAD_LEFT + 28 ? PLOT_PAD_LEFT - 7 : axisX - 7;
                return (
                  <g key={`ty-${ty}`}>
                    <line
                      x1={axisX - 3}
                      y1={sy}
                      x2={axisX + 3}
                      y2={sy}
                      stroke="rgba(var(--ink-rgb), 0.48)"
                      strokeWidth={1}
                    />
                    <text
                      x={labelX}
                      y={sy + 3.5}
                      textAnchor="end"
                      fontSize={11}
                      fill="var(--ink-3)"
                      className="md-diagram__tick"
                    >
                      {formatExploreTick(ty)}
                    </text>
                  </g>
                );
              })}

              {xAxisVisible && yAxisVisible ? (
                <text
                  x={axisX - 6}
                  y={axisY + 14}
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--ink-3)"
                  className="md-diagram__tick"
                >
                  0
                </text>
              ) : null}

              <g clipPath={`url(#${clipId})`}>
                {sampledFns.map((fn, idx) => (
                  <g key={`fn-${idx}`}>
                    {fn.polylines.map((poly, segIdx) => {
                      const pts = poly
                        .map(([px, py]) => `${toSvgX(px).toFixed(2)},${toSvgY(py).toFixed(2)}`)
                        .join(' ');
                      return (
                        <polyline
                          key={`seg-${segIdx}`}
                          points={pts}
                          fill="none"
                          stroke={diagramColor(fn.color)}
                          strokeWidth={2.3}
                          strokeDasharray={fn.dashed ? '6 4' : undefined}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      );
                    })}
                  </g>
                ))}
              </g>

              {evaluatedPoints.map((pt, idx) => {
                if (pt.x < xMin || pt.x > xMax || pt.y < yMin || pt.y > yMax) return null;
                const sx = toSvgX(pt.x);
                const sy = toSvgY(pt.y);
                const labelOnLeft = sx > PLOT_PAD_LEFT + innerW - 76;
                return (
                  <g key={`pt-${idx}`}>
                    <circle
                      cx={sx}
                      cy={sy}
                      r={4.5}
                      fill="var(--surface)"
                      stroke="var(--accent)"
                      strokeWidth={2.2}
                    />
                    {pt.label ? (
                      <text
                        x={labelOnLeft ? sx - 9 : sx + 9}
                        y={sy - 7}
                        textAnchor={labelOnLeft ? 'end' : 'start'}
                        fontSize={12}
                        fontWeight={500}
                        fill="var(--ink)"
                        className="md-diagram__label"
                      >
                        {pt.label}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </div>

          {spec.fns.length > 0 ? (
            <div className="ix-explore-legend">
              {spec.fns.map((fn, idx) => (
                <span key={`leg-${idx}`} className="ix-explore-legend__item">
                  <span
                    className={
                      fn.dashed
                        ? 'ix-explore-swatch ix-explore-swatch--dashed'
                        : 'ix-explore-swatch'
                    }
                    style={{ borderTopColor: diagramColor(fn.color) }}
                  />
                  <MathText text={fn.label} />
                </span>
              ))}
            </div>
          ) : null}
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
                  <MinusIcon />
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
                  <PlusIcon />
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
          <ResetIcon />
          <span>Сбросить</span>
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 4. ```order — Order the Proof / Algorithm Steps
// ---------------------------------------------------------------------------

function OrderBlockView({
  spec,
  source,
  solved,
  onSolved,
}: {
  spec: ParsedOrderBlock;
  source: string;
  solved: boolean;
  onSolved?: () => void;
}) {
  const initialShuffled = useMemo(
    () => computeDeterministicShuffle(spec.items.length, `${spec.prompt}\n${source}`),
    [spec.items.length, spec.prompt, source],
  );
  const solvedOrder = useMemo(
    () => Array.from({ length: spec.items.length }, (_, i) => i),
    [spec.items.length],
  );

  const [order, setOrder] = useState<number[]>(() => (solved ? solvedOrder : initialShuffled));
  const [checkedPositions, setCheckedPositions] = useState<boolean[] | null>(() =>
    solved ? spec.items.map(() => true) : null,
  );
  const [status, setStatus] = useState<'idle' | 'correct' | 'incorrect' | 'revealed'>(
    solved ? 'correct' : 'idle',
  );
  const [hintOpen, setHintOpen] = useState(false);

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    setOrder(next);
    setCheckedPositions(null);
    if (status !== 'idle') setStatus('idle');
  };

  const handleCheck = () => {
    const res = checkOrderSequence(order, spec.items.length);
    setCheckedPositions(res.positionCorrect);
    if (res.solved) {
      setStatus('correct');
      onSolved?.();
    } else {
      setStatus('incorrect');
    }
  };

  const handleReveal = () => {
    setOrder(solvedOrder);
    setCheckedPositions(spec.items.map(() => true));
    setStatus('revealed');
  };

  const handleReset = () => {
    setOrder(initialShuffled);
    setCheckedPositions(null);
    setStatus('idle');
  };

  const isDone = solved || status === 'correct';
  const correctCount = checkedPositions ? checkedPositions.filter(Boolean).length : 0;

  return (
    <section
      className={isDone ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.order}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isDone ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isDone ? <CheckIcon size={14} /> : null}
            <span>{KIND_LABELS.order}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={spec.title} />
            </h3>
          ) : null}
        </div>
        {isDone ? <span className="ix-badge ix-badge--solved">Решено</span> : null}
      </div>

      <div className="ix-prompt">
        <RichMathText text={spec.prompt} />
      </div>

      <ol className="ix-order-list" aria-label="Последовательность шагов">
        {order.map((origIdx, pos) => {
          const posStatus = checkedPositions ? checkedPositions[pos] : null;
          let cls = 'ix-order-item';
          if (posStatus === true) cls += ' ix-order-item--correct';
          else if (posStatus === false) cls += ' ix-order-item--incorrect';

          return (
            <li
              key={origIdx}
              className={cls}
              onKeyDown={(e) => {
                if (e.altKey && e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveItem(pos, -1);
                } else if (e.altKey && e.key === 'ArrowDown') {
                  e.preventDefault();
                  moveItem(pos, 1);
                }
              }}
            >
              <span className="ix-order-item__pos">{pos + 1}</span>
              <span className="ix-order-item__text">
                <MathText text={spec.items[origIdx]} />
              </span>
              <div className="ix-order-item__btns">
                <button
                  type="button"
                  className="ix-btn ix-btn--icon"
                  aria-label={`Поднять пункт ${pos + 1} выше`}
                  disabled={pos === 0 || status === 'correct' || status === 'revealed'}
                  onClick={() => moveItem(pos, -1)}
                >
                  <ArrowUpIcon />
                </button>
                <button
                  type="button"
                  className="ix-btn ix-btn--icon"
                  aria-label={`Опустить пункт ${pos + 1} ниже`}
                  disabled={
                    pos === order.length - 1 || status === 'correct' || status === 'revealed'
                  }
                  onClick={() => moveItem(pos, 1)}
                >
                  <ArrowDownIcon />
                </button>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="ix-actions">
        {status !== 'correct' && status !== 'revealed' ? (
          <button type="button" className="ix-btn ix-btn--primary" onClick={handleCheck}>
            Проверить порядок
          </button>
        ) : null}

        {spec.hint ? (
          <button
            type="button"
            className="ix-btn ix-btn--ghost"
            aria-expanded={hintOpen}
            onClick={() => setHintOpen((prev) => !prev)}
          >
            {hintOpen ? 'Скрыть подсказку' : 'Подсказка'}
          </button>
        ) : null}

        {status !== 'correct' && status !== 'revealed' ? (
          <button type="button" className="ix-btn ix-btn--ghost" onClick={handleReveal}>
            Показать порядок
          </button>
        ) : null}

        <button type="button" className="ix-btn ix-btn--ghost" onClick={handleReset}>
          <ResetIcon />
          <span>Сбросить</span>
        </button>
      </div>

      {hintOpen && spec.hint ? (
        <div className="ix-callout ix-callout--hint">
          <div className="ix-callout__head">Подсказка</div>
          <div>
            <RichMathText text={spec.hint} />
          </div>
        </div>
      ) : null}

      {status === 'incorrect' ? (
        <div className="ix-callout ix-callout--incorrect" role="status" aria-live="polite">
          <div className="ix-callout__head">
            На своих местах: {correctCount} из {spec.items.length}
          </div>
          <div>Переставьте выделенные красным пункты и проверьте порядок снова.</div>
        </div>
      ) : null}

      {status === 'correct' || status === 'revealed' ? (
        <div
          className={status === 'correct' ? 'ix-callout ix-callout--correct' : 'ix-callout'}
          role="status"
          aria-live="polite"
        >
          <div className="ix-callout__head">
            {status === 'correct' ? 'Порядок верный.' : 'Правильная последовательность.'}
          </div>
          {spec.explain ? (
            <div>
              <RichMathText text={spec.explain} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 5. ```match — Match Pairs
// ---------------------------------------------------------------------------

function MatchBlockView({
  spec,
  source,
  solved,
  onSolved,
}: {
  spec: ParsedMatchBlock;
  source: string;
  solved: boolean;
  onSolved?: () => void;
}) {
  const rightOrder = useMemo(
    () => computeDeterministicShuffle(spec.pairs.length, `${spec.prompt}\n${source}`),
    [spec.pairs.length, spec.prompt, source],
  );

  const [matched, setMatched] = useState<Record<number, number>>(() => {
    if (!solved) return {};
    const all: Record<number, number> = {};
    for (let i = 0; i < spec.pairs.length; i += 1) {
      all[i] = i + 1;
    }
    return all;
  });
  const [selectedLeft, setSelectedLeft] = useState<number | null>(null);
  const [selectedRight, setSelectedRight] = useState<number | null>(null);
  const [mismatch, setMismatch] = useState<{ left: number; right: number } | null>(null);
  const [hintOpen, setHintOpen] = useState(false);

  const matchedCount = Object.keys(matched).length;
  const allMatched = matchedCount === spec.pairs.length;

  const tryPair = (leftIdx: number, rightOrigIdx: number) => {
    if (leftIdx === rightOrigIdx) {
      const nextNum = matchedCount + 1;
      const nextMatched = { ...matched, [leftIdx]: nextNum };
      setMatched(nextMatched);
      setSelectedLeft(null);
      setSelectedRight(null);
      setMismatch(null);
      if (Object.keys(nextMatched).length === spec.pairs.length) {
        onSolved?.();
      }
    } else {
      setMismatch({ left: leftIdx, right: rightOrigIdx });
      setSelectedLeft(null);
      setSelectedRight(null);
    }
  };

  const handleClickLeft = (leftIdx: number) => {
    if (matched[leftIdx] !== undefined) return;
    setMismatch(null);
    if (selectedLeft === leftIdx) {
      setSelectedLeft(null);
      return;
    }
    if (selectedRight !== null) {
      tryPair(leftIdx, selectedRight);
    } else {
      setSelectedLeft(leftIdx);
    }
  };

  const handleClickRight = (rightOrigIdx: number) => {
    if (matched[rightOrigIdx] !== undefined) return;
    setMismatch(null);
    if (selectedRight === rightOrigIdx) {
      setSelectedRight(null);
      return;
    }
    if (selectedLeft !== null) {
      tryPair(selectedLeft, rightOrigIdx);
    } else {
      setSelectedRight(rightOrigIdx);
    }
  };

  const handleReset = () => {
    setMatched({});
    setSelectedLeft(null);
    setSelectedRight(null);
    setMismatch(null);
  };

  const isDone = solved || allMatched;

  return (
    <section
      className={isDone ? 'ix-card ix-card--solved' : 'ix-card'}
      aria-label={spec.title || KIND_LABELS.match}
    >
      <div className="ix-card__head">
        <div className="ix-card__title-group">
          <span className={isDone ? 'ix-badge ix-badge--solved' : 'ix-badge'}>
            {isDone ? <CheckIcon size={14} /> : null}
            <span>{KIND_LABELS.match}</span>
          </span>
          {spec.title ? (
            <h3 className="ix-card__title">
              <MathText text={spec.title} />
            </h3>
          ) : null}
        </div>
        <span className={isDone ? 'ix-badge ix-badge--solved' : 'ix-badge ix-badge--neutral'}>
          {matchedCount} из {spec.pairs.length}
        </span>
      </div>

      <div className="ix-prompt">
        <RichMathText text={spec.prompt} />
      </div>

      <div className="ix-match-grid">
        <div className="ix-match-col" role="group" aria-label="Левый столбец">
          <span className="ix-match-col__head">Выберите элемент</span>
          {spec.pairs.map((pair, leftIdx) => {
            const pairNum = matched[leftIdx];
            const isMatched = pairNum !== undefined;
            const isSelected = selectedLeft === leftIdx;
            const isMismatch = mismatch?.left === leftIdx;
            let cls = 'ix-match-item';
            if (isMatched) cls += ' ix-match-item--matched';
            else if (isMismatch) cls += ' ix-match-item--mismatch';
            else if (isSelected) cls += ' ix-match-item--selected';

            return (
              <button
                key={`L-${leftIdx}`}
                type="button"
                className={cls}
                disabled={isMatched}
                aria-pressed={isSelected}
                onClick={() => handleClickLeft(leftIdx)}
              >
                <span className="ix-match-item__text">
                  <MathText text={pair.left} />
                </span>
                {isMatched ? <span className="ix-match-item__pair">{pairNum}</span> : null}
              </button>
            );
          })}
        </div>

        <div className="ix-match-col" role="group" aria-label="Правый столбец">
          <span className="ix-match-col__head">Подберите пару</span>
          {rightOrder.map((origIdx) => {
            const pair = spec.pairs[origIdx];
            const pairNum = matched[origIdx];
            const isMatched = pairNum !== undefined;
            const isSelected = selectedRight === origIdx;
            const isMismatch = mismatch?.right === origIdx;
            let cls = 'ix-match-item';
            if (isMatched) cls += ' ix-match-item--matched';
            else if (isMismatch) cls += ' ix-match-item--mismatch';
            else if (isSelected) cls += ' ix-match-item--selected';

            return (
              <button
                key={`R-${origIdx}`}
                type="button"
                className={cls}
                disabled={isMatched}
                aria-pressed={isSelected}
                onClick={() => handleClickRight(origIdx)}
              >
                <span className="ix-match-item__text">
                  <MathText text={pair.right} />
                </span>
                {isMatched ? <span className="ix-match-item__pair">{pairNum}</span> : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="ix-actions">
        {spec.hint ? (
          <button
            type="button"
            className="ix-btn ix-btn--ghost"
            aria-expanded={hintOpen}
            onClick={() => setHintOpen((prev) => !prev)}
          >
            {hintOpen ? 'Скрыть подсказку' : 'Подсказка'}
          </button>
        ) : null}

        {matchedCount > 0 || selectedLeft !== null || selectedRight !== null || mismatch !== null ? (
          <button type="button" className="ix-btn ix-btn--ghost" onClick={handleReset}>
            <ResetIcon />
            <span>Сбросить</span>
          </button>
        ) : null}
      </div>

      {hintOpen && spec.hint ? (
        <div className="ix-callout ix-callout--hint">
          <div className="ix-callout__head">Подсказка</div>
          <div>
            <RichMathText text={spec.hint} />
          </div>
        </div>
      ) : null}

      {mismatch ? (
        <div className="ix-callout ix-callout--incorrect" role="status" aria-live="polite">
          <div className="ix-callout__head">Пара не совпадает</div>
          <div>Попробуйте соединить с другим вариантом.</div>
        </div>
      ) : null}

      {allMatched ? (
        <div className="ix-callout ix-callout--correct" role="status" aria-live="polite">
          <div className="ix-callout__head">Все пары найдены.</div>
          {spec.explain ? (
            <div>
              <RichMathText text={spec.explain} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Public wrapper component
// ---------------------------------------------------------------------------

export interface MathInteractiveProps {
  kind: InteractiveKind;
  source: string;
  solved?: boolean;
  onSolved?: () => void;
}

/**
 * Renders a declarative interactive Markdown block. Falls back to a note when the block
 * specification is malformed.
 */
export function MathInteractive({
  kind,
  source,
  solved = false,
  onSolved,
}: MathInteractiveProps) {
  const parsed = useMemo(() => parseInteractiveBlock(kind, source), [kind, source]);

  if (!parsed.ok) {
    return (
      <section
        className="ix-card ix-card--error"
        role="note"
        aria-label={KIND_LABELS[kind]}
      >
        <div className="ix-card__head">
          <span className="ix-badge ix-badge--neutral">{KIND_LABELS[kind]}</span>
        </div>
        <p className="ix-fallback-msg">
          Не удалось отобразить интерактивный блок: {parsed.error}.
        </p>
      </section>
    );
  }

  switch (parsed.kind) {
    case 'check':
      return <CheckBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'steps':
      return <StepsBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'explore':
      return <ExploreBlockView spec={parsed} solved={solved} onSolved={onSolved} />;
    case 'order':
      return (
        <OrderBlockView
          spec={parsed}
          source={source}
          solved={solved}
          onSolved={onSolved}
        />
      );
    case 'match':
      return (
        <MatchBlockView
          spec={parsed}
          source={source}
          solved={solved}
          onSolved={onSolved}
        />
      );
    case 'geometry-interactive':
      return (
        <Suspense fallback={<p role="status">Загружаем построение…</p>}>
          <GeometryModel
            key={parsed.construction}
            construction={parsed.construction}
            title={parsed.title}
            prompt={parsed.prompt}
          />
        </Suspense>
      );
  }
}
