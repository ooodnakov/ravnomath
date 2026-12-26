import { useMemo, useState } from 'react';
import { MathFormula } from './MathText';
import { splitMath } from '../../shared/math/parse';
import { computeDeterministicShuffle } from '../../shared/math/interactive/yamlMini.ts';
import { verifyInlineBlankAnswer } from '../../shared/math/markdown';
import type { InlineBlankAnswerType, InlineBlankNode, InlineChoiceNode } from '../../shared/math/markdown';

function InlineMathLabel({ text }: { text: string }) {
  const parts = useMemo(() => splitMath(text), [text]);
  if (parts.length === 1 && parts[0].type === 'text') {
    return <>{parts[0].value}</>;
  }
  return (
    <>
      {parts.map((part, idx) =>
        part.type === 'text' ? (
          <span key={idx}>{part.value}</span>
        ) : (
          <MathFormula key={idx} value={part.value} display={false} />
        ),
      )}
    </>
  );
}

const INPUT_ARIA_LABEL: Record<InlineBlankAnswerType, string> = {
  number: 'Числовой ответ',
  fraction: 'Дробный ответ',
  expression: 'Алгебраическое выражение',
};

export interface InlineBlankProps {
  node: InlineBlankNode | InlineChoiceNode;
  solved?: boolean;
  onSolved?: () => void;
  seed?: string;
}

function InlineBlankInput({
  node,
  solved,
  onSolved,
}: {
  node: InlineBlankNode;
  solved?: boolean;
  onSolved?: () => void;
}) {
  const [value, setValue] = useState('');
  const [localSolved, setLocalSolved] = useState(false);
  const [status, setStatus] = useState<'idle' | 'incorrect'>('idle');
  const [feedback, setFeedback] = useState('');

  const isSolved = Boolean(solved) || localSolved;

  const handleCheck = () => {
    const result = verifyInlineBlankAnswer(node, value);
    if (result.correct) {
      setLocalSolved(true);
      setStatus('idle');
      setFeedback('');
      onSolved?.();
      return;
    }
    setStatus('incorrect');
    if (result.empty) {
      setFeedback('Введите ответ');
    } else if (result.invalidInput) {
      setFeedback('Проверьте запись');
    } else {
      setFeedback('Пока неверно');
    }
  };

  if (isSolved) {
    return (
      <span
        className="md-inline-blank md-inline-blank--solved"
        role="status"
        aria-label={`Верный ответ: ${node.answer}`}
      >
        <InlineMathLabel text={node.answer} />
      </span>
    );
  }

  const inputSize = Math.min(18, Math.max(4, Math.max(value.length, node.answer.length) + 1));

  return (
    <span
      className={
        status === 'incorrect'
          ? 'md-inline-blank md-inline-blank--incorrect'
          : 'md-inline-blank'
      }
    >
      <input
        type="text"
        className="md-inline-blank__input"
        value={value}
        size={inputSize}
        inputMode={node.answerType === 'number' ? 'decimal' : 'text'}
        autoComplete="off"
        spellCheck={false}
        placeholder="..."
        aria-label={INPUT_ARIA_LABEL[node.answerType]}
        aria-invalid={status === 'incorrect' ? 'true' : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          if (status !== 'idle') {
            setStatus('idle');
            setFeedback('');
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleCheck();
          }
        }}
      />
      <button
        type="button"
        className="md-inline-blank__btn"
        onClick={handleCheck}
        aria-label="Проверить ответ"
        title="Проверить ответ"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3.2 8.4L6.4 11.6L12.8 4.8"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {status === 'incorrect' && feedback ? (
        <span className="md-inline-blank__msg" role="status">
          {feedback}
        </span>
      ) : null}
    </span>
  );
}

function InlineChoicePicker({
  node,
  solved,
  onSolved,
  seed,
}: {
  node: InlineChoiceNode;
  solved?: boolean;
  onSolved?: () => void;
  seed?: string;
}) {
  const [localSolved, setLocalSolved] = useState(false);
  const [wrongSet, setWrongSet] = useState<Set<string>>(() => new Set());

  const isSolved = Boolean(solved) || localSolved;

  const shuffledOptions = useMemo(() => {
    const order = computeDeterministicShuffle(node.options.length, seed || node.raw);
    return order.map((idx) => node.options[idx]);
  }, [node.options, node.raw, seed]);

  const handlePick = (option: string) => {
    const result = verifyInlineBlankAnswer(node, option);
    if (result.correct) {
      setLocalSolved(true);
      setWrongSet(new Set());
      onSolved?.();
      return;
    }
    setWrongSet((prev) => {
      if (prev.has(option)) return prev;
      const next = new Set(prev);
      next.add(option);
      return next;
    });
  };

  if (isSolved) {
    return (
      <span
        className="md-inline-blank md-inline-blank--solved"
        role="status"
        aria-label={`Верный ответ: ${node.answer}`}
      >
        <InlineMathLabel text={node.answer} />
      </span>
    );
  }

  return (
    <span className="md-inline-choice" role="group" aria-label="Выберите верный вариант">
      {shuffledOptions.map((option, idx) => {
        const isWrong = wrongSet.has(option);
        return (
          <button
            key={idx}
            type="button"
            className={
              isWrong
                ? 'md-inline-choice__opt md-inline-choice__opt--wrong'
                : 'md-inline-choice__opt'
            }
            aria-pressed={isWrong ? 'true' : 'false'}
            onClick={() => handlePick(option)}
          >
            <InlineMathLabel text={option} />
          </button>
        );
      })}
      {wrongSet.size > 0 ? (
        <span className="md-inline-blank__msg" role="status">
          Пока неверно
        </span>
      ) : null}
    </span>
  );
}

/**
 * Compact Mathigon-style inline interactive widget for `[[answer]]` blanks
 * and `[[correct|wrong1|wrong2]]` inline choices.
 */
export function InlineBlank({ node, solved, onSolved, seed }: InlineBlankProps) {
  if (node.type === 'inline_choice') {
    return (
      <InlineChoicePicker
        node={node}
        solved={solved}
        onSolved={onSolved}
        seed={seed}
      />
    );
  }
  return <InlineBlankInput node={node} solved={solved} onSolved={onSolved} />;
}
