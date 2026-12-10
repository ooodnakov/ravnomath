import type { MouseEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import { formatDate, questionCountLabel } from '../format';
import { isPlainLeftClick } from '../navigation';
import {
  HOMEWORK_FORMAT_LABELS,
  countGradableQuestions,
  resolveHomeworkFormat,
} from '../questions';
import type { Homework } from '../types';

export interface HomeworkCatalogProps {
  status: 'loading' | 'error' | 'ready';
  homeworks: Homework[];
  error: string;
  onRetry: () => void;
  onOpen: (homework: Homework) => void;
  draftIds?: ReadonlySet<string>;
  embedded?: boolean;
}

export function HomeworkCatalog({
  status,
  homeworks,
  error,
  onRetry,
  onOpen,
  draftIds,
  embedded = false,
}: HomeworkCatalogProps) {
  const handleRowClick = (homework: Homework) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onOpen(homework);
  };

  const content = (
    <div className="wrap">
      <header className="student-intro">
        <h1>Домашние работы</h1>
        <p className="student-lead">
          Решай в своём темпе. Черновик сохраняется на этом устройстве.
        </p>
      </header>

      {status === 'loading' ? (
        <p className="notice" role="status" aria-live="polite">
          Загружаем задания…
        </p>
      ) : null}

      {status === 'error' ? (
        <div className="notice notice--error student-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet student-error__action"
            onClick={onRetry}
          >
            Повторить
          </button>
        </div>
      ) : null}

      {status === 'ready' && homeworks.length === 0 ? (
        <div className="sheet student-empty">
          <p className="student-empty__title">Пока нет домашних работ</p>
          <p className="meta">Преподаватель опубликует их здесь.</p>
        </div>
      ) : null}

      {status === 'ready' && homeworks.length > 0 ? (
        <div className="hw-list">
          {homeworks.map((homework, index) => {
            const date = formatDate(homework.createdAt);
            const hasDraft = draftIds ? draftIds.has(homework.id) : false;
            const format = resolveHomeworkFormat({
              gradingMode: homework.gradingMode,
              allowAttachments: homework.allowAttachments,
              questions: homework.questions,
            });
            return (
              <a
                key={homework.id}
                href={`/homework/${encodeURIComponent(homework.id)}`}
                className="hw-row"
                onClick={handleRowClick(homework)}
              >
                <span className="hw-row__index num" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="hw-row__body">
                  <span className="hw-row__title">{homework.title}</span>
                  <span className="hw-row__meta meta num">
                    <span
                      className={`hw-format-tag${format === 'test' ? ' hw-format-tag--test' : ''}`}
                    >
                      {HOMEWORK_FORMAT_LABELS[format]}
                    </span>
                    <span>
                      {questionCountLabel(countGradableQuestions(homework.questions))}
                      {date ? `, ${date}` : ''}
                    </span>
                    {hasDraft ? (
                      <span className="hw-row__draft">
                        <span className="hw-row__draft-dot" aria-hidden="true" />
                        <span>Черновик</span>
                      </span>
                    ) : null}
                  </span>
                </span>
                <ChevronRight className="hw-row__chevron" size={20} aria-hidden="true" />
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );

  if (embedded) {
    return <div className="page page-enter student-catalog--embedded">{content}</div>;
  }

  return (
    <div className="student-app">
      <AppHeader activeSection="homeworks" />
      <main className="page page-enter">{content}</main>
    </div>
  );
}
