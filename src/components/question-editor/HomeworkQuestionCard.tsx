import { Field } from '@base-ui/react/field';
import { X } from 'lucide-react';
import { AppSelect } from '../AppSelect';
import { MathText } from '../../math/MathText';
import { QuestionSolutionBlock } from '../../math/QuestionVisualBlock';
import { QUESTION_TYPE_LABELS } from '../../questions';
import { HomeworkGroupEditor } from './HomeworkGroupEditor';
import { QuestionLeafFields } from './QuestionLeafFields';
import { VisualDraftSection } from './VisualDraftSection';
import { MAX_NUMBER, createLeafDraft } from './questionDraftModel';
import type { EditorQuestionType, LeafDraft, QuestionDraft } from './questionDraftModel';

export interface HomeworkQuestionCardProps {
  draft: QuestionDraft;
  index: number;
  canRemove: boolean;
  topicsListId: string;
  errors: Record<string, string>;
  onUpdateDraft: (patch: Partial<QuestionDraft>) => void;
  onUpdateLeaf: (updater: (leaf: LeafDraft) => LeafDraft) => void;
  onUpdateSubLeaf: (subKey: string, updater: (leaf: LeafDraft) => LeafDraft) => void;
  onAddSubquestion: () => void;
  onRemoveSubquestion: (subKey: string) => void;
  onRemoveQuestion: () => void;
  onClearError: (key: string) => void;
  onClearAllErrors: () => void;
}

