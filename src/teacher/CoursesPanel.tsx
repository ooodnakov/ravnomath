import { useState } from 'react';
import type { FormEvent } from 'react';
import { Toast } from '@base-ui/react/toast';
import { Plus, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { createCourse, createCourseModule, deleteCourseModule } from './teacherApi';
import type { Course, CourseStatus } from './teacherTypes';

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
  );
}
