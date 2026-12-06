import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { ApiError } from '../api';
import { formatAnswer } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import {
  createBankQuestion,
  createCourse,
  createCourseModule,
  deleteBankQuestion,
  deleteCourse,
  deleteCourseModule,
  fetchQuestionBank,
  updateBankQuestion,
} from './teacherApi';
import type {
  Course,
  CourseStatus,
  ExtendedQuestionType,
  QuestionBankItem,
  TeacherQuestion,
} from './teacherTypes';

type SubTab = 'courses' | 'bank';

const COURSE_STATUS_LABELS: Record<CourseStatus, string> = {
  active: 'Активный',
  draft: 'Черновик',
  archived: 'Архив',
};

const QUESTION_TYPE_LABELS: Record<ExtendedQuestionType, string> = {
  choice: 'Выбор варианта',
  number: 'Число',
  fraction: 'Дробь',
  open: 'Развёрнутый ответ',
};

const DIFFICULTY_LABELS: Record<number, string> = {
  1: '1 — Базовый',
  2: '2 — Стандартный',
  3: '3 — Повышенный',
  4: '4 — Сложный',
  5: '5 — Олимпиадный',
};

const INTEGER_RE = /^[+-]?\d+$/;

interface BankFormState {
  editingId: string | null;
  topic: string;
  difficulty: number;
  type: ExtendedQuestionType;
  prompt: string;
  hint: string;
  maxPoints: string;
  options: string[];
  correctOptionIndex: number;
  numberAnswer: string;
  numerator: string;
  denominator: string;
  openAnswer: string;
  openRubric: string;
}

function emptyBankForm(): BankFormState {
  return {
    editingId: null,
    topic: '',
    difficulty: 2,
    type: 'choice',
    prompt: '',
    hint: '',
    maxPoints: '1',
    options: ['', ''],
    correctOptionIndex: 0,
    numberAnswer: '',
    numerator: '',
    denominator: '',
    openAnswer: '',
    openRubric: '',
  };
}

function bankFormFromItem(item: QuestionBankItem): BankFormState {
  const q = item.question;
  const form = emptyBankForm();
  form.editingId = item.id;
  form.topic = item.topic || q.topic || '';
  form.difficulty = Math.max(1, Math.min(5, item.difficulty || 2));
  form.type = q.type || 'choice';
  form.prompt = q.prompt || '';
  form.hint = q.hint || '';
  form.maxPoints = String(q.maxPoints ?? (q.type === 'open' ? 2 : 1));

  if (q.type === 'choice') {
    const opts = Array.isArray(q.options) && q.options.length >= 2 ? [...q.options] : ['', ''];
    form.options = opts;
    const ansIdx = typeof q.answer === 'string' ? opts.indexOf(q.answer) : 0;
    form.correctOptionIndex = ansIdx >= 0 ? ansIdx : 0;
  } else if (q.type === 'number') {
    form.numberAnswer = q.answer !== undefined ? String(q.answer) : '';
  } else if (q.type === 'fraction') {
    if (typeof q.answer === 'string' && q.answer.includes('/')) {
      const [num, den] = q.answer.split('/');
      form.numerator = (num ?? '').trim();
      form.denominator = (den ?? '').trim();
    } else if (q.answer && typeof q.answer === 'object') {
      form.numerator = String(q.answer.numerator);
      form.denominator = String(q.answer.denominator);
    }
  } else if (q.type === 'open') {
    form.openAnswer = typeof q.answer === 'string' ? q.answer : '';
    form.openRubric = q.rubric ?? '';
  }

  return form;
}

export interface CoursesBankViewProps {
  courses: Course[];
  onCoursesChange: (courses: Course[]) => void;
  onReloadCourses: () => Promise<void>;
}

