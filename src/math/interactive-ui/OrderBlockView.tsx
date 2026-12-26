import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Check, RotateCcw } from 'lucide-react';
import { checkOrderSequence } from '../../../shared/math/interactive/checkVerifier.ts';
import type { ParsedOrderBlock } from '../../../shared/math/interactive/types.ts';
import { computeDeterministicShuffle } from '../../../shared/math/interactive/yamlMini.ts';
import { MathText } from '../MathText';
import { KIND_LABELS, RichMathText } from './shared';

export function OrderBlockView({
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
            {isDone ? <Check size={14} aria-hidden="true" /> : null}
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
                  <ArrowUp size={18} aria-hidden="true" />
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
                  <ArrowDown size={18} aria-hidden="true" />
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
          <RotateCcw size={15} aria-hidden="true" />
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
