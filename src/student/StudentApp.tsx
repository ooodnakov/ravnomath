import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, Camera, ChevronDown, LogIn } from 'lucide-react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Progress } from '@base-ui/react/progress';
import { ApiError, fetchHomeworks, submitHomework } from '../api';
import { AppHeader } from '../components/AppHeader';
import { formatDate, plural } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  collectQuestionHintIds,
  defaultSubNumber,
  flattenQuestions,
  formatFullQuestionNumber,
  isQuestionGroup,
} from '../questions';
import { SolutionUploader } from '../platform/SolutionUploader';
import { fetchDraftAttachments } from '../platform/mediaApi';
import { saveAssignmentDraft, submitAssignment } from '../platform/studentApi';
import type {
  AssignmentSubmissionSummary,
  DraftPayload,
  PlatformHomework,
  RevisionDraftContext,
  StudentAssignment,
  SubmissionAttachment,
  SubmissionStatus,
} from '../platform/studentTypes';
import type { GrammaticalGender, Homework, SelfCheck } from '../types';
import { HomeworkCatalog } from './HomeworkCatalog';
import { QuestionCard } from './QuestionCard';
import {
  DRAFT_CHANGE_EVENT,
  buildInitialDraft,
  clearDraft,
  draftKey,
  emptyDraft,
  hasAnswer,
  isDraftEmpty,
  joinFraction,
  readDraft,
  saveDraft,
  serializeDraftContent,
  splitFraction,
  validateAnswers,
} from './draftStorage';
import type { Draft } from './draftStorage';
import './student.css';

export { DRAFT_CHANGE_EVENT, hasHomeworkDraft } from './draftStorage';
export { HomeworkCatalog } from './HomeworkCatalog';
export type { HomeworkCatalogProps } from './HomeworkCatalog';
export { QuestionCard } from './QuestionCard';
export type { QuestionCardProps } from './QuestionCard';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
const SUBMIT_ERROR = 'Не получилось отправить ответы. Попробуйте ещё раз.';
const NO_ANSWER_ERROR = 'Ответьте хотя бы на одно задание или верните пропущенные';
const SERVER_DRAFT_DEBOUNCE_MS = 1500;

interface ListState {
  status: 'loading' | 'error' | 'ready';
  homeworks: Homework[];
  message: string;
}

function submissionStatusLabel(status: SubmissionStatus): string {
  switch (status) {
    case 'reviewed':
      return 'Проверено';
    case 'needs_revision':
      return 'На доработке';
    case 'in_review':
      return 'Проверяется';
    default:
      return 'На проверке';
  }
}

export interface ExerciseSheetProps {
  homework: PlatformHomework;
  onBack: () => void;
  embedded?: boolean;
  isSecondaryPane?: boolean;
  isAuthenticated?: boolean;
  grammaticalGender?: GrammaticalGender;
  onNavigate?: (path: string) => void;
  onSubmitted?: (homeworkId: string) => void;
  assignmentId?: string;
  assignment?: StudentAssignment;
  initialDraft?: DraftPayload | null;
  initialDraftUpdatedAt?: string | null;
  initialAttachments?: SubmissionAttachment[];
  submissions?: AssignmentSubmissionSummary[];
  revisionContext?: RevisionDraftContext | null;
  onSubmittedSubmission?: (submissionId: string) => void;
  onOpenSubmission?: (submissionId: string) => void;
}

function GroupHint({
  hint,
  hintOpened,
  onOpen,
}: {
  hint: string;
  hintOpened: boolean;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(hintOpened);
  useEffect(() => {
    if (hintOpened) setOpen(true);
  }, [hintOpened]);

  return (
    <Collapsible.Root
      className="question__footer"
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) onOpen();
      }}
    >
      <div className="question__controls">
        <Collapsible.Trigger type="button" className="question__hint-trigger">
          Подсказка
          <ChevronDown className="question__hint-icon" size={16} aria-hidden="true" />
        </Collapsible.Trigger>
      </div>
      <Collapsible.Panel className="question__hint-panel">
        <p className="question__hint-text">
          <MathText text={hint} />
        </p>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