export function CoursesBankView({
  courses,
  onCoursesChange,
  onReloadCourses,
}: CoursesBankViewProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const toast = Toast.useToastManager();

  const [subTab, setSubTab] = useState<SubTab>('courses');

  // Courses state
  const [courseTitle, setCourseTitle] = useState('');
  const [courseGrade, setCourseGrade] = useState('');
  const [courseStatus, setCourseStatus] = useState<CourseStatus>('active');
  const [courseDesc, setCourseDesc] = useState('');
  const [creatingCourse, setCreatingCourse] = useState(false);

  const [moduleDrafts, setModuleDrafts] = useState<
    Record<string, { title: string; topic: string }>
  >({});
  const [busyModuleCourse, setBusyModuleCourse] = useState<string | null>(null);

  // Question Bank state
  const [bankItems, setBankItems] = useState<QuestionBankItem[]>([]);
  const [bankLoading, setBankLoading] = useState(true);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankQuery, setBankQuery] = useState('');
  const [bankTopic, setBankTopic] = useState('');
  const [bankDifficulty, setBankDifficulty] = useState<string>('');

  const [showBankForm, setShowBankForm] = useState(false);
  const [bankForm, setBankForm] = useState<BankFormState>(emptyBankForm);
  const [bankFormError, setBankFormError] = useState<string | null>(null);
  const [savingBankItem, setSavingBankItem] = useState(false);

  // Confirm delete dialog
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'course'; id: string; label: string }
    | { kind: 'bank'; id: string; label: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const loadBank = useCallback(async (signal?: AbortSignal) => {
    setBankLoading(true);
    setBankError(null);
    try {
      const items = await fetchQuestionBank(undefined, signal);
      setBankItems(items);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setBankError(err instanceof ApiError ? err.message : 'Не получилось загрузить банк заданий.');
    } finally {
      setBankLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadBank(controller.signal);
    return () => controller.abort();
  }, [loadBank]);

  const knownTopics = useMemo(() => {
    const set = new Set<string>();
    for (const c of courses) {
      for (const m of c.modules) {
        if (m.topic.trim()) set.add(m.topic.trim());
      }
    }
    for (const item of bankItems) {
      if (item.topic.trim()) set.add(item.topic.trim());
      if (item.question.topic?.trim()) set.add(item.question.topic.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }, [courses, bankItems]);

  const filteredBank = useMemo(() => {
    const q = bankQuery.trim().toLowerCase();
    const diff = bankDifficulty ? Number(bankDifficulty) : null;
    return bankItems.filter((item) => {
      if (bankTopic && item.topic !== bankTopic && item.question.topic !== bankTopic) return false;
      if (diff !== null && item.difficulty !== diff) return false;
      if (q) {
        const hay = `${item.topic} ${item.question.prompt} ${item.question.hint ?? ''} ${item.question.rubric ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bankItems, bankQuery, bankTopic, bankDifficulty]);

  const handleCreateCourse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = courseTitle.trim();
    if (!title || creatingCourse) return;
    setCreatingCourse(true);
    try {
      const created = await createCourse({
        title,
        gradeRange: courseGrade.trim(),
        status: courseStatus,
        description: courseDesc.trim(),
      });
      onCoursesChange([created, ...courses]);
      setCourseTitle('');
      setCourseGrade('');
      setCourseDesc('');
      toast.add({ title: 'Курс создан', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось создать курс',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setCreatingCourse(false);
    }
  };

  const handleAddModule = async (event: FormEvent<HTMLFormElement>, course: Course) => {
    event.preventDefault();
    const draft = moduleDrafts[course.id];
    const title = draft?.title?.trim() ?? '';
    if (!title || busyModuleCourse) return;
    setBusyModuleCourse(course.id);
    try {
      const maxOrder = course.modules.reduce((acc, m) => Math.max(acc, m.sortOrder), 0);
      const created = await createCourseModule(course.id, {
        title,
        topic: draft?.topic?.trim() ?? '',
        sortOrder: maxOrder + 10,
      });
      onCoursesChange(
        courses.map((c) => (c.id === course.id ? { ...c, modules: [...c.modules, created] } : c)),
      );
      setModuleDrafts((prev) => ({ ...prev, [course.id]: { title: '', topic: '' } }));
      toast.add({ title: 'Модуль добавлен', type: 'success', timeout: 2500 });
    } catch (err) {
      toast.add({
        title: 'Не получилось добавить модуль',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyModuleCourse(null);
    }
  };

  const handleDeleteModule = async (courseId: string, moduleId: string) => {
    if (busyModuleCourse) return;
    setBusyModuleCourse(courseId);
    try {
      await deleteCourseModule(courseId, moduleId);
      onCoursesChange(
        courses.map((c) =>
          c.id === courseId ? { ...c, modules: c.modules.filter((m) => m.id !== moduleId) } : c,
        ),
      );
      toast.add({ title: 'Модуль удалён', type: 'success', timeout: 2500 });
    } catch (err) {
      toast.add({
        title: 'Не получилось удалить модуль',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyModuleCourse(null);
    }
  };

  const buildBankQuestionPayload = (): {
    topic: string;
    difficulty: number;
    question: TeacherQuestion;
  } | null => {
    const prompt = bankForm.prompt.trim();
    if (!prompt) {
      setBankFormError('Напишите условие задания.');
      return null;
    }
    const maxPts = Number(bankForm.maxPoints);
    if (!Number.isInteger(maxPts) || maxPts < 1 || maxPts > 100) {
      setBankFormError('Максимум баллов должен быть целым числом от 1 до 100.');
      return null;
    }

    const topic = bankForm.topic.trim();
    const base: TeacherQuestion = {
      id: 'q1',
      type: bankForm.type,
      prompt,
      maxPoints: maxPts,
      ...(topic ? { topic } : {}),
      ...(bankForm.hint.trim() ? { hint: bankForm.hint.trim() } : {}),
    };

    if (bankForm.type === 'choice') {
      const options = bankForm.options.map((o) => o.trim());
      if (options.length < 2 || options.some((o) => !o)) {
        setBankFormError('Заполните не меньше двух вариантов ответа.');
        return null;
      }
      if (new Set(options).size !== options.length) {
        setBankFormError('Варианты ответа не должны повторяться.');
        return null;
      }
      const chosen = options[bankForm.correctOptionIndex] ?? options[0];
      return {
        topic,
        difficulty: bankForm.difficulty,
        question: { ...base, options, answer: chosen },
      };
    }

    if (bankForm.type === 'number') {
      const raw = bankForm.numberAnswer.trim().replace(',', '.');
      const num = Number(raw);
      if (!raw || !Number.isFinite(num)) {
        setBankFormError('Введите правильный числовой ответ.');
        return null;
      }
      return {
        topic,
        difficulty: bankForm.difficulty,
        question: { ...base, answer: num },
      };
    }

    if (bankForm.type === 'fraction') {
      const numRaw = bankForm.numerator.trim();
      const denRaw = bankForm.denominator.trim();
      if (!INTEGER_RE.test(numRaw) || !INTEGER_RE.test(denRaw) || Number(denRaw) === 0) {
        setBankFormError('Укажите целые числитель и знаменатель, знаменатель не равен нулю.');
        return null;
      }
      return {
        topic,
        difficulty: bankForm.difficulty,
        question: { ...base, answer: `${Number(numRaw)}/${Number(denRaw)}` },
      };
    }

    return {
      topic,
      difficulty: bankForm.difficulty,
      question: {
        ...base,
        ...(bankForm.openAnswer.trim() ? { answer: bankForm.openAnswer.trim() } : {}),
        ...(bankForm.openRubric.trim() ? { rubric: bankForm.openRubric.trim() } : {}),
      },
    };
  };

  const handleSaveBankItem = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingBankItem) return;
    setBankFormError(null);

    const payload = buildBankQuestionPayload();
    if (!payload) return;

    setSavingBankItem(true);
    try {
      if (bankForm.editingId) {
        const updated = await updateBankQuestion(bankForm.editingId, payload);
        setBankItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
        toast.add({ title: 'Задание обновлено', type: 'success', timeout: 3000 });
      } else {
        const created = await createBankQuestion(payload);
        setBankItems((prev) => [created, ...prev]);
        toast.add({ title: 'Задание добавлено в банк', type: 'success', timeout: 3000 });
      }
      setBankForm(emptyBankForm());
      setShowBankForm(false);
    } catch (err) {
      setBankFormError(
        err instanceof ApiError ? err.message : 'Не получилось сохранить задание.',
      );
    } finally {
      setSavingBankItem(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'course') {
        await deleteCourse(pendingDelete.id);
        onCoursesChange(courses.filter((c) => c.id !== pendingDelete.id));
        toast.add({ title: 'Курс удалён', type: 'success', timeout: 3000 });
      } else {
        await deleteBankQuestion(pendingDelete.id);
        setBankItems((prev) => prev.filter((it) => it.id !== pendingDelete.id));
        toast.add({ title: 'Задание удалено из банка', type: 'success', timeout: 3000 });
      }
      setPendingDelete(null);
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

  return (
    <section className="teacher-section" aria-label="Курсы и банк заданий">
      <div className="teacher-toolbar-row">
        <div className="teacher-segmented" role="tablist" aria-label="Подразделы курсов и банка">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'courses'}
            className={`teacher-segmented__btn${subTab === 'courses' ? ' teacher-segmented__btn--active' : ''}`}
            onClick={() => setSubTab('courses')}
          >
            <span>Курсы и модули</span>
            <span className="teacher-segmented__count num">{courses.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'bank'}
            className={`teacher-segmented__btn${subTab === 'bank' ? ' teacher-segmented__btn--active' : ''}`}
            onClick={() => setSubTab('bank')}
          >
            <span>Банк заданий</span>
            <span className="teacher-segmented__count num">{bankItems.length}</span>
          </button>
        </div>

        {subTab === 'bank' ? (
          <button
            type="button"
            className="btn teacher-btn-sm"
            onClick={() => {
              if (showBankForm && !bankForm.editingId) {
                setShowBankForm(false);
              } else {
                setBankForm(emptyBankForm());
                setBankFormError(null);
                setShowBankForm(true);
              }
            }}
          >
            <Plus size={16} aria-hidden="true" />
            <span>Новое задание</span>
          </button>
        ) : null}
      </div>

      <datalist id={`${uid}-topics`}>
        {knownTopics.map((topic) => (
          <option key={topic} value={topic} />
        ))}
      </datalist>

      {subTab === 'courses' ? (
        <div className="courses-layout">
          <form className="sheet teacher-panel-card teacher-form" onSubmit={handleCreateCourse}>
            <h3>Новый курс</h3>
            <div className="teacher-form-row">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-course-title`}>
                  Название курса
                </label>
                <input
                  id={`${uid}-course-title`}
                  className="input"
                  type="text"
                  autoComplete="off"
                  value={courseTitle}
                  placeholder="Например, Алгебра 7 класс…"
                  onChange={(event) => setCourseTitle(event.target.value)}
                />
              </div>

              <div className="field field--narrow">
                <label className="field__label" htmlFor={`${uid}-course-grade`}>
                  Класс
                </label>
                <input
                  id={`${uid}-course-grade`}
                  className="input"
                  type="text"
                  autoComplete="off"
                  value={courseGrade}
                  placeholder="6–7…"
                  onChange={(event) => setCourseGrade(event.target.value)}
                />
              </div>

              <div className="field field--kind">
                <label className="field__label" htmlFor={`${uid}-course-status`}>
                  Статус
                </label>
                <select
                  id={`${uid}-course-status`}
                  className="input teacher-select"
                  value={courseStatus}
                  onChange={(event) => setCourseStatus(event.target.value as CourseStatus)}
                >
                  <option value="active">Активный</option>
                  <option value="draft">Черновик</option>
                  <option value="archived">Архив</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label className="field__label" htmlFor={`${uid}-course-desc`}>
                Описание
              </label>
              <textarea
                id={`${uid}-course-desc`}
                className="input split-comment-area"
                rows={2}
                value={courseDesc}
                placeholder="Кратко о программе и целях курса…"
                onChange={(event) => setCourseDesc(event.target.value)}
              />
            </div>

            <div>
              <button
                type="submit"
                className="btn teacher-btn-sm"
                disabled={creatingCourse || !courseTitle.trim()}
              >
                <Plus size={16} aria-hidden="true" />
                <span>{creatingCourse ? 'Создаём…' : 'Создать курс'}</span>
              </button>
            </div>
          </form>

          {courses.length === 0 ? (
            <div className="sheet teacher-empty-card">
              <p className="teacher-empty-card__title">Курсов пока нет</p>
              <p className="meta">Создайте первый курс выше и разбейте его на тематические модули.</p>
              <button
                type="button"
                className="btn btn--secondary teacher-btn-sm"
                onClick={() => void onReloadCourses()}
              >
                Обновить список
              </button>
            </div>
          ) : (
            <ul className="course-list">
              {courses.map((course) => {
                const modDraft = moduleDrafts[course.id] ?? { title: '', topic: '' };
                return (
                  <li key={course.id} className="sheet course-card">
                    <div className="course-card__head">
                      <div>
                        <div className="course-card__title-row">
                          <h3>{course.title}</h3>
                          {course.gradeRange ? (
                            <span className="meta">{course.gradeRange} кл.</span>
                          ) : null}
                          <span className="teacher-pill">
                            {COURSE_STATUS_LABELS[course.status] ?? course.status}
                          </span>
                        </div>
                        {course.description ? (
                          <p className="course-card__desc meta">{course.description}</p>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        className="annotator-item__delete"
                        aria-label={`Удалить курс ${course.title}`}
                        onClick={() =>
                          setPendingDelete({ kind: 'course', id: course.id, label: course.title })
                        }
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>

                    <div className="course-modules">
                      <h4 className="teacher-sublist__title">
                        Модули ({course.modules.length})
                      </h4>
                      {course.modules.length === 0 ? (
                        <p className="meta">Модулей пока нет.</p>
                      ) : (
                        <ol className="teacher-flat-list">
                          {course.modules.map((mod, idx) => (
                            <li key={mod.id} className="teacher-flat-row">
                              <div className="teacher-flat-row__main">
                                <div className="course-module-title">
                                  <span className="meta num">{idx + 1}.</span>
                                  <span className="teacher-flat-row__title">{mod.title}</span>
                                  {mod.topic ? <span className="topic-tag">{mod.topic}</span> : null}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="annotator-item__delete"
                                aria-label={`Удалить модуль ${mod.title}`}
                                disabled={busyModuleCourse === course.id}
                                onClick={() => void handleDeleteModule(course.id, mod.id)}
                              >
                                <Trash2 size={15} aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}

                      <form
                        className="module-add-row"
                        onSubmit={(event) => void handleAddModule(event, course)}
                      >
                        <label className="sr-only" htmlFor={`${uid}-mod-title-${course.id}`}>
                          Название модуля
                        </label>
                        <input
                          id={`${uid}-mod-title-${course.id}`}
                          className="input teacher-input-compact"
                          type="text"
                          autoComplete="off"
                          value={modDraft.title}
                          placeholder="Название нового модуля…"
                          onChange={(event) =>
                            setModuleDrafts((prev) => ({
                              ...prev,
                              [course.id]: { ...modDraft, title: event.target.value },
                            }))
                          }
                        />
                        <label className="sr-only" htmlFor={`${uid}-mod-topic-${course.id}`}>
                          Тема модуля
                        </label>
                        <input
                          id={`${uid}-mod-topic-${course.id}`}
                          className="input teacher-input-compact module-add-row__topic"
                          type="text"
                          list={`${uid}-topics`}
                          autoComplete="off"
                          value={modDraft.topic}
                          placeholder="Тема…"
                          onChange={(event) =>
                            setModuleDrafts((prev) => ({
                              ...prev,
                              [course.id]: { ...modDraft, topic: event.target.value },
                            }))
                          }
                        />
                        <button
                          type="submit"
                          className="btn btn--secondary teacher-btn-sm"
                          disabled={busyModuleCourse === course.id || !modDraft.title.trim()}
                        >
                          <Plus size={15} aria-hidden="true" />
                          <span>Добавить модуль</span>
                        </button>
                      </form>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="bank-layout">
          {showBankForm ? (
            <form
              className="sheet teacher-panel-card teacher-form"
              onSubmit={handleSaveBankItem}
            >
              <div className="teacher-panel-card__head">
                <h3>
                  {bankForm.editingId ? 'Редактирование задания' : 'Новое задание в банк'}
                </h3>
                <button
                  type="button"
                  className="btn btn--quiet teacher-btn-sm"
                  onClick={() => {
                    setShowBankForm(false);
                    setBankForm(emptyBankForm());
                    setBankFormError(null);
                  }}
                >
                  <X size={16} aria-hidden="true" />
                  <span>Закрыть</span>
                </button>
              </div>

              <div className="teacher-form-row">
                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-bank-type`}>
                    Тип задания
                  </label>
                  <select
                    id={`${uid}-bank-type`}
                    className="input teacher-select"
                    value={bankForm.type}
                    onChange={(event) =>
                      setBankForm((prev) => ({
                        ...prev,
                        type: event.target.value as ExtendedQuestionType,
                        maxPoints: event.target.value === 'open' && prev.maxPoints === '1' ? '2' : prev.maxPoints,
                      }))
                    }
                  >
                    {(Object.keys(QUESTION_TYPE_LABELS) as ExtendedQuestionType[]).map((t) => (
                      <option key={t} value={t}>
                        {QUESTION_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-bank-topic`}>
                    Тема
                  </label>
                  <input
                    id={`${uid}-bank-topic`}
                    className="input"
                    type="text"
                    list={`${uid}-topics`}
                    autoComplete="off"
                    value={bankForm.topic}
                    placeholder="Дроби, Уравнения…"
                    onChange={(event) =>
                      setBankForm((prev) => ({ ...prev, topic: event.target.value }))
                    }
                  />
                </div>

                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-bank-diff`}>
                    Сложность
                  </label>
                  <select
                    id={`${uid}-bank-diff`}
                    className="input teacher-select"
                    value={bankForm.difficulty}
                    onChange={(event) =>
                      setBankForm((prev) => ({ ...prev, difficulty: Number(event.target.value) }))
                    }
                  >
                    {[1, 2, 3, 4, 5].map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {DIFFICULTY_LABELS[lvl]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field field--narrow">
                  <label className="field__label" htmlFor={`${uid}-bank-points`}>
                    Баллы
                  </label>
                  <input
                    id={`${uid}-bank-points`}
                    className="input num"
                    type="number"
                    min={1}
                    max={100}
                    value={bankForm.maxPoints}
                    onChange={(event) =>
                      setBankForm((prev) => ({ ...prev, maxPoints: event.target.value }))
                    }
                  />
                </div>
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-bank-prompt`}>
                  Условие задания
                </label>
                <textarea
                  id={`${uid}-bank-prompt`}
                  className="input split-comment-area"
                  rows={3}
                  value={bankForm.prompt}
                  placeholder="Напишите условие, формулы заключайте в $...$…"
                  onChange={(event) =>
                    setBankForm((prev) => ({ ...prev, prompt: event.target.value }))
                  }
                />
                {bankForm.prompt.trim() ? (
                  <div className="annotator-preview">
                    <span className="meta">Предпросмотр</span>
                    <MathText text={bankForm.prompt.trim()} />
                  </div>
                ) : null}
              </div>

              {bankForm.type === 'choice' ? (
                <div className="teacher-form">
                  <span className="field__label">Варианты ответа</span>
                  {bankForm.options.map((opt, idx) => (
                    <div key={idx} className="bank-option-row">
                      <div className="bank-option-row__input">
                        <input
                          className="input"
                          type="text"
                          value={opt}
                          aria-label={`Вариант ${idx + 1}`}
                          placeholder={`Вариант ${idx + 1}…`}
                          onChange={(event) =>
                            setBankForm((prev) => ({
                              ...prev,
                              options: prev.options.map((v, i) =>
                                i === idx ? event.target.value : v,
                              ),
                            }))
                          }
                        />
                        {opt.includes('$') ? (
                          <div className="bank-option-row__preview">
                            <MathText text={opt} />
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="annotator-item__delete"
                        aria-label={`Удалить вариант ${idx + 1}`}
                        disabled={bankForm.options.length <= 2}
                        onClick={() =>
                          setBankForm((prev) => {
                            const nextOpts = prev.options.filter((_, i) => i !== idx);
                            return {
                              ...prev,
                              options: nextOpts,
                              correctOptionIndex: Math.min(
                                prev.correctOptionIndex,
                                nextOpts.length - 1,
                              ),
                            };
                          })
                        }
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                  <div className="teacher-form-row">
                    <button
                      type="button"
                      className="btn btn--secondary teacher-btn-sm"
                      disabled={bankForm.options.length >= 10}
                      onClick={() =>
                        setBankForm((prev) => ({ ...prev, options: [...prev.options, ''] }))
                      }
                    >
                      <Plus size={15} aria-hidden="true" />
                      <span>Добавить вариант</span>
                    </button>

                    <div className="field">
                      <label className="field__label" htmlFor={`${uid}-bank-correct-choice`}>
                        Правильный вариант
                      </label>
                      <select
                        id={`${uid}-bank-correct-choice`}
                        className="input teacher-select"
                        value={bankForm.correctOptionIndex}
                        onChange={(event) =>
                          setBankForm((prev) => ({
                            ...prev,
                            correctOptionIndex: Number(event.target.value),
                          }))
                        }
                      >
                        {bankForm.options.map((opt, idx) => (
                          <option key={idx} value={idx}>
                            {opt.trim() || `Вариант ${idx + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ) : null}

              {bankForm.type === 'number' ? (
                <div className="field field--medium">
                  <label className="field__label" htmlFor={`${uid}-bank-num-ans`}>
                    Правильный ответ числом
                  </label>
                  <input
                    id={`${uid}-bank-num-ans`}
                    className="input num"
                    type="text"
                    inputMode="decimal"
                    value={bankForm.numberAnswer}
                    placeholder="Например, 42…"
                    onChange={(event) =>
                      setBankForm((prev) => ({ ...prev, numberAnswer: event.target.value }))
                    }
                  />
                </div>
              ) : null}

              {bankForm.type === 'fraction' ? (
                <div className="bank-fraction-row">
                  <div className="field field--narrow">
                    <label className="field__label" htmlFor={`${uid}-bank-frac-num`}>
                      Числитель
                    </label>
                    <input
                      id={`${uid}-bank-frac-num`}
                      className="input num"
                      type="text"
                      inputMode="numeric"
                      value={bankForm.numerator}
                      placeholder="3…"
                      onChange={(event) =>
                        setBankForm((prev) => ({ ...prev, numerator: event.target.value }))
                      }
                    />
                  </div>
                  <span className="bank-fraction-slash" aria-hidden="true">
                    /
                  </span>
                  <div className="field field--narrow">
                    <label className="field__label" htmlFor={`${uid}-bank-frac-den`}>
                      Знаменатель
                    </label>
                    <input
                      id={`${uid}-bank-frac-den`}
                      className="input num"
                      type="text"
                      inputMode="numeric"
                      value={bankForm.denominator}
                      placeholder="4…"
                      onChange={(event) =>
                        setBankForm((prev) => ({ ...prev, denominator: event.target.value }))
                      }
                    />
                  </div>
                </div>
              ) : null}

              {bankForm.type === 'open' ? (
                <div className="teacher-form">
                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-bank-open-ans`}>
                      Эталонный ответ
                    </label>
                    <textarea
                      id={`${uid}-bank-open-ans`}
                      className="input split-comment-area"
                      rows={2}
                      value={bankForm.openAnswer}
                      placeholder="Необязательно. Краткий ответ или решение в $...$…"
                      onChange={(event) =>
                        setBankForm((prev) => ({ ...prev, openAnswer: event.target.value }))
                      }
                    />
                    {bankForm.openAnswer.trim() ? (
                      <div className="annotator-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathText text={bankForm.openAnswer.trim()} />
                      </div>
                    ) : null}
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-bank-open-rubric`}>
                      Критерии проверки (рубрика)
                    </label>
                    <textarea
                      id={`${uid}-bank-open-rubric`}
                      className="input split-comment-area"
                      rows={3}
                      value={bankForm.openRubric}
                      placeholder="Например, 1 балл за верный ход, 2 балла за полный обоснованный ответ…"
                      onChange={(event) =>
                        setBankForm((prev) => ({ ...prev, openRubric: event.target.value }))
                      }
                    />
                    {bankForm.openRubric.trim() ? (
                      <div className="annotator-preview">
                        <span className="meta">Предпросмотр</span>
                        <MathMarkdown
                          content={bankForm.openRubric.trim()}
                          className="teacher-md-compact"
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-bank-hint`}>
                  Подсказка ученику
                </label>
                <input
                  id={`${uid}-bank-hint`}
                  className="input"
                  type="text"
                  autoComplete="off"
                  value={bankForm.hint}
                  placeholder="Необязательно…"
                  onChange={(event) =>
                    setBankForm((prev) => ({ ...prev, hint: event.target.value }))
                  }
                />
              </div>

              {bankFormError ? (
                <div className="notice notice--error" role="alert">
                  {bankFormError}
                </div>
              ) : null}

              <div className="teacher-form-actions">
                <button type="submit" className="btn teacher-btn-sm" disabled={savingBankItem}>
                  {savingBankItem
                    ? 'Сохраняем…'
                    : bankForm.editingId
                      ? 'Сохранить изменения'
                      : 'Добавить в банк'}
                </button>
              </div>
            </form>
          ) : null}

          <div className="queue-controls">
            <div className="teacher-search-wrap">
              <Search size={16} className="teacher-search-icon" aria-hidden="true" />
              <label className="sr-only" htmlFor={`${uid}-bank-search`}>
                Поиск в банке заданий
              </label>
              <input
                id={`${uid}-bank-search`}
                className="input teacher-search-input"
                type="search"
                autoComplete="off"
                value={bankQuery}
                placeholder="Поиск по условию или теме…"
                onChange={(event) => setBankQuery(event.target.value)}
              />
            </div>

            <div className="queue-filters">
              <label className="sr-only" htmlFor={`${uid}-bank-filter-topic`}>
                Фильтр по теме
              </label>
              <select
                id={`${uid}-bank-filter-topic`}
                className="input teacher-select"
                value={bankTopic}
                onChange={(event) => setBankTopic(event.target.value)}
              >
                <option value="">Все темы</option>
                {knownTopics.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              <label className="sr-only" htmlFor={`${uid}-bank-filter-diff`}>
                Фильтр по сложности
              </label>
              <select
                id={`${uid}-bank-filter-diff`}
                className="input teacher-select"
                value={bankDifficulty}
                onChange={(event) => setBankDifficulty(event.target.value)}
              >
                <option value="">Любая сложность</option>
                {[1, 2, 3, 4, 5].map((lvl) => (
                  <option key={lvl} value={String(lvl)}>
                    {DIFFICULTY_LABELS[lvl]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {bankLoading && bankItems.length === 0 ? (
            <p className="muted teacher-status-note" role="status">
              Загружаем банк заданий…
            </p>
          ) : bankError && bankItems.length === 0 ? (
            <div className="notice notice--error teacher-error-box" role="alert">
              <p>{bankError}</p>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => void loadBank()}
              >
                Повторить
              </button>
            </div>
          ) : filteredBank.length === 0 ? (
            <div className="sheet teacher-empty-card">
              <p className="teacher-empty-card__title">
                {bankItems.length === 0
                  ? 'Банк заданий пока пуст'
                  : 'Подходящих заданий не найдено'}
              </p>
              <p className="meta">
                {bankItems.length === 0
                  ? 'Добавляйте типовые задачи с формулами KaTeX и критериями проверки.'
                  : 'Попробуйте сбросить фильтры поиска.'}
              </p>
            </div>
          ) : (
            <ul className="bank-list">
              {filteredBank.map((item) => {
                const q = item.question;
                return (
                  <li key={item.id} className="sheet bank-card">
                    <div className="bank-card__head">
                      <div className="bank-card__tags">
                        {item.topic ? <span className="topic-tag">{item.topic}</span> : null}
                        <span className="teacher-pill">
                          {QUESTION_TYPE_LABELS[q.type] ?? q.type}
                        </span>
                        <span className="meta num">
                          Сложность {item.difficulty}/5 · до {q.maxPoints ?? 1} б.
                        </span>
                      </div>

                      <div className="bank-card__actions">
                        <button
                          type="button"
                          className="annotator-icon-btn"
                          aria-label="Редактировать задание"
                          onClick={() => {
                            setBankForm(bankFormFromItem(item));
                            setBankFormError(null);
                            setShowBankForm(true);
                          }}
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="annotator-item__delete"
                          aria-label="Удалить задание из банка"
                          onClick={() =>
                            setPendingDelete({
                              kind: 'bank',
                              id: item.id,
                              label: q.prompt.slice(0, 80),
                            })
                          }
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="bank-card__prompt">
                      <MathText text={q.prompt} />
                    </div>

                    {q.answer !== undefined && String(q.answer).trim() ? (
                      <p className="bank-card__answer meta">
                        Ответ: <MathText text={formatAnswer(q.answer)} />
                      </p>
                    ) : null}

                    {q.rubric?.trim() ? (
                      <div className="bank-card__rubric meta">
                        <MathMarkdown content={q.rubric} className="teacher-md-compact" />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              {pendingDelete?.kind === 'course' ? 'Удалить курс?' : 'Удалить задание из банка?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {pendingDelete
                ? `Запись «${pendingDelete.label}» будет удалена без возможности восстановления.`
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
    </section>
  );
}
