import { useRef } from 'react';
import { Field } from '@base-ui/react/field';
import { expressionToLatex, parseExpression } from '../../../shared/math/expression';
import { formatIntervalLatex, parseIntervalSet } from '../../../shared/math/interval';
import { MathMarkdown } from '../../math/MathMarkdown';
import { MathFormula, MathText } from '../../math/MathText';
import { INTERVAL_KEYS } from './questionDraftModel';
import type { LeafDraft } from './questionDraftModel';

export interface FormulaOpenFieldsProps {
  draft: LeafDraft;
  prefix: string;
  isBank: boolean;
  errors: Record<string, string>;
  patchLeaf: (patch: Partial<LeafDraft>) => void;
  onClearError?: (key: string) => void;
}

export function IntervalFields({
  draft,
  prefix,
  isBank,
  errors,
  patchLeaf,
  onClearError,
}: FormulaOpenFieldsProps) {
  const intervalInputRef = useRef<HTMLInputElement | null>(null);
  const intervalError = errors[`${draft.key}.interval`];
  const parsed = draft.intervalAnswer.trim()
    ? parseIntervalSet(draft.intervalAnswer.trim())
    : null;

  const insertIntervalToken = (token: string) => {
    const el = intervalInputRef.current;
    const currentVal = draft.intervalAnswer;
    const start =
      el && typeof el.selectionStart === 'number' ? el.selectionStart : currentVal.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const nextValue = `${currentVal.slice(0, start)}${token}${currentVal.slice(end)}`;
    const nextCaret = start + token.length;
    patchLeaf({ intervalAnswer: nextValue });
    onClearError?.(`${draft.key}.interval`);
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(nextCaret, nextCaret);
      });
    }
  };

  if (isBank) {
    return (
      <div className="teacher-form">
        <div className="field">
          <label className="field__label" htmlFor={`${prefix}-interval-ans`}>
            Правильный числовой промежуток
          </label>
          <input
            ref={intervalInputRef}
            id={`${prefix}-interval-ans`}
            className="input"
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={draft.intervalAnswer}
            placeholder="Например: (-∞; 2] ∪ (4; +∞)"
            onChange={(event) => patchLeaf({ intervalAnswer: event.target.value })}
          />
          <div className="bank-interval-keys" role="toolbar" aria-label="Символы промежутка">
            {INTERVAL_KEYS.map((key) => (
              <button
                key={key.label}
                type="button"
                className="bank-interval-key"
                aria-label={key.aria}
                title={key.aria}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertIntervalToken(key.insert)}
              >
                {key.label}
              </button>
            ))}
          </div>
          {parsed ? (
            <div className="annotator-preview">
              {parsed.ok ? (
                <>
                  <span className="meta">Предпросмотр</span>
                  <MathFormula value={formatIntervalLatex(parsed)} />
                </>
              ) : (
                <span className="meta">{parsed.error}</span>
              )}
            </div>
          ) : null}
        </div>

        <div className="field field--medium">
          <label className="field__label" htmlFor={`${prefix}-interval-placeholder`}>
            Пример ввода для ученика
          </label>
          <input
            id={`${prefix}-interval-placeholder`}
            className="input"
            type="text"
            autoComplete="off"
            maxLength={160}
            value={draft.intervalPlaceholder}
            placeholder="Необязательно. Например: (-∞; 5]"
            onChange={(event) => patchLeaf({ intervalPlaceholder: event.target.value })}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="editor-grid">
      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-interval`}>Эталонный промежуток</Field.Label>
        <input
          id={`${prefix}-interval`}
          className="input"
          type="text"
          value={draft.intervalAnswer}
          placeholder="Например: (-∞; 2] ∪ (4; +∞)"
          onChange={(event) => {
            patchLeaf({ intervalAnswer: event.target.value });
            onClearError?.(`${draft.key}.interval`);
          }}
          aria-invalid={intervalError ? true : undefined}
        />
        {parsed ? (
          parsed.ok ? (
            <div className="editor-preview">
              <span className="meta">Запись</span>
              <MathFormula value={formatIntervalLatex(parsed)} />
            </div>
          ) : (
            <p className="field__error">{parsed.error}</p>
          )
        ) : intervalError ? (
          <p className="field__error">{intervalError}</p>
        ) : null}
      </Field.Root>

      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-iv-placeholder`}>Пример ввода</Field.Label>
        <input
          id={`${prefix}-iv-placeholder`}
          className="input"
          type="text"
          maxLength={160}
          value={draft.intervalPlaceholder}
          placeholder="Необязательно"
          onChange={(event) => patchLeaf({ intervalPlaceholder: event.target.value })}
        />
      </Field.Root>
    </div>
  );
}

