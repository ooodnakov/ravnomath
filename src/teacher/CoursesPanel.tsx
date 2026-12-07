import { useState } from 'react';
import type { FormEvent } from 'react';
import { Toast } from '@base-ui/react/toast';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { ApiError } from '../api';
import {
  createCourse,
  createCourseModule,
  deleteCourseModule,
  updateCourseModule,
} from './teacherApi';
import type { Course, CourseModule, CourseStatus } from './teacherTypes';

const COURSE_STATUS_LABELS: Record<CourseStatus, string> = {
  active: 'Активный',
  draft: 'Черновик',
  archived: 'Архив',
};

export interface CoursesPanelProps {
  uid: string;
  courses: Course[];
  onCoursesChange: (courses: Course[]) => void;
  onReloadCourses: () => Promise<void>;
  onRequestDeleteCourse: (course: Course) => void;
}

export function CoursesPanel({
  uid,
  courses,
  onCoursesChange,
  onReloadCourses,
  onRequestDeleteCourse,
}: CoursesPanelProps) {
  const toast = Toast.useToastManager();

  const [courseTitle, setCourseTitle] = useState('');
  const [courseGrade, setCourseGrade] = useState('');
  const [courseStatus, setCourseStatus] = useState<CourseStatus>('active');
  const [courseDesc, setCourseDesc] = useState('');
  const [creatingCourse, setCreatingCourse] = useState(false);

  const [moduleDrafts, setModuleDrafts] = useState<
    Record<string, { title: string; topic: string }>
  >({});
  const [editingModule, setEditingModule] = useState<{
    courseId: string;
    moduleId: string;
    title: string;
    topic: string;
    sortOrder: string;
  } | null>(null);
  const [busyModuleCourse, setBusyModuleCourse] = useState<string | null>(null);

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

  const startEditModule = (courseId: string, mod: CourseModule) => {
    setEditingModule({
      courseId,
      moduleId: mod.id,
      title: mod.title,
      topic: mod.topic,
      sortOrder: String(mod.sortOrder),
    });
  };

  const cancelEditModule = () => {
    setEditingModule(null);
  };

  const handleSaveModule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingModule || busyModuleCourse) return;
    const title = editingModule.title.trim();
    if (!title) {
      toast.add({ title: 'Укажите название модуля', type: 'error', timeout: 3500 });
      return;
    }
    const rawOrder = editingModule.sortOrder.trim();
    const parsedOrder = rawOrder === '' ? Number.NaN : Number(rawOrder);
    if (!Number.isInteger(parsedOrder)) {
      toast.add({
        title: 'Порядок сортировки должен быть целым числом',
        type: 'error',
        timeout: 4000,
      });
      return;
    }

    const { courseId, moduleId } = editingModule;
    setBusyModuleCourse(courseId);
    try {
      const updated = await updateCourseModule(courseId, moduleId, {
        title,
        topic: editingModule.topic.trim(),
        sortOrder: parsedOrder,
      });
      onCoursesChange(
        courses.map((c) => {
          if (c.id !== courseId) return c;
          const nextModules = c.modules
            .map((m) => (m.id === moduleId ? updated : m))
            .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
          return { ...c, modules: nextModules };
        }),
      );
      setEditingModule(null);
      toast.add({ title: 'Модуль обновлён', type: 'success', timeout: 2500 });
    } catch (err) {
      toast.add({
        title: 'Не получилось обновить модуль',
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
      setEditingModule((prev) => (prev?.moduleId === moduleId ? null : prev));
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

  return (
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
                    onClick={() => onRequestDeleteCourse(course)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>

                <div className="course-modules">
                  <h4 className="teacher-sublist__title">Модули ({course.modules.length})</h4>
                  {course.modules.length === 0 ? (
                    <p className="meta">Модулей пока нет.</p>
                  ) : (
                    <ol className="teacher-flat-list">
                      {course.modules.map((mod, idx) => {
                        const isEditing =
                          editingModule?.courseId === course.id &&
                          editingModule.moduleId === mod.id;
                        return (
                          <li key={mod.id} className="teacher-flat-row course-module-row">
                            {isEditing && editingModule ? (
                              <form
                                className="module-edit-form"
                                onSubmit={(event) => void handleSaveModule(event)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape' && busyModuleCourse !== course.id) {
                                    cancelEditModule();
                                  }
                                }}
                              >
                                <div className="module-edit-form__fields">
                                  <div className="field">
                                    <label
                                      className="field__label"
                                      htmlFor={`${uid}-edit-mod-title-${mod.id}`}
                                    >
                                      Название модуля
                                    </label>
                                    <input
                                      id={`${uid}-edit-mod-title-${mod.id}`}
                                      className="input teacher-input-compact"
                                      type="text"
                                      maxLength={160}
                                      autoComplete="off"
                                      value={editingModule.title}
                                      onChange={(event) =>
                                        setEditingModule((prev) =>
                                          prev ? { ...prev, title: event.target.value } : prev,
                                        )
                                      }
                                    />
                                  </div>

                                  <div className="field">
                                    <label
                                      className="field__label"
                                      htmlFor={`${uid}-edit-mod-topic-${mod.id}`}
                                    >
                                      Тема
                                    </label>
                                    <input
                                      id={`${uid}-edit-mod-topic-${mod.id}`}
                                      className="input teacher-input-compact"
                                      type="text"
                                      list={`${uid}-topics`}
                                      maxLength={60}
                                      autoComplete="off"
                                      value={editingModule.topic}
                                      placeholder="Тема…"
                                      onChange={(event) =>
                                        setEditingModule((prev) =>
                                          prev ? { ...prev, topic: event.target.value } : prev,
                                        )
                                      }
                                    />
                                  </div>

                                  <div className="field">
                                    <label
                                      className="field__label"
                                      htmlFor={`${uid}-edit-mod-order-${mod.id}`}
                                    >
                                      Порядок
                                    </label>
                                    <input
                                      id={`${uid}-edit-mod-order-${mod.id}`}
                                      className="input teacher-input-compact num"
                                      type="number"
                                      step={1}
                                      inputMode="numeric"
                                      value={editingModule.sortOrder}
                                      onChange={(event) =>
                                        setEditingModule((prev) =>
                                          prev ? { ...prev, sortOrder: event.target.value } : prev,
                                        )
                                      }
                                    />
                                  </div>
                                </div>

                                <div className="module-edit-form__actions">
                                  <button
                                    type="button"
                                    className="btn btn--secondary teacher-btn-sm"
                                    disabled={busyModuleCourse === course.id}
                                    onClick={cancelEditModule}
                                  >
                                    <X size={15} aria-hidden="true" />
                                    <span>Отмена</span>
                                  </button>
                                  <button
                                    type="submit"
                                    className="btn teacher-btn-sm"
                                    disabled={
                                      busyModuleCourse === course.id || !editingModule.title.trim()
                                    }
                                  >
                                    <Check size={15} aria-hidden="true" />
                                    <span>
                                      {busyModuleCourse === course.id ? 'Сохраняем…' : 'Сохранить'}
                                    </span>
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <>
                                <div className="teacher-flat-row__main">
                                  <div className="course-module-title">
                                    <span className="meta num">{idx + 1}.</span>
                                    <span className="teacher-flat-row__title">{mod.title}</span>
                                    {mod.topic ? (
                                      <span className="topic-tag">{mod.topic}</span>
                                    ) : null}
                                    <span className="meta num">Порядок {mod.sortOrder}</span>
                                  </div>
                                </div>
                                <div className="course-module-actions">
                                  <button
                                    type="button"
                                    className="btn btn--quiet teacher-btn-sm"
                                    aria-label={`Изменить модуль ${mod.title}`}
                                    disabled={busyModuleCourse === course.id}
                                    onClick={() => startEditModule(course.id, mod)}
                                  >
                                    <Pencil size={15} aria-hidden="true" />
                                    <span>Изменить</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="annotator-item__delete"
                                    aria-label={`Удалить модуль ${mod.title}`}
                                    disabled={busyModuleCourse === course.id}
                                    onClick={() => void handleDeleteModule(course.id, mod.id)}
                                  >
                                    <Trash2 size={15} aria-hidden="true" />
                                  </button>
                                </div>
                              </>
                            )}
                          </li>
                        );
                      })}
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
  );
}
