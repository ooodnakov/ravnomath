import { useEffect, useMemo, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { ChevronRight, Paperclip, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { AppSelect } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { formatDateTime } from '../format';
import { SUBMISSION_STATUS_LABELS } from './teacherFormat';
import { deleteTeacherSubmission } from './teacherApi';
import type { ReviewQueueItem, StudentSummary } from './teacherTypes';

type QueueFilter = 'pending' | 'needs_revision' | 'reviewed' | 'all';

const ALLOWED_QUEUE_FILTERS: ReadonlySet<QueueFilter> = new Set([
  'pending',
  'needs_revision',
  'reviewed',
  'all',
]);

function readQueueFiltersFromLocation(): {
  status: QueueFilter;
  student: string;
  topic: string;
} {
  if (typeof window === 'undefined') {
    return { status: 'pending', student: '', topic: '' };
  }
  const params = new URLSearchParams(window.location.search);
  const rawStatus = params.get('status')?.trim() ?? '';
  const status: QueueFilter = ALLOWED_QUEUE_FILTERS.has(rawStatus as QueueFilter)
    ? (rawStatus as QueueFilter)
    : 'pending';
  const rawStudent = params.get('student')?.trim() ?? '';
  const student = rawStudent.length <= 128 ? rawStudent : '';
  const rawTopic = params.get('topic')?.trim() ?? '';
  const topic = rawTopic.length <= 160 ? rawTopic : '';
  return { status, student, topic };
}

export interface ReviewQueueViewProps {
  items: ReviewQueueItem[];
  students: StudentSummary[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenSubmission: (id: string) => void;
  onSubmissionDeleted?: (id: string) => void;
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
  onSubmissionDeleted,
}: ReviewQueueViewProps) {
  const [initialFilters] = useState(readQueueFiltersFromLocation);
  const [statusFilter, setStatusFilter] = useState<QueueFilter>(initialFilters.status);
  const [studentFilter, setStudentFilter] = useState<string>(initialFilters.student);
  const [topicFilter, setTopicFilter] = useState<string>(initialFilters.topic);
  const [pendingDelete, setPendingDelete] = useState<ReviewQueueItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteTeacherSubmission(pendingDelete.id);
      const deletedId = pendingDelete.id;
      setPendingDelete(null);
      showToast({ title: 'Ответы удалены', type: 'success', timeout: 3000 });
      onSubmissionDeleted?.(deletedId);
    } catch (err) {
      showToast({
        title: 'Не получилось удалить ответы',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setDeleting(false);
    }
  };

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

  useEffect(() => {
    if (loading || error) return;
    if (studentFilter && !studentOptions.some(([id]) => id === studentFilter)) {
      setStudentFilter('');
    }
    if (topicFilter && !topicOptions.includes(topicFilter)) {
      setTopicFilter('');
    }
  }, [loading, error, studentFilter, studentOptions, topicFilter, topicOptions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (statusFilter === 'pending') {
      url.searchParams.delete('status');
    } else {
      url.searchParams.set('status', statusFilter);
    }
    if (studentFilter) {
      url.searchParams.set('student', studentFilter);
    } else {
      url.searchParams.delete('student');
    }
    if (topicFilter) {
      url.searchParams.set('topic', topicFilter);
    } else {
      url.searchParams.delete('topic');
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [statusFilter, studentFilter, topicFilter]);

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
          <AppSelect
            id="queue-student-filter"
            className="teacher-select"
            value={studentFilter}
            onValueChange={setStudentFilter}
            options={[
              { value: '', label: 'Все ученики' },
              ...studentOptions.map(([id, name]) => ({
                value: id,
                label: name,
              })),
            ]}
          />

          {topicOptions.length > 0 ? (
            <>
              <label className="sr-only" htmlFor="queue-topic-filter">
                Фильтр по теме
              </label>
              <AppSelect
                id="queue-topic-filter"
                className="teacher-select"
                value={topicFilter}
                onValueChange={setTopicFilter}
                options={[
                  { value: '', label: 'Все темы' },
                  ...topicOptions.map((topic) => ({
                    value: topic,
                    label: topic,
                  })),
                ]}
              />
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
                      <span>Попытка {item.attemptNo}</span>
                      {item.submittedAt ? (
                        <span>{formatDateTime(item.submittedAt)}</span>
                      ) : null}
                      {item.attachmentCount > 0 ? (
                        <>
                          <span className="queue-row__files num">
                            <Paperclip size={13} aria-hidden="true" />
                            <span>{item.attachmentCount}</span>
                          </span>
                          {item.ocrStatus === 'done' ? (
                            <span className="queue-row__ocr">OCR готов</span>
                          ) : item.ocrStatus === 'processing' ? (
                            <span className="queue-row__ocr">OCR…</span>
                          ) : item.ocrStatus === 'queued' ? (
                            <span className="queue-row__ocr">OCR в очереди</span>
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

                <div className="queue-row__actions">
                  <button
                    type="button"
                    className="annotator-item__delete"
                    aria-label={`Удалить ответы ученика ${item.studentName} по работе ${item.homeworkTitle}, попытка ${item.attemptNo}`}
                    title="Удалить ответы"
                    onClick={() => setPendingDelete(item)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              Удалить ответы ученика?
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {pendingDelete
                ? `Ответы ученика ${pendingDelete.studentName} по работе «${pendingDelete.homeworkTitle}» (попытка ${pendingDelete.attemptNo}), выставленные оценки, комментарии и загруженные фото будут удалены без возможности восстановления.`
                : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </section>
  );
}
