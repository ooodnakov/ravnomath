import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronRight,
  ClipboardList,
  Flag,
} from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, plural, questionCountLabel } from '../format';
import { isPlainLeftClick } from '../navigation';
import { HOMEWORK_FORMAT_LABELS, resolveHomeworkFormat } from '../questions';
import { fetchMyPlan } from './studentApi';
import { StudentDashboardSection } from './StudentDashboardSection';
import type {
  AssignmentStatus,
  PlatformUser,
  StudentAssignment,
  StudyPlan,
  StudyPlanItem,
} from './studentTypes';

export interface StudyPlanViewProps {
  user: PlatformUser | null;
  assignments: StudentAssignment[];
  completedLessonIds: ReadonlySet<string>;
  onOpenNote: (lessonId: string) => void;
  onOpenAssignment: (assignmentId: string) => void;
  onOpenSubmission: (submissionId: string) => void;
  onNavigate: (to: string) => void;
  onHydrateCompletedLessons?: (lessonIds: string[]) => void;
}

const WEEK_MS = 7 * 86_400_000;

export function assignmentStatusMeta(
  status: AssignmentStatus,
  hasDraft: boolean,
): { label: string; tone: 'neutral' | 'accent' | 'warn' | 'success' } {
  if (status === 'needs_revision' || status === 'revision') {
    return { label: 'Доработать', tone: 'warn' };
  }
  if (status === 'reviewed') {
    return { label: 'Проверено', tone: 'success' };
  }
  if (status === 'submitted' || status === 'in_review') {
    return { label: 'На проверке', tone: 'accent' };
  }
  if (status === 'in_progress' || hasDraft) {
    return { label: 'Черновик', tone: 'accent' };
  }
  return { label: 'Новое', tone: 'neutral' };
}

function isDueSoon(iso: string | null): boolean {
  if (!iso) return false;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return false;
  return ts <= Date.now() + WEEK_MS;
}

function isOverdue(iso: string | null): boolean {
  if (!iso) return false;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return false;
  return ts < Date.now();
}

function formatDueText(iso: string | null): string {
  if (!iso) return '';
  const date = formatDate(iso);
  return date ? `До ${date}` : '';
}

