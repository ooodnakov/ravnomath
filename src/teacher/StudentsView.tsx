import { useEffect, useMemo, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { ChevronRight, GraduationCap, Search, Trash2, UserPlus, Users } from 'lucide-react';
import { ApiError } from '../api';
import { plural } from '../format';
import { GroupsPanel } from './GroupsPanel';
import { deleteTeacherStudent, fetchStudentMastery } from './teacherApi';
import type { ReviewQueueItem, StudentSummary, TopicMasteryItem } from './teacherTypes';

export interface StudentsViewProps {
  students: StudentSummary[];
  queueItems: ReviewQueueItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelectStudent: (studentId: string) => void;
  onGoToInvites: () => void;
  onStudentDeleted?: (studentId: string, mode: 'deleted' | 'unlinked') => void;
}

export function StudentsView({
  students,
  queueItems,
  loading,
  error,
  onRetry,
  onSelectStudent,
  onGoToInvites,
  onStudentDeleted,
}: StudentsViewProps) {
  const toast = Toast.useToastManager();
  const [subTab, setSubTab] = useState<'students' | 'groups'>('students');
  const [query, setQuery] = useState('');
  const [masteryByStudent, setMasteryByStudent] = useState<Record<string, TopicMasteryItem[]>>({});
  const [pendingDelete, setPendingDelete] = useState<StudentSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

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
        (s.grade ?? '').toLowerCase().includes(q) ||
        s.notes.toLowerCase().includes(q),
    );
  }, [students, query]);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      const res = await deleteTeacherStudent(pendingDelete.id, 'delete');
      const deletedId = pendingDelete.id;
      setPendingDelete(null);
      toast.add({
        title:
          res.mode === 'unlinked'
            ? 'Ученик откреплён от вашего списка'
            : 'Ученик удалён',
        type: 'success',
        timeout: 3500,
      });
      onStudentDeleted?.(deletedId, res.mode);
    } catch (err) {
      toast.add({
        title: 'Не получилось удалить ученика',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setDeleting(false);
    }
  };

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
    <section className="teacher-section" aria-label="Ученики и группы">
      <div className="teacher-toolbar-row">
        <div className="teacher-segmented" role="tablist" aria-label="Режим раздела учеников">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'students'}
            className={`teacher-segmented__btn${subTab === 'students' ? ' teacher-segmented__btn--active' : ''}`}
            onClick={() => setSubTab('students')}
          >
            <GraduationCap size={15} aria-hidden="true" />
            <span>Ученики</span>
            <span className="teacher-segmented__count num">{students.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'groups'}
            className={`teacher-segmented__btn${subTab === 'groups' ? ' teacher-segmented__btn--active' : ''}`}
            onClick={() => setSubTab('groups')}
          >
            <Users size={15} aria-hidden="true" />
            <span>Группы и классы</span>
          </button>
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

      {subTab === 'groups' ? (
        <GroupsPanel
          students={students}
          onGoToInvites={onGoToInvites}
          onAssigned={onRetry}
        />
      ) : (
        <>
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
                      <span className="student-card__email meta">
                        <span translate="no">{student.email}</span>
                        {student.grade ? (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{student.grade}</span>
                          </>
                        ) : null}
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
                      <span className="teacher-pill teacher-pill--warn num">
                        Пора повторить: {dueTopics.length}
                      </span>
                      <span className="student-card__due-topics meta">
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

                <div className="student-card__actions">
                  <button
                    type="button"
                    className="student-card__delete"
                    aria-label={`Удалить ученика ${student.fullName}`}
                    title="Удалить ученика"
                    onClick={(event) => {
                      event.stopPropagation();
                      setPendingDelete(student);
                    }}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
        </>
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
              Удалить ученика?
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {pendingDelete
                ? `Учётная запись «${pendingDelete.fullName}», все назначения, сдачи, учебные планы и загруженные файлы будут удалены без возможности восстановления. Если ученик закреплён ещё за другим преподавателем, он будет откреплён только от вашего списка.`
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