export function ExpressionFields({
  draft,
  prefix,
  isBank,
  errors,
  patchLeaf,
  onClearError,
}: FormulaOpenFieldsProps) {
  const expressionError = errors[`${draft.key}.expression`];

  if (isBank) {
    const trimmedExpr = draft.expressionAnswer.trim();
    const parsed = trimmedExpr ? parseExpression(trimmedExpr) : null;
    return (
      <div className="teacher-form">
        <div className="field">
          <label className="field__label" htmlFor={`${prefix}-expr-ans`}>
            Правильное алгебраическое выражение
          </label>
          <input
            id={`${prefix}-expr-ans`}
            className="input"
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={draft.expressionAnswer}
            placeholder="Например, 2(x + 2) или x^2 - 1…"
            onChange={(event) => patchLeaf({ expressionAnswer: event.target.value })}
          />
          {parsed ? (
            <div className="annotator-preview">
              <span className="meta">
                {parsed.ok
                  ? parsed.variables.length > 0
                    ? `Предпросмотр · переменные: ${parsed.variables.join(', ')}`
                    : 'Предпросмотр · числовое выражение'
                  : parsed.error}
              </span>
              <MathFormula value={expressionToLatex(trimmedExpr)} />
            </div>
          ) : null}
        </div>

        <div className="field field--medium">
          <label className="field__label" htmlFor={`${prefix}-expr-placeholder`}>
            Пример ввода для ученика
          </label>
          <input
            id={`${prefix}-expr-placeholder`}
            className="input"
            type="text"
            autoComplete="off"
            value={draft.expressionPlaceholder}
            placeholder="Необязательно. Например: 2(x + 2)"
            onChange={(event) => patchLeaf({ expressionPlaceholder: event.target.value })}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="editor-grid">
      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-expr`}>Эталонное выражение</Field.Label>
        <input
          id={`${prefix}-expr`}
          className="input"
          type="text"
          value={draft.expressionAnswer}
          placeholder="Например: 5x + 6"
          onChange={(event) => {
            patchLeaf({ expressionAnswer: event.target.value });
            onClearError?.(`${draft.key}.expression`);
          }}
          aria-invalid={expressionError ? true : undefined}
        />
        {expressionError ? <p className="field__error">{expressionError}</p> : null}
      </Field.Root>

      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-vars`}>Переменные</Field.Label>
        <input
          id={`${prefix}-vars`}
          className="input"
          type="text"
          value={draft.variablesText}
          placeholder="x, y"
          onChange={(event) => patchLeaf({ variablesText: event.target.value })}
        />
      </Field.Root>
    </div>
  );
}

export function OpenFields({
  draft,
  prefix,
  isBank,
  errors,
  patchLeaf,
  onClearError,
}: FormulaOpenFieldsProps) {
  const maxPointsError = errors[`${draft.key}.maxPoints`];

  if (isBank) {
    return (
      <div className="teacher-form">
        <div className="field">
          <label className="field__label" htmlFor={`${prefix}-open-ans`}>
            Эталонный ответ
          </label>
          <textarea
            id={`${prefix}-open-ans`}
            className="input split-comment-area"
            rows={2}
            value={draft.openAnswer}
            placeholder="Необязательно. Краткий ответ или решение в $...$…"
            onChange={(event) => patchLeaf({ openAnswer: event.target.value })}
          />
          {draft.openAnswer.trim() ? (
            <div className="annotator-preview">
              <span className="meta">Предпросмотр</span>
              <MathText text={draft.openAnswer.trim()} />
            </div>
          ) : null}
        </div>

        <div className="field">
          <label className="field__label" htmlFor={`${prefix}-open-rubric`}>
            Критерии проверки (рубрика)
          </label>
          <textarea
            id={`${prefix}-open-rubric`}
            className="input split-comment-area"
            rows={3}
            value={draft.rubric}
            placeholder="Например, 1 балл за верный ход, 2 балла за полный обоснованный ответ…"
            onChange={(event) => patchLeaf({ rubric: event.target.value })}
          />
          {draft.rubric.trim() ? (
            <div className="annotator-preview">
              <span className="meta">Предпросмотр</span>
              <MathMarkdown content={draft.rubric.trim()} className="teacher-md-compact" />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="editor-fields">
      <div className="editor-grid">
        <Field.Root className="field">
          <Field.Label htmlFor={`${prefix}-open-ans`}>Эталонный ответ</Field.Label>
          <textarea
            id={`${prefix}-open-ans`}
            className="input editor-textarea editor-textarea--short"
            rows={2}
            value={draft.openAnswer}
            onChange={(event) => patchLeaf({ openAnswer: event.target.value })}
          />
          <p className="field__hint">Необязательно. Виден преподавателю и после проверки.</p>
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${prefix}-maxpts`}>Максимум баллов</Field.Label>
          <input
            id={`${prefix}-maxpts`}
            className="input"
            type="text"
            inputMode="numeric"
            placeholder="2"
            value={draft.maxPoints}
            onChange={(event) => {
              patchLeaf({ maxPoints: event.target.value });
              onClearError?.(`${draft.key}.maxPoints`);
            }}
            aria-invalid={maxPointsError ? true : undefined}
          />
          {maxPointsError ? <p className="field__error">{maxPointsError}</p> : null}
        </Field.Root>
      </div>

      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-rubric`}>Критерии проверки</Field.Label>
        <textarea
          id={`${prefix}-rubric`}
          className="input editor-textarea editor-textarea--short"
          rows={2}
          value={draft.rubric}
          onChange={(event) => patchLeaf({ rubric: event.target.value })}
        />
        <p className="field__hint">Необязательно. Видны только преподавателю.</p>
      </Field.Root>
    </div>
  );
}
