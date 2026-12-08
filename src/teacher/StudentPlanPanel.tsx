import { useState } from 'react';
import type { FormEvent } from 'react';
import { Toast } from '@base-ui/react/toast';
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { formatDate } from '../format';
import type { Note } from '../types';
import {
  createPlanItem,
  createStudyPlan,
  deletePlanItem,
  updatePlanItem,
} from './teacherApi';
import type {
  PlanItemKind,
  PlanItemStatus,
  StudyPlan,
  StudyPlanItem,
  TeacherAssignment,
} from './teacherTypes';

const PLAN_KIND_LABELS: Record<PlanItemKind, string> = {
  lesson: 'Урок',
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

function toEndOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const parsed = new Date(`${dateStr}T23:59:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export interface StudentPlanPanelProps {
  studentId: string;
  plans: StudyPlan[];
  activePlan: StudyPlan | null;
  notes: Note[];
  assignments: TeacherAssignment[];
  onSelectPlan: (planId: string) => void;
  onPlansChange: (updater: (prev: StudyPlan[]) => StudyPlan[]) => void;
  onRefreshPlans: () => Promise<void>;
  onRequestDeletePlan: (plan: StudyPlan) => void;
}

export function StudentPlanPanel({
  studentId,
  plans,
  activePlan,
  notes,
  assignments,
  onSelectPlan,
  onPlansChange,
  onRefreshPlans,
  onRequestDeletePlan,
}: StudentPlanPanelProps) {
  const toast = Toast.useToastManager();

  const [newPlanTitle, setNewPlanTitle] = useState('');
  const [creatingPlan, setCreatingPlan] = useState(false);

  const [itemKind, setItemKind] = useState<PlanItemKind>('lesson');
  const [itemLessonId, setItemLessonId] = useState('');
  const [itemAssignmentId, setItemAssignmentId] = useState('');
  const [itemTitle, setItemTitle] = useState('');
  const [itemDueDate, setItemDueDate] = useState('');
  const [addingItem, setAddingItem] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const handleCreatePlan = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = newPlanTitle.trim();
    if (!title || creatingPlan) return;
    setCreatingPlan(true);
    try {
      const created = await createStudyPlan({ studentId, title, active: true });
      onPlansChange((prev) => [created, ...prev]);
      onSelectPlan(created.id);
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
      await onRefreshPlans();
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
      onPlansChange((prev) =>
        prev.map((p) =>
          p.id === plan.id
            ? {
                ...p,
                items: p.items.map((it) =>
                  it.id === item.id ? { ...it, status: updated.status } : it,
                ),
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
      await onRefreshPlans();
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
      onPlansChange((prev) =>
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

  return (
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
                onClick={() => onSelectPlan(plan.id)}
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
              onClick={() => onRequestDeletePlan(activePlan)}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>Удалить план</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {!activePlan ? (
        <p className="meta">
          У ученика пока нет учебного плана. Задайте название в поле рядом и нажмите «Создать
          план», чтобы добавить уроки, задания и этапы.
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
                        isDone
                          ? `Вернуть шаг «${item.title}» в работу`
                          : `Отметить «${item.title}» выполненным`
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
                  <option value="lesson">Урок</option>
                  <option value="assignment">Задание</option>
                  <option value="milestone">Этап</option>
                </select>
              </div>

              {itemKind === 'lesson' ? (
                <div className="field">
                  <label className="field__label" htmlFor="plan-item-lesson">
                    Урок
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
                    <option value="">Выберите урок…</option>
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
  );
}
