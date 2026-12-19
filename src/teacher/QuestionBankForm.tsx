import type { FormEvent } from 'react';
import { X } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import { QuestionLeafFields } from '../components/question-editor/QuestionLeafFields';
import { VisualDraftSection } from '../components/question-editor/VisualDraftSection';
import {
  BANK_GRADES,
  BANK_SUBJECT_SUGGESTIONS,
  DIFFICULTY_LABELS,
  applyLeafDraftToBankForm,
  bankFormFromItem,
  bankFormToLeafDraft,
  buildBankQuestionPayload,
  emptyBankForm,
  parseTagsInput,
} from '../components/question-editor/bankFormModel';
import type {
  BankFormState,
  BankMatchLeftDraft,
} from '../components/question-editor/bankFormModel';
import { formatAnswer, plural } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { QuestionSolutionBlock } from '../math/QuestionVisualBlock';
import {
  LEAF_QUESTION_TYPE_LABELS,
  QUESTION_TYPE_LABELS as ALL_QUESTION_TYPE_LABELS,
  defaultSubNumber,
} from '../questions';
import type { TextbookItem } from '../types';
import { formatMathAnswerForDisplay } from './teacherFormat';
import { formatTextbookSelectLabel } from './textbookFormat';
import type { ExtendedQuestionType } from './teacherTypes';

export {
  BANK_GRADES,
  BANK_SUBJECT_SUGGESTIONS,
  DIFFICULTY_LABELS,
  bankFormFromItem,
  buildBankQuestionPayload,
  emptyBankForm,
};
export type { BankFormState, BankMatchLeftDraft };

