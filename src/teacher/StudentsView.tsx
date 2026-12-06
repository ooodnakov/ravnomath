import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Search, UserPlus } from 'lucide-react';
import { plural } from '../format';
import { fetchStudentMastery } from './teacherApi';
import type { ReviewQueueItem, StudentSummary, TopicMasteryItem } from './teacherTypes';

export interface StudentsViewProps {
  students: StudentSummary[];
  queueItems: ReviewQueueItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelectStudent: (studentId: string) => void;
  onGoToInvites: () => void;
}

export function StudentsView({
  students,
  queueItems,
  loading,
  error,
  onRetry,
  onSelectStudent,
  onGoToInvites,
}: StudentsViewProps) {
  const [query, setQuery] = useState('');
  const [masteryByStudent, setMasteryByStudent] = useState<Record<string, TopicMasteryItem[]>>({});

  useEffect(() => {
    if (students.length === 0) return;
    const controller = new AbortController();
    const subset = students.slice(0, 20);

    void Promise.allSettled(
      subset.map(async (student) => {
        const topics = await fetchStudentMastery(student.id, controller.signal);
        return [student.id, topics] as const;
      }),
    ).then((results) => {
      if (controller.signal.aborted) return;
      const next: Record<string, TopicMasteryItem[]> = {};
      for (const res of results) {
        if (res.status === 'fulfilled') {
          next[res.value[0]] = res.value[1];
        }
      }
      setMasteryByStudent(next);
    });

    return () => controller.abort();
  }, [students]);

  const pendingByStudent = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of queueItems) {
      if (!item.studentId) continue;
      if (item.status === 'submitted' || item.status === 'in_review') {
        map.set(item.studentId, (map.get(item.studentId) ?? 0) + 1);
      }
    }
    return map;
  }, [queueItems]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.notes.toLowerCase().includes(q),
    );
  }, [students, query]);

  if (loading && students.length === 0) {
    return (
      <p className="muted teacher-status-note" role="status">
        Загружаем список учеников…
      </p>
    );
  }

  if (error && students.length === 0) {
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
    <section className="teacher-section" aria-label="Ученики">
      <div className="teacher-toolbar-row">
        <div className="teacher-search-wrap">
          <Search size={16} className="teacher-search-icon" aria-hidden="true" />
          <label className="sr-only" htmlFor="students-search-input">
            Поиск ученика
          </label>
          <input
            id="students-search-input"
            className="input teacher-search-input"
            type="search"
            autoComplete="off"
            value={query}
            placeholder="Поиск по имени или email…"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <button
          type="button"
          className="btn btn--secondary teacher-btn-sm"
          onClick={onGoToInvites}
        >
          <UserPlus size={16} aria-hidden="true" />
          <span>Пригласить ученика</span>
        </button>
      </div>

      {students.length === 0 ? (
        <div className="sheet teacher-empty-card">
          <p className="teacher-empty-card__title">Учеников пока нет</p>
          <p className="meta">
            Создайте ссылку-приглашение, чтобы ученик зарегистрировался и привязался к вашему кабинету.
          </p>
          <button type="button" className="btn teacher-btn-sm" onClick={onGoToInvites}>
            <UserPlus size={16} aria-hidden="true" />
            <span>Создать приглашение</span>
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="sheet teacher-empty-card">
          <p className="teacher-empty-card__title">Ученики не найдены</p>
          <p className="meta">Попробуйте изменить поисковый запрос.</p>
        </div>
      ) : (
        <ul className="student-grid">
          {filtered.map((student) => {
            const pendingCount = pendingByStudent.get(student.id) ?? 0;
            const mastery = masteryByStudent[student.id] ?? [];
            const dueTopics = mastery.filter((t) => t.dueForReview);

            return (
              <li key={student.id} className="sheet student-card">
                <button
                  type="button"
                  className="student-card__btn"
                  onClick={() => onSelectStudent(student.id)}
                >
                  <div className="student-card__head">
                    <div className="student-card__identity">
                      <span className="student-card__name">{student.fullName}</span>
                      <span className="student-card__email meta" translate="no">
                        {student.email}
                      </span>
                    </div>
                    <ChevronRight size={18} className="queue-row__arrow" aria-hidden="true" />
                  </div>

                  {student.notes ? (
                    <p className="student-card__notes meta">{student.notes}</p>
                  ) : null}

                  <div className="student-card__stats">
                    <span className="student-stat">
                      <strong className="num">{student.assignmentsCount}</strong>{' '}
                      <span className="meta">
                        {plural(student.assignmentsCount, ['задание', 'задания', 'заданий'])}
                      </span>
                    </span>
                    <span className="student-stat">
                      <strong className="num">{student.submissionsCount}</strong>{' '}
                      <span className="meta">
                        {plural(student.submissionsCount, ['сдача', 'сдачи', 'сдач'])}
                      </span>
                    </span>
                    {pendingCount > 0 ? (
                      <span className="teacher-pill teacher-pill--accent num">
                        На проверке: {pendingCount}
                      </span>
                    ) : null}
                  </div>

                  {dueTopics.length > 0 ? (
                    <div className="student-card__due">
                      <span className="teacher-pill teacher-pill--warn">
                        Пора повторить ({dueTopics.length}):{' '}
                        {dueTopics
                          .slice(0, 2)
                          .map((t) => t.topic)
                          .join(', ')}
                        {dueTopics.length > 2 ? ` и ещё ${dueTopics.length - 2}` : ''}
                      </span>
                    </div>
                  ) : mastery.length > 0 ? (
                    <div className="student-card__due meta">
                      Отслеживается {mastery.length}{' '}
                      {plural(mastery.length, ['тема', 'темы', 'тем'])}, срочных повторений нет
                    </div>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
