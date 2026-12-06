import type { RefObject } from 'react';
import { Trash2 } from 'lucide-react';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import type { PendingDraft } from './annotatorMath';
import type { PhotoAnnotation } from './teacherTypes';

export interface AnnotatorNotesPanelProps {
  attachmentId: string;
  annotations: PhotoAnnotation[];
  selectedAnnId: string | null;
  pendingDraft: PendingDraft | null;
  draftComment: string;
  color: string;
  nextNumber: number;
  savingDraft: boolean;
  deletingAnnId: string | null;
  commentInputRef: RefObject<HTMLTextAreaElement | null>;
  onDraftCommentChange: (value: string) => void;
  onCancelDraft: () => void;
  onSaveDraft: () => void;
  onSelectAnnotation: (annotationId: string) => void;
  onDeleteAnnotation: (annotationId: string) => void;
}

export function AnnotatorNotesPanel({
  attachmentId,
  annotations,
  selectedAnnId,
  pendingDraft,
  draftComment,
  color,
  nextNumber,
  savingDraft,
  deletingAnnId,
  commentInputRef,
  onDraftCommentChange,
  onCancelDraft,
  onSaveDraft,
  onSelectAnnotation,
  onDeleteAnnotation,
}: AnnotatorNotesPanelProps) {
  return (
    <>
      {pendingDraft ? (
        <div className="annotator-composer">
          <div className="annotator-composer__head">
            <span
              className="annotator-num-badge num"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            >
              {nextNumber}
            </span>
            <span className="annotator-composer__title">
              {pendingDraft.kind === 'pin' ? 'Новый пин на фото' : 'Новая рамка на фото'}
            </span>
          </div>

          <label className="sr-only" htmlFor={`ann-comment-${attachmentId}`}>
            Комментарий к пометке
          </label>
          <textarea
            ref={commentInputRef}
            id={`ann-comment-${attachmentId}`}
            className="input annotator-composer__input"
            rows={2}
            value={draftComment}
            placeholder="Поясните ошибку или шаг решения, можно писать формулы в $...$…"
            onChange={(event) => onDraftCommentChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onCancelDraft();
                return;
              }
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                onSaveDraft();
              }
            }}
          />

          {draftComment.trim() ? (
            <div className="annotator-preview">
              <span className="meta">Предпросмотр</span>
              <MathText text={draftComment.trim()} />
            </div>
          ) : null}

          <div className="annotator-composer__actions">
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              onClick={onCancelDraft}
              disabled={savingDraft}
            >
              Отмена
            </button>
            <button
              type="button"
              className="btn teacher-btn-sm"
              onClick={onSaveDraft}
              disabled={savingDraft}
            >
              {savingDraft ? 'Сохраняем…' : 'Сохранить пометку'}
            </button>
          </div>
        </div>
      ) : null}

      {annotations.length > 0 ? (
        <ul className="annotator-list" aria-label="Список пометок на фото">
          {annotations.map((ann, idx) => {
            const isSelected = ann.id === selectedAnnId;
            return (
              <li
                key={ann.id}
                className={`annotator-item${isSelected ? ' annotator-item--selected' : ''}`}
              >
                <button
                  type="button"
                  className="annotator-item__main"
                  onClick={() => onSelectAnnotation(ann.id)}
                >
                  <span
                    className="annotator-num-badge num"
                    style={{ backgroundColor: ann.color || '#1f4fd8' }}
                  >
                    {idx + 1}
                  </span>
                  <div className="annotator-item__body">
                    <span className="annotator-item__kind meta">
                      {ann.kind === 'rect' ? 'Рамка' : 'Пин'}
                    </span>
                    <div className="annotator-item__text">
                      {ann.commentMd.trim() ? (
                        <MathMarkdown content={ann.commentMd} className="teacher-md-compact" />
                      ) : (
                        <span className="muted">Без комментария</span>
                      )}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  className="annotator-item__delete"
                  aria-label={`Удалить пометку ${idx + 1}`}
                  disabled={deletingAnnId === ann.id}
                  onClick={() => onDeleteAnnotation(ann.id)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}