const DIAGRAM_FENCE_RE = /```(?:plot|geometry|numberline|chart)\b/i;

export const QUESTION_TYPE_LABELS = ALL_QUESTION_TYPE_LABELS;

export interface QuestionBankFormProps {
  uid: string;
  form: BankFormState;
  textbooks?: TextbookItem[];
  error: string | null;
  saving: boolean;
  onChange: (updater: (prev: BankFormState) => BankFormState) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function QuestionBankForm({
  uid,
  form,
  textbooks = [],
  error,
  saving,
  onChange,
  onClose,
  onSubmit,
}: QuestionBankFormProps) {
  const parsedTagsPreview = form.tagsText.trim() ? parseTagsInput(form.tagsText) : null;
  const leafDraft = bankFormToLeafDraft(form);
  const textbookOptions = [
    { value: '', label: 'Без учебника' },
    ...textbooks.map((tb) => ({
      value: tb.id,
      label: formatTextbookSelectLabel(tb),
    })),
    ...(form.textbookId && !textbooks.some((tb) => tb.id === form.textbookId)
      ? [{ value: form.textbookId, label: form.textbookId }]
      : []),
  ];

  return (
    <form className="sheet teacher-panel-card teacher-form" onSubmit={onSubmit}>
      <div className="teacher-panel-card__head">
        <h3>
          {form.editingId
            ? form.isGroup
              ? 'Редактирование группы заданий'
              : 'Редактирование задания'
            : 'Новое задание в банк'}
        </h3>
        <button type="button" className="btn btn--quiet teacher-btn-sm" onClick={onClose}>
          <X size={16} aria-hidden="true" />
          <span>Закрыть</span>
        </button>
      </div>

      <datalist id={`${uid}-bank-subjects`}>
        {BANK_SUBJECT_SUGGESTIONS.map((subj) => (
          <option key={subj} value={subj} />
        ))}
      </datalist>

      <div className="teacher-form-row">
        {form.isGroup ? (
          <div className="field">
            <span className="field__label">Тип задания</span>
            <div className="bank-form-static-value">
              <span className="teacher-pill">{QUESTION_TYPE_LABELS.group}</span>
              <span className="meta num">
                {form.groupSubquestions.length}{' '}
                {plural(form.groupSubquestions.length, [
                  'подзадание',
                  'подзадания',
                  'подзаданий',
                ])}
              </span>
            </div>
          </div>
        ) : (
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-bank-type`}>
              Тип задания
            </label>
            <AppSelect
              id={`${uid}-bank-type`}
              className="teacher-select"
              value={form.type}
              onValueChange={(nextValue) =>
                onChange((prev) => ({
                  ...prev,
                  type: nextValue as ExtendedQuestionType,
                  maxPoints:
                    nextValue === 'open' && prev.maxPoints === '1' ? '2' : prev.maxPoints,
                }))
              }
              options={(Object.keys(LEAF_QUESTION_TYPE_LABELS) as ExtendedQuestionType[]).map(
                (t) => ({
                  value: t,
                  label: LEAF_QUESTION_TYPE_LABELS[t],
                }),
              )}
            />
          </div>
        )}

        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-topic`}>
            Тема
          </label>
          <input
            id={`${uid}-bank-topic`}
            className="input"
            type="text"
            list={`${uid}-topics`}
            autoComplete="off"
            value={form.topic}
            placeholder="Дроби, Уравнения…"
            onChange={(event) => onChange((prev) => ({ ...prev, topic: event.target.value }))}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-diff`}>
            Сложность
          </label>
          <AppSelect
            id={`${uid}-bank-diff`}
            className="teacher-select"
            value={String(form.difficulty)}
            onValueChange={(nextValue) =>
              onChange((prev) => ({ ...prev, difficulty: Number(nextValue) }))
            }
            options={[1, 2, 3, 4, 5].map((lvl) => ({
              value: String(lvl),
              label: DIFFICULTY_LABELS[lvl],
            }))}
          />
        </div>

        {!form.isGroup ? (
          <div className="field field--narrow">
            <label className="field__label" htmlFor={`${uid}-bank-points`}>
              Баллы
            </label>
            <input
              id={`${uid}-bank-points`}
              className="input num"
              type="number"
              min={1}
              max={100}
              value={form.maxPoints}
              onChange={(event) =>
                onChange((prev) => ({ ...prev, maxPoints: event.target.value }))
              }
            />
          </div>
        ) : null}
      </div>

      <div className="teacher-form-row">
        <div className="field field--narrow">
          <label className="field__label" htmlFor={`${uid}-bank-grade`}>
            Класс
          </label>
          <AppSelect
            id={`${uid}-bank-grade`}
            className="teacher-select"
            value={form.grade}
            onValueChange={(nextValue) => onChange((prev) => ({ ...prev, grade: nextValue }))}
            options={[
              { value: '', label: 'Не указан' },
              ...BANK_GRADES.map((g) => ({
                value: String(g),
                label: `${g} класс`,
              })),
            ]}
          />
        </div>

        <div className="field field--medium">
          <label className="field__label" htmlFor={`${uid}-bank-subject`}>
            Предмет
          </label>
          <input
            id={`${uid}-bank-subject`}
            className="input"
            type="text"
            list={`${uid}-bank-subjects`}
            autoComplete="off"
            maxLength={80}
            value={form.subject}
            placeholder="Алгебра, Геометрия…"
            onChange={(event) => onChange((prev) => ({ ...prev, subject: event.target.value }))}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-tags`}>
            Теги (через запятую)
          </label>
          <input
            id={`${uid}-bank-tags`}
            className="input"
            type="text"
            autoComplete="off"
            value={form.tagsText}
            placeholder="ОГЭ, уравнения, тренировка"
            onChange={(event) => onChange((prev) => ({ ...prev, tagsText: event.target.value }))}
          />
          {parsedTagsPreview && parsedTagsPreview.ok && parsedTagsPreview.tags.length > 0 ? (
            <div className="bank-meta-pills">
              {parsedTagsPreview.tags.map((tag) => (
                <span key={tag} className="teacher-pill">
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <div className="teacher-form-row">
        <div className="field">
          <label className="field__label" htmlFor={`${uid}-bank-textbook`}>
            Учебник (необязательно)
          </label>
          <AppSelect
            id={`${uid}-bank-textbook`}
            className="teacher-select"
            value={form.textbookId}
            onValueChange={(nextValue) =>
              onChange((prev) => ({ ...prev, textbookId: nextValue }))
            }
            options={textbookOptions}
          />
        </div>

        <div className="field field--medium">
          <label className="field__label" htmlFor={`${uid}-bank-section-ref`}>
            Раздел или параграф
          </label>
          <input
            id={`${uid}-bank-section-ref`}
            className="input"
            type="text"
            autoComplete="off"
            maxLength={200}
            value={form.sectionRef}
            placeholder="Например, Глава III, § 2"
            onChange={(event) => onChange((prev) => ({ ...prev, sectionRef: event.target.value }))}
          />
        </div>

        <div className="field field--narrow">
          <label className="field__label" htmlFor={`${uid}-bank-exercise-num`}>
            Номер задачи
          </label>
          <input
            id={`${uid}-bank-exercise-num`}
            className="input num"
            type="text"
            autoComplete="off"
            maxLength={60}
            value={form.exerciseNumber}
            placeholder="245"
            onChange={(event) =>
              onChange((prev) => ({ ...prev, exerciseNumber: event.target.value }))
            }
          />
        </div>
      </div>

      <label className="teacher-checkbox">
        <input
          type="checkbox"
          checked={form.verified}
          onChange={(event) => onChange((prev) => ({ ...prev, verified: event.target.checked }))}
        />
        <span>Проверено преподавателем</span>
      </label>

      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-prompt`}>
          {form.isGroup ? 'Общее условие группы' : 'Условие задания'}
        </label>
        <textarea
          id={`${uid}-bank-prompt`}
          className="input split-comment-area"
          rows={3}
          value={form.prompt}
          placeholder="Напишите условие, формулы заключайте в $...$…"
          onChange={(event) => onChange((prev) => ({ ...prev, prompt: event.target.value }))}
        />
        {form.prompt.trim() ? (
          <div className="annotator-preview">
            <span className="meta">Предпросмотр</span>
            {DIAGRAM_FENCE_RE.test(form.prompt) ? (
              <MathMarkdown content={form.prompt.trim()} className="teacher-md-compact" />
            ) : (
              <MathText text={form.prompt.trim()} />
            )}
          </div>
        ) : null}
      </div>

      {form.isGroup ? (
        <div className="bank-group-preview">
          <span className="field__label">
            Подзадания группы ({form.groupSubquestions.length})
          </span>
          <p className="meta">
            Состав подзаданий сохранится без изменений. Здесь можно обновить общее условие,
            иллюстрацию, разбор и метаданные группы.
          </p>
          <ol className="bank-group-preview__list">
            {form.groupSubquestions.map((sub, idx) => (
              <li key={sub.id || idx} className="bank-group-preview__item">
                <div className="bank-card__tags">
                  <span className="teacher-pill num">
                    {sub.number?.trim() || defaultSubNumber(idx)}
                  </span>
                  <span className="teacher-pill">
                    {QUESTION_TYPE_LABELS[sub.type] ?? sub.type}
                  </span>
                </div>
                <div className="bank-group-preview__prompt">
                  <MathText text={sub.prompt} />
                </div>
                {sub.answer !== undefined ? (
                  <span className="meta">
                    Ответ:{' '}
                    <MathText text={formatMathAnswerForDisplay(formatAnswer(sub.answer))} />
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <QuestionLeafFields
          draft={leafDraft}
          variant="bank"
          idPrefix={`${uid}-bank`}
          onUpdateLeaf={(updater) =>
            onChange((prev) => applyLeafDraftToBankForm(prev, updater(bankFormToLeafDraft(prev))))
          }
        />
      )}

      <VisualDraftSection
        idPrefix={`${uid}-bank`}
        visual={form.visual}
        variant="bank"
        onChange={(nextVisual) => onChange((prev) => ({ ...prev, visual: nextVisual }))}
      />

      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-solution`}>
          Пошаговое решение (необязательно)
        </label>
        <textarea
          id={`${uid}-bank-solution`}
          className="input split-comment-area"
          rows={3}
          value={form.solution}
          placeholder="Пошаговый разбор для показа ученику после проверки (поддерживаются формулы $...$)…"
          onChange={(event) => onChange((prev) => ({ ...prev, solution: event.target.value }))}
        />
        {form.solution.trim() ? <QuestionSolutionBlock solution={form.solution} /> : null}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={`${uid}-bank-hint`}>
          Подсказка ученику
        </label>
        <input
          id={`${uid}-bank-hint`}
          className="input"
          type="text"
          autoComplete="off"
          value={form.hint}
          placeholder="Необязательно…"
          onChange={(event) => onChange((prev) => ({ ...prev, hint: event.target.value }))}
        />
      </div>

      {error ? (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="teacher-form-actions">
        <button type="submit" className="btn teacher-btn-sm" disabled={saving}>
          {saving ? 'Сохраняем…' : form.editingId ? 'Сохранить изменения' : 'Добавить в банк'}
        </button>
      </div>
    </form>
  );
}
