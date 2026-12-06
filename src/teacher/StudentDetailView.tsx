import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  Plus,
  Trash2,
} from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, formatDateTime, plural, questionCountLabel } from '../format';
import type { Homework, Note } from '../types';
import { SUBMISSION_STATUS_LABELS } from './SplitReviewWorkbench';
import {
  createPlanItem,
  createStudyPlan,
  createTeacherAssignment,
  deletePlanItem,
  deleteStudyPlan,
  deleteTeacherAssignment,
  fetchHomeworkTemplates,
  fetchNoteTemplates,
  fetchStudentMastery,
  fetchTeacherAssignments,
  fetchTeacherPlans,
  fetchTeacherStudentDetail,
  updatePlanItem,
} from './teacherApi';
import type {
  AssignmentStatus,
  PlanItemKind,
  PlanItemStatus,
  StudentDetailData,
  StudyPlan,
  StudyPlanItem,
  TeacherAssignment,
  TopicMasteryItem,
} from './teacherTypes';

const PLAN_KIND_LABELS: Record<PlanItemKind, string> = {
  lesson: 'Конспект',
  assignment: 'Задание',
  milestone: 'Этап',
};

const PLAN_STATUS_LABELS: Record<PlanItemStatus, string> = {
  todo: 'Запланировано',
  in_progress: 'В работе',
  submitted: 'На проверке',
  done: 'Выполнено',
  needs_revision: 'На доработке',
};

const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  todo: 'Новое',
  in_progress: 'Черновик',
  submitted: 'На проверке',
  reviewed: 'Проверено',
  needs_revision: 'На доработке',
  revision: 'На доработке',
};

function masteryTone(score: number): 'ok' | 'mid' | 'low' {
  if (score >= 80) return 'ok';
  if (score >= 55) return 'mid';
  return 'low';
}

function toEndOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const parsed = new Date(`${dateStr}T23:59:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export interface StudentDetailViewProps {
  studentId: string;
  onBack: () => void;
  onOpenSubmission: (submissionId: string) => void;
  onDataMutated?: () => void;
}

export function StudentDetailView({
  studentId,
  onBack,
  onOpenSubmission,
  onDataMutated,
}: StudentDetailViewProps) {
  const toast = Toast.useToastManager();

  const [detail, setDetail] = useState<StudentDetailData | null>(null);
  const [mastery, setMastery] = useState<TopicMasteryItem[]>([]);
  const [plans, setPlans] = useState<StudyPlan[]>([]);
  const [assignments, setAssignments] = useState<TeacherAssignment[]>([]);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [newPlanTitle, setNewPlanTitle] = useState('');
  const [creatingPlan, setCreatingPlan] = useState(false);

  // New plan item form
  const [itemKind, setItemKind] = useState<PlanItemKind>('lesson');
  const [itemLessonId, setItemLessonId] = useState('');
  const [itemAssignmentId, setItemAssignmentId] = useState('');
  const [itemTitle, setItemTitle] = useState('');
  const [itemDueDate, setItemDueDate] = useState('');
  const [addingItem, setAddingItem] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  // Quick assign homework form
  const [assignHwId, setAssignHwId] = useState('');
  const [assignTitleOverride, setAssignTitleOverride] = useState('');
  const [assignDueDate, setAssignDueDate] = useState('');
  const [assignMaxAttempts, setAssignMaxAttempts] = useState('3');
  const [assignShowAnswers, setAssignShowAnswers] = useState(true);
  const [assignAddToPlan, setAssignAddToPlan] = useState(true);
  const [assigning, setAssigning] = useState(false);

  // Confirm delete dialog
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'plan'; id: string; label: string }
    | { kind: 'assignment'; id: string; label: string }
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

        setAssignHwId((current) => current || hwData[0]?.id || '');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Не получилось загрузить профиль ученика.');
      } finally {
        setLoading(false);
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

  const dueCount = useMemo(
    () => mastery.filter((t) => t.dueForReview).length,
    [mastery],
  );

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

  const handleCreatePlan = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = newPlanTitle.trim();
    if (!title || creatingPlan) return;
    setCreatingPlan(true);
    try {
      const created = await createStudyPlan({ studentId, title, active: true });
      setPlans((prev) => [created, ...prev]);
      setSelectedPlanId(created.id);
      setNewPlanTitle('');
      toast.add({ title: 'Учебный план создан', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось создать план',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleAddPlanItem = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activePlan || addingItem) return;
    const title = itemTitle.trim();
    if (!title) {
      toast.add({ title: 'Укажите название шага', type: 'error', timeout: 3500 });
      return;
    }

    const maxOrder = activePlan.items.reduce((acc, it) => Math.max(acc, it.sortOrder), 0);
    setAddingItem(true);
    try {
      await createPlanItem(activePlan.id, {
        kind: itemKind,
        lessonId: itemKind === 'lesson' && itemLessonId ? itemLessonId : null,
        assignmentId: itemKind === 'assignment' && itemAssignmentId ? itemAssignmentId : null,
        title,
        dueAt: toEndOfDayIso(itemDueDate),
        sortOrder: maxOrder + 10,
      });
      await refreshPlans();
      setItemTitle('');
      setItemDueDate('');
      setItemLessonId('');
      setItemAssignmentId('');
      toast.add({ title: 'Шаг добавлен в план', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось добавить шаг',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setAddingItem(false);
    }
  };

  const handleToggleItemDone = async (plan: StudyPlan, item: StudyPlanItem) => {
    if (busyItemId) return;
    const nextStatus = item.status === 'done' ? 'todo' : 'done';
    setBusyItemId(item.id);
    try {
      const updated = await updatePlanItem(plan.id, item.id, { status: nextStatus });
      setPlans((prev) =>
        prev.map((p) =>
          p.id === plan.id
            ? {
                ...p,
                items: p.items.map((it) => (it.id === item.id ? { ...it, status: updated.status } : it)),
              }
            : p,
        ),
      );
    } catch (err) {
      toast.add({
        title: 'Не получилось обновить шаг',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyItemId(null);
    }
  };

  const handleMoveItem = async (plan: StudyPlan, index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (busyItemId || targetIndex < 0 || targetIndex >= plan.items.length) return;
    const items = [...plan.items];
    const current = items[index];
    const neighbor = items[targetIndex];
    const currentOrder = current.sortOrder;
    const neighborOrder =
      neighbor.sortOrder === currentOrder ? currentOrder + direction * 10 : neighbor.sortOrder;

    setBusyItemId(current.id);
    try {
      await Promise.all([
        updatePlanItem(plan.id, current.id, { sortOrder: neighborOrder }),
        updatePlanItem(plan.id, neighbor.id, { sortOrder: currentOrder }),
      ]);
      await refreshPlans();
    } catch (err) {
      toast.add({
        title: 'Не получилось изменить порядок',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDeletePlanItem = async (plan: StudyPlan, itemId: string) => {
    if (busyItemId) return;
    setBusyItemId(itemId);
    try {
      await deletePlanItem(plan.id, itemId);
      setPlans((prev) =>
        prev.map((p) =>
          p.id === plan.id ? { ...p, items: p.items.filter((it) => it.id !== itemId) } : p,
        ),
      );
      toast.add({ title: 'Шаг удалён', type: 'success', timeout: 2500 });
    } catch (err) {
      toast.add({
        title: 'Не получилось удалить шаг',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyItemId(null);
    }
  };

  const handleAssignHomework = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!assignHwId || assigning) return;
    const attempts = Number(assignMaxAttempts);
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 50) {
      toast.add({ title: 'Число попыток должно быть от 1 до 50', type: 'error', timeout: 4000 });
      return;
    }

    setAssigning(true);
    try {
      const dueIso = toEndOfDayIso(assignDueDate);
      const created = await createTeacherAssignment({
        studentId,
        homeworkId: assignHwId,
        titleOverride: assignTitleOverride.trim() || undefined,
        dueAt: dueIso,
        maxAttempts: attempts,
        showAnswersAfterReview: assignShowAnswers,
      });

      setAssignments((prev) => [created, ...prev]);

      if (assignAddToPlan && activePlan) {
        const maxOrder = activePlan.items.reduce((acc, it) => Math.max(acc, it.sortOrder), 0);
        await createPlanItem(activePlan.id, {
          kind: 'assignment',
          assignmentId: created.id,
          title: created.title || 'Домашняя работа',
          dueAt: dueIso,
          sortOrder: maxOrder + 10,
        }).catch(() => undefined);
        await refreshPlans();
      }

      setAssignTitleOverride('');
      setAssignDueDate('');
      onDataMutated?.();
      toast.add({ title: 'Работа назначена ученику', type: 'success', timeout: 3500 });
    } catch (err) {
      toast.add({
        title: 'Не получилось назначить работу',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setAssigning(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      if (confirmDelete.kind === 'plan') {
        await deleteStudyPlan(confirmDelete.id);
        await refreshPlans();
        toast.add({ title: 'План удалён', type: 'success', timeout: 3000 });
      } else {
        await deleteTeacherAssignment(confirmDelete.id);
        setAssignments((prev) => prev.filter((a) => a.id !== confirmDelete.id));
        onDataMutated?.();
        toast.add({ title: 'Назначение удалено', type: 'success', timeout: 3000 });
      }
      setConfirmDelete(null);
    } catch (err) {
      toast.add({
        title: 'Не получилось удалить запись',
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
        </div>
      </header>

      <div className="student-detail__grid">
        {/* Topic Mastery Heatmap */}
        <section className="sheet teacher-panel-card" aria-label="Освоение тем">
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
            <ul className="mastery-list">
              {sortedMastery.map((item) => {
                const score = Math.max(0, Math.min(100, Math.round(item.masteryScore)));
                const accuracyPct = Math.round((item.accuracy <= 1 ? item.accuracy * 100 : item.accuracy));
                const tone = masteryTone(score);
                return (
                  <li key={item.topic} className="mastery-row">
                    <div className="mastery-row__top">
                      <span className="mastery-row__topic">{item.topic}</span>
                      <div className="mastery-row__badges">
                        {item.dueForReview ? (
                          <span className="teacher-pill teacher-pill--warn">Пора повторить</span>
                        ) : null}
                        <span className="mastery-row__score num">{score}%</span>
                      </div>
                    </div>
                    <div className="mastery-bar" aria-hidden="true">
                      <div
                        className={`mastery-bar__fill mastery-bar__fill--${tone}`}
                        style={{ width: `${score}%` }}
                      />
                    </div>
                    <div className="mastery-row__meta meta">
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

        {/* Quick Assign Homework */}
        <section className="sheet teacher-panel-card" aria-label="Назначить домашнюю работу">
          <div className="teacher-panel-card__head">
            <h3>Назначить работу</h3>
          </div>

          {homeworks.length === 0 ? (
            <p className="meta">
              Опубликованных шаблонов работ пока нет. Создайте работу во вкладке публикации или в админке.
            </p>
          ) : (
            <form className="teacher-form" onSubmit={handleAssignHomework}>
              <div className="field">
                <label className="field__label" htmlFor="assign-hw-select">
                  Домашняя работа
                </label>
                <select
                  id="assign-hw-select"
                  className="input teacher-select"
                  value={assignHwId}
                  onChange={(event) => setAssignHwId(event.target.value)}
                >
                  {homeworks.map((hw) => (
                    <option key={hw.id} value={hw.id}>
                      {hw.title} ({questionCountLabel(hw.questions.length)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="teacher-form-row">
                <div className="field">
                  <label className="field__label" htmlFor="assign-title-override">
                    Своё название
                  </label>
                  <input
                    id="assign-title-override"
                    className="input"
                    type="text"
                    autoComplete="off"
                    value={assignTitleOverride}
                    placeholder="Необязательно…"
                    onChange={(event) => setAssignTitleOverride(event.target.value)}
                  />
                </div>

                <div className="field">
                  <label className="field__label" htmlFor="assign-due-date">
                    Срок сдачи
                  </label>
                  <input
                    id="assign-due-date"
                    className="input"
                    type="date"
                    value={assignDueDate}
                    onChange={(event) => setAssignDueDate(event.target.value)}
                  />
                </div>

                <div className="field field--narrow">
                  <label className="field__label" htmlFor="assign-attempts">
                    Попыток
                  </label>
                  <input
                    id="assign-attempts"
                    className="input num"
                    type="number"
                    min={1}
                    max={50}
                    value={assignMaxAttempts}
                    onChange={(event) => setAssignMaxAttempts(event.target.value)}
                  />
                </div>
              </div>

              <div className="teacher-checkbox-group">
                <label className="teacher-checkbox">
                  <input
                    type="checkbox"
                    checked={assignShowAnswers}
                    onChange={(event) => setAssignShowAnswers(event.target.checked)}
                  />
                  <span>Показывать правильные ответы после проверки</span>
                </label>

                {activePlan ? (
                  <label className="teacher-checkbox">
                    <input
                      type="checkbox"
                      checked={assignAddToPlan}
                      onChange={(event) => setAssignAddToPlan(event.target.checked)}
                    />
                    <span>Добавить в активный план «{activePlan.title}»</span>
                  </label>
                ) : null}
              </div>

              <div>
                <button type="submit" className="btn teacher-btn-sm" disabled={assigning}>
                  <Plus size={16} aria-hidden="true" />
                  <span>{assigning ? 'Назначаем…' : 'Назначить работу'}</span>
                </button>
              </div>
            </form>
          )}

          {assignments.length > 0 ? (
            <div className="teacher-sublist">
              <h4 className="teacher-sublist__title">Назначенные работы ({assignments.length})</h4>
              <ul className="teacher-flat-list">
                {assignments.map((item) => (
                  <li key={item.id} className="teacher-flat-row">
                    <div className="teacher-flat-row__main">
                      <span className="teacher-flat-row__title">{item.title}</span>
                      <span className="meta">
                        {ASSIGNMENT_STATUS_LABELS[item.status] ?? item.status}
                        {item.dueAt ? ` · до ${formatDate(item.dueAt)}` : ''}
                        {` · до ${item.maxAttempts} поп.`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="annotator-item__delete"
                      aria-label={`Удалить назначение ${item.title}`}
                      onClick={() =>
                        setConfirmDelete({ kind: 'assignment', id: item.id, label: item.title })
                      }
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        {/* Study Plan Builder */}
        <section className="sheet teacher-panel-card student-detail__wide" aria-label="Учебный план">
          <div className="teacher-panel-card__head">
            <h3>Учебный план</h3>
            <form className="plan-create-inline" onSubmit={handleCreatePlan}>
              <label className="sr-only" htmlFor="new-plan-title">
                Название нового плана
              </label>
              <input
                id="new-plan-title"
                className="input teacher-input-compact"
                type="text"
                autoComplete="off"
                value={newPlanTitle}
                placeholder="Название нового плана…"
                onChange={(event) => setNewPlanTitle(event.target.value)}
              />
              <button
                type="submit"
                className="btn btn--secondary teacher-btn-sm"
                disabled={creatingPlan || !newPlanTitle.trim()}
              >
                <Plus size={15} aria-hidden="true" />
                <span>Создать план</span>
              </button>
            </form>
          </div>

          {plans.length > 0 ? (
            <div className="plan-selector-bar">
              <div className="teacher-segmented" role="tablist" aria-label="Планы ученика">
                {plans.map((plan) => (
                  <button
                    key={plan.id}
                    type="button"
                    role="tab"
                    aria-selected={activePlan?.id === plan.id}
                    className={`teacher-segmented__btn${activePlan?.id === plan.id ? ' teacher-segmented__btn--active' : ''}`}
                    onClick={() => setSelectedPlanId(plan.id)}
                  >
                    <span>{plan.title}</span>
                    <span className="teacher-segmented__count num">{plan.items.length}</span>
                  </button>
                ))}
              </div>

              {activePlan ? (
                <button
                  type="button"
                  className="btn btn--quiet teacher-btn-sm teacher-danger-link"
                  onClick={() =>
                    setConfirmDelete({ kind: 'plan', id: activePlan.id, label: activePlan.title })
                  }
                >
                  <Trash2 size={15} aria-hidden="true" />
                  <span>Удалить план</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {!activePlan ? (
            <p className="meta">
              У ученика пока нет учебного плана. Создайте план выше, чтобы добавить конспекты, задания и контрольные этапы.
            </p>
          ) : (
            <>
              {activePlan.items.length === 0 ? (
                <p className="meta">В плане пока нет шагов. Добавьте первый шаг ниже.</p>
              ) : (
                <ol className="plan-items-list">
                  {activePlan.items.map((item, idx) => {
                    const isDone = item.status === 'done';
                    const isBusy = busyItemId === item.id;
                    return (
                      <li
                        key={item.id}
                        className={`plan-item-row${isDone ? ' plan-item-row--done' : ''}`}
                      >
                        <button
                          type="button"
                          className={`plan-check-btn${isDone ? ' plan-check-btn--done' : ''}`}
                          aria-label={
                            isDone ? `Вернуть шаг «${item.title}» в работу` : `Отметить «${item.title}» выполненным`
                          }
                          aria-pressed={isDone}
                          disabled={isBusy}
                          onClick={() => void handleToggleItemDone(activePlan, item)}
                        >
                          <Check size={15} aria-hidden="true" />
                        </button>

                        <div className="plan-item-row__body">
                          <div className="plan-item-row__head">
                            <span className="plan-kind-tag">{PLAN_KIND_LABELS[item.kind]}</span>
                            <span className="plan-item-row__title">{item.title}</span>
                          </div>
                          <div className="meta">
                            <span>{PLAN_STATUS_LABELS[item.status] ?? item.status}</span>
                            {item.dueAt ? <span> · до {formatDate(item.dueAt)}</span> : null}
                          </div>
                        </div>

                        <div className="plan-item-row__actions">
                          <button
                            type="button"
                            className="annotator-icon-btn"
                            aria-label="Переместить шаг выше"
                            disabled={isBusy || idx === 0}
                            onClick={() => void handleMoveItem(activePlan, idx, -1)}
                          >
                            <ArrowUp size={15} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="annotator-icon-btn"
                            aria-label="Переместить шаг ниже"
                            disabled={isBusy || idx === activePlan.items.length - 1}
                            onClick={() => void handleMoveItem(activePlan, idx, 1)}
                          >
                            <ArrowDown size={15} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="annotator-item__delete"
                            aria-label={`Удалить шаг «${item.title}»`}
                            disabled={isBusy}
                            onClick={() => void handleDeletePlanItem(activePlan, item.id)}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}

              <form className="plan-add-form" onSubmit={handleAddPlanItem}>
                <div className="teacher-form-row">
                  <div className="field field--kind">
                    <label className="field__label" htmlFor="plan-item-kind">
                      Тип шага
                    </label>
                    <select
                      id="plan-item-kind"
                      className="input teacher-select"
                      value={itemKind}
                      onChange={(event) => {
                        setItemKind(event.target.value as PlanItemKind);
                        setItemLessonId('');
                        setItemAssignmentId('');
                      }}
                    >
                      <option value="lesson">Конспект</option>
                      <option value="assignment">Задание</option>
                      <option value="milestone">Этап</option>
                    </select>
                  </div>

                  {itemKind === 'lesson' ? (
                    <div className="field">
                      <label className="field__label" htmlFor="plan-item-lesson">
                        Конспект
                      </label>
                      <select
                        id="plan-item-lesson"
                        className="input teacher-select"
                        value={itemLessonId}
                        onChange={(event) => {
                          const id = event.target.value;
                          setItemLessonId(id);
                          const chosen = notes.find((n) => n.id === id);
                          if (chosen) setItemTitle(chosen.title);
                        }}
                      >
                        <option value="">Выберите конспект…</option>
                        {notes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.topic ? `${n.topic}: ` : ''}
                            {n.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  {itemKind === 'assignment' ? (
                    <div className="field">
                      <label className="field__label" htmlFor="plan-item-assignment">
                        Назначенная работа
                      </label>
                      <select
                        id="plan-item-assignment"
                        className="input teacher-select"
                        value={itemAssignmentId}
                        onChange={(event) => {
                          const id = event.target.value;
                          setItemAssignmentId(id);
                          const chosen = assignments.find((a) => a.id === id);
                          if (chosen) setItemTitle(chosen.title);
                        }}
                      >
                        <option value="">Выберите задание…</option>
                        {assignments.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  <div className="field">
                    <label className="field__label" htmlFor="plan-item-title">
                      Название шага
                    </label>
                    <input
                      id="plan-item-title"
                      className="input"
                      type="text"
                      autoComplete="off"
                      value={itemTitle}
                      placeholder="Например, Повторить дроби и сдать тест…"
                      onChange={(event) => setItemTitle(event.target.value)}
                    />
                  </div>

                  <div className="field field--date">
                    <label className="field__label" htmlFor="plan-item-due">
                      Срок
                    </label>
                    <input
                      id="plan-item-due"
                      className="input"
                      type="date"
                      value={itemDueDate}
                      onChange={(event) => setItemDueDate(event.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="submit"
                    className="btn btn--secondary teacher-btn-sm"
                    disabled={addingItem || !itemTitle.trim()}
                  >
                    <Plus size={15} aria-hidden="true" />
                    <span>{addingItem ? 'Добавляем…' : 'Добавить шаг'}</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </section>

        {/* Recent Submissions */}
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
          if (!open) setConfirmDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              {confirmDelete?.kind === 'plan' ? 'Удалить учебный план?' : 'Удалить назначение?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {confirmDelete
                ? `Запись «${confirmDelete.label}» будет удалена без возможности восстановления.`
                : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary">Отмена</AlertDialog.Close>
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