export function ExerciseSheet({
  homework,
  onBack,
  embedded = false,
  isSecondaryPane = false,
  isAuthenticated = false,
  grammaticalGender = 'neutral',
  onNavigate,
  onSubmitted,
  assignmentId,
  assignment,
  initialDraft,
  initialDraftUpdatedAt,
  initialAttachments,
  submissions,
  revisionContext,
  onSubmittedSubmission,
  onOpenSubmission,
}: ExerciseSheetProps) {
  const paneUid = useId();
  const storageId = assignmentId ? `asgn-${assignmentId}` : homework.id;
  const signedIn = Boolean(isAuthenticated || assignmentId);
  const hwAllowsAttachments = assignment
    ? assignment.allowAttachments !== false
    : (homework as Homework).allowAttachments !== false;
  const allowAttachments = signedIn && hwAllowsAttachments;
  const showGuestUploadNotice = !signedIn && !assignmentId && hwAllowsAttachments;

  const [draft, setDraft] = useState<Draft>(() =>
    buildInitialDraft(storageId, initialDraft, revisionContext, initialDraftUpdatedAt),
  );
  const [attachments, setAttachments] = useState<SubmissionAttachment[]>(
    () => initialAttachments ?? [],
  );
  const [syncState, setSyncState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [submittedAttachedCount, setSubmittedAttachedCount] = useState(0);

  const controlRefs = useRef<Record<string, HTMLElement | null>>({});
  const lastSerializedRef = useRef<string | null>(
    isDraftEmpty(draft) ? null : serializeDraftContent(draft),
  );
  const userEditedRef = useRef(false);
  const draftSaveTimerRef = useRef<number | null>(null);
  const draftSaveAbortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);

  const revisionQuestionSet = useMemo(
    () => new Set(revisionContext?.revisionQuestionIds ?? []),
    [revisionContext],
  );

  const flatQuestions = useMemo(
    () => flattenQuestions(homework.questions),
    [homework.questions],
  );

  const wholeWorkAttachmentCount = useMemo(
    () => attachments.filter((att) => !att.questionId).length,
    [attachments],
  );

  const attachmentsCountByQuestion = useMemo(() => {
    const map = new Map<string, number>();
    for (const att of attachments) {
      if (att.questionId) {
        map.set(att.questionId, (map.get(att.questionId) ?? 0) + 1);
      }
    }
    if (wholeWorkAttachmentCount > 0) {
      for (const q of flatQuestions) {
        if (q.type === 'open') {
          map.set(q.id, (map.get(q.id) ?? 0) + wholeWorkAttachmentCount);
        }
      }
    }
    return map;
  }, [attachments, wholeWorkAttachmentCount, flatQuestions]);

  // Hydrate homework-scoped draft attachments when signed in on /homework/:id
  useEffect(() => {
    if (assignmentId || submitted) return;
    if (!allowAttachments) {
      setAttachments([]);
      return;
    }
    const controller = new AbortController();
    fetchDraftAttachments({ homeworkId: homework.id }, controller.signal)
      .then((fetched) => {
        if (!controller.signal.aborted) {
          setAttachments(fetched);
        }
      })
      .catch(() => {
        // Ignore transient draft fetch failures; uploading still works.
      });
    return () => controller.abort();
  }, [assignmentId, allowAttachments, homework.id, submitted]);

  const total = flatQuestions.length;
  const skippedSet = new Set(draft.skipped);
  const skippedCount = flatQuestions.filter((question) =>
    skippedSet.has(question.id),
  ).length;
  const answered = flatQuestions.filter(
    (question) =>
      !skippedSet.has(question.id) &&
      hasAnswer(question, draft.answers, attachmentsCountByQuestion),
  ).length;

  const attemptsExhausted = Boolean(
    assignment && assignment.attemptsUsed >= assignment.maxAttempts,
  );

  useEffect(() => {
    if (embedded) return;
    document.title = `${homework.title} | ${BASE_TITLE}`;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [embedded, homework.title]);

  const cancelPendingDraftSync = () => {
    if (draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    if (draftSaveAbortRef.current) {
      draftSaveAbortRef.current.abort();
      draftSaveAbortRef.current = null;
    }
  };

  // Save draft to localStorage + debounced server sync (1500ms) for assignments.
  // Gated by userEditedRef + content equality so React StrictMode remounts never fire PUT /draft.
  useEffect(() => {
    const contentSig = isDraftEmpty(draft) ? null : serializeDraftContent(draft);
    if (!userEditedRef.current || contentSig === lastSerializedRef.current) {
      return () => cancelPendingDraftSync();
    }

    if (contentSig === null) {
      lastSerializedRef.current = null;
      clearDraft(storageId);
    } else {
      lastSerializedRef.current = saveDraft(storageId, draft);
    }

    if (!assignmentId || submitted || attemptsExhausted || submittingRef.current) {
      return () => cancelPendingDraftSync();
    }

    cancelPendingDraftSync();
    setSyncState('saving');
    const controller = new AbortController();
    draftSaveAbortRef.current = controller;

    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      if (controller.signal.aborted || submittingRef.current) return;
      saveAssignmentDraft(assignmentId, draft, controller.signal)
        .then(() => {
          if (!controller.signal.aborted && !submittingRef.current) {
            setSyncState('saved');
          }
        })
        .catch((err: unknown) => {
          if (
            controller.signal.aborted ||
            submittingRef.current ||
            (err instanceof DOMException && err.name === 'AbortError')
          ) {
            return;
          }
          setSyncState('error');
        });
    }, SERVER_DRAFT_DEBOUNCE_MS);

    return () => cancelPendingDraftSync();
  }, [storageId, assignmentId, draft, submitted, attemptsExhausted]);

  useEffect(() => {
    const syncFromStorage = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== storageId) return;
      if (event instanceof StorageEvent && event.key !== draftKey(storageId)) return;
      try {
        const nextDraft = readDraft(storageId);
        const nextSig = isDraftEmpty(nextDraft) ? null : serializeDraftContent(nextDraft);
        if (nextSig === lastSerializedRef.current) return;
        lastSerializedRef.current = nextSig;
        userEditedRef.current = false;
        setDraft(nextDraft);
      } catch {
        // Ignore storage read failures.
      }
    };
    window.addEventListener(DRAFT_CHANGE_EVENT, syncFromStorage);
    window.addEventListener('storage', syncFromStorage);
    return () => {
      window.removeEventListener(DRAFT_CHANGE_EVENT, syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
    };
  }, [storageId]);

  const clearQuestionError = (questionId: string) => {
    setErrors((current) => {
      if (!current[questionId]) return current;
      const next = { ...current };
      delete next[questionId];
      return next;
    });
  };

  const handleAnswerChange = (questionId: string, value: string) => {
    userEditedRef.current = true;
    setDraft((current) => {
      const answers = { ...current.answers };
      if (value === '') {
        delete answers[questionId];
      } else {
        answers[questionId] = value;
      }
      return { ...current, answers };
    });
    clearQuestionError(questionId);
    setFormMessage(null);
  };

  const handleFractionChange = (
    questionId: string,
    part: 'numerator' | 'denominator',
    raw: string,
  ) => {
    userEditedRef.current = true;
    const value = raw.replace(/\//g, '');
    setDraft((current) => {
      const [numerator, denominator] = splitFraction(current.answers[questionId] ?? '');
      const nextNumerator = part === 'numerator' ? value : numerator;
      const nextDenominator = part === 'denominator' ? value : denominator;
      const combined =
        nextNumerator.trim() === '' && nextDenominator.trim() === ''
          ? ''
          : joinFraction(nextNumerator, nextDenominator);
      const answers = { ...current.answers };
      if (combined === '') {
        delete answers[questionId];
      } else {
        answers[questionId] = combined;
      }
      return { ...current, answers };
    });
    clearQuestionError(questionId);
    setFormMessage(null);
  };

  const handleSelfCheckChange = (questionId: string, check: SelfCheck) => {
    userEditedRef.current = true;
    setDraft((current) => ({
      ...current,
      selfChecks: { ...current.selfChecks, [questionId]: check },
    }));
  };

  const handleHintOpen = (questionId: string) => {
    userEditedRef.current = true;
    setDraft((current) => {
      const hintsOpened = current.hintsOpened.includes(questionId)
        ? current.hintsOpened
        : [...current.hintsOpened, questionId];
      const selfChecks =
        current.selfChecks[questionId] === undefined
          ? { ...current.selfChecks, [questionId]: 'hint' as const }
          : current.selfChecks;
      return { ...current, hintsOpened, selfChecks };
    });
  };

  const handleGroupHintOpen = (groupId: string) => {
    userEditedRef.current = true;
    setDraft((current) => {
      if (current.hintsOpened.includes(groupId)) return current;
      return { ...current, hintsOpened: [...current.hintsOpened, groupId] };
    });
  };

  const handleToggleSkip = (questionId: string) => {
    userEditedRef.current = true;
    setDraft((current) => {
      const skipped = current.skipped.includes(questionId)
        ? current.skipped.filter((id) => id !== questionId)
        : [...current.skipped, questionId];
      return { ...current, skipped };
    });
    clearQuestionError(questionId);
    setFormMessage(null);
  };

  const focusFirstInvalid = (nextErrors: Record<string, string>) => {
    const first = flatQuestions.find((question) => nextErrors[question.id]);
    if (!first) return;
    requestAnimationFrame(() => {
      controlRefs.current[first.id]?.focus();
    });
  };

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (sending || attemptsExhausted) return;

    const knownIds = new Set(flatQuestions.map((question) => question.id));
    const knownHintIds = collectQuestionHintIds(homework.questions);
    const skipped = draft.skipped.filter((id) => knownIds.has(id));
    const skippedIds = new Set(skipped);

    const allSkipped =
      flatQuestions.length === 0 || skipped.length === flatQuestions.length;
    const canSubmitAttachmentsOnly =
      !assignmentId && attachments.length > 0 && flatQuestions.length > 0;
    if (allSkipped && !canSubmitAttachmentsOnly) {
      setErrors({});
      setFormMessage(NO_ANSWER_ERROR);
      return;
    }

    const result = validateAnswers(
      flatQuestions,
      draft.answers,
      skippedIds,
      attachmentsCountByQuestion,
    );
    if (Object.keys(result.errors).length > 0) {
      setFormMessage(null);
      setErrors(result.errors);
      focusFirstInvalid(result.errors);
      return;
    }

    const selfChecks: Record<string, SelfCheck> = {};
    for (const [id, check] of Object.entries(draft.selfChecks)) {
      if (knownIds.has(id)) selfChecks[id] = check;
    }
    const hintsOpened = draft.hintsOpened.filter((id) => knownHintIds.has(id));

    cancelPendingDraftSync();
    submittingRef.current = true;
    setErrors({});
    setFormMessage(null);
    setSubmitError(null);
    setSending(true);
    try {
      if (assignmentId) {
        const res = await submitAssignment(assignmentId, {
          answers: result.answers,
          skipped,
          selfChecks,
          hintsOpened,
          attachmentIds: attachments.map((att) => att.id),
        });
        const attachedNow = attachments.length;
        userEditedRef.current = false;
        lastSerializedRef.current = null;
        clearDraft(storageId);
        setDraft(emptyDraft());
        setAttachments([]);
        setSubmittedAttachedCount(attachedNow);
        setSubmitted(true);
        setSubmittedId(res.submission.id);
        onSubmittedSubmission?.(res.submission.id);
      } else {
        const res = await submitHomework({
          homeworkId: homework.id,
          answers: result.answers,
          skipped,
          selfChecks,
          hintsOpened,
          ...(attachments.length > 0
            ? { attachmentIds: attachments.map((att) => att.id) }
            : {}),
        });
        userEditedRef.current = false;
        lastSerializedRef.current = null;
        clearDraft(storageId);
        setDraft(emptyDraft());
        setAttachments([]);
        setSubmittedAttachedCount(res.attachedCount ?? 0);
        setSubmitted(true);
        onSubmitted?.(homework.id);
      }
    } catch (error: unknown) {
      submittingRef.current = false;
      setSubmitError(error instanceof ApiError ? error.message : SUBMIT_ERROR);
    } finally {
      setSending(false);
    }
  };

  const HeadingTag = isSecondaryPane ? 'h2' : 'h1';

  if (submitted) {
    const successBody = (
      <div className="wrap">
        <div className="sheet student-success" role="status">
          <HeadingTag className="student-head__title">Ответы отправлены</HeadingTag>
          <p className="student-success__text">
            {assignmentId
              ? 'Спасибо. Решение передано преподавателю на проверку.'
              : 'Спасибо. Работа у преподавателя.'}
            {submittedAttachedCount > 0
              ? ` Прикреплено файлов: ${submittedAttachedCount}.`
              : ''}
          </p>
          <div className="student-success__actions">
            {submittedId && onOpenSubmission ? (
              <button
                type="button"
                className="btn"
                onClick={() => onOpenSubmission(submittedId)}
              >
                Открыть отправленную работу
              </button>
            ) : null}
            {isSecondaryPane ? (
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setSubmitted(false)}
              >
                Открыть задания снова
              </button>
            ) : (
              <button type="button" className="btn btn--secondary" onClick={onBack}>
                {assignmentId ? 'К учебному плану' : 'К домашним работам'}
              </button>
            )}
          </div>
        </div>
      </div>
    );

    if (embedded) {
      return <div className="page page-enter student-success-page--embedded">{successBody}</div>;
    }

    return (
      <div className="student-app">
        <AppHeader activeSection="homeworks" onBrandClick={onBack} />
        <main className="page page-enter">{successBody}</main>
      </div>
    );
  }

  const errorCount = Object.keys(errors).length;

  const formContent = (
    <form className="student-form" onSubmit={handleSubmit} noValidate>
      <div className="wrap wrap--exercise student-exercise__body page-enter">
        {!isSecondaryPane ? (
          <button type="button" className="btn btn--quiet student-back" onClick={onBack}>
            <ArrowLeft size={18} aria-hidden="true" />
            {assignmentId ? 'К плану' : 'Все работы'}
          </button>
        ) : null}

        <header className="student-head">
          <HeadingTag className="student-head__title">{homework.title}</HeadingTag>
          {homework.description ? (
            <p className="student-desc">
              <MathText text={homework.description} />
            </p>
          ) : null}

          {assignment ? (
            <div className="student-assignment-meta meta num">
              <span>
                Попытка {Math.min(assignment.attemptsUsed + 1, assignment.maxAttempts)} из{' '}
                {assignment.maxAttempts}
              </span>
              {assignment.dueAt ? <span>Срок до {formatDate(assignment.dueAt)}</span> : null}
            </div>
          ) : null}

          {submissions && submissions.length > 0 && onOpenSubmission ? (
            <div className="student-attempts-row">
              {submissions.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  className="student-attempt-chip num"
                  onClick={() => onOpenSubmission(sub.id)}
                >
                  <span>Попытка {sub.attemptNo}</span>
                  <span className="meta">· {submissionStatusLabel(sub.status)}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="student-progress-row">
            <span className="student-progress-text num">
              {answered} из {total}
            </span>
            <Progress.Root
              className="student-progress"
              value={answered}
              max={total || 1}
              aria-label="Отвечено заданий"
            >
              <Progress.Track className="student-progress__track">
                <Progress.Indicator className="student-progress__indicator" />
              </Progress.Track>
            </Progress.Root>
          </div>
        </header>

        {revisionContext ? (
          <div className="student-revision-banner" role="status">
            <span>
              Доработка после попытки {revisionContext.attemptNo}. Предыдущие ответы подставлены,
              вопросы для исправления отмечены ниже.
            </span>
            {onOpenSubmission ? (
              <button
                type="button"
                className="btn btn--quiet"
                onClick={() => onOpenSubmission(revisionContext.submissionId)}
              >
                К замечаниям
              </button>
            ) : null}
          </div>
        ) : null}

        {attemptsExhausted ? (
          <p className="notice student-summary" role="status">
            Использованы все попытки ({assignment?.attemptsUsed} из {assignment?.maxAttempts}).
          </p>
        ) : null}

        {formMessage ? (
          <p className="notice notice--error student-summary" aria-live="polite">
            {formMessage}
          </p>
        ) : null}

        {errorCount > 0 ? (
          <p className="notice notice--error student-summary" aria-live="polite">
            Проверьте ответы: {errorCount}{' '}
            {plural(errorCount, ['задание', 'задания', 'заданий'])}.
          </p>
        ) : null}

        <div className="sheet question-sheet">
          {homework.questions.map((question, index) => {
            const topNumber = question.number?.trim() || String(index + 1);

            if (isQuestionGroup(question)) {
              const hasDiagram = /```(?:plot|geometry)\b/i.test(question.prompt);
              const groupHintOpen = draft.hintsOpened.includes(question.id);
              return (
                <section
                  key={question.id}
                  className="question-group"
                  data-group-id={question.id}
                >
                  <div className="question-group__head">
                    <div className="question__gutter question-group__gutter num" aria-hidden="true">
                      {topNumber}
                    </div>
                    <div className="question-group__stem">
                      {question.topic?.trim() ? (
                        <span className="topic-tag question-group__topic">
                          {question.topic.trim()}
                        </span>
                      ) : null}
                      {hasDiagram ? (
                        <div className="question__prompt question-group__prompt">
                          <MathMarkdown content={question.prompt} className="question__prompt-md" />
                        </div>
                      ) : (
                        <p className="question__prompt question-group__prompt">
                          <MathText text={question.prompt} />
                        </p>
                      )}
                      {question.hint ? (
                        <GroupHint
                          hint={question.hint}
                          hintOpened={groupHintOpen}
                          onOpen={() => handleGroupHintOpen(question.id)}
                        />
                      ) : null}
                    </div>
                  </div>

                  <div className="question-group__items">
                    {question.subquestions.map((sub, subIndex) => {
                      const subNumber = sub.number?.trim() || defaultSubNumber(subIndex);
                      const fullNumber = formatFullQuestionNumber(topNumber, subNumber);
                      return (
                        <QuestionCard
                          key={sub.id}
                          idPrefix={paneUid}
                          question={sub}
                          number={subNumber}
                          displayNumber={fullNumber}
                          isSubquestion
                          value={draft.answers[sub.id] ?? ''}
                          selfCheck={draft.selfChecks[sub.id]}
                          grammaticalGender={grammaticalGender}
                          hintOpened={draft.hintsOpened.includes(sub.id)}
                          skipped={skippedSet.has(sub.id)}
                          needsRevision={revisionQuestionSet.has(sub.id)}
                          error={errors[sub.id]}
                          assignmentId={assignmentId}
                          homeworkId={assignmentId ? undefined : homework.id}
                          allowAttachments={allowAttachments}
                          attachments={attachments}
                          onAttachmentsChange={(updater) => {
                            setAttachments(updater);
                            clearQuestionError(sub.id);
                          }}
                          onAnswerChange={handleAnswerChange}
                          onFractionChange={handleFractionChange}
                          onSelfCheckChange={handleSelfCheckChange}
                          onHintOpen={handleHintOpen}
                          onToggleSkip={handleToggleSkip}
                          registerControl={(element) => {
                            controlRefs.current[sub.id] = element;
                          }}
                        />
                      );
                    })}
                  </div>
                </section>
              );
            }

            return (
              <QuestionCard
                key={question.id}
                idPrefix={paneUid}
                question={question}
                number={topNumber}
                displayNumber={topNumber}
                value={draft.answers[question.id] ?? ''}
                selfCheck={draft.selfChecks[question.id]}
                grammaticalGender={grammaticalGender}
                hintOpened={draft.hintsOpened.includes(question.id)}
                skipped={skippedSet.has(question.id)}
                needsRevision={revisionQuestionSet.has(question.id)}
                error={errors[question.id]}
                assignmentId={assignmentId}
                homeworkId={assignmentId ? undefined : homework.id}
                allowAttachments={allowAttachments}
                attachments={attachments}
                onAttachmentsChange={(updater) => {
                  setAttachments(updater);
                  clearQuestionError(question.id);
                }}
                onAnswerChange={handleAnswerChange}
                onFractionChange={handleFractionChange}
                onSelfCheckChange={handleSelfCheckChange}
                onHintOpen={handleHintOpen}
                onToggleSkip={handleToggleSkip}
                registerControl={(element) => {
                  controlRefs.current[question.id] = element;
                }}
              />
            );
          })}
        </div>

        {allowAttachments ? (
          <section
            className="sheet solution-upload-card"
            aria-labelledby={`${paneUid}-upload-heading`}
          >
            <div className="solution-upload-card__head">
              <div className="solution-upload-card__title-group">
                <span className="solution-upload-card__icon" aria-hidden="true">
                  <Camera size={18} />
                </span>
                <div className="solution-upload-card__titles">
                  <h2 className="solution-upload-card__title" id={`${paneUid}-upload-heading`}>
                    Фото или PDF решения
                  </h2>
                  <p className="meta solution-upload-card__desc">
                    Прикрепите фото тетради, скриншот или PDF ко всей работе — или добавляйте
                    файлы к отдельным заданиям выше.
                  </p>
                </div>
              </div>
              {attachments.length > 0 ? (
                <span className="solution-upload-card__badge num">
                  Файлов: {attachments.length}
                </span>
              ) : null}
            </div>

            <SolutionUploader
              assignmentId={assignmentId}
              homeworkId={assignmentId ? undefined : homework.id}
              questionId=""
              attachments={attachments}
              onAttachmentsChange={(updater) => {
                setAttachments(updater);
                setFormMessage(null);
                setErrors((current) => {
                  const next = { ...current };
                  let changed = false;
                  for (const q of flatQuestions) {
                    if (q.type === 'open' && next[q.id]) {
                      delete next[q.id];
                      changed = true;
                    }
                  }
                  return changed ? next : current;
                });
              }}
              disabled={sending || attemptsExhausted}
              listenWindowPaste={!isSecondaryPane}
            />
          </section>
        ) : showGuestUploadNotice ? (
          <section
            className="sheet solution-upload-card solution-upload-card--guest"
            aria-labelledby={`${paneUid}-upload-heading`}
          >
            <div className="solution-upload-card__head">
              <div className="solution-upload-card__title-group">
                <span className="solution-upload-card__icon" aria-hidden="true">
                  <Camera size={18} />
                </span>
                <div className="solution-upload-card__titles">
                  <h2 className="solution-upload-card__title" id={`${paneUid}-upload-heading`}>
                    Фото или PDF решения
                  </h2>
                  <p className="meta solution-upload-card__desc">
                    Прикреплять фото тетради, PDF и снимать с телефона по QR можно после входа в
                    аккаунт.
                  </p>
                </div>
              </div>
              <a
                href="/login"
                className="btn btn--secondary solution-upload-card__login"
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                  if (onNavigate) onNavigate('/login');
                  else navigate('/login');
                }}
              >
                <LogIn size={16} aria-hidden="true" />
                <span>Войти</span>
              </a>
            </div>
          </section>
        ) : null}
      </div>

      {submitError ? (
        <div className="wrap wrap--exercise">
          <div className="notice notice--error student-error student-submit-error" aria-live="polite">
            <span>{submitError}</span>
            <button
              type="button"
              className="btn btn--quiet student-error__action"
              onClick={() => {
                void handleSubmit();
              }}
              disabled={sending}
            >
              Повторить
            </button>
          </div>
        </div>
      ) : null}

      <div className="submit-bar">
        <div className="wrap wrap--exercise submit-bar__inner">
          <div className="submit-bar__status">
            <span className="meta num">
              Отвечено {answered} из {total}
              {skippedCount > 0 ? `, пропущено ${skippedCount}` : ''}
              {attachments.length > 0
                ? ` · ${attachments.length} ${plural(attachments.length, ['файл', 'файла', 'файлов'])}`
                : ''}
            </span>
            {assignmentId && syncState !== 'idle' ? (
              <span className="student-draft-sync meta" aria-live="polite">
                {syncState === 'saving'
                  ? 'Сохраняем черновик…'
                  : syncState === 'saved'
                    ? 'Черновик сохранён'
                    : 'Сохранено на устройстве'}
              </span>
            ) : null}
          </div>
          <button
            type="submit"
            className="btn"
            disabled={sending || attemptsExhausted}
          >
            {sending ? 'Отправляем…' : 'Отправить ответы'}
          </button>
        </div>
      </div>
    </form>
  );

  if (embedded) {
    return (
      <div className="page student-exercise student-exercise--embedded">
        {formContent}
      </div>
    );
  }

  return (
    <div className="student-app">
      <AppHeader activeSection="homeworks" onBrandClick={onBack} />
      <main className="page student-exercise">{formContent}</main>
    </div>
  );
}

export function StudentApp() {
  const [state, setState] = useState<ListState>({
    status: 'loading',
    homeworks: [],
    message: '',
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [active, setActive] = useState<Homework | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading', homeworks: [], message: '' });

    fetchHomeworks(controller.signal)
      .then((response) => {
        setState({ status: 'ready', homeworks: response.homeworks, message: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          homeworks: [],
          message: error instanceof ApiError ? error.message : LIST_ERROR,
        });
      });

    return () => controller.abort();
  }, [reloadToken]);

  if (!active) {
    return (
      <HomeworkCatalog
        status={state.status}
        homeworks={state.homeworks}
        error={state.message}
        onRetry={() => setReloadToken((token) => token + 1)}
        onOpen={setActive}
      />
    );
  }

  return (
    <ExerciseSheet key={active.id} homework={active} onBack={() => setActive(null)} />
  );
}
