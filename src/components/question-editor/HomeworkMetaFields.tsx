import { Field } from '@base-ui/react/field';
import type { HomeworkFormat } from '../../questions';
import { MAX_TITLE } from './questionDraftModel';

export interface HomeworkMetaFieldsProps {
  uid: string;
  title: string;
  description: string;
  titleError?: string;
  effectiveFormat: HomeworkFormat;
  draftsHaveOpen: boolean;
  alwaysManualReview: boolean;
  onTitleChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onSelectFormat: (format: HomeworkFormat) => void;
  onAlwaysManualReviewChange: (checked: boolean) => void;
}

export function HomeworkMetaFields({
  uid,
  title,
  description,
  titleError,
  effectiveFormat,
  draftsHaveOpen,
  alwaysManualReview,
  onTitleChange,
  onDescriptionChange,
  onSelectFormat,
  onAlwaysManualReviewChange,
}: HomeworkMetaFieldsProps) {
  return (
    <div className="editor-fields">
      <Field.Root className="field">
        <Field.Label htmlFor={`${uid}-title`}>Название работы</Field.Label>
        <input
          id={`${uid}-title`}
          className="input"
          type="text"
          maxLength={MAX_TITLE}
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
          aria-invalid={titleError ? true : undefined}
          aria-describedby={titleError ? `${uid}-title-error` : undefined}
        />
        {titleError ? (
          <p className="field__error" id={`${uid}-title-error`}>
            {titleError}
          </p>
        ) : null}
      </Field.Root>

      <Field.Root className="field">
        <Field.Label htmlFor={`${uid}-description`}>Описание</Field.Label>
        <textarea
          id={`${uid}-description`}
          className="input editor-textarea"
          value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
          rows={3}
        />
        <p className="field__hint">Необязательно. Видно перед началом работы.</p>
      </Field.Root>

      <div className="field">
        <span className="field__label">Формат работы</span>
        <div className="hw-format-picker" role="group" aria-label="Формат домашней работы">
          <button
            type="button"
            className={`hw-format-option${effectiveFormat === 'test' ? ' hw-format-option--active' : ''}`}
            aria-pressed={effectiveFormat === 'test'}
            disabled={draftsHaveOpen}
            onClick={() => onSelectFormat('test')}
          >
            <span className="hw-format-option__title">Тест</span>
            <span className="hw-format-option__desc">
              Автопроверка без фото, ученик сразу видит результат
            </span>
          </button>
          <button
            type="button"
            className={`hw-format-option${effectiveFormat === 'solution' ? ' hw-format-option--active' : ''}`}
            aria-pressed={effectiveFormat === 'solution'}
            onClick={() => onSelectFormat('solution')}
          >
            <span className="hw-format-option__title">С решением</span>
            <span className="hw-format-option__desc">
              Можно прикреплять фото, PDF и развёрнутые ответы
            </span>
          </button>
        </div>
        {draftsHaveOpen ? (
          <p className="field__hint">
            В работе есть задание с развёрнутым ответом — формат «Тест» недоступен.
          </p>
        ) : effectiveFormat === 'solution' ? (
          <label className="editor-manual-check">
            <input
              type="checkbox"
              checked={alwaysManualReview}
              onChange={(event) => onAlwaysManualReviewChange(event.target.checked)}
            />
            <span>
              Всегда отправлять на ручную проверку, даже если ученик не прикрепил фото
            </span>
          </label>
        ) : null}
      </div>
    </div>
  );
}
