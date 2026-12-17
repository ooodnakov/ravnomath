import { Field } from '@base-ui/react/field';
import { formatNumberSetValue, parseNumberSetInput } from '../../questions';
import { ChoiceOptionsFields, MatchingFields } from './ChoiceMatchingFields';
import { ExpressionFields, IntervalFields, OpenFields } from './FormulaAndOpenFields';
import type { LeafDraft } from './questionDraftModel';

export interface QuestionLeafFieldsProps {
  draft: LeafDraft;
  variant?: 'editor' | 'bank';
  idPrefix?: string;
  errors?: Record<string, string>;
  onUpdateLeaf: (updater: (leaf: LeafDraft) => LeafDraft) => void;
  onClearError?: (key: string) => void;
}

export function QuestionLeafFields({
  draft,
  variant = 'editor',
  idPrefix,
  errors = {},
  onUpdateLeaf,
  onClearError,
}: QuestionLeafFieldsProps) {
  const isBank = variant === 'bank';
  const prefix = idPrefix ?? draft.key;

  const patchLeaf = (patch: Partial<LeafDraft>) => {
    onUpdateLeaf((leaf) => ({ ...leaf, ...patch }));
  };

  if (draft.type === 'choice' || draft.type === 'multi_choice') {
    return (
      <ChoiceOptionsFields
        draft={draft}
        idPrefix={prefix}
        variant={variant}
        errors={errors}
        onUpdateLeaf={onUpdateLeaf}
        onClearError={onClearError}
      />
    );
  }

  if (draft.type === 'matching') {
    return (
      <MatchingFields
        draft={draft}
        idPrefix={prefix}
        variant={variant}
        errors={errors}
        onUpdateLeaf={onUpdateLeaf}
        onClearError={onClearError}
      />
    );
  }

  if (draft.type === 'interval') {
    return (
      <IntervalFields
        draft={draft}
        prefix={prefix}
        isBank={isBank}
        errors={errors}
        patchLeaf={patchLeaf}
        onClearError={onClearError}
      />
    );
  }

  if (draft.type === 'expression') {
    return (
      <ExpressionFields
        draft={draft}
        prefix={prefix}
        isBank={isBank}
        errors={errors}
        patchLeaf={patchLeaf}
        onClearError={onClearError}
      />
    );
  }

  if (draft.type === 'open') {
    return (
      <OpenFields
        draft={draft}
        prefix={prefix}
        isBank={isBank}
        errors={errors}
        patchLeaf={patchLeaf}
        onClearError={onClearError}
      />
    );
  }

  const numberError = errors[`${draft.key}.number`];
  const numberSetError = errors[`${draft.key}.numberSet`];
  const numeratorError = errors[`${draft.key}.numerator`];
  const denominatorError = errors[`${draft.key}.denominator`];

  if (draft.type === 'number') {
    if (isBank) {
      return (
        <div className="field field--medium">
          <label className="field__label" htmlFor={`${prefix}-num-ans`}>
            Правильный ответ числом
          </label>
          <input
            id={`${prefix}-num-ans`}
            className="input num"
            type="text"
            inputMode="decimal"
            value={draft.numberAnswer}
            placeholder="Например, 42…"
            onChange={(event) => patchLeaf({ numberAnswer: event.target.value })}
          />
        </div>
      );
    }

    return (
      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-number`}>Правильный ответ</Field.Label>
        <input
          id={`${prefix}-number`}
          className="input"
          type="text"
          inputMode="decimal"
          value={draft.numberAnswer}
          onChange={(event) => {
            patchLeaf({ numberAnswer: event.target.value });
            onClearError?.(`${draft.key}.number`);
          }}
          aria-invalid={numberError ? true : undefined}
        />
        {numberError ? (
          <p className="field__error">{numberError}</p>
        ) : (
          <p className="field__hint">Например, 60 или 0,35.</p>
        )}
      </Field.Root>
    );
  }

  if (draft.type === 'number_set') {
    const parsed = draft.numberSetAnswer.trim()
      ? parseNumberSetInput(draft.numberSetAnswer)
      : null;

    if (isBank) {
      return (
        <div className="field">
          <label className="field__label" htmlFor={`${prefix}-numset-ans`}>
            Правильный набор чисел
          </label>
          <input
            id={`${prefix}-numset-ans`}
            className="input num"
            type="text"
            autoComplete="off"
            value={draft.numberSetAnswer}
            placeholder="Например: -2; 5 или ±3"
            onChange={(event) => patchLeaf({ numberSetAnswer: event.target.value })}
          />
          {parsed ? (
            <div className="annotator-preview">
              <span className="meta">
                {parsed.ok
                  ? `Распознано чисел (${parsed.values.length}): ${formatNumberSetValue(parsed.values)}`
                  : parsed.error}
              </span>
            </div>
          ) : null}
        </div>
      );
    }

    return (
      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-numset`}>Набор правильных чисел</Field.Label>
        <input
          id={`${prefix}-numset`}
          className="input num"
          type="text"
          value={draft.numberSetAnswer}
          placeholder="Например: -2; 5 или ±3"
          onChange={(event) => {
            patchLeaf({ numberSetAnswer: event.target.value });
            onClearError?.(`${draft.key}.numberSet`);
          }}
          aria-invalid={numberSetError ? true : undefined}
        />
        {parsed && parsed.ok ? (
          <p className="field__hint num">
            Распознано чисел ({parsed.values.length}): {formatNumberSetValue(parsed.values)}
          </p>
        ) : numberSetError ? (
          <p className="field__error">{numberSetError}</p>
        ) : (
          <p className="field__hint">Порядок чисел при проверке не важен.</p>
        )}
      </Field.Root>
    );
  }

  if (isBank) {
    return (
      <div className="bank-fraction-row">
        <div className="field field--narrow">
          <label className="field__label" htmlFor={`${prefix}-frac-num`}>
            Числитель
          </label>
          <input
            id={`${prefix}-frac-num`}
            className="input num"
            type="text"
            inputMode="numeric"
            value={draft.numerator}
            placeholder="3…"
            onChange={(event) => patchLeaf({ numerator: event.target.value })}
          />
        </div>
        <span className="bank-fraction-slash" aria-hidden="true">
          /
        </span>
        <div className="field field--narrow">
          <label className="field__label" htmlFor={`${prefix}-frac-den`}>
            Знаменатель
          </label>
          <input
            id={`${prefix}-frac-den`}
            className="input num"
            type="text"
            inputMode="numeric"
            value={draft.denominator}
            placeholder="4…"
            onChange={(event) => patchLeaf({ denominator: event.target.value })}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="editor-fraction">
      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-numerator`}>Числитель</Field.Label>
        <input
          id={`${prefix}-numerator`}
          className="input"
          type="text"
          inputMode="numeric"
          value={draft.numerator}
          onChange={(event) => {
            patchLeaf({ numerator: event.target.value });
            onClearError?.(`${draft.key}.numerator`);
          }}
          aria-invalid={numeratorError ? true : undefined}
        />
        {numeratorError ? <p className="field__error">{numeratorError}</p> : null}
      </Field.Root>

      <span className="editor-fraction__slash" aria-hidden="true">
        /
      </span>

      <Field.Root className="field">
        <Field.Label htmlFor={`${prefix}-denominator`}>Знаменатель</Field.Label>
        <input
          id={`${prefix}-denominator`}
          className="input"
          type="text"
          inputMode="numeric"
          value={draft.denominator}
          onChange={(event) => {
            patchLeaf({ denominator: event.target.value });
            onClearError?.(`${draft.key}.denominator`);
          }}
          aria-invalid={denominatorError ? true : undefined}
        />
        {denominatorError ? <p className="field__error">{denominatorError}</p> : null}
      </Field.Root>
    </div>
  );
}
