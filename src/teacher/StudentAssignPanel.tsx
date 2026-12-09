import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Toast } from '@base-ui/react/toast';
import { ListPlus, Plus, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, questionCountLabel } from '../format';
import {
  HOMEWORK_FORMAT_LABELS,
  countGradableQuestions,
  resolveHomeworkFormat,
} from '../questions';
import type { Homework } from '../types';
import { HomeworkFromBankDialog } from './HomeworkFromBankDialog';
import { createPlanItem, createTeacherAssignment } from './teacherApi';
import type { AssignmentStatus, StudyPlan, TeacherAssignment } from './teacherTypes';

const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  todo: 'Новое',
  in_progress: 'Черновик',
  submitted: 'На проверке',
  reviewed: 'Проверено',
  needs_revision: 'На доработке',
  revision: 'На доработке',
};

function toEndOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const parsed = new Date(`${dateStr}T23:59:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export interface StudentAssignPanelProps {
  studentId: string;
  homeworks: Homework[];
  assignments: TeacherAssignment[];
  activePlan: StudyPlan | null;
  wide?: boolean;
  onAssignmentCreated: (created: TeacherAssignment) => void;
  onRefreshPlans: () => Promise<void>;
  onRequestDeleteAssignment: (item: TeacherAssignment) => void;
  onDataMutated?: () => void;
}

export function StudentAssignPanel({
  studentId,
  homeworks,
  assignments,
  activePlan,
  wide = false,
  onAssignmentCreated,
  onRefreshPlans,
  onRequestDeleteAssignment,
  onDataMutated,
}: StudentAssignPanelProps) {
  const toast = Toast.useToastManager();

  const [assignHwId, setAssignHwId] = useState('');
  const [assignTitleOverride, setAssignTitleOverride] = useState('');
  const [assignDueDate, setAssignDueDate] = useState('');
  const [assignMaxAttempts, setAssignMaxAttempts] = useState('3');
  const [assignShowAnswers, setAssignShowAnswers] = useState(true);
  const [assignAddToPlan, setAssignAddToPlan] = useState(true);
  const [assigning, setAssigning] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);

  useEffect(() => {
    setAssignHwId((current) => current || homeworks[0]?.id || '');
  }, [homeworks]);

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

      onAssignmentCreated(created);

      if (assignAddToPlan && activePlan) {
        const maxOrder = activePlan.items.reduce((acc, it) => Math.max(acc, it.sortOrder), 0);
        await createPlanItem(activePlan.id, {
          kind: 'assignment',
          assignmentId: created.id,
          title: created.title || 'Домашняя работа',
          dueAt: dueIso,
          sortOrder: maxOrder + 10,
        }).catch(() => undefined);
        await onRefreshPlans();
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

  return (
    <section
      className={`sheet teacher-panel-card${wide ? ' student-detail__wide' : ''}`}
      aria-label="Назначить домашнюю работу"
    >
      <div className="teacher-panel-card__head">
        <h3>Назначить работу</h3>
        <button
          type="button"
          className="btn btn--secondary teacher-btn-sm"
          onClick={() => setBuilderOpen(true)}
        >
          <ListPlus size={16} aria-hidden="true" />
          <span>Собрать из банка задач</span>
        </button>
      </div>

      {homeworks.length === 0 ? (
        <p className="meta">
          Опубликованных шаблонов работ пока нет. Вы можете собрать работу из банка задач кнопкой
          выше.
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
              {homeworks.map((hw) => {
                const fmt = resolveHomeworkFormat({
                  gradingMode: hw.gradingMode,
                  allowAttachments: hw.allowAttachments,
                  questions: hw.questions,
                });
                return (
                  <option key={hw.id} value={hw.id}>
                    [{HOMEWORK_FORMAT_LABELS[fmt]}] {hw.title} (
                    {questionCountLabel(countGradableQuestions(hw.questions))})
                  </option>
                );
              })}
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

            <div className="field field--date">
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
                  onClick={() => onRequestDeleteAssignment(item)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <HomeworkFromBankDialog
        open={builderOpen}
        onOpenChange={setBuilderOpen}
        targetStudentId={studentId}
        activePlan={activePlan}
        onCreated={(result) => {
          const forStudent = result.assignments.find((item) => item.studentId === studentId);
          if (forStudent) {
            onAssignmentCreated(forStudent);
          }
          if (result.addedToPlan) {
            void onRefreshPlans();
          }
          onDataMutated?.();
        }}
      />
    </section>
  );
}
