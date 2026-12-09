import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { BookOpen, Check, ChevronDown, ChevronRight, GraduationCap } from 'lucide-react';
import { ApiError } from '../api';
import { plural } from '../format';
import { isPlainLeftClick } from '../navigation';
import {
  enrollInCourse,
  fetchStudentCoursesCatalog,
  unenrollFromCourse,
} from './studentApi';
import type { PlatformUser, StudentCourseCatalogItem } from './studentTypes';

export interface StudentCoursesViewProps {
  user: PlatformUser | null;
  completedLessonIds: ReadonlySet<string>;
  onOpenNote: (lessonId: string) => void;
  onNavigate: (to: string) => void;
  onEnrollmentChanged?: () => void;
  onHydrateCompletedLessons?: (lessonIds: string[]) => void;
}

function formatGradeRange(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return /кл(?:асс|\.)/i.test(trimmed) ? trimmed : `${trimmed} кл.`;
}

function lessonsCountLabel(count: number): string {
  return `${count} ${plural(count, ['урок', 'урока', 'уроков'])}`;
}

function modulesCountLabel(count: number): string {
  return `${count} ${plural(count, ['модуль', 'модуля', 'модулей'])}`;
}

export function StudentCoursesView({
  user,
  completedLessonIds,
  onOpenNote,
  onNavigate,
  onEnrollmentChanged,
  onHydrateCompletedLessons,
}: StudentCoursesViewProps) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [courses, setCourses] = useState<StudentCourseCatalogItem[]>([]);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [busyCourseId, setBusyCourseId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [expandedCourses, setExpandedCourses] = useState<Record<string, boolean>>({});
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!user) {
      setStatus('ready');
      setCourses([]);
      return;
    }

    const controller = new AbortController();
    setStatus('loading');
    setError('');

    fetchStudentCoursesCatalog(controller.signal)
      .then((res) => {
        setCourses(res.courses);
        setStatus('ready');
        if (onHydrateCompletedLessons) {
          const doneIds: string[] = [];
          for (const course of res.courses) {
            for (const mod of course.modules) {
              for (const note of mod.notes) {
                if (note.completed) doneIds.push(note.id);
              }
            }
          }
          if (doneIds.length > 0) onHydrateCompletedLessons(doneIds);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить список курсов. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [user, reloadToken, onHydrateCompletedLessons]);

  const handleLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleEnroll = async (courseId: string) => {
    if (busyCourseId) return;
    setBusyCourseId(courseId);
    setActionError('');
    try {
      await enrollInCourse(courseId);
      setCourses((prev) =>
        prev.map((c) => (c.id === courseId ? { ...c, enrolled: true, selfEnrolled: true } : c)),
      );
      setExpandedCourses((prev) => ({ ...prev, [courseId]: true }));
      onEnrollmentChanged?.();
    } catch (err: unknown) {
      setActionError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось записаться на курс. Попробуйте ещё раз.',
      );
    } finally {
      setBusyCourseId(null);
    }
  };

  const handleUnenroll = async (courseId: string) => {
    if (busyCourseId) return;
    setBusyCourseId(courseId);
    setActionError('');
    try {
      await unenrollFromCourse(courseId);
      const isStaff = user?.role === 'admin' || user?.role === 'teacher';
      setCourses((prev) =>
        prev.map((c) =>
          c.id === courseId ? { ...c, enrolled: Boolean(isStaff), selfEnrolled: false } : c,
        ),
      );
      onEnrollmentChanged?.();
    } catch (err: unknown) {
      setActionError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось отписаться от курса. Попробуйте ещё раз.',
      );
    } finally {
      setBusyCourseId(null);
    }
  };

  const { myCourses, availableCourses } = useMemo(() => {
    const mine: StudentCourseCatalogItem[] = [];
    const available: StudentCourseCatalogItem[] = [];
    const isStaff = user?.role === 'admin' || user?.role === 'teacher';
    for (const course of courses) {
      if (isStaff ? course.selfEnrolled : course.enrolled) {
        mine.push(course);
      } else {
        available.push(course);
      }
    }
    return { myCourses: mine, availableCourses: available };
  }, [courses, user?.role]);

  if (!user) {
    return (
      <div className="page page-enter student-catalog--embedded">
        <div className="wrap">
          <header className="student-intro">
            <h1>Курсы</h1>
            <p className="student-lead">
              Войдите в аккаунт, чтобы записываться на курсы по классам, отмечать пройденные уроки
              и проходить мини-тесты по темам.
            </p>
          </header>
          <div className="sheet plan-guest">
            <p className="student-empty__title">Самостоятельное обучение по курсам</p>
            <p className="meta">После входа вы сможете выбрать нужный класс и отслеживать прогресс.</p>
            <div className="plan-guest__actions">
              <a href="/login" className="btn" onClick={handleLinkClick('/login')}>
                Войти
              </a>
              <a
                href="/notes"
                className="btn btn--secondary"
                onClick={handleLinkClick('/notes')}
              >
                Открыть уроки
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const renderCourseCard = (course: StudentCourseCatalogItem, isMySection: boolean) => {
    const gradeLabel = formatGradeRange(course.gradeRange);
    const totalLessons = course.modules.reduce((sum, mod) => sum + mod.notes.length, 0);
    const completedCount = course.modules.reduce(
      (sum, mod) =>
        sum +
        mod.notes.filter((note) => note.completed || completedLessonIds.has(note.id)).length,
      0,
    );
    const pct = totalLessons > 0 ? Math.round((completedCount / totalLessons) * 100) : 0;
    const isProgramOpen = Boolean(expandedCourses[course.id]);
    const isBusy = busyCourseId === course.id;
    const nextUnfinishedLesson = (() => {
      for (const mod of course.modules) {
        for (const note of mod.notes) {
          if (!note.completed && !completedLessonIds.has(note.id)) {
            return note;
          }
        }
      }
      return course.modules[0]?.notes[0] ?? null;
    })();

    return (
      <article key={course.id} className="sheet scourse-card">
        <div className="scourse-card__head">
          <div className="scourse-card__info">
            <div className="scourse-card__title-row">
              <h3 className="scourse-card__title">{course.title}</h3>
              {gradeLabel ? <span className="status-pill status-pill--neutral">{gradeLabel}</span> : null}
              {isMySection ? (
                <span className="status-pill status-pill--success">Вы записаны</span>
              ) : null}
            </div>
            {course.description ? <p className="meta scourse-card__desc">{course.description}</p> : null}
            <p className="meta num scourse-card__meta">
              {modulesCountLabel(course.modules.length)}
              {totalLessons > 0 ? ` · ${lessonsCountLabel(totalLessons)}` : ''}
              {isMySection && totalLessons > 0
                ? ` · пройдено ${completedCount} из ${totalLessons} (${pct}%)`
                : ''}
            </p>
          </div>

          <div className="scourse-card__actions">
            {isMySection ? (
              <>
                {nextUnfinishedLesson ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onOpenNote(nextUnfinishedLesson.id)}
                  >
                    <BookOpen size={16} aria-hidden="true" />
                    <span>{completedCount > 0 ? 'Продолжить' : 'Начать курс'}</span>
                  </button>
                ) : null}
                {course.selfEnrolled ? (
                  <button
                    type="button"
                    className="btn btn--quiet"
                    disabled={isBusy}
                    onClick={() => void handleUnenroll(course.id)}
                  >
                    {isBusy ? 'Сохраняем…' : 'Отписаться'}
                  </button>
                ) : null}
              </>
            ) : (
              <button
                type="button"
                className="btn"
                disabled={isBusy}
                onClick={() => void handleEnroll(course.id)}
              >
                <GraduationCap size={16} aria-hidden="true" />
                <span>{isBusy ? 'Записываем…' : 'Записаться на курс'}</span>
              </button>
            )}
          </div>
        </div>

        {isMySection && totalLessons > 0 ? (
          <div className="plan-progress-track" aria-hidden="true">
            <div className="plan-progress-fill" style={{ width: `${pct}%` }} />
          </div>
        ) : null}

        {course.modules.length > 0 ? (
          <div className="scourse-program">
            <button
              type="button"
              className="scourse-program__toggle"
              aria-expanded={isProgramOpen}
              onClick={() =>
                setExpandedCourses((prev) => ({ ...prev, [course.id]: !prev[course.id] }))
              }
            >
              {isProgramOpen ? (
                <ChevronDown size={16} aria-hidden="true" />
              ) : (
                <ChevronRight size={16} aria-hidden="true" />
              )}
              <span>
                {isProgramOpen ? 'Скрыть программу курса' : 'Показать модули и уроки'}
              </span>
            </button>

            {isProgramOpen ? (
              <ol className="scourse-modules">
                {course.modules.map((mod, idx) => {
                  const modExpanded = Boolean(expandedModules[mod.id]);
                  const modDoneCount = mod.notes.filter(
                    (n) => n.completed || completedLessonIds.has(n.id),
                  ).length;
                  return (
                    <li key={mod.id} className="scourse-module">
                      <button
                        type="button"
                        className="scourse-module__toggle"
                        aria-expanded={modExpanded}
                        onClick={() =>
                          setExpandedModules((prev) => ({ ...prev, [mod.id]: !prev[mod.id] }))
                        }
                      >
                        {modExpanded ? (
                          <ChevronDown size={15} className="scourse-module__chevron" aria-hidden="true" />
                        ) : (
                          <ChevronRight size={15} className="scourse-module__chevron" aria-hidden="true" />
                        )}
                        <span className="meta num">{idx + 1}.</span>
                        <span className="scourse-module__title">{mod.title}</span>
                        <span className="meta num scourse-module__count">
                          {isMySection && mod.notes.length > 0
                            ? `${modDoneCount} / ${mod.notes.length}`
                            : lessonsCountLabel(mod.notes.length)}
                        </span>
                      </button>

                      {modExpanded ? (
                        mod.notes.length === 0 ? (
                          <p className="meta scourse-module__empty">Уроков в этом модуле пока нет.</p>
                        ) : (
                          <ol className="scourse-lessons">
                            {mod.notes.map((lesson, lessonIdx) => {
                              const done = lesson.completed || completedLessonIds.has(lesson.id);
                              const canOpen = course.enrolled;
                              return (
                                <li key={lesson.id} className="scourse-lesson">
                                  <span
                                    className={`scourse-lesson__marker${done ? ' scourse-lesson__marker--done' : ''}`}
                                    aria-hidden="true"
                                  >
                                    {done ? <Check size={13} /> : <span className="num">{lessonIdx + 1}</span>}
                                  </span>
                                  {canOpen ? (
                                    <a
                                      href={`/notes/${encodeURIComponent(lesson.id)}`}
                                      className="scourse-lesson__link"
                                      onClick={(event) => {
                                        if (!isPlainLeftClick(event)) return;
                                        event.preventDefault();
                                        onOpenNote(lesson.id);
                                      }}
                                    >
                                      {lesson.title}
                                    </a>
                                  ) : (
                                    <span className="scourse-lesson__title">{lesson.title}</span>
                                  )}
                                  {done ? (
                                    <span className="status-pill status-pill--success">Пройден</span>
                                  ) : null}
                                </li>
                              );
                            })}
                          </ol>
                        )
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };

  return (
    <div className="page page-enter student-catalog--embedded">
      <div className="wrap">
        <header className="student-intro">
          <h1>Курсы</h1>
          <p className="student-lead">
            Записывайтесь на курсы нужного класса, отмечайте пройденные уроки и закрепляйте темы
            короткими тестами с автопроверкой.
          </p>
        </header>

        {actionError ? (
          <div className="notice notice--error student-error" role="alert">
            <span>{actionError}</span>
          </div>
        ) : null}

        {status === 'loading' ? (
          <p className="notice" role="status" aria-live="polite">
            Загружаем курсы…
          </p>
        ) : status === 'error' ? (
          <div className="notice notice--error student-error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="btn btn--quiet student-error__action"
              onClick={() => setReloadToken((t) => t + 1)}
            >
              Повторить
            </button>
          </div>
        ) : courses.length === 0 ? (
          <div className="sheet student-empty">
            <p className="student-empty__title">Активных курсов пока нет</p>
            <p className="meta">Когда преподаватель опубликует курсы, они появятся здесь.</p>
          </div>
        ) : (
          <div className="scourse-sections">
            {myCourses.length > 0 ? (
              <section className="plan-group" aria-label="Мои курсы">
                <header className="plan-group__head">
                  <h2 className="plan-group__title">Мои курсы</h2>
                  <span className="plan-group__rule" aria-hidden="true" />
                  <span className="meta num">{myCourses.length}</span>
                </header>
                <div className="scourse-list">
                  {myCourses.map((course) => renderCourseCard(course, true))}
                </div>
              </section>
            ) : null}

            {availableCourses.length > 0 ? (
              <section className="plan-group" aria-label="Доступные курсы">
                <header className="plan-group__head">
                  <h2 className="plan-group__title">
                    {myCourses.length > 0 ? 'Другие курсы' : 'Доступные курсы'}
                  </h2>
                  <span className="plan-group__rule" aria-hidden="true" />
                  <span className="meta num">{availableCourses.length}</span>
                </header>
                <div className="scourse-list">
                  {availableCourses.map((course) => renderCourseCard(course, false))}
                </div>
              </section>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
