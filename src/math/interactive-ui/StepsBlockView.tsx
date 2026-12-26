import { useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import type { ParsedStepsBlock } from '../../../shared/math/interactive/types.ts';
import { MathText } from '../MathText';
import { CheckWidget } from './CheckBlockView';
import { KIND_LABELS, RichMathText } from './shared';

export function StepsBlockView({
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
            {isDone ? <Check size={14} aria-hidden="true" /> : null}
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
                  {stepPassed ? <Check size={13} aria-hidden="true" /> : idx + 1}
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
              <RotateCcw size={15} aria-hidden="true" />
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
