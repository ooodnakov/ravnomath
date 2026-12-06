import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Toast } from '@base-ui/react/toast';
import {
  ArrowDown,
  ArrowUp,
  ListPlus,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError } from '../api';
import { plural, questionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { QUESTION_TYPE_LABELS } from './QuestionBankForm';
import {
  createPlanItem,
  createTeacherAssignment,
  fetchQuestionBank,
  fetchTeacherStudents,
} from './teacherApi';
import type {
  QuestionBankItem,
  StudentSummary,
  StudyPlan,
  TeacherAssignment,
  TeacherQuestion,
} from './teacherTypes';

type BuilderGradingMode = 'auto' | 'hybrid' | 'manual';

const GRADING_MODE_OPTIONS: ReadonlyArray<{
  value: BuilderGradingMode;
  label: string;
  hint: string;
}> = [
  {
    value: 'auto',
    label: 'Автоматическая',
    hint: 'Ответы проверяются автоматически',
  },
  {
    value: 'hybrid',
    label: 'Смешанная',
    hint: 'Автопроверка и ручная проверка открытых задач',
  },
  {
    value: 'manual',
    label: 'Ручная',
    hint: 'Все задания проверяет преподаватель',
  },
];

function defaultGradingMode(items: QuestionBankItem[]): BuilderGradingMode {
  return items.some((item) => item.question.type === 'open') ? 'hybrid' : 'auto';
}

function toServerGradingMode(mode: BuilderGradingMode): 'auto' | 'mixed' | 'manual' {
  return mode === 'hybrid' ? 'mixed' : mode;
}

function toEndOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const parsed = new Date(`${dateStr}T23:59:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function questionMaxPoints(q: TeacherQuestion): number {
  if (
    typeof q.maxPoints === 'number' &&
    Number.isInteger(q.maxPoints) &&
    q.maxPoints >= 1 &&
    q.maxPoints <= 100
  ) {
    return q.maxPoints;
  }
  return q.type === 'open' ? 2 : 1;
}

function buildHomeworkQuestion(
  item: QuestionBankItem,
  index: number,
  customNumber?: string,
): TeacherQuestion {
  const q = item.question;
  const topic = (q.topic || item.topic || '').trim().slice(0, 60);
  const maxPoints = questionMaxPoints(q);
  const cleanNum = typeof customNumber === 'string' ? customNumber.trim().slice(0, 24) : '';

  const base: TeacherQuestion = {
    id: `q${index + 1}`,
    type: q.type,
    prompt: q.prompt.trim(),
    maxPoints,
    ...(cleanNum ? { number: cleanNum } : {}),
    ...(topic ? { topic } : {}),
    ...(typeof q.hint === 'string' && q.hint.trim() ? { hint: q.hint.trim() } : {}),
  };

  if (q.type === 'choice') {
    const options = Array.isArray(q.options) ? q.options.map((opt) => opt.trim()) : [];
    const answer = typeof q.answer === 'string' ? q.answer.trim() : options[0] ?? '';
    return { ...base, options, answer };
  }

  if (q.type === 'number') {
    const num =
      typeof q.answer === 'number'
        ? q.answer
        : Number(String(q.answer ?? '').trim().replace(',', '.'));
    return { ...base, answer: num };
  }

  if (q.type === 'fraction') {
    const answer =
      q.answer && typeof q.answer === 'object' && 'numerator' in q.answer && 'denominator' in q.answer
        ? `${q.answer.numerator}/${q.answer.denominator}`
        : String(q.answer ?? '').trim();
    return { ...base, answer };
  }

  if (q.type === 'expression') {
    return {
      ...base,
      answer: typeof q.answer === 'string' ? q.answer.trim() : '',
      ...(typeof q.placeholder === 'string' && q.placeholder.trim()
        ? { placeholder: q.placeholder.trim() }
        : {}),
      ...(Array.isArray(q.variables) && q.variables.length > 0 ? { variables: q.variables } : {}),
    };
  }

  return {
    ...base,
    ...(typeof q.answer === 'string' && q.answer.trim() ? { answer: q.answer.trim() } : {}),
    ...(typeof q.rubric === 'string' && q.rubric.trim() ? { rubric: q.rubric.trim() } : {}),
  };
}

async function createTeacherHomework(payload: {
  title: string;
  description?: string;
  questions: TeacherQuestion[];
  gradingMode: 'auto' | 'mixed' | 'manual';
  allowAttachments: boolean;
}): Promise<{ id: string }> {
  let response: Response;
  try {
    response = await fetch('/api/teacher/homework', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new ApiError('Нет соединения с сервером. Проверьте интернет.', 0);
  }

  const raw = await response.text();
  let data: Record<string, unknown> | null = null;
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const serverMessage =
      data && typeof data.error === 'string' && data.error.trim()
        ? data.error
        : response.status >= 500
          ? 'Сервер не ответил. Попробуйте ещё раз через минуту.'
          : 'Не получилось создать домашнюю работу.';
    throw new ApiError(serverMessage, response.status);
  }

  const id = data && typeof data.id === 'string' ? data.id : '';
  if (!id) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }
  return { id };
}

export interface HomeworkFromBankResult {
  homeworkId: string;
  title: string;
  assignments: TeacherAssignment[];
  addedToPlan: boolean;
}

export interface HomeworkFromBankDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-selected bank items in teacher's chosen order (from QuestionBankPanel). */
  initialItems?: QuestionBankItem[];
  /** Already loaded bank items if available; fetched automatically on open otherwise. */
  bankItems?: QuestionBankItem[];
  /** Pre-selected target student (when opened from StudentAssignPanel). */
  targetStudentId?: string;
  /** Optional active study plan for targetStudentId. */
  activePlan?: StudyPlan | null;
  onCreated?: (result: HomeworkFromBankResult) => void;
}

export function HomeworkFromBankDialog({
  open,
  onOpenChange,
  initialItems,
  bankItems: providedBankItems,
  targetStudentId,
  activePlan,
  onCreated,
}: HomeworkFromBankDialogProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const toast = Toast.useToastManager();

  const [selectedItems, setSelectedItems] = useState<QuestionBankItem[]>([]);
  const [customNumbers, setCustomNumbers] = useState<Record<string, string>>({});
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [gradingMode, setGradingMode] = useState<BuilderGradingMode>('auto');
  const [gradingModeTouched, setGradingModeTouched] = useState(false);
  const [allowAttachments, setAllowAttachments] = useState(true);

  // Bank picker state (always shown if opened without initialItems, toggleable otherwise)
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [fetchedBank, setFetchedBank] = useState<QuestionBankItem[]>([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankSearch, setBankSearch] = useState('');
  const [bankTopicFilter, setBankTopicFilter] = useState('');

  // Optional immediate assignment state
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [studentsError, setStudentsError] = useState<string | null>(null);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [studentSearch, setStudentSearch] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('3');
  const [showAnswersAfterReview, setShowAnswersAfterReview] = useState(true);
  const [addToPlan, setAddToPlan] = useState(true);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdHomeworkId, setCreatedHomeworkId] = useState<string | null>(null);

  const wasOpenRef = useRef(false);

  const allBankItems = useMemo(
    () => (providedBankItems && providedBankItems.length > 0 ? providedBankItems : fetchedBank),
    [providedBankItems, fetchedBank],
  );

  // Reset form state only on closed -> open transitions so parent re-renders never wipe edits
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    const initial = initialItems ? [...initialItems] : [];
    setSelectedItems(initial);
    setCustomNumbers({});
    setTitle('');
    setDescription('');
    setGradingMode(defaultGradingMode(initial));
    setGradingModeTouched(false);
    setAllowAttachments(true);
    setShowBankPicker(initial.length === 0);
    setBankSearch('');
    setBankTopicFilter('');
    setStudentSearch('');
    setSelectedStudentIds(targetStudentId ? [targetStudentId] : []);
    setDueDate('');
    setMaxAttempts('3');
    setShowAnswersAfterReview(true);
    setAddToPlan(Boolean(targetStudentId && activePlan));
    setFormError(null);
    setProgressText(null);
    setCreatedHomeworkId(null);
  }, [open, initialItems, targetStudentId, activePlan]);

  // Auto-update grading mode when selected questions change unless teacher picked explicitly
  useEffect(() => {
    if (!open || gradingModeTouched) return;
    setGradingMode(defaultGradingMode(selectedItems));
  }, [open, selectedItems, gradingModeTouched]);

  const loadDialogResources = useCallback(
    async (signal?: AbortSignal) => {
      const needBank = !providedBankItems || providedBankItems.length === 0;
      if (needBank) {
        setBankLoading(true);
        setBankError(null);
      }
      setStudentsLoading(true);
      setStudentsError(null);

      const bankPromise = needBank
        ? fetchQuestionBank(undefined, signal)
            .then((items) => {
              if (!signal?.aborted) setFetchedBank(items);
            })
            .catch((err) => {
              if (err instanceof DOMException && err.name === 'AbortError') return;
              if (!signal?.aborted) {
                setBankError(
                  err instanceof ApiError ? err.message : 'Не получилось загрузить банк заданий.',
                );
              }
            })
            .finally(() => {
              if (!signal?.aborted) setBankLoading(false);
            })
        : Promise.resolve();

      const studentsPromise = fetchTeacherStudents(signal)
        .then((list) => {
          if (!signal?.aborted) setStudents(list);
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          if (!signal?.aborted) {
            setStudentsError(
              err instanceof ApiError ? err.message : 'Не получилось загрузить список учеников.',
            );
          }
        })
        .finally(() => {
          if (!signal?.aborted) setStudentsLoading(false);
        });

      await Promise.all([bankPromise, studentsPromise]);
    },
    [providedBankItems],
  );

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void loadDialogResources(controller.signal);
    return () => controller.abort();
  }, [open, loadDialogResources]);

  const selectedIdSet = useMemo(
    () => new Set(selectedItems.map((item) => item.id)),
    [selectedItems],
  );

  const bankTopics = useMemo(() => {
    const set = new Set<string>();
    for (const item of allBankItems) {
      const t = (item.topic || item.question.topic || '').trim();
      if (t) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [allBankItems]);

  const filteredBankItems = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    return allBankItems.filter((item) => {
      if (
        bankTopicFilter &&
        item.topic !== bankTopicFilter &&
        item.question.topic !== bankTopicFilter
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${item.topic} ${item.question.prompt} ${item.question.hint ?? ''} ${item.question.rubric ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allBankItems, bankSearch, bankTopicFilter]);

  const orderedStudents = useMemo(() => {
    const sorted = [...students].sort((a, b) => {
      if (targetStudentId) {
        if (a.id === targetStudentId) return -1;
        if (b.id === targetStudentId) return 1;
      }
      return a.fullName.localeCompare(b.fullName, 'ru');
    });
    const q = studentSearch.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((st) =>
      `${st.fullName} ${st.email} ${st.grade ?? ''}`.toLowerCase().includes(q),
    );
  }, [students, targetStudentId, studentSearch]);

  const totalMaxPoints = useMemo(
    () => selectedItems.reduce((sum, item) => sum + questionMaxPoints(item.question), 0),
    [selectedItems],
  );

  const toggleBankItem = (item: QuestionBankItem) => {
    setSelectedItems((prev) => {
      if (prev.some((existing) => existing.id === item.id)) {
        return prev.filter((existing) => existing.id !== item.id);
      }
      return [...prev, item];
    });
    setFormError(null);
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    setSelectedItems((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(nextIndex, 0, moved);
      return next;
    });
  };

  const removeItem = (id: string) => {
    setSelectedItems((prev) => prev.filter((item) => item.id !== id));
  };

  const toggleStudent = (studentId: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Укажите название домашней работы.');
      return;
    }
    if (trimmedTitle.length > 160) {
      setFormError('Название должно быть не длиннее 160 символов.');
      return;
    }
    if (selectedItems.length === 0) {
      setFormError('Выберите хотя бы одно задание из банка.');
      return;
    }
    if (selectedItems.length > 100) {
      setFormError('В одной домашней работе может быть не больше 100 заданий.');
      return;
    }

    const attemptsNum = Number(maxAttempts);
    if (
      selectedStudentIds.length > 0 &&
      (!Number.isInteger(attemptsNum) || attemptsNum < 1 || attemptsNum > 50)
    ) {
      setFormError('Число попыток должно быть целым числом от 1 до 50.');
      return;
    }

    setSubmitting(true);
    try {
      let homeworkId = createdHomeworkId;
      if (!homeworkId) {
        setProgressText('Создаём шаблон домашней работы…');
        const questions = selectedItems.map((item, idx) =>
          buildHomeworkQuestion(item, idx, customNumbers[item.id]),
        );
        const trimmedDescription = description.trim();
        const created = await createTeacherHomework({
          title: trimmedTitle,
          ...(trimmedDescription ? { description: trimmedDescription } : {}),
          questions,
          gradingMode: toServerGradingMode(gradingMode),
          allowAttachments,
        });
        homeworkId = created.id;
        setCreatedHomeworkId(homeworkId);
      }

      const dueIso = toEndOfDayIso(dueDate);
      const createdAssignments: TeacherAssignment[] = [];
      const failedStudents: Array<{ id: string; name: string; message: string }> = [];
      let addedToPlan = false;

      if (selectedStudentIds.length > 0) {
        const nameById = new Map(students.map((st) => [st.id, st.fullName]));
        for (let i = 0; i < selectedStudentIds.length; i += 1) {
          const stId = selectedStudentIds[i];
          setProgressText(
            selectedStudentIds.length === 1
              ? 'Назначаем работу ученику…'
              : `Назначаем ученикам (${i + 1} из ${selectedStudentIds.length})…`,
          );
          try {
            const assignment = await createTeacherAssignment({
              studentId: stId,
              homeworkId,
              dueAt: dueIso,
              maxAttempts: attemptsNum,
              showAnswersAfterReview,
            });
            createdAssignments.push(assignment);

            if (targetStudentId && stId === targetStudentId && activePlan && addToPlan) {
              const maxOrder = activePlan.items.reduce(
                (acc, item) => Math.max(acc, item.sortOrder),
                0,
              );
              const added = await createPlanItem(activePlan.id, {
                kind: 'assignment',
                assignmentId: assignment.id,
                title: assignment.title || trimmedTitle,
                dueAt: dueIso,
                sortOrder: maxOrder + 10,
              })
                .then(() => true)
                .catch(() => false);
              if (added) addedToPlan = true;
            }
          } catch (err) {
            failedStudents.push({
              id: stId,
              name: nameById.get(stId) || 'Ученик',
              message: err instanceof ApiError ? err.message : 'ошибка запроса',
            });
          }
        }
      }

      if (failedStudents.length > 0) {
        if (createdAssignments.length > 0) {
          onCreated?.({
            homeworkId,
            title: trimmedTitle,
            assignments: createdAssignments,
            addedToPlan,
          });
        }
        setSelectedStudentIds(failedStudents.map((f) => f.id));
        const names = failedStudents.map((f) => `${f.name} (${f.message})`).join(', ');
        setFormError(
          `Шаблон работы создан, но не получилось назначить часть учеников: ${names}. Нажмите кнопку ниже, чтобы повторить отправку только для них.`,
        );
        return;
      }

      onCreated?.({
        homeworkId,
        title: trimmedTitle,
        assignments: createdAssignments,
        addedToPlan,
      });

      const assignedCount = createdAssignments.length;
      toast.add({
        title:
          assignedCount > 0
            ? `Работа создана и назначена (${assignedCount} ${plural(assignedCount, ['ученику', 'ученикам', 'ученикам'])})`
            : 'Домашняя работа создана',
        description: trimmedTitle,
        type: 'success',
        timeout: 4000,
      });

      onOpenChange(false);
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Не получилось создать домашнюю работу.',
      );
    } finally {
      setSubmitting(false);
      setProgressText(null);
    }
  };

  const targetStudent = targetStudentId
    ? students.find((st) => st.id === targetStudentId) ?? null
    : null;

  const submitButtonLabel = submitting
    ? progressText || 'Сохраняем…'
    : createdHomeworkId
      ? 'Повторить назначение'
      : selectedStudentIds.length > 0
        ? `Создать и назначить (${selectedStudentIds.length})`
        : 'Создать домашнюю работу';

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="teacher-dialog-backdrop" />
        <Dialog.Popup className="teacher-dialog-popup hw-builder-popup">
          <div className="hw-builder__head">
            <div className="hw-builder__head-copy">
              <Dialog.Title className="teacher-dialog-title">
                Собрать домашнюю работу из банка
              </Dialog.Title>
              <Dialog.Description className="teacher-dialog-text">
                {targetStudent
                  ? `Соберите набор задач и сразу назначьте работу ученику ${targetStudent.fullName}.`
                  : 'Настройте порядок задач, параметры проверки и при желании сразу назначьте работу ученикам.'}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="annotator-icon-btn"
              aria-label="Закрыть окно"
              disabled={submitting}
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <form id={`${uid}-hw-builder-form`} className="hw-builder__body" onSubmit={handleSubmit}>
            {/* Metadata section */}
            <div className="hw-builder__section">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-title`}>
                  Название работы
                </label>
                <input
                  id={`${uid}-title`}
                  className="input"
                  type="text"
                  maxLength={160}
                  autoComplete="off"
                  disabled={submitting || createdHomeworkId !== null}
                  value={title}
                  placeholder="Например, Дроби и линейные уравнения…"
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-desc`}>
                  Описание (необязательно)
                </label>
                <textarea
                  id={`${uid}-desc`}
                  className="input split-comment-area hw-builder__desc"
                  rows={2}
                  disabled={submitting || createdHomeworkId !== null}
                  value={description}
                  placeholder="Краткая инструкция или примечание для ученика…"
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>

              <div className="hw-builder__settings-grid">
                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-grading-mode`}>
                    Режим проверки
                  </label>
                  <select
                    id={`${uid}-grading-mode`}
                    className="input teacher-select"
                    disabled={submitting || createdHomeworkId !== null}
                    value={gradingMode}
                    onChange={(event) => {
                      setGradingMode(event.target.value as BuilderGradingMode);
                      setGradingModeTouched(true);
                    }}
                  >
                    {GRADING_MODE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <span className="meta hw-builder__field-hint">
                    {GRADING_MODE_OPTIONS.find((opt) => opt.value === gradingMode)?.hint}
                  </span>
                </div>

                <div className="hw-builder__toggle-col">
                  <label className="teacher-checkbox">
                    <input
                      type="checkbox"
                      checked={allowAttachments}
                      disabled={submitting || createdHomeworkId !== null}
                      onChange={(event) => setAllowAttachments(event.target.checked)}
                    />
                    <span>Разрешить фото и PDF решений</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Selected questions section */}
            <div className="hw-builder__section">
              <div className="hw-builder__section-head">
                <div>
                  <h4 className="hw-builder__section-title">
                    Задания в работе{' '}
                    <span className="meta num">
                      ({questionCountLabel(selectedItems.length)}
                      {selectedItems.length > 0 ? ` · до ${totalMaxPoints} б.` : ''})
                    </span>
                  </h4>
                </div>
                {createdHomeworkId === null ? (
                  <button
                    type="button"
                    className="btn btn--secondary teacher-btn-sm"
                    onClick={() => setShowBankPicker((v) => !v)}
                  >
                    {showBankPicker ? (
                      <>
                        <X size={15} aria-hidden="true" />
                        <span>Скрыть банк</span>
                      </>
                    ) : (
                      <>
                        <Plus size={15} aria-hidden="true" />
                        <span>Добавить из банка</span>
                      </>
                    )}
                  </button>
                ) : null}
              </div>

              {selectedItems.length === 0 ? (
                <div className="hw-builder__empty meta">
                  Отметьте нужные задачи в банке ниже — они появятся здесь по порядку.
                </div>
              ) : (
                <ol className="hw-builder__selected-list">
                  {selectedItems.map((item, idx) => {
                    const q = item.question;
                    const topic = (item.topic || q.topic || '').trim();
                    return (
                      <li key={item.id} className="hw-builder__selected-row">
                        {createdHomeworkId === null ? (
                          <input
                            type="text"
                            className="input num hw-builder__order-input"
                            maxLength={24}
                            placeholder={String(idx + 1)}
                            aria-label={`Номер задания ${idx + 1}`}
                            disabled={submitting}
                            value={customNumbers[item.id] ?? ''}
                            onChange={(event) => {
                              const val = event.target.value;
                              setCustomNumbers((prev) => ({ ...prev, [item.id]: val }));
                            }}
                          />
                        ) : (
                          <span className="hw-builder__order num" aria-hidden="true">
                            {customNumbers[item.id]?.trim() || idx + 1}
                          </span>
                        )}
                        <div className="hw-builder__selected-main">
                          <div className="hw-builder__selected-tags">
                            <span className="teacher-pill">
                              {QUESTION_TYPE_LABELS[q.type] ?? q.type}
                            </span>
                            {topic ? <span className="topic-tag">{topic}</span> : null}
                            <span className="meta num">до {questionMaxPoints(q)} б.</span>
                          </div>
                          <div className="hw-builder__selected-prompt">
                            <MathText text={q.prompt} />
                          </div>
                        </div>
                        {createdHomeworkId === null ? (
                          <div className="hw-builder__selected-actions">
                            <button
                              type="button"
                              className="annotator-icon-btn"
                              aria-label={`Поднять задание ${idx + 1} выше`}
                              disabled={submitting || idx === 0}
                              onClick={() => moveItem(idx, -1)}
                            >
                              <ArrowUp size={15} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="annotator-icon-btn"
                              aria-label={`Опустить задание ${idx + 1} ниже`}
                              disabled={submitting || idx === selectedItems.length - 1}
                              onClick={() => moveItem(idx, 1)}
                            >
                              <ArrowDown size={15} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="annotator-item__delete"
                              aria-label={`Убрать задание ${idx + 1} из работы`}
                              disabled={submitting}
                              onClick={() => removeItem(item.id)}
                            >
                              <Trash2 size={15} aria-hidden="true" />
                            </button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              )}

              {/* Embedded searchable bank picker */}
              {showBankPicker && createdHomeworkId === null ? (
                <div className="hw-builder__picker" aria-label="Выбор заданий из банка">
                  <div className="hw-builder__picker-controls">
                    <div className="teacher-search-wrap hw-builder__picker-search">
                      <Search size={16} className="teacher-search-icon" aria-hidden="true" />
                      <label className="sr-only" htmlFor={`${uid}-picker-search`}>
                        Поиск заданий в банке
                      </label>
                      <input
                        id={`${uid}-picker-search`}
                        className="input teacher-search-input"
                        type="search"
                        autoComplete="off"
                        value={bankSearch}
                        placeholder="Поиск по условию или теме…"
                        onChange={(event) => setBankSearch(event.target.value)}
                      />
                    </div>

                    {bankTopics.length > 0 ? (
                      <select
                        className="input teacher-select hw-builder__picker-topic"
                        aria-label="Фильтр банка по теме"
                        value={bankTopicFilter}
                        onChange={(event) => setBankTopicFilter(event.target.value)}
                      >
                        <option value="">Все темы</option>
                        {bankTopics.map((topic) => (
                          <option key={topic} value={topic}>
                            {topic}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>

                  {bankLoading && allBankItems.length === 0 ? (
                    <p className="meta" role="status">
                      Загружаем банк заданий…
                    </p>
                  ) : bankError && allBankItems.length === 0 ? (
                    <div className="notice notice--error" role="alert">
                      {bankError}
                    </div>
                  ) : filteredBankItems.length === 0 ? (
                    <p className="meta">
                      {allBankItems.length === 0
                        ? 'В банке пока нет заданий. Добавьте задачи во вкладке «Курсы и банк».'
                        : 'По выбранным фильтрам задач не найдено.'}
                    </p>
                  ) : (
                    <ul className="hw-builder__picker-list">
                      {filteredBankItems.map((item) => {
                        const checked = selectedIdSet.has(item.id);
                        const topic = (item.topic || item.question.topic || '').trim();
                        return (
                          <li key={item.id} className="hw-builder__picker-item">
                            <label
                              className={`hw-builder__picker-row${checked ? ' hw-builder__picker-row--checked' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={submitting}
                                onChange={() => toggleBankItem(item)}
                              />
                              <div className="hw-builder__picker-copy">
                                <div className="hw-builder__selected-tags">
                                  <span className="teacher-pill">
                                    {QUESTION_TYPE_LABELS[item.question.type] ?? item.question.type}
                                  </span>
                                  {topic ? <span className="topic-tag">{topic}</span> : null}
                                  <span className="meta num">
                                    Сложность {item.difficulty}/5 · до{' '}
                                    {questionMaxPoints(item.question)} б.
                                  </span>
                                </div>
                                <div className="hw-builder__picker-prompt">
                                  <MathText text={item.question.prompt} />
                                </div>
                              </div>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>

            {/* Optional immediate assignment section */}
            <div className="hw-builder__section">
              <div className="hw-builder__section-head">
                <div>
                  <h4 className="hw-builder__section-title">Назначить ученикам сразу</h4>
                  <p className="meta">
                    Можно оставить список пустым — тогда сохранится только шаблон домашней работы.
                  </p>
                </div>
                {students.length > 0 ? (
                  <span className="teacher-pill num">
                    Выбрано: {selectedStudentIds.length}
                  </span>
                ) : null}
              </div>

              {studentsLoading && students.length === 0 ? (
                <p className="meta" role="status">
                  Загружаем список учеников…
                </p>
              ) : studentsError && students.length === 0 ? (
                <p className="meta">{studentsError}</p>
              ) : students.length === 0 ? (
                <p className="meta">
                  Привязанных учеников пока нет — создадим шаблон работы, а назначить его можно
                  позже.
                </p>
              ) : (
                <>
                  {students.length > 6 ? (
                    <div className="teacher-search-wrap hw-builder__student-search">
                      <Search size={16} className="teacher-search-icon" aria-hidden="true" />
                      <label className="sr-only" htmlFor={`${uid}-student-search`}>
                        Поиск ученика
                      </label>
                      <input
                        id={`${uid}-student-search`}
                        className="input teacher-search-input"
                        type="search"
                        autoComplete="off"
                        value={studentSearch}
                        placeholder="Найти ученика по имени или email…"
                        onChange={(event) => setStudentSearch(event.target.value)}
                      />
                    </div>
                  ) : null}

                  <ul className="hw-builder__student-list" aria-label="Выбор учеников для назначения">
                    {orderedStudents.map((student) => {
                      const checked = selectedStudentIds.includes(student.id);
                      const isTarget = student.id === targetStudentId;
                      return (
                        <li key={student.id}>
                          <label
                            className={`hw-builder__student-row${checked ? ' hw-builder__student-row--checked' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={submitting}
                              onChange={() => toggleStudent(student.id)}
                            />
                            <span className="hw-builder__student-info">
                              <span className="hw-builder__student-name">
                                {student.fullName}
                                {student.grade ? (
                                  <span className="meta"> · {student.grade}</span>
                                ) : null}
                              </span>
                              <span className="meta" translate="no">
                                {student.email}
                              </span>
                            </span>
                            {isTarget ? (
                              <span className="teacher-pill teacher-pill--accent">
                                текущий ученик
                              </span>
                            ) : null}
                          </label>
                        </li>
                      );
                    })}
                  </ul>

                  {selectedStudentIds.length > 0 ? (
                    <div className="hw-builder__assign-options">
                      <div className="teacher-form-row">
                        <div className="field field--date">
                          <label className="field__label" htmlFor={`${uid}-due-date`}>
                            Срок сдачи
                          </label>
                          <input
                            id={`${uid}-due-date`}
                            className="input"
                            type="date"
                            disabled={submitting}
                            value={dueDate}
                            onChange={(event) => setDueDate(event.target.value)}
                          />
                        </div>

                        <div className="field field--narrow">
                          <label className="field__label" htmlFor={`${uid}-attempts`}>
                            Попыток
                          </label>
                          <input
                            id={`${uid}-attempts`}
                            className="input num"
                            type="number"
                            min={1}
                            max={50}
                            disabled={submitting}
                            value={maxAttempts}
                            onChange={(event) => setMaxAttempts(event.target.value)}
                          />
                        </div>
                      </div>

                      <div className="teacher-checkbox-group">
                        <label className="teacher-checkbox">
                          <input
                            type="checkbox"
                            checked={showAnswersAfterReview}
                            disabled={submitting}
                            onChange={(event) => setShowAnswersAfterReview(event.target.checked)}
                          />
                          <span>Показывать правильные ответы после проверки</span>
                        </label>

                        {targetStudentId &&
                        activePlan &&
                        selectedStudentIds.includes(targetStudentId) ? (
                          <label className="teacher-checkbox">
                            <input
                              type="checkbox"
                              checked={addToPlan}
                              disabled={submitting}
                              onChange={(event) => setAddToPlan(event.target.checked)}
                            />
                            <span>Добавить в активный план «{activePlan.title}»</span>
                          </label>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {formError ? (
              <div className="notice notice--error" role="alert">
                {formError}
              </div>
            ) : null}
          </form>

          <div className="hw-builder__foot">
            <span className="meta num">
              {selectedItems.length > 0
                ? `${questionCountLabel(selectedItems.length)} · до ${totalMaxPoints} б.`
                : 'Задания не выбраны'}
            </span>
            <div className="teacher-dialog-actions">
              <Dialog.Close className="btn btn--secondary" disabled={submitting}>
                Отмена
              </Dialog.Close>
              <button
                type="submit"
                form={`${uid}-hw-builder-form`}
                className="btn"
                disabled={submitting || selectedItems.length === 0 || !title.trim()}
              >
                <ListPlus size={16} aria-hidden="true" />
                <span>{submitButtonLabel}</span>
              </button>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
