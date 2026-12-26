import { useMemo, useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import type { ParsedMatchBlock } from '../../../shared/math/interactive/types.ts';
import { computeDeterministicShuffle } from '../../../shared/math/interactive/yamlMini.ts';
import { MathText } from '../MathText';
import { KIND_LABELS, RichMathText } from './shared';

export function MatchBlockView({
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
            {isDone ? <Check size={14} aria-hidden="true" /> : null}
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
            <RotateCcw size={15} aria-hidden="true" />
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
