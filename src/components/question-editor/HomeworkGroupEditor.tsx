import { Field } from '@base-ui/react/field';
import { Plus, X } from 'lucide-react';
import { AppSelect } from '../AppSelect';
import { MathText } from '../../math/MathText';
import { LEAF_QUESTION_TYPE_LABELS, defaultSubNumber } from '../../questions';
import { QuestionLeafFields } from './QuestionLeafFields';
import { VisualDraftSection } from './VisualDraftSection';
import { MAX_NUMBER, MAX_SUBQUESTIONS } from './questionDraftModel';
import type { EditorLeafType, LeafDraft, QuestionDraft } from './questionDraftModel';

export interface HomeworkGroupEditorProps {
  group: QuestionDraft;
  topicsListId: string;
  errors: Record<string, string>;
  onUpdateSubLeaf: (subKey: string, updater: (leaf: LeafDraft) => LeafDraft) => void;
  onAddSubquestion: () => void;
  onRemoveSubquestion: (subKey: string) => void;
  onClearError: (key: string) => void;
  onClearAllErrors: () => void;
}

export function HomeworkGroupEditor({
  group,
  topicsListId,
  errors,
  onUpdateSubLeaf,
  onAddSubquestion,
  onRemoveSubquestion,
  onClearError,
  onClearAllErrors,
}: HomeworkGroupEditorProps) {
  return (
    <div className="editor-subquestions">
      <p className="field__label">Подзадания</p>
      <ol className="editor-sublist">
        {group.subquestions.map((sub, subIdx) => {
          const subLabel = sub.number.trim() || defaultSubNumber(subIdx);
          const subPromptError = errors[`${sub.key}.prompt`];
          const subNumberError = errors[`${sub.key}.customNumber`];
          const patchSub = (patch: Partial<LeafDraft>) =>
            onUpdateSubLeaf(sub.key, (leaf) => ({ ...leaf, ...patch }));

          return (
            <li key={sub.key} className="editor-subcard">
              <div className="editor-subcard__head">
                <span className="editor-subcard__title num">Пункт {subLabel}</span>
                <button
                  className="btn btn--quiet editor-remove"
                  type="button"
                  onClick={() => onRemoveSubquestion(sub.key)}
                  disabled={group.subquestions.length <= 1}
                >
                  <X size={15} aria-hidden="true" />
                  Удалить
                </button>
              </div>

              <div className="editor-fields">
                <div className="editor-grid editor-grid--meta">
                  <Field.Root className="field">
                    <Field.Label htmlFor={`${sub.key}-custom-number`}>Номер пункта</Field.Label>
                    <input
                      id={`${sub.key}-custom-number`}
                      className="input num"
                      type="text"
                      maxLength={MAX_NUMBER}
                      placeholder={defaultSubNumber(subIdx)}
                      value={sub.number}
                      onChange={(event) => {
                        patchSub({ number: event.target.value });
                        onClearError(`${sub.key}.customNumber`);
                      }}
                      aria-invalid={subNumberError ? true : undefined}
                    />
                    {subNumberError ? <p className="field__error">{subNumberError}</p> : null}
                  </Field.Root>

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${sub.key}-type`}>Тип</Field.Label>
                    <AppSelect
                      id={`${sub.key}-type`}
                      className="editor-select"
                      value={sub.type}
                      onValueChange={(nextValue) => {
                        patchSub({ type: nextValue as EditorLeafType });
                        onClearAllErrors();
                      }}
                      options={(Object.keys(LEAF_QUESTION_TYPE_LABELS) as EditorLeafType[]).map(
                        (type) => ({
                          value: type,
                          label: LEAF_QUESTION_TYPE_LABELS[type],
                        }),
                      )}
                    />
                  </Field.Root>

                  <Field.Root className="field">
                    <Field.Label htmlFor={`${sub.key}-topic`}>Тема (необяз.)</Field.Label>
                    <input
                      id={`${sub.key}-topic`}
                      className="input"
                      type="text"
                      list={topicsListId}
                      autoComplete="off"
                      placeholder={group.topic.trim() || 'Наследуется от группы'}
                      value={sub.topic}
                      onChange={(event) => patchSub({ topic: event.target.value })}
                    />
                  </Field.Root>
                </div>

                <Field.Root className="field">
                  <Field.Label htmlFor={`${sub.key}-prompt`}>Условие пункта</Field.Label>
                  <textarea
                    id={`${sub.key}-prompt`}
                    className="input editor-textarea editor-textarea--short"
                    rows={2}
                    value={sub.prompt}
                    onChange={(event) => {
                      patchSub({ prompt: event.target.value });
                      onClearError(`${sub.key}.prompt`);
                    }}
                    aria-invalid={subPromptError ? true : undefined}
                  />
                  {sub.prompt.trim() ? (
                    <div className="editor-preview">
                      <span className="meta">Предпросмотр</span>
                      <MathText className="editor-preview__value" text={sub.prompt} />
                    </div>
                  ) : null}
                  {subPromptError ? <p className="field__error">{subPromptError}</p> : null}
                </Field.Root>

                <QuestionLeafFields
                  draft={sub}
                  variant="editor"
                  errors={errors}
                  onUpdateLeaf={(updater) => onUpdateSubLeaf(sub.key, updater)}
                  onClearError={onClearError}
                />

                <VisualDraftSection
                  idPrefix={sub.key}
                  visual={sub.visual}
                  error={errors[`${sub.key}.visual`]}
                  variant="editor"
                  onChange={(nextVisual) => {
                    patchSub({ visual: nextVisual });
                    onClearError(`${sub.key}.visual`);
                  }}
                />

                <Field.Root className="field">
                  <Field.Label htmlFor={`${sub.key}-solution`}>
                    Пошаговое решение (необяз.)
                  </Field.Label>
                  <textarea
                    id={`${sub.key}-solution`}
                    className="input editor-textarea editor-textarea--short"
                    rows={2}
                    placeholder="Разбор решения для показа после проверки…"
                    value={sub.solution}
                    onChange={(event) => {
                      patchSub({ solution: event.target.value });
                      onClearError(`${sub.key}.solution`);
                    }}
                  />
                  {errors[`${sub.key}.solution`] ? (
                    <p className="field__error">{errors[`${sub.key}.solution`]}</p>
                  ) : null}
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label htmlFor={`${sub.key}-hint`}>Подсказка к пункту</Field.Label>
                  <input
                    id={`${sub.key}-hint`}
                    className="input"
                    type="text"
                    placeholder="Необязательно"
                    value={sub.hint}
                    onChange={(event) => patchSub({ hint: event.target.value })}
                  />
                </Field.Root>
              </div>
            </li>
          );
        })}
      </ol>

      <button
        className="btn btn--secondary"
        type="button"
        onClick={onAddSubquestion}
        disabled={group.subquestions.length >= MAX_SUBQUESTIONS}
      >
        <Plus size={16} aria-hidden="true" />
        Добавить подзадание
      </button>
    </div>
  );
}
