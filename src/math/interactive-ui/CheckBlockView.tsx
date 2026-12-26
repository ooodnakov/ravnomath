import { useEffect, useId, useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { expressionToLatex } from '../../../shared/math/expression';
import { verifyCheckAnswer } from '../../../shared/math/interactive/checkVerifier.ts';
import type { CheckCoreSpec, ParsedCheckBlock } from '../../../shared/math/interactive/types.ts';
import { MathFormula, MathText } from '../MathText';
import { KIND_LABELS, RichMathText } from './shared';

const CHOICE_KEYS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З'] as const;

export interface CheckWidgetProps {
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

export function CheckWidget({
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

export function CheckBlockView({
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
            {solved ? <Check size={14} aria-hidden="true" /> : null}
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
