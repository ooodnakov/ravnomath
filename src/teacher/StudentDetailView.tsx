import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { ArrowLeft, ChevronRight, MessageSquare, PenTool, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { showToast } from '../components/AppToaster';
import { formatDate, formatDateTime, plural } from '../format';
import type { Homework, Note } from '../types';
import { StudentAssignPanel } from './StudentAssignPanel';
import { StudentPlanPanel } from './StudentPlanPanel';
import {
  deleteStudyPlan,
  deleteTeacherAssignment,
  deleteTeacherStudent,
  deleteTeacherSubmission,
  fetchHomeworkTemplates,
  fetchNoteTemplates,
  fetchStudentMastery,
  fetchTeacherAssignments,
  fetchTeacherPlans,
  fetchTeacherStudentDetail,
} from './teacherApi';
import { SUBMISSION_STATUS_LABELS } from './teacherFormat';
import type {
  StudentDetailData,
  StudyPlan,
  TeacherAssignment,
  TopicMasteryItem,
} from './teacherTypes';

function masteryTone(score: number): 'ok' | 'mid' | 'low' {
  if (score >= 80) return 'ok';
  if (score >= 55) return 'mid';
  return 'low';
}

export interface StudentDetailViewProps {
  studentId: string;
  onBack: () => void;
  onOpenSubmission: (submissionId: string) => void;
  onOpenChat?: (studentId: string) => void;
  onOpenBoards?: (studentId: string) => void;
  onDataMutated?: () => void;
  onSubmissionDeleted?: (submissionId: string) => void;
  onDeleted?: () => void;
}

export function StudentDetailView({
  studentId,
  onBack,
  onOpenSubmission,
  onOpenChat,
  onOpenBoards,
  onDataMutated,
  onSubmissionDeleted,
  onDeleted,
}: StudentDetailViewProps) {
  const [detail, setDetail] = useState<StudentDetailData | null>(null);
  const [mastery, setMastery] = useState<TopicMasteryItem[]>([]);
  const [plans, setPlans] = useState<StudyPlan[]>([]);
  const [assignments, setAssignments] = useState<TeacherAssignment[]>([]);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');

  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'plan'; id: string; label: string }
    | { kind: 'assignment'; id: string; label: string }
    | { kind: 'student'; id: string; label: string }
    | { kind: 'submission'; id: string; label: string; attemptNo: number }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [studentData, masteryData, plansData, assignmentsData, hwData, notesData] =
          await Promise.all([
            fetchTeacherStudentDetail(studentId, signal),
            fetchStudentMastery(studentId, signal).catch(() => [] as TopicMasteryItem[]),
            fetchTeacherPlans(studentId, signal),
            fetchTeacherAssignments(studentId, signal),
            fetchHomeworkTemplates(signal).catch(() => [] as Homework[]),
            fetchNoteTemplates(signal).catch(() => [] as Note[]),
          ]);

        setDetail(studentData);
        setMastery(masteryData);
        setPlans(plansData);
        setAssignments(assignmentsData);
        setHomeworks(hwData);
        setNotes(notesData);

        setSelectedPlanId((current) => {
          if (current && plansData.some((p) => p.id === current)) return current;
          const active = plansData.find((p) => p.active) ?? plansData[0];
          return active ? active.id : '';
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Не получилось загрузить профиль ученика.');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [studentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const activePlan = useMemo(() => {
    if (plans.length === 0) return null;
    return plans.find((p) => p.id === selectedPlanId) ?? plans.find((p) => p.active) ?? plans[0];
  }, [plans, selectedPlanId]);

  const sortedMastery = useMemo(() => {
    return [...mastery].sort(
      (a, b) =>
        Number(b.dueForReview) - Number(a.dueForReview) ||
        a.masteryScore - b.masteryScore ||
        a.topic.localeCompare(b.topic, 'ru'),
    );
  }, [mastery]);

  const dueCount = useMemo(() => mastery.filter((t) => t.dueForReview).length, [mastery]);

  const avgMastery = useMemo(() => {
    if (mastery.length === 0) return null;
    const sum = mastery.reduce((acc, item) => acc + item.masteryScore, 0);
    return Math.round(sum / mastery.length);
  }, [mastery]);

  const refreshPlans = useCallback(async () => {
    const updated = await fetchTeacherPlans(studentId);
    setPlans(updated);
    setSelectedPlanId((cur) => {
      if (cur && updated.some((p) => p.id === cur)) return cur;
      return updated[0]?.id ?? '';
    });
  }, [studentId]);

  const handleConfirmDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      if (confirmDelete.kind === 'student') {
        const res = await deleteTeacherStudent(confirmDelete.id, 'delete');
        setConfirmDelete(null);
        showToast({
          title:
            res.mode === 'unlinked'
              ? 'Ученик откреплён от вашего списка'
              : 'Ученик удалён',
          type: 'success',
          timeout: 3500,
        });
        if (onDeleted) {
          onDeleted();
        } else {
          onDataMutated?.();
          onBack();
        }
        return;
      }

      if (confirmDelete.kind === 'submission') {
        const deletedId = confirmDelete.id;
        await deleteTeacherSubmission(deletedId);
        setConfirmDelete(null);
        setDetail((prev) =>
          prev
            ? { ...prev, submissions: prev.submissions.filter((item) => item.id !== deletedId) }
            : prev,
        );
        showToast({ title: 'Ответы удалены', type: 'success', timeout: 3000 });
        if (onSubmissionDeleted) {
          onSubmissionDeleted(deletedId);
        } else {
          onDataMutated?.();
        }
        try {
          const [freshDetail, freshAssignments] = await Promise.all([
            fetchTeacherStudentDetail(studentId),
            fetchTeacherAssignments(studentId),
          ]);
          setDetail(freshDetail);
          setAssignments(freshAssignments);
        } catch {
          // Keep optimistic removal if background refresh fails transiently.
        }
        return;
      }

      if (confirmDelete.kind === 'plan') {
        await deleteStudyPlan(confirmDelete.id);
        await refreshPlans();
        showToast({ title: 'План удалён', type: 'success', timeout: 3000 });
      } else {
        await deleteTeacherAssignment(confirmDelete.id);
        setAssignments((prev) => prev.filter((a) => a.id !== confirmDelete.id));
        onDataMutated?.();
        showToast({ title: 'Назначение удалено', type: 'success', timeout: 3000 });
      }
      setConfirmDelete(null);
    } catch (err) {
      showToast({
        title:
          confirmDelete.kind === 'student'
            ? 'Не получилось удалить ученика'
            : confirmDelete.kind === 'submission'
              ? 'Не получилось удалить ответы'
              : 'Не получилось удалить запись',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="sheet teacher-state-card" role="status">
        <p className="muted">Загружаем профиль ученика…</p>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="sheet teacher-state-card">
        <div className="notice notice--error" role="alert">
          {error ?? 'Ученик не найден.'}
        </div>
        <div className="teacher-state-card__actions">
          <button type="button" className="btn btn--secondary" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            <span>К списку учеников</span>
          </button>
          <button type="button" className="btn" onClick={() => void loadAll()}>
            Повторить
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="student-detail">
      <header className="sheet student-detail__header">
        <div className="student-detail__header-left">
          <button type="button" className="btn btn--quiet teacher-btn-sm" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Ученики</span>
          </button>
          <div>
            <h2 className="student-detail__name">{detail.student.fullName}</h2>
            <p className="meta">
              <span translate="no">{detail.student.email}</span>
              {detail.student.grade ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{detail.student.grade}</span>
                </>
              ) : null}
              {detail.student.notes ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{detail.student.notes}</span>
                </>
              ) : null}
            </p>
          </div>
        </div>

        <div className="student-detail__header-meta">
          {avgMastery !== null ? (
            <span className="student-detail__metric num">
              Среднее освоение: <strong>{avgMastery}%</strong>
            </span>
          ) : null}
          {dueCount > 0 ? (
            <span className="teacher-pill teacher-pill--warn num">
              Пора повторить: {dueCount}
            </span>
          ) : null}
          {onOpenChat ? (
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              onClick={() => onOpenChat(studentId)}
            >
              <MessageSquare size={15} aria-hidden="true" />
              <span>Написать</span>
            </button>
          ) : null}
          {onOpenBoards ? (
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              onClick={() => onOpenBoards(studentId)}
            >
              <PenTool size={15} aria-hidden="true" />
              <span>Доски</span>
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn--quiet teacher-btn-sm teacher-danger-link teacher-danger-link--visible"
            onClick={() =>
              setConfirmDelete({
                kind: 'student',
                id: studentId,
                label: detail.student.fullName,
              })
            }
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Удалить ученика</span>
          </button>
        </div>
      </header>

      <div className="student-detail__grid">
        <section
          className={`sheet teacher-panel-card${sortedMastery.length === 0 ? ' student-detail__wide' : ''}`}
          aria-label="Освоение тем"
        >
          <div className="teacher-panel-card__head">
            <h3>Освоение тем</h3>
            <span className="meta num">
              {sortedMastery.length} {plural(sortedMastery.length, ['тема', 'темы', 'тем'])}
            </span>
          </div>

          {sortedMastery.length === 0 ? (
            <p className="meta">
              Данные появятся после первых сданных и проверенных заданий ученика.
            </p>
          ) : (
            <ul className="teacher-mastery-list">
              {sortedMastery.map((item) => {
                const score = Math.max(0, Math.min(100, Math.round(item.masteryScore)));
                const accuracyPct = Math.round(
                  item.accuracy <= 1 ? item.accuracy * 100 : item.accuracy,
                );
                const tone = masteryTone(score);
                return (
                  <li key={item.topic} className="teacher-mastery-row">
                    <div className="teacher-mastery-row__top">
                      <span className="teacher-mastery-row__topic">{item.topic}</span>
                      <div className="teacher-mastery-row__badges">
                        {item.dueForReview ? (
                          <span className="teacher-pill teacher-pill--warn">Пора повторить</span>
                        ) : null}
                        <span className="teacher-mastery-row__score num">{score}%</span>
                      </div>
                    </div>
                    <div className="teacher-mastery-bar" aria-hidden="true">
                      <div
                        className={`teacher-mastery-bar__fill teacher-mastery-bar__fill--${tone}`}
                        style={{ width: `${score}%` }}
                      />
                    </div>
                    <div className="teacher-mastery-row__meta meta">
                      <span className="num">
                        Точность {accuracyPct}% ({item.correct}/{item.attempts})
                      </span>
                      {item.lastPracticedAt ? (
                        <span>Практика {formatDate(item.lastPracticedAt)}</span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <StudentAssignPanel
          studentId={studentId}
          homeworks={homeworks}
          assignments={assignments}
          activePlan={activePlan}
          wide={sortedMastery.length === 0}
          onAssignmentCreated={(created) => setAssignments((prev) => [created, ...prev])}
          onRefreshPlans={refreshPlans}
          onRequestDeleteAssignment={(item) =>
            setConfirmDelete({ kind: 'assignment', id: item.id, label: item.title })
          }
          onDataMutated={onDataMutated}
        />

        <StudentPlanPanel
          studentId={studentId}
          plans={plans}
          activePlan={activePlan}
          notes={notes}
          assignments={assignments}
          onSelectPlan={setSelectedPlanId}
          onPlansChange={setPlans}
          onRefreshPlans={refreshPlans}
          onRequestDeletePlan={(plan) =>
            setConfirmDelete({ kind: 'plan', id: plan.id, label: plan.title })
          }
        />

        <section className="sheet teacher-panel-card student-detail__wide" aria-label="Последние сдачи">
          <div className="teacher-panel-card__head">
            <h3>Последние сдачи</h3>
            <span className="meta num">{detail.submissions.length}</span>
          </div>

          {detail.submissions.length === 0 ? (
            <p className="meta">Ученик ещё не отправлял работы.</p>
          ) : (
            <ul className="queue-list queue-list--embedded">
              {detail.submissions.map((sub) => {
                const shownScore = sub.manualScore !== null ? sub.manualScore : sub.autoScore;
                return (
                  <li key={sub.id} className="queue-row">
                    <button
                      type="button"
                      className="queue-row__btn"
                      onClick={() => onOpenSubmission(sub.id)}
                    >
                      <div className="queue-row__main">
                        <div className="queue-row__head">
                          <span className="queue-row__title">{sub.homeworkTitle}</span>
                          <span className={`teacher-status teacher-status--${sub.status}`}>
                            {SUBMISSION_STATUS_LABELS[sub.status]}
                          </span>
                        </div>
                        <div className="meta">
                          <span>Попытка {sub.attemptNo}</span>
                          {sub.createdAt ? <span> · {formatDateTime(sub.createdAt)}</span> : null}
                        </div>
                      </div>
                      <div className="queue-row__aside">
                        {shownScore !== null && sub.maxScore !== null ? (
                          <span className="queue-row__score num">
                            {shownScore} / {sub.maxScore}
                          </span>
                        ) : null}
                        <ChevronRight size={18} className="queue-row__arrow" aria-hidden="true" />
                      </div>
                    </button>
                    <div className="queue-row__actions">
                      <button
                        type="button"
                        className="annotator-item__delete"
                        aria-label={`Удалить ответы по работе ${sub.homeworkTitle}, попытка ${sub.attemptNo}`}
                        title="Удалить ответы"
                        onClick={() =>
                          setConfirmDelete({
                            kind: 'submission',
                            id: sub.id,
                            label: sub.homeworkTitle,
                            attemptNo: sub.attemptNo,
                          })
                        }
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <AlertDialog.Root
        open={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setConfirmDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              {confirmDelete?.kind === 'student'
                ? 'Удалить ученика?'
                : confirmDelete?.kind === 'submission'
                  ? 'Удалить ответы ученика?'
                  : confirmDelete?.kind === 'plan'
                    ? 'Удалить учебный план?'
                    : 'Удалить назначение?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {confirmDelete?.kind === 'student'
                ? `Учётная запись «${confirmDelete.label}», все назначения, сдачи, учебные планы и загруженные файлы будут удалены без возможности восстановления. Если ученик закреплён ещё за другим преподавателем, он будет откреплён только от вашего списка.`
                : confirmDelete?.kind === 'submission'
                  ? `Ответы по работе «${confirmDelete.label}» (попытка ${confirmDelete.attemptNo}), выставленные оценки, комментарии и загруженные фото будут удалены без возможности восстановления.`
                  : confirmDelete
                    ? `Запись «${confirmDelete.label}» будет удалена без возможности восстановления.`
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
    </div>
  );
}