export function HomeworkQuestionCard({
  draft,
  index,
  canRemove,
  topicsListId,
  errors,
  onUpdateDraft,
  onUpdateLeaf,
  onUpdateSubLeaf,
  onAddSubquestion,
  onRemoveSubquestion,
  onRemoveQuestion,
  onClearError,
  onClearAllErrors,
}: HomeworkQuestionCardProps) {
  const promptError = errors[`${draft.key}.prompt`];
  const customNumberError = errors[`${draft.key}.customNumber`];
  const headingNumber = draft.number.trim() || String(index + 1);

  return (
    <li className="editor-question">
      <div className="editor-question__head">
        <h3 className="editor-question__title num">
          {draft.type === 'group' ? `Группа ${headingNumber}` : `Задание ${headingNumber}`}
        </h3>
        <button
          className="btn btn--quiet editor-remove"
          type="button"
          onClick={onRemoveQuestion}
          disabled={!canRemove}
        >
          <X size={16} aria-hidden="true" />
          Удалить
        </button>
      </div>

      <div className="editor-fields">
        <div className="editor-grid editor-grid--meta">
          <Field.Root className="field">
            <Field.Label htmlFor={`${draft.key}-custom-number`}>Номер</Field.Label>
            <input
              id={`${draft.key}-custom-number`}
              className="input num"
              type="text"
              maxLength={MAX_NUMBER}
              placeholder={String(index + 1)}
              value={draft.number}
              onChange={(event) => {
                onUpdateDraft({ number: event.target.value });
                onClearError(`${draft.key}.customNumber`);
              }}
              aria-invalid={customNumberError ? true : undefined}
            />
            {customNumberError ? <p className="field__error">{customNumberError}</p> : null}
          </Field.Root>

          <Field.Root className="field">
            <Field.Label htmlFor={`${draft.key}-type`}>Тип задания</Field.Label>
            <AppSelect
              id={`${draft.key}-type`}
              className="editor-select"
              value={draft.type}
              onValueChange={(nextValue) => {
                const nextType = nextValue as EditorQuestionType;
                onUpdateDraft({
                  type: nextType,
                  ...(nextType === 'group' && draft.subquestions.length === 0
                    ? { subquestions: [createLeafDraft('number')] }
                    : {}),
                });
                onClearAllErrors();
              }}
              options={(Object.keys(QUESTION_TYPE_LABELS) as EditorQuestionType[]).map((type) => ({
                value: type,
                label: QUESTION_TYPE_LABELS[type],
              }))}
            />
          </Field.Root>

          <Field.Root className="field">
            <Field.Label htmlFor={`${draft.key}-topic`}>Тема</Field.Label>
            <input
              id={`${draft.key}-topic`}
              className="input"
              type="text"
              list={topicsListId}
              autoComplete="off"
              value={draft.topic}
              onChange={(event) => onUpdateDraft({ topic: event.target.value })}
            />
          </Field.Root>
        </div>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-prompt`}>
            {draft.type === 'group' ? 'Общее условие' : 'Условие'}
          </Field.Label>
          <textarea
            id={`${draft.key}-prompt`}
            className="input editor-textarea"
            value={draft.prompt}
            onChange={(event) => {
              onUpdateDraft({ prompt: event.target.value });
              onClearError(`${draft.key}.prompt`);
            }}
            aria-invalid={promptError ? true : undefined}
            aria-describedby={promptError ? `${draft.key}-prompt-error` : undefined}
            rows={2}
          />
          <p className="field__hint">
            Формулы пишите в <code>$...$</code>, например <MathText text={'$\\frac{1}{2}$'} />.
          </p>
          {draft.prompt.trim() ? (
            <div className="editor-preview">
              <span className="meta">Предпросмотр</span>
              <MathText className="editor-preview__value" text={draft.prompt} />
            </div>
          ) : null}
          {promptError ? (
            <p className="field__error" id={`${draft.key}-prompt-error`}>
              {promptError}
            </p>
          ) : null}
        </Field.Root>

        <VisualDraftSection
          idPrefix={draft.key}
          visual={draft.visual}
          error={errors[`${draft.key}.visual`]}
          variant="editor"
          onChange={(nextVisual) => {
            onUpdateDraft({ visual: nextVisual });
            onClearError(`${draft.key}.visual`);
          }}
        />

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-solution`}>
            Пошаговое решение (необязательно)
          </Field.Label>
          <textarea
            id={`${draft.key}-solution`}
            className="input editor-textarea editor-textarea--short"
            value={draft.solution}
            placeholder="Разбор решения для показа после проверки…"
            onChange={(event) => {
              onUpdateDraft({ solution: event.target.value });
              onClearError(`${draft.key}.solution`);
            }}
            rows={2}
          />
          {errors[`${draft.key}.solution`] ? (
            <p className="field__error">{errors[`${draft.key}.solution`]}</p>
          ) : null}
          {draft.solution.trim() ? <QuestionSolutionBlock solution={draft.solution} /> : null}
        </Field.Root>

        <Field.Root className="field">
          <Field.Label htmlFor={`${draft.key}-hint`}>Подсказка</Field.Label>
          <textarea
            id={`${draft.key}-hint`}
            className="input editor-textarea editor-textarea--short"
            value={draft.hint}
            onChange={(event) => onUpdateDraft({ hint: event.target.value })}
            rows={2}
          />
          <p className="field__hint">Необязательно.</p>
          {draft.hint.trim() ? (
            <div className="editor-preview">
              <span className="meta">Предпросмотр</span>
              <MathText className="editor-preview__value" text={draft.hint} />
            </div>
          ) : null}
        </Field.Root>

        {draft.type === 'group' ? (
          <HomeworkGroupEditor
            group={draft}
            topicsListId={topicsListId}
            errors={errors}
            onUpdateSubLeaf={onUpdateSubLeaf}
            onAddSubquestion={onAddSubquestion}
            onRemoveSubquestion={onRemoveSubquestion}
            onClearError={onClearError}
            onClearAllErrors={onClearAllErrors}
          />
        ) : (
          <QuestionLeafFields
            draft={{ ...draft, type: draft.type }}
            variant="editor"
            errors={errors}
            onUpdateLeaf={onUpdateLeaf}
            onClearError={onClearError}
          />
        )}
      </div>
    </li>
  );
}
