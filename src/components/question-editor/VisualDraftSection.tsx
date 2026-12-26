import { Field } from '@base-ui/react/field';
import { AppSelect } from '../AppSelect';
import { isDiagramKind } from '../../../shared/math/diagram';
import { QuestionVisualBlock } from '../../math/QuestionVisualBlock';
import {
  DIAGRAM_SPEC_LABELS,
  DIAGRAM_SPEC_PLACEHOLDERS,
  VISUAL_KIND_OPTIONS,
  previewVisualFromDraft,
} from './questionDraftModel';
import type { VisualDraft, VisualDraftKind } from './questionDraftModel';

export interface VisualDraftSectionProps {
  idPrefix: string;
  visual: VisualDraft;
  error?: string;
  variant?: 'editor' | 'bank';
  onChange: (next: VisualDraft) => void;
}

export function VisualDraftSection({
  idPrefix,
  visual,
  error,
  variant = 'editor',
  onChange,
}: VisualDraftSectionProps) {
  const isBank = variant === 'bank';
  const preview = previewVisualFromDraft(visual);
  const wrapperClass = isBank ? 'bank-visual-box' : 'editor-visual-section';
  const rowClass = isBank ? 'teacher-form-row' : 'editor-grid';
  const selectClass = isBank ? 'teacher-select' : 'editor-select';
  const specClass = isBank
    ? 'input split-comment-area bank-mono-input'
    : 'input editor-textarea editor-mono';

  const renderField = (id: string, label: string, control: React.ReactNode) =>
    isBank ? (
      <div className="field">
        <label className="field__label" htmlFor={id}>
          {label}
        </label>
        {control}
      </div>
    ) : (
      <Field.Root className="field">
        <Field.Label htmlFor={id}>{label}</Field.Label>
        {control}
      </Field.Root>
    );

  return (
    <div className={wrapperClass}>
      <div className={rowClass}>
        {renderField(
          `${idPrefix}-visual-kind`,
          isBank ? 'Иллюстрация (необязательно)' : 'Иллюстрация',
          <AppSelect
            id={`${idPrefix}-visual-kind`}
            className={selectClass}
            value={visual.kind}
            onValueChange={(nextValue) =>
              onChange({ ...visual, kind: nextValue as VisualDraftKind })
            }
            options={VISUAL_KIND_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
          />,
        )}

        {visual.kind
          ? renderField(
              `${idPrefix}-visual-caption`,
              isBank ? 'Подпись' : 'Подпись (необяз.)',
              <input
                id={`${idPrefix}-visual-caption`}
                className="input"
                type="text"
                maxLength={300}
                value={visual.caption}
                placeholder="Например: Рис. 1"
                onChange={(event) => onChange({ ...visual, caption: event.target.value })}
              />,
            )
          : null}
      </div>

      {isDiagramKind(visual.kind) ? (
        renderField(
          `${idPrefix}-visual-spec`,
          DIAGRAM_SPEC_LABELS[visual.kind],
          <textarea
            id={`${idPrefix}-visual-spec`}
            className={specClass}
            rows={4}
            value={visual.spec}
            placeholder={DIAGRAM_SPEC_PLACEHOLDERS[visual.kind]}
            onChange={(event) => onChange({ ...visual, spec: event.target.value })}
          />,
        )
      ) : visual.kind === 'image' ? (
        <div className={rowClass}>
          {renderField(
            `${idPrefix}-visual-url`,
            'URL изображения',
            <input
              id={`${idPrefix}-visual-url`}
              className="input"
              type="text"
              maxLength={1000}
              value={visual.url}
              placeholder="/uploads/diagram.png или https://..."
              onChange={(event) => onChange({ ...visual, url: event.target.value })}
            />,
          )}

          {renderField(
            `${idPrefix}-visual-alt`,
            isBank ? 'Описание alt' : 'Описание alt (необяз.)',
            <input
              id={`${idPrefix}-visual-alt`}
              className="input"
              type="text"
              maxLength={300}
              value={visual.alt}
              placeholder="Краткое описание изображения"
              onChange={(event) => onChange({ ...visual, alt: event.target.value })}
            />,
          )}
        </div>
      ) : null}

      {error ? <p className="field__error">{error}</p> : null}
      {preview ? <QuestionVisualBlock visual={preview} /> : null}
    </div>
  );
}
