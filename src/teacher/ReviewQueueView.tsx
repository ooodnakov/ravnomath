import { useMemo, useState } from 'react';
import { ChevronRight, Paperclip } from 'lucide-react';
import { formatDateTime } from '../format';
import { SUBMISSION_STATUS_LABELS } from './SplitReviewWorkbench';
import type { ReviewQueueItem, StudentSummary } from './teacherTypes';

type QueueFilter = 'pending' | 'needs_revision' | 'reviewed' | 'all';

export interface ReviewQueueViewProps {
  items: ReviewQueueItem[];
  students: StudentSummary[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenSubmission: (id: string) => void;
}

function isPendingStatus(status: ReviewQueueItem['status']): boolean {
  return status === 'submitted' || status === 'in_review';
}

export function ReviewQueueView({
  items,
  students,
  loading,
  error,
  onRetry,
  onOpenSubmission,
}: ReviewQueueViewProps) {
  const [statusFilter, setStatusFilter] = useState<QueueFilter>('pending');
  const [studentFilter, setStudentFilter] = useState<string>('');
  const [topicFilter, setTopicFilter] = useState<string>('');

  const counts = useMemo(() => {
    let pending = 0;
    let revision = 0;
    let reviewed = 0;
    for (const item of items) {
      if (isPendingStatus(item.status)) pending += 1;
      else if (item.status === 'needs_revision') revision += 1;
      else if (item.status === 'reviewed') reviewed += 1;
    }
    return { pending, revision, reviewed, all: items.length };
  }, [items]);

  const studentOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of students) {
      map.set(s.id, s.fullName);
    }
    for (const item of items) {
      if (item.studentId && !map.has(item.studentId)) {
        map.set(item.studentId, item.studentName);
      }
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru'));
  }, [students, items]);

  const topicOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      for (const topic of item.topics) {
        if (topic.trim()) set.add(topic.trim());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [items]);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (statusFilter === 'pending' && !isPendingStatus(item.status)) return false;
      if (statusFilter === 'needs_revision' && item.status !== 'needs_revision') return false;
      if (statusFilter === 'reviewed' && item.status !== 'reviewed') return false;
      if (studentFilter && item.studentId !== studentFilter) return false;
      if (topicFilter && !item.topics.includes(topicFilter)) return false;
      return true;
    });
  }, [items, statusFilter, studentFilter, topicFilter]);

  if (loading && items.length === 0) {
    return (
      <p className="muted teacher-status-note" role="status">
        Загружаем очередь проверки…
      </p>
    );
  }

  if (error && items.length === 0) {
    return (
      <div className="notice notice--error teacher-error-box" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn--secondary" onClick={onRetry}>
          Повторить
        </button>
      </div>
    );
  }

  return (
    <section className="teacher-section" aria-label="Очередь проверки работ">
      <div className="queue-controls">
        <div className="teacher-segmented" role="group" aria-label="Фильтр по статусу">
          <button
            type="button"
            className={`teacher-segmented__btn${statusFilter === 'pending' ? ' teacher-segmented__btn--active' : ''}`}
            aria-pressed={statusFilter === 'pending'}
            onClick={() => setStatusFilter('pending')}
          >
            <span>Ждут проверки</span>
            <span className="teacher-segmented__count num">{counts.pending}</span>
          </button>
          <button
            type="button"
            className={`teacher-segmented__btn${statusFilter === 'needs_revision' ? ' teacher-segmented__btn--active' : ''}`}
            aria-pressed={statusFilter === 'needs_revision'}
            onClick={() => setStatusFilter('needs_revision')}
          >
            <span>На доработке</span>
            <span className="teacher-segmented__count num">{counts.revision}</span>
          </button>
          <button
            type="button"
            className={`teacher-segmented__btn${statusFilter === 'reviewed' ? ' teacher-segmented__btn--active' : ''}`}
            aria-pressed={statusFilter === 'reviewed'}
            onClick={() => setStatusFilter('reviewed')}
          >
            <span>Проверенные</span>
            <span className="teacher-segmented__count num">{counts.reviewed}</span>
          </button>
          <button
            type="button"
            className={`teacher-segmented__btn${statusFilter === 'all' ? ' teacher-segmented__btn--active' : ''}`}
            aria-pressed={statusFilter === 'all'}
            onClick={() => setStatusFilter('all')}
          >
            <span>Все</span>
            <span className="teacher-segmented__count num">{counts.all}</span>
          </button>
        </div>

        <div className="queue-filters">
          <label className="sr-only" htmlFor="queue-student-filter">
            Фильтр по ученику
          </label>
          <select
            id="queue-student-filter"
            className="input teacher-select"
            value={studentFilter}
            onChange={(event) => setStudentFilter(event.target.value)}
          >
            <option value="">Все ученики</option>
            {studentOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>

          {topicOptions.length > 0 ? (
            <>
              <label className="sr-only" htmlFor="queue-topic-filter">
                Фильтр по теме
              </label>
              <select
                id="queue-topic-filter"
                className="input teacher-select"
                value={topicFilter}
                onChange={(event) => setTopicFilter(event.target.value)}
              >
                <option value="">Все темы</option>
                {topicOptions.map((topic) => (
                  <option key={topic} value={topic}>
                    {topic}
                  </option>
                ))}
              </select>
            </>
          ) : null}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="sheet teacher-empty-card">
          <p className="teacher-empty-card__title">
            {statusFilter === 'pending'
              ? 'Работ на проверку сейчас нет'
              : 'По выбранным фильтрам ничего не найдено'}
          </p>
          <p className="meta">
            {statusFilter === 'pending'
              ? 'Когда ученик отправит домашнюю работу, она появится в этой очереди.'
              : 'Попробуйте переключить статус или сбросить фильтр.'}
          </p>
          {(statusFilter !== 'all' || studentFilter || topicFilter) ? (
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              onClick={() => {
                setStatusFilter('all');
                setStudentFilter('');
                setTopicFilter('');
              }}
            >
              Показать все работы
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="sheet queue-list">
          {filtered.map((item) => {
            const shownScore =
              item.manualScore !== null ? item.manualScore : item.autoScore;
            return (
              <li key={item.id} className="queue-row">
                <button
                  type="button"
                  className="queue-row__btn"
                  onClick={() => onOpenSubmission(item.id)}
                >
                  <div className="queue-row__main">
                    <div className="queue-row__head">
                      <span className="queue-row__title">{item.homeworkTitle}</span>
                      <span className={`teacher-status teacher-status--${item.status}`}>
                        {SUBMISSION_STATUS_LABELS[item.status]}
                      </span>
                    </div>
                    <div className="queue-row__meta meta">
                      <span className="queue-row__student">{item.studentName}</span>
                      <span aria-hidden="true"> · </span>
                      <span>Попытка {item.attemptNo}</span>
                      {item.submittedAt ? (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>{formatDateTime(item.submittedAt)}</span>
                        </>
                      ) : null}
                      {item.attachmentCount > 0 ? (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="queue-row__files num">
                            <Paperclip size={13} aria-hidden="true" />
                            <span>{item.attachmentCount}</span>
                          </span>
                          {item.ocrStatus === 'done' ? (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="queue-row__ocr">OCR готов</span>
                            </>
                          ) : item.ocrStatus === 'processing' ? (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="queue-row__ocr">OCR…</span>
                            </>
                          ) : item.ocrStatus === 'queued' ? (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="queue-row__ocr">OCR в очереди</span>
                            </>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                    {item.topics.length > 0 ? (
                      <div className="queue-row__topics">
                        {item.topics.slice(0, 3).map((topic) => (
                          <span key={topic} className="topic-tag">
                            {topic}
                          </span>
                        ))}
                        {item.topics.length > 3 ? (
                          <span className="meta">+{item.topics.length - 3}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="queue-row__aside">
                    {shownScore !== null && item.maxScore !== null ? (
                      <span className="queue-row__score num">
                        {shownScore} / {item.maxScore}
                      </span>
                    ) : null}
                    <ChevronRight size={18} className="queue-row__arrow" aria-hidden="true" />
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