export function StudyPlanView({
  user,
  assignments,
  completedLessonIds,
  onOpenNote,
  onOpenAssignment,
  onOpenSubmission,
  onNavigate,
  onHydrateCompletedLessons,
}: StudyPlanViewProps) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [plan, setPlan] = useState<StudyPlan | null>(null);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!user) {
      setStatus('ready');
      setPlan(null);
      return;
    }

    const controller = new AbortController();
    setStatus('loading');
    setError('');

    fetchMyPlan(controller.signal)
      .then((res) => {
        setPlan(res.plan);
        setStatus('ready');
        if (res.plan && onHydrateCompletedLessons) {
          const doneIds = res.plan.items
            .filter((item) => item.kind === 'lesson' && item.status === 'done' && item.lessonId)
            .map((item) => item.lessonId as string);
          if (doneIds.length > 0) onHydrateCompletedLessons(doneIds);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить учебный план. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [user, reloadToken, onHydrateCompletedLessons]);

  const assignmentMap = useMemo(() => {
    const map = new Map<string, StudentAssignment>();
    for (const a of assignments) map.set(a.id, a);
    return map;
  }, [assignments]);

  const revisionAssignments = useMemo(
    () =>
      assignments.filter(
        (a) => a.status === 'needs_revision' || a.status === 'revision',
      ),
    [assignments],
  );

  const enrichedItems = useMemo(() => {
    if (!plan) return [];
    return [...plan.items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => {
        const linkedAssignment = item.assignmentId
          ? assignmentMap.get(item.assignmentId) ?? null
          : null;
        const lessonDone = Boolean(item.lessonId && completedLessonIds.has(item.lessonId));
        const effectiveStatus = linkedAssignment
          ? linkedAssignment.status
          : lessonDone
            ? 'done'
            : item.status;
        const done = effectiveStatus === 'done' || effectiveStatus === 'reviewed';
        const needsRevision =
          effectiveStatus === 'needs_revision' || effectiveStatus === 'revision';
        const effectiveDue = item.dueAt ?? linkedAssignment?.dueAt ?? null;
        return {
          item,
          linkedAssignment,
          effectiveStatus,
          done,
          needsRevision,
          effectiveDue,
        };
      });
  }, [plan, assignmentMap, completedLessonIds]);

  const { soonItems, laterItems, doneItems } = useMemo(() => {
    const soon: typeof enrichedItems = [];
    const later: typeof enrichedItems = [];
    const done: typeof enrichedItems = [];
    for (const entry of enrichedItems) {
      if (entry.done) {
        done.push(entry);
      } else if (entry.needsRevision || isDueSoon(entry.effectiveDue)) {
        soon.push(entry);
      } else {
        later.push(entry);
      }
    }
    return { soonItems: soon, laterItems: later, doneItems: done };
  }, [enrichedItems]);

  const unplannedAssignments = useMemo(() => {
    const inPlan = new Set(
      (plan?.items ?? [])
        .map((i) => i.assignmentId)
        .filter((id): id is string => Boolean(id)),
    );
    return assignments.filter((a) => !inPlan.has(a.id));
  }, [plan, assignments]);

  const handleLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const openAssignmentSmart = (assignment: StudentAssignment) => {
    if (
      assignment.lastSubmissionId &&
      (assignment.status === 'submitted' ||
        assignment.status === 'in_review' ||
        assignment.status === 'reviewed' ||
        assignment.status === 'needs_revision' ||
        assignment.status === 'revision')
    ) {
      onOpenSubmission(assignment.lastSubmissionId);
      return;
    }
    onOpenAssignment(assignment.id);
  };

  const openPlanItem = (
    item: StudyPlanItem,
    linkedAssignment: StudentAssignment | null,
  ) => {
    if (item.kind === 'lesson' && item.lessonId) {
      onOpenNote(item.lessonId);
      return;
    }
    if (item.kind === 'assignment' && item.assignmentId) {
      if (linkedAssignment) {
        openAssignmentSmart(linkedAssignment);
      } else {
        onOpenAssignment(item.assignmentId);
      }
    }
  };

  const itemHref = (
    item: StudyPlanItem,
    linkedAssignment: StudentAssignment | null,
  ): string | null => {
    if (item.kind === 'lesson' && item.lessonId) {
      return `/notes/${encodeURIComponent(item.lessonId)}`;
    }
    if (item.kind === 'assignment' && item.assignmentId) {
      if (
        linkedAssignment?.lastSubmissionId &&
        (linkedAssignment.status === 'submitted' ||
          linkedAssignment.status === 'in_review' ||
          linkedAssignment.status === 'reviewed' ||
          linkedAssignment.status === 'needs_revision' ||
          linkedAssignment.status === 'revision')
      ) {
        return `/submission/${encodeURIComponent(linkedAssignment.lastSubmissionId)}`;
      }
      return `/assignment/${encodeURIComponent(item.assignmentId)}`;
    }
    return null;
  };

  const statusPillForPlanItem = (entry: (typeof enrichedItems)[number]) => {
    if (entry.linkedAssignment) {
      return assignmentStatusMeta(
        entry.linkedAssignment.status,
        Boolean(entry.linkedAssignment.draftUpdatedAt),
      );
    }
    if (entry.done) return { label: 'Выполнено', tone: 'success' as const };
    if (entry.needsRevision) return { label: 'Доработать', tone: 'warn' as const };
    if (entry.effectiveStatus === 'submitted') {
      return { label: 'На проверке', tone: 'accent' as const };
    }
    if (entry.item.kind === 'lesson') {
      return { label: 'Урок', tone: 'neutral' as const };
    }
    if (entry.item.kind === 'milestone') {
      return { label: 'Этап', tone: 'neutral' as const };
    }
    return { label: 'Новое', tone: 'neutral' as const };
  };

  if (!user) {
    return (
      <div className="page page-enter student-catalog--embedded">
        <div className="wrap">
          <header className="student-intro">
            <h1>Мой план</h1>
            <p className="student-lead">
              Войдите в аккаунт, чтобы видеть персональный учебный план, назначенные работы и
              комментарии преподавателя.
            </p>
          </header>
          <div className="sheet plan-guest">
            <p className="student-empty__title">Личный кабинет ученика</p>
            <p className="meta">
              Без входа доступны общие задания и все уроки.
            </p>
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

  const totalSteps = enrichedItems.length;
  const doneCount = doneItems.length;

  const renderPlanGroup = (
    heading: string,
    entries: typeof enrichedItems,
  ) => {
    if (entries.length === 0) return null;
    return (
      <section className="plan-group" aria-label={heading}>
        <header className="plan-group__head">
          <h2 className="plan-group__title">{heading}</h2>
          <span className="plan-group__rule" aria-hidden="true" />
          <span className="plan-group__count num">{entries.length}</span>
        </header>
        <div className="sheet plan-list">
          {entries.map((entry) => {
            const { item, linkedAssignment, done, effectiveDue } = entry;
            const href = itemHref(item, linkedAssignment);
            const pill = statusPillForPlanItem(entry);
            const dueText = formatDueText(effectiveDue);
            const overdue = !done && isOverdue(effectiveDue);
            const titleText =
              item.title || item.lessonTitle || item.homeworkTitle || 'Шаг плана';

            const rowInner = (
              <>
                <span
                  className={`plan-row__marker${done ? ' plan-row__marker--done' : ''}`}
                  aria-hidden="true"
                >
                  {done ? (
                    <Check size={14} />
                  ) : item.kind === 'lesson' ? (
                    <BookOpen size={15} />
                  ) : item.kind === 'assignment' ? (
                    <ClipboardList size={15} />
                  ) : (
                    <Flag size={14} />
                  )}
                </span>
                <span className="plan-row__body">
                  <span className="plan-row__title">{titleText}</span>
                  <span className="plan-row__meta meta num">
                    {linkedAssignment ? (
                      <span
                        className={`hw-format-tag${
                          resolveHomeworkFormat({
                            gradingMode: linkedAssignment.gradingMode,
                            allowAttachments: linkedAssignment.allowAttachments,
                          }) === 'test'
                            ? ' hw-format-tag--test'
                            : ''
                        }`}
                      >
                        {
                          HOMEWORK_FORMAT_LABELS[
                            resolveHomeworkFormat({
                              gradingMode: linkedAssignment.gradingMode,
                              allowAttachments: linkedAssignment.allowAttachments,
                            })
                          ]
                        }
                      </span>
                    ) : null}
                    {item.lessonTopic ? <span>{item.lessonTopic}</span> : null}
                    {dueText ? (
                      <span className={overdue ? 'plan-due--overdue' : undefined}>
                        {dueText}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className={`status-pill status-pill--${pill.tone}`}>
                  {pill.label}
                </span>
                {href ? (
                  <ChevronRight className="plan-row__chevron" size={18} aria-hidden="true" />
                ) : null}
              </>
            );

            if (href) {
              return (
                <a
                  key={item.id}
                  href={href}
                  className="plan-row plan-row--interactive"
                  onClick={(event) => {
                    if (!isPlainLeftClick(event)) return;
                    event.preventDefault();
                    openPlanItem(item, linkedAssignment);
                  }}
                >
                  {rowInner}
                </a>
              );
            }

            return (
              <div key={item.id} className="plan-row">
                {rowInner}
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div className="page page-enter student-catalog--embedded">
      <div className="wrap">
        <header className="student-intro">
          <h1>Мой план</h1>
          {plan ? (
            <p className="student-lead">
              {plan.title}
              {totalSteps > 0 ? ` · выполнено ${doneCount} из ${totalSteps}` : ''}
            </p>
          ) : (
            <p className="student-lead">
              Ближайшие уроки и задания от преподавателя.
            </p>
          )}
          {plan && totalSteps > 0 ? (
            <div className="plan-progress">
              <div
                className="plan-progress-track"
                role="progressbar"
                aria-label="Прогресс по учебному плану"
                aria-valuenow={doneCount}
                aria-valuemin={0}
                aria-valuemax={totalSteps}
              >
                <div
                  className={`plan-progress-fill${
                    doneCount >= totalSteps ? ' plan-progress-fill--complete' : ''
                  }`}
                  style={{ width: `${Math.round((doneCount / totalSteps) * 100)}%` }}
                />
              </div>
              <span className="plan-progress__pct num">
                {Math.round((doneCount / totalSteps) * 100)}%
              </span>
            </div>
          ) : null}
        </header>

        <StudentDashboardSection
          userId={user.id}
          onOpenNote={onOpenNote}
          onOpenSubmission={onOpenSubmission}
          onNavigate={onNavigate}
        />

        {revisionAssignments.length > 0 ? (
          <section className="plan-attention" aria-label="Требует доработки">
            <div className="plan-attention__body">
              <AlertCircle size={18} className="plan-attention__icon" aria-hidden="true" />
              <div>
                <p className="plan-attention__title">
                  {revisionAssignments.length === 1
                    ? 'Есть работа на доработке'
                    : `На доработке ${revisionAssignments.length} ${plural(revisionAssignments.length, ['работа', 'работы', 'работ'])}`}
                </p>
                <p className="meta">
                  Посмотрите замечания преподавателя и отправьте исправленное решение.
                </p>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => openAssignmentSmart(revisionAssignments[0])}
            >
              Открыть замечания
            </button>
          </section>
        ) : null}

        {status === 'loading' ? (
          <p className="notice" role="status" aria-live="polite">
            Загружаем учебный план…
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
        ) : plan && enrichedItems.length > 0 ? (
          <div className="plan-groups">
            {renderPlanGroup('Сегодня и ближайшие', soonItems)}
            {renderPlanGroup('Дальше по плану', laterItems)}
            {renderPlanGroup('Завершено', doneItems)}
          </div>
        ) : (
          <div className="sheet student-empty">
            <p className="student-empty__title">
              {plan ? 'В учебном плане пока нет шагов' : 'Учебный план пока не составлен'}
            </p>
            <p className="meta">
              Когда преподаватель добавит шаги, они появятся здесь по порядку. Пока можно изучать
              уроки или решать задания самостоятельно.
            </p>
            <div className="plan-guest__actions">
              <a
                href="/notes"
                className="btn"
                onClick={handleLinkClick('/notes')}
              >
                Открыть уроки
              </a>
              <a
                href="/"
                className="btn btn--secondary"
                onClick={handleLinkClick('/')}
              >
                Открыть задания
              </a>
            </div>
          </div>
        )}

        {unplannedAssignments.length > 0 ? (
          <section className="plan-group plan-group--extra" aria-label="Назначенные задания">
            <header className="plan-group__head">
              <h2 className="plan-group__title">Назначенные задания</h2>
              <span className="plan-group__rule" aria-hidden="true" />
              <span className="plan-group__count num">{unplannedAssignments.length}</span>
            </header>
            <div className="sheet plan-list">
              {unplannedAssignments.map((assignment) => {
                const pill = assignmentStatusMeta(
                  assignment.status,
                  Boolean(assignment.draftUpdatedAt),
                );
                const dueText = formatDueText(assignment.dueAt);
                const done = assignment.status === 'reviewed';
                const overdue = !done && isOverdue(assignment.dueAt);
                const href =
                  assignment.lastSubmissionId &&
                  (assignment.status === 'submitted' ||
                    assignment.status === 'in_review' ||
                    assignment.status === 'reviewed' ||
                    assignment.status === 'needs_revision' ||
                    assignment.status === 'revision')
                    ? `/submission/${encodeURIComponent(assignment.lastSubmissionId)}`
                    : `/assignment/${encodeURIComponent(assignment.id)}`;

                return (
                  <a
                    key={assignment.id}
                    href={href}
                    className="plan-row plan-row--interactive"
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      openAssignmentSmart(assignment);
                    }}
                  >
                    <span
                      className={`plan-row__marker${done ? ' plan-row__marker--done' : ''}`}
                      aria-hidden="true"
                    >
                      {done ? <Check size={14} /> : <ClipboardList size={15} />}
                    </span>
                    <span className="plan-row__body">
                      <span className="plan-row__title">{assignment.title}</span>
                      <span className="plan-row__meta meta num">
                        <span
                          className={`hw-format-tag${
                            resolveHomeworkFormat({
                              gradingMode: assignment.gradingMode,
                              allowAttachments: assignment.allowAttachments,
                            }) === 'test'
                              ? ' hw-format-tag--test'
                              : ''
                          }`}
                        >
                          {
                            HOMEWORK_FORMAT_LABELS[
                              resolveHomeworkFormat({
                                gradingMode: assignment.gradingMode,
                                allowAttachments: assignment.allowAttachments,
                              })
                            ]
                          }
                        </span>
                        {assignment.questionCount > 0 ? (
                          <span>{questionCountLabel(assignment.questionCount)}</span>
                        ) : null}
                        {dueText ? (
                          <span className={overdue ? 'plan-due--overdue' : undefined}>
                            {dueText}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className={`status-pill status-pill--${pill.tone}`}>
                      {pill.label}
                    </span>
                    <ChevronRight className="plan-row__chevron" size={18} aria-hidden="true" />
                  </a>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
