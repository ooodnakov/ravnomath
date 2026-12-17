import { Field } from '@base-ui/react/field';
import { Plus, X } from 'lucide-react';
import { AppSelect } from '../AppSelect';
import { MathText } from '../../math/MathText';
import {
  MAX_MATCH_ITEMS,
  MAX_OPTIONS,
  MIN_MATCH_ITEMS,
  MIN_OPTIONS,
  addLeafMatchLeft,
  addLeafMatchRight,
  addLeafOption,
  patchLeafMatchLeft,
  patchLeafMatchRightText,
  patchLeafOptionText,
  removeLeafMatchLeft,
  removeLeafMatchRight,
  removeLeafOption,
  toggleLeafMultiAnswer,
} from './questionDraftModel';
import type { LeafDraft } from './questionDraftModel';

export interface ChoiceMatchingFieldsProps {
  draft: LeafDraft;
  idPrefix: string;
  variant: 'editor' | 'bank';
  errors: Record<string, string>;
  onUpdateLeaf: (updater: (leaf: LeafDraft) => LeafDraft) => void;
  onClearError?: (key: string) => void;
}

export function ChoiceOptionsFields({
  draft,
  idPrefix,
  variant,
  errors,
  onUpdateLeaf,
  onClearError,
}: ChoiceMatchingFieldsProps) {
  const isBank = variant === 'bank';
  const isMulti = draft.type === 'multi_choice';
  const selectedMulti = new Set(draft.multiAnswerIds);
  const optionsError = errors[`${draft.key}.options`];
  const answerError = errors[`${draft.key}.answer`];

  const rowClass = isBank ? 'bank-option-row' : 'editor-option';
  const checkClass = isBank ? 'bank-option-row__check' : 'editor-option__check';
  const inputWrapClass = isBank ? 'bank-option-row__input' : 'editor-option__field';
  const previewClass = isBank ? 'bank-option-row__preview' : 'editor-option__preview';
  const removeBtnClass = isBank ? 'annotator-item__delete' : 'btn btn--quiet editor-option__remove';
  const addBtnClass = isBank
    ? 'btn btn--secondary teacher-btn-sm'
    : 'btn btn--secondary editor-option__add';
  const iconSize = isBank ? 15 : 16;

  const optionRows = draft.options.map((option, optionIndex) => {
    const isChecked = selectedMulti.has(option.key);
    return (
      <div className={rowClass} key={option.key}>
        {isMulti ? (
          <label
            className={checkClass}
            title={isBank ? 'Правильный вариант' : 'Отметить как правильный вариант'}
          >
            <input
              type="checkbox"
              checked={isChecked}
              aria-label={
                isBank
                  ? `Отметить вариант ${optionIndex + 1} как правильный`
                  : `Правильный вариант ${optionIndex + 1}`
              }
              onChange={(event) => {
                const checked = event.target.checked;
                onUpdateLeaf((leaf) => toggleLeafMultiAnswer(leaf, option.key, checked));
                onClearError?.(`${draft.key}.answer`);
              }}
            />
          </label>
        ) : null}

        <div className={inputWrapClass}>
          <input
            className="input"
            type="text"
            value={option.text}
            placeholder={isBank ? `Вариант ${optionIndex + 1}…` : `Вариант ${optionIndex + 1}`}
            aria-label={`Вариант ${optionIndex + 1}`}
            onChange={(event) => {
              const text = event.target.value;
              onUpdateLeaf((leaf) => patchLeafOptionText(leaf, option.key, text));
              onClearError?.(`${draft.key}.options`);
            }}
          />
          {option.text.includes('$') ? (
            <div className={previewClass}>
              <MathText
                className={isBank ? undefined : 'editor-preview__value'}
                text={option.text}
              />
            </div>
          ) : null}
        </div>

        <button
          className={removeBtnClass}
          type="button"
          aria-label={`Удалить вариант ${optionIndex + 1}`}
          onClick={() => {
            onUpdateLeaf((leaf) => removeLeafOption(leaf, option.key));
            onClearError?.(`${draft.key}.options`);
            onClearError?.(`${draft.key}.answer`);
          }}
          disabled={draft.options.length <= MIN_OPTIONS}
        >
          <X size={iconSize} aria-hidden="true" />
        </button>
      </div>
    );
  });

  const addButton = (
    <button
      className={addBtnClass}
      type="button"
      onClick={() => onUpdateLeaf((leaf) => addLeafOption(leaf))}
      disabled={draft.options.length >= MAX_OPTIONS}
    >
      <Plus size={iconSize} aria-hidden="true" />
      {isBank ? <span>Добавить вариант</span> : 'Добавить вариант'}
    </button>
  );

  const selectOptions = draft.options.map((option, optionIndex) => ({
    value: option.key,
    label: option.text.trim() || `Вариант ${optionIndex + 1}`,
  }));

  if (isBank) {
    return (
      <div className="teacher-form">
        <span className="field__label">
          {isMulti ? 'Варианты ответа (отметьте все правильные)' : 'Варианты ответа'}
        </span>
        {optionRows}
        <div className="teacher-form-row">
          {addButton}
          {!isMulti ? (
            <div className="field">
              <label className="field__label" htmlFor={`${idPrefix}-correct-choice`}>
                Правильный вариант
              </label>
              <AppSelect
                id={`${idPrefix}-correct-choice`}
                className="teacher-select"
                value={draft.answerId}
                onValueChange={(nextValue) => {
                  onUpdateLeaf((leaf) => ({ ...leaf, answerId: nextValue }));
                  onClearError?.(`${draft.key}.answer`);
                }}
                options={selectOptions}
              />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <>
      <fieldset className="editor-options">
        <legend className="field__label">
          {isMulti ? 'Варианты ответа (отметьте все правильные)' : 'Варианты ответа'}
        </legend>
        {optionRows}
        {addButton}
        {optionsError ? <p className="field__error">{optionsError}</p> : null}
        {isMulti && answerError ? <p className="field__error">{answerError}</p> : null}
      </fieldset>

      {!isMulti ? (
        <Field.Root className="field">
          <Field.Label htmlFor={`${idPrefix}-answer`}>Правильный ответ</Field.Label>
          <AppSelect
            id={`${idPrefix}-answer`}
            className="editor-select"
            value={draft.answerId}
            onValueChange={(nextValue) => {
              onUpdateLeaf((leaf) => ({ ...leaf, answerId: nextValue }));
              onClearError?.(`${draft.key}.answer`);
            }}
            ariaInvalid={Boolean(answerError)}
            options={selectOptions}
          />
          {answerError ? <p className="field__error">{answerError}</p> : null}
        </Field.Root>
      ) : null}
    </>
  );
}

export function MatchingFields({
  draft,
  variant,
  errors,
  onUpdateLeaf,
  onClearError,
}: ChoiceMatchingFieldsProps) {
  const isBank = variant === 'bank';
  const matchingError = errors[`${draft.key}.matching`];
  const rowClass = isBank ? 'bank-option-row' : 'editor-option';
  const inputWrapClass = isBank ? 'bank-option-row__input' : 'editor-option__field';
  const matchRowClass = isBank ? 'bank-match-row' : 'editor-match-pair';
  const selectClass = isBank ? 'teacher-select' : 'editor-select';
  const removeBtnClass = isBank ? 'annotator-item__delete' : 'btn btn--quiet editor-option__remove';
  const addBtnClass = isBank
    ? 'btn btn--secondary teacher-btn-sm'
    : 'btn btn--secondary editor-option__add';
  const iconSize = isBank ? 15 : 16;

  const rightRows = draft.matchRight.map((rightItem, rIdx) => (
    <div className={rowClass} key={rightItem.key}>
      <div className={inputWrapClass}>
        <input
          className="input"
          type="text"
          value={rightItem.text}
          placeholder={isBank ? `Вариант справа ${rIdx + 1}…` : `Вариант справа ${rIdx + 1}`}
          aria-label={`Вариант справа ${rIdx + 1}`}
          onChange={(event) => {
            const text = event.target.value;
            onUpdateLeaf((leaf) => patchLeafMatchRightText(leaf, rightItem.key, text));
            onClearError?.(`${draft.key}.matching`);
          }}
        />
      </div>
      <button
        className={removeBtnClass}
        type="button"
        aria-label={`Удалить вариант справа ${rIdx + 1}`}
        disabled={draft.matchRight.length <= MIN_MATCH_ITEMS}
        onClick={() => onUpdateLeaf((leaf) => removeLeafMatchRight(leaf, rightItem.key))}
      >
        <X size={iconSize} aria-hidden="true" />
      </button>
    </div>
  ));

  const addRightBtn = (
    <button
      className={addBtnClass}
      type="button"
      disabled={draft.matchRight.length >= MAX_MATCH_ITEMS}
      onClick={() => onUpdateLeaf((leaf) => addLeafMatchRight(leaf))}
    >
      <Plus size={iconSize} aria-hidden="true" />
      {isBank ? <span>Добавить вариант справа</span> : 'Добавить вариант справа'}
    </button>
  );

  const leftRows = draft.matchLeft.map((leftItem, lIdx) => (
    <div className={matchRowClass} key={leftItem.key}>
      <input
        className="input"
        type="text"
        value={leftItem.text}
        placeholder={isBank ? `Пункт слева ${lIdx + 1}…` : `Пункт слева ${lIdx + 1}`}
        aria-label={`Пункт слева ${lIdx + 1}`}
        onChange={(event) => {
          const text = event.target.value;
          onUpdateLeaf((leaf) => patchLeafMatchLeft(leaf, leftItem.key, { text }));
          onClearError?.(`${draft.key}.matching`);
        }}
      />
      <AppSelect
        className={selectClass}
        ariaLabel={`Соответствие для пункта ${lIdx + 1}`}
        value={leftItem.rightKey}
        onValueChange={(nextValue) => {
          onUpdateLeaf((leaf) => patchLeafMatchLeft(leaf, leftItem.key, { rightKey: nextValue }));
          onClearError?.(`${draft.key}.matching`);
        }}
        options={draft.matchRight.map((r, rIdx) => ({
          value: r.key,
          label: r.text.trim() || `Вариант ${rIdx + 1}`,
        }))}
      />
      <button
        className={removeBtnClass}
        type="button"
        aria-label={`Удалить пункт слева ${lIdx + 1}`}
        disabled={draft.matchLeft.length <= MIN_MATCH_ITEMS}
        onClick={() => onUpdateLeaf((leaf) => removeLeafMatchLeft(leaf, leftItem.key))}
      >
        <X size={iconSize} aria-hidden="true" />
      </button>
    </div>
  ));

  const addLeftBtn = (
    <button
      className={addBtnClass}
      type="button"
      disabled={draft.matchLeft.length >= MAX_MATCH_ITEMS}
      onClick={() => onUpdateLeaf((leaf) => addLeafMatchLeft(leaf))}
    >
      <Plus size={iconSize} aria-hidden="true" />
      {isBank ? <span>Добавить пункт слева</span> : 'Добавить пункт слева'}
    </button>
  );

  if (isBank) {
    return (
      <div className="teacher-form">
        <span className="field__label">Варианты справа</span>
        {rightRows}
        <div>{addRightBtn}</div>
        <span className="field__label">Пункты слева и верное соответствие</span>
        {leftRows}
        <div>{addLeftBtn}</div>
      </div>
    );
  }

  return (
    <div className="editor-fields">
      <fieldset className="editor-options">
        <legend className="field__label">Варианты справа (значения)</legend>
        {rightRows}
        {addRightBtn}
      </fieldset>

      <fieldset className="editor-options">
        <legend className="field__label">Пункты слева и правильное соответствие</legend>
        {leftRows}
        {addLeftBtn}
        {matchingError ? <p className="field__error">{matchingError}</p> : null}
      </fieldset>
    </div>
  );
}
