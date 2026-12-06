import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Paperclip } from 'lucide-react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Field } from '@base-ui/react/field';
import { Progress } from '@base-ui/react/progress';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { ApiError, fetchHomeworks, submitHomework } from '../api';
import {
  SELF_CHECK_LABELS,
  formatDate,
  plural,
  questionCountLabel,
} from '../format';
import { isPlainLeftClick } from '../navigation';
import type { Answers, Homework, SelfCheck } from '../types';
import { AppHeader } from '../components/AppHeader';
import { MathText } from '../math/MathText';
import { SolutionUploader } from '../platform/SolutionUploader';
import { saveAssignmentDraft, submitAssignment } from '../platform/studentApi';
import type {
  AssignmentSubmissionSummary,
  DraftPayload,
  PlatformHomework,
  PlatformQuestion,
  RevisionDraftContext,
  StudentAssignment,
  SubmissionAttachment,
  SubmissionStatus,
} from '../platform/studentTypes';
import './student.css';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
const SUBMIT_ERROR = 'Не получилось отправить ответы. Попробуйте ещё раз.';
const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;
const NUMBER_ERROR = 'Введите число, например 2,5';
const CHOICE_ERROR = 'Выберите один из вариантов';
const FRACTION_ERROR = 'Введите целые числа, знаменатель не 0';
const OPEN_ERROR = 'Запишите решение или прикрепите фото';
const NO_ANSWER_ERROR = 'Ответьте хотя бы на одно задание или верните пропущенные';
const SELF_CHECK_OPTIONS: SelfCheck[] = ['alone', 'hint', 'stuck'];
const SERVER_DRAFT_DEBOUNCE_MS = 1500;

export const DRAFT_CHANGE_EVENT = 'anymath:draft-change';

interface Draft {
  answers: Record<string, string>;
  selfChecks: Record<string, SelfCheck>;
  hintsOpened: string[];
  skipped: string[];
}

interface ListState {
  status: 'loading' | 'error' | 'ready';
  homeworks: Homework[];
  message: string;
}

function draftKey(storageId: string): string {
  return `hw-${storageId}`;
}

function emptyDraft(): Draft {
  return { answers: {}, selfChecks: {}, hintsOpened: [], skipped: [] };
}

function isSelfCheck(value: unknown): value is SelfCheck {
  return value === 'alone' || value === 'hint' || value === 'stuck';
}

function stringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') result[key] = item;
  }
  return result;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && !result.includes(item)) result.push(item);
  }
  return result;
}

function isDraftEmpty(draft: Draft): boolean {
  const hasAnyAnswer = Object.values(draft.answers).some(
    (value) => value.replace(/\//g, '').trim() !== '',
  );
  if (hasAnyAnswer) return false;
  if (Object.keys(draft.selfChecks).length > 0) return false;
  if (draft.hintsOpened.length > 0) return false;
  if (draft.skipped.length > 0) return false;
  return true;
}

function readDraft(storageId: string): Draft {
  try {
    const raw = localStorage.getItem(draftKey(storageId));
    if (!raw) return emptyDraft();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return emptyDraft();
    }
    const record = parsed as Record<string, unknown>;
    const nested = record.answers;
    const legacy =
      !('answers' in record) ||
      !nested ||
      typeof nested !== 'object' ||
      Array.isArray(nested);
    const draft = emptyDraft();
    draft.answers = stringRecord(legacy ? record : nested);
    if (!legacy) {
      const checks = record.selfChecks;
      if (checks && typeof checks === 'object' && !Array.isArray(checks)) {
        for (const [key, value] of Object.entries(checks)) {
          if (isSelfCheck(value)) draft.selfChecks[key] = value;
        }
      }
      draft.hintsOpened = stringList(record.hintsOpened);
      draft.skipped = stringList(record.skipped);
    }
    return draft;
  } catch {
    return emptyDraft();
  }
}

function answersToDraftStrings(answers: Answers): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [id, value] of Object.entries(answers)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'object' && 'numerator' in value && 'denominator' in value) {
      result[id] = `${value.numerator}/${value.denominator}`;
    } else if (typeof value === 'number') {
      result[id] = String(value).replace('.', ',');
    } else if (typeof value === 'string') {
      result[id] = value;
    }
  }
  return result;
}

function normalizeServerDraftPayload(payload: DraftPayload | null | undefined): Draft {
  if (!payload) return emptyDraft();
  const selfChecks: Record<string, SelfCheck> = {};
  if (payload.selfChecks) {
    for (const [key, value] of Object.entries(payload.selfChecks)) {
      if (isSelfCheck(value)) selfChecks[key] = value;
    }
  }
  return {
    answers: stringRecord(payload.answers),
    selfChecks,
    hintsOpened: stringList(payload.hintsOpened),
    skipped: stringList(payload.skipped),
  };
}

function buildInitialDraft(
  storageId: string,
  initialDraft?: DraftPayload | null,
  revisionContext?: RevisionDraftContext | null,
): Draft {
  const local = readDraft(storageId);
  const server = normalizeServerDraftPayload(initialDraft);

  if (revisionContext) {
    const prevAnswers = answersToDraftStrings(revisionContext.previousAnswers);
    const base = !isDraftEmpty(local) ? local : !isDraftEmpty(server) ? server : emptyDraft();
    return {
      ...base,
      answers: { ...prevAnswers, ...base.answers },
    };
  }

  if (!isDraftEmpty(local)) return local;
  if (!isDraftEmpty(server)) return server;
  return emptyDraft();
}

export function hasHomeworkDraft(homeworkId: string): boolean {
  return !isDraftEmpty(readDraft(homeworkId));
}

function notifyDraftChange(storageId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(DRAFT_CHANGE_EVENT, { detail: storageId }));
  } catch {
    // Ignore event dispatch failures in non-browser environments.
  }
}

function saveDraft(storageId: string, draft: Draft): string | null {
  try {
    const key = draftKey(storageId);
    const serialized = JSON.stringify(draft);
    if (localStorage.getItem(key) === serialized) return serialized;
    localStorage.setItem(key, serialized);
    notifyDraftChange(storageId);
    return serialized;
  } catch {
    return null;
  }
}

function clearDraft(storageId: string): void {
  try {
    const key = draftKey(storageId);
    if (localStorage.getItem(key) === null) return;
    localStorage.removeItem(key);
    notifyDraftChange(storageId);
  } catch {
    // Ignore storage failures.
  }
}

function splitFraction(value: string): [string, string] {
  const slash = value.indexOf('/');
  if (slash === -1) return [value, ''];
  return [value.slice(0, slash), value.slice(slash + 1)];
}

function joinFraction(numerator: string, denominator: string): string {
  return `${numerator}/${denominator}`;
}

function hasAnswer(
  question: PlatformQuestion,
  answers: Record<string, string>,
  attachmentsCountByQuestion: ReadonlyMap<string, number>,
): boolean {
  const raw = answers[question.id] ?? '';
  if (question.type === 'fraction') {
    const [numerator, denominator] = splitFraction(raw);
    return numerator.trim() !== '' && denominator.trim() !== '';
  }
  if (question.type === 'open') {
    return raw.trim() !== '' || (attachmentsCountByQuestion.get(question.id) ?? 0) > 0;
  }
  return raw.trim() !== '';
}

function validateAnswers(
  questions: PlatformQuestion[],
  values: Record<string, string>,
  skipped: Set<string>,
  attachmentsCountByQuestion: ReadonlyMap<string, number>,
): { answers: Answers; errors: Record<string, string> } {
  const answers: Answers = {};
  const errors: Record<string, string> = {};

  for (const question of questions) {
    if (skipped.has(question.id)) continue;
    const raw = values[question.id] ?? '';

    if (question.type === 'open') {
      const trimmed = raw.trim();
      const attCount = attachmentsCountByQuestion.get(question.id) ?? 0;
      if (!trimmed && attCount === 0) {
        errors[question.id] = OPEN_ERROR;
      } else {
        answers[question.id] = trimmed;
      }
      continue;
    }

    if (question.type === 'choice') {
      const choice = raw.trim();
      if (!choice || !question.options.includes(choice)) {
        errors[question.id] = CHOICE_ERROR;
      } else {
        answers[question.id] = choice;
      }
      continue;
    }

    if (question.type === 'fraction') {
      const [numeratorText, denominatorText] = splitFraction(raw);
      const numeratorDigits = numeratorText.trim();
      const denominatorDigits = denominatorText.trim();
      if (
        !INTEGER_PATTERN.test(numeratorDigits) ||
        !INTEGER_PATTERN.test(denominatorDigits)
      ) {
        errors[question.id] = FRACTION_ERROR;
        continue;
      }
      const numerator = Number(numeratorDigits);
      const denominator = Number(denominatorDigits);
      if (
        !Number.isSafeInteger(numerator) ||
        !Number.isSafeInteger(denominator) ||
        denominator === 0
      ) {
        errors[question.id] = FRACTION_ERROR;
        continue;
      }
      answers[question.id] = { numerator, denominator };
      continue;
    }

    const normalized = raw.trim().replace(',', '.');
    if (!NUMBER_PATTERN.test(normalized) || !Number.isFinite(Number(normalized))) {
      errors[question.id] = NUMBER_ERROR;
    } else {
      answers[question.id] = Number(normalized);
    }
  }

  return { answers, errors };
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

export interface HomeworkCatalogProps {
  status: 'loading' | 'error' | 'ready';
  homeworks: Homework[];
  error: string;
  onRetry: () => void;
  onOpen: (homework: Homework) => void;
  draftIds?: ReadonlySet<string>;
  embedded?: boolean;
}

export function HomeworkCatalog({
  status,
  homeworks,
  error,
  onRetry,
  onOpen,
  draftIds,
  embedded = false,
}: HomeworkCatalogProps) {
  const handleRowClick = (homework: Homework) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onOpen(homework);
  };

  const content = (
    <div className="wrap">
      <header className="student-intro">
        <h1>Домашние работы</h1>
        <p className="student-lead">
          Решай в своём темпе. Черновик сохраняется на этом устройстве.
        </p>
      </header>

      {status === 'loading' ? (
        <p className="notice" role="status" aria-live="polite">
          Загружаем задания…
        </p>
      ) : null}

      {status === 'error' ? (
        <div className="notice notice--error student-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet student-error__action"
            onClick={onRetry}
          >
            Повторить
          </button>
        </div>
      ) : null}

      {status === 'ready' && homeworks.length === 0 ? (
        <div className="sheet student-empty">
          <p className="student-empty__title">Пока нет домашних работ</p>
          <p className="meta">Преподаватель опубликует их здесь.</p>
        </div>
      ) : null}

      {status === 'ready' && homeworks.length > 0 ? (
        <div className="hw-list">
          {homeworks.map((homework) => {
            const date = formatDate(homework.createdAt);
            const hasDraft = draftIds ? draftIds.has(homework.id) : false;
            return (
              <a
                key={homework.id}
                href={`/homework/${encodeURIComponent(homework.id)}`}
                className="hw-row"
                onClick={handleRowClick(homework)}
              >
                <span className="hw-row__body">
                  <span className="hw-row__title">{homework.title}</span>
                  <span className="hw-row__meta meta num">
                    <span>
                      {questionCountLabel(homework.questions.length)}
                      {date ? `, ${date}` : ''}
                    </span>
                    {hasDraft ? (
                      <span className="hw-row__draft">
                        <span className="hw-row__draft-dot" aria-hidden="true" />
                        <span>Черновик</span>
                      </span>
                    ) : null}
                  </span>
                </span>
                <ChevronRight className="hw-row__chevron" size={20} aria-hidden="true" />
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );

  if (embedded) {
    return <div className="page page-enter student-catalog--embedded">{content}</div>;
  }

  return (
    <div className="student-app">
      <AppHeader activeSection="homeworks" />
      <main className="page page-enter">{content}</main>
    </div>
  );
}

export interface ExerciseSheetProps {
  homework: PlatformHomework;
  onBack: () => void;
  embedded?: boolean;
  isSecondaryPane?: boolean;
  onSubmitted?: (homeworkId: string) => void;
  assignmentId?: string;
  assignment?: StudentAssignment;
  initialDraft?: DraftPayload | null;
  initialAttachments?: SubmissionAttachment[];
  submissions?: AssignmentSubmissionSummary[];
  revisionContext?: RevisionDraftContext | null;
  onSubmittedSubmission?: (submissionId: string) => void;
  onOpenSubmission?: (submissionId: string) => void;
}

export function ExerciseSheet({
  homework,
  onBack,
  embedded = false,
  isSecondaryPane = false,
  onSubmitted,
  assignmentId,
  assignment,
  initialDraft,
  initialAttachments,
  submissions,
  revisionContext,
  onSubmittedSubmission,
  onOpenSubmission,
}: ExerciseSheetProps) {
  const paneUid = useId();
  const storageId = assignmentId ? `asgn-${assignmentId}` : homework.id;
  const allowAttachments = Boolean(assignmentId) && assignment?.allowAttachments !== false;

  const [draft, setDraft] = useState<Draft>(() =>
    buildInitialDraft(storageId, initialDraft, revisionContext),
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

  const controlRefs = useRef<Record<string, HTMLElement | null>>({});
  const lastSerializedRef = useRef<string | null>(null);
  const didMountRef = useRef(false);

  const revisionQuestionSet = useMemo(
    () => new Set(revisionContext?.revisionQuestionIds ?? []),
    [revisionContext],
  );

  const attachmentsCountByQuestion = useMemo(() => {
    const map = new Map<string, number>();
    for (const att of attachments) {
      map.set(att.questionId, (map.get(att.questionId) ?? 0) + 1);
    }
    return map;
  }, [attachments]);

  const total = homework.questions.length;
  const skippedSet = new Set(draft.skipped);
  const skippedCount = homework.questions.filter((question) =>
    skippedSet.has(question.id),
  ).length;
  const answered = homework.questions.filter(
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

  // Save draft to localStorage + debounced server sync (1500ms) for assignments
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      lastSerializedRef.current = isDraftEmpty(draft) ? null : JSON.stringify(draft);
      return;
    }

    if (isDraftEmpty(draft)) {
      lastSerializedRef.current = null;
      clearDraft(storageId);
    } else {
      lastSerializedRef.current = saveDraft(storageId, draft);
    }

    if (!assignmentId || submitted || attemptsExhausted) return;

    setSyncState('saving');
    const timer = window.setTimeout(() => {
      saveAssignmentDraft(assignmentId, draft)
        .then(() => setSyncState('saved'))
        .catch(() => setSyncState('error'));
    }, SERVER_DRAFT_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [storageId, assignmentId, draft, submitted, attemptsExhausted]);

  useEffect(() => {
    const syncFromStorage = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== storageId) return;
      if (event instanceof StorageEvent && event.key !== draftKey(storageId)) return;
      try {
        const raw = localStorage.getItem(draftKey(storageId));
        if (raw === lastSerializedRef.current) return;
        lastSerializedRef.current = raw;
        setDraft(readDraft(storageId));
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
    setDraft((current) => ({
      ...current,
      selfChecks: { ...current.selfChecks, [questionId]: check },
    }));
  };

  const handleHintOpen = (questionId: string) => {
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

  const handleToggleSkip = (questionId: string) => {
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
    const first = homework.questions.find((question) => nextErrors[question.id]);
    if (!first) return;
    requestAnimationFrame(() => {
      controlRefs.current[first.id]?.focus();
    });
  };

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (sending || attemptsExhausted) return;

    const knownIds = new Set(homework.questions.map((question) => question.id));
    const skipped = draft.skipped.filter((id) => knownIds.has(id));
    const skippedIds = new Set(skipped);

    if (homework.questions.length === 0 || skipped.length === homework.questions.length) {
      setErrors({});
      setFormMessage(NO_ANSWER_ERROR);
      return;
    }

    const result = validateAnswers(
      homework.questions,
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
    const hintsOpened = draft.hintsOpened.filter((id) => knownIds.has(id));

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
        lastSerializedRef.current = null;
        clearDraft(storageId);
        setDraft(emptyDraft());
        setAttachments([]);
        setSubmitted(true);
        setSubmittedId(res.submission.id);
        onSubmittedSubmission?.(res.submission.id);
      } else {
        await submitHomework({
          homeworkId: homework.id,
          answers: result.answers,
          skipped,
          selfChecks,
          hintsOpened,
        });
        lastSerializedRef.current = null;
        clearDraft(storageId);
        setDraft(emptyDraft());
        setSubmitted(true);
        onSubmitted?.(homework.id);
      }
    } catch (error: unknown) {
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
      <div className="wrap student-exercise__body page-enter">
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
          {homework.questions.map((question, index) => (
            <QuestionRow
              key={question.id}
              idPrefix={paneUid}
              question={question}
              number={index + 1}
              value={draft.answers[question.id] ?? ''}
              selfCheck={draft.selfChecks[question.id]}
              hintOpened={draft.hintsOpened.includes(question.id)}
              skipped={skippedSet.has(question.id)}
              needsRevision={revisionQuestionSet.has(question.id)}
              error={errors[question.id]}
              assignmentId={assignmentId}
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
          ))}
        </div>
      </div>

      {submitError ? (
        <div className="wrap">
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
        <div className="wrap submit-bar__inner">
          <div className="submit-bar__status">
            <span className="meta num">
              Отвечено {answered} из {total}
              {skippedCount > 0 ? `, пропущено ${skippedCount}` : ''}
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

interface QuestionRowProps {
  idPrefix: string;
  question: PlatformQuestion;
  number: number;
  value: string;
  selfCheck: SelfCheck | undefined;
  hintOpened: boolean;
  skipped: boolean;
  needsRevision: boolean;
  error: string | undefined;
  assignmentId?: string;
  allowAttachments: boolean;
  attachments: SubmissionAttachment[];
  onAttachmentsChange: (
    updater: (prev: SubmissionAttachment[]) => SubmissionAttachment[],
  ) => void;
  onAnswerChange: (questionId: string, value: string) => void;
  onFractionChange: (
    questionId: string,
    part: 'numerator' | 'denominator',
    value: string,
  ) => void;
  onSelfCheckChange: (questionId: string, check: SelfCheck) => void;
  onHintOpen: (questionId: string) => void;
  onToggleSkip: (questionId: string) => void;
  registerControl: (element: HTMLElement | null) => void;
}

function QuestionRow({
  idPrefix,
  question,
  number,
  value,
  selfCheck,
  hintOpened,
  skipped,
  needsRevision,
  error,
  assignmentId,
  allowAttachments,
  attachments,
  onAttachmentsChange,
  onAnswerChange,
  onFractionChange,
  onSelfCheckChange,
  onHintOpen,
  onToggleSkip,
  registerControl,
}: QuestionRowProps) {
  const invalid = Boolean(error) && !skipped;
  const errorId = `${idPrefix}-q-${question.id}-error`;
  const promptId = `${idPrefix}-q-${question.id}-prompt`;
  const numId = `${idPrefix}-q-${question.id}-numerator`;
  const denId = `${idPrefix}-q-${question.id}-denominator`;
  const openId = `${idPrefix}-q-${question.id}-open`;
  const [numerator, denominator] = splitFraction(value);

  const ownAttachmentCount = attachments.filter((a) => a.questionId === question.id).length;
  const [uploaderOpen, setUploaderOpen] = useState(
    () => question.type === 'open' || ownAttachmentCount > 0,
  );
  const showUploader =
    allowAttachments &&
    Boolean(assignmentId) &&
    (question.type === 'open' || uploaderOpen || ownAttachmentCount > 0);
  const hasMathPreview = question.type === 'open' && value.includes('$');

  return (
    <div
      className="question"
      data-question-id={question.id}
      data-skipped={skipped || undefined}
      data-revision={needsRevision || undefined}
    >
      <div className="question__gutter num" aria-hidden="true">
        {number}
      </div>
      <div className="question__content">
        <div className="question__top">
          <div className="question__prompt-block">
            {needsRevision ? (
              <span className="status-pill status-pill--warn">На доработку</span>
            ) : null}
            <p className="question__prompt" id={promptId}>
              <MathText text={question.prompt} />
            </p>
            {question.maxPoints && question.maxPoints > 1 ? (
              <span className="question__points-hint meta num">
                До {question.maxPoints}{' '}
                {plural(question.maxPoints, ['балла', 'баллов', 'баллов'])}
              </span>
            ) : null}
          </div>
          <div className="question__actions">
            {skipped ? <span className="question__skipped">Пропущено</span> : null}
            <button
              type="button"
              className="question__skip"
              aria-pressed={skipped}
              aria-label={
                skipped ? `Вернуть задание ${number}` : `Пропустить задание ${number}`
              }
              onClick={() => onToggleSkip(question.id)}
            >
              {skipped ? 'Вернуть' : 'Пропустить'}
            </button>
          </div>
        </div>

        <div className="question__body">
          {question.type === 'open' ? (
            <div className="question__open-field">
              <label className="field__label question__label" htmlFor={openId}>
                Развёрнутое решение
              </label>
              <textarea
                id={openId}
                className="input question__open-input"
                rows={4}
                autoComplete="off"
                placeholder="Запишите ход решения (можно использовать формулы $...$) или прикрепите фото…"
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={registerControl}
              />
              {hasMathPreview ? (
                <div className="question__math-preview" aria-live="polite">
                  <span className="meta">Предпросмотр формул</span>
                  <div className="question__math-preview-body">
                    <MathText text={value} />
                  </div>
                </div>
              ) : null}
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : question.type === 'choice' ? (
            <>
              <RadioGroup
                className="choice-group"
                value={value}
                onValueChange={(next: string) => onAnswerChange(question.id, next)}
                aria-labelledby={promptId}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                tabIndex={-1}
                ref={registerControl}
              >
                {question.options.map((option) => (
                  <label key={option} className="choice">
                    <Radio.Root value={option} className="choice__control">
                      <Radio.Indicator className="choice__indicator" />
                    </Radio.Root>
                    <MathText className="choice__text" text={option} />
                  </label>
                ))}
              </RadioGroup>
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </>
          ) : question.type === 'fraction' ? (
            <div
              className="question__field fraction-field"
              role="group"
              aria-labelledby={promptId}
            >
              <div className="fraction-field__row">
                <div className="fraction-field__part">
                  <label
                    className="field__label question__label"
                    htmlFor={numId}
                  >
                    Числитель
                  </label>
                  <input
                    id={numId}
                    className="input num"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={numerator}
                    onChange={(event) =>
                      onFractionChange(question.id, 'numerator', event.target.value)
                    }
                    aria-label="Числитель"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    disabled={skipped}
                    ref={registerControl}
                  />
                </div>
                <span className="fraction-field__slash" aria-hidden="true">
                  /
                </span>
                <div className="fraction-field__part">
                  <label
                    className="field__label question__label"
                    htmlFor={denId}
                  >
                    Знаменатель
                  </label>
                  <input
                    id={denId}
                    className="input num"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={denominator}
                    onChange={(event) =>
                      onFractionChange(question.id, 'denominator', event.target.value)
                    }
                    aria-label="Знаменатель"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    disabled={skipped}
                  />
                </div>
              </div>
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </div>
          ) : (
            <Field.Root className="field question__field">
              <Field.Label className="field__label question__label">Ответ</Field.Label>
              <Field.Control
                className="input"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Введите число"
                value={value}
                onChange={(event) => onAnswerChange(question.id, event.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                disabled={skipped}
                ref={registerControl}
              />
              {invalid ? (
                <p className="field__error question__error" id={errorId}>
                  {error}
                </p>
              ) : null}
            </Field.Root>
          )}

          {allowAttachments && assignmentId ? (
            showUploader ? (
              <div className="question__attach-wrap">
                <SolutionUploader
                  assignmentId={assignmentId}
                  questionId={question.id}
                  attachments={attachments}
                  onAttachmentsChange={onAttachmentsChange}
                  disabled={skipped}
                />
              </div>
            ) : (
              <button
                type="button"
                className="question__attach-toggle"
                disabled={skipped}
                onClick={() => setUploaderOpen(true)}
              >
                <Paperclip size={15} aria-hidden="true" />
                <span>Прикрепить фото решения</span>
              </button>
            )
          ) : null}

          {question.hint ? (
            <Collapsible.Root
              className="question__hint"
              defaultOpen={hintOpened}
              disabled={skipped}
              onOpenChange={(open) => {
                if (open) onHintOpen(question.id);
              }}
            >
              <Collapsible.Trigger type="button" className="question__hint-trigger">
                Подсказка
                <ChevronDown className="question__hint-icon" size={16} aria-hidden="true" />
              </Collapsible.Trigger>
              <Collapsible.Panel className="question__hint-panel">
                <p className="question__hint-text">
                  <MathText text={question.hint} />
                </p>
              </Collapsible.Panel>
            </Collapsible.Root>
          ) : null}

          <RadioGroup
            className="self-check"
            value={selfCheck ?? ''}
            onValueChange={(next) => {
              if (isSelfCheck(next)) onSelfCheckChange(question.id, next);
            }}
            aria-label="Как решилось задание"
            disabled={skipped}
          >
            {SELF_CHECK_OPTIONS.map((option) => (
              <label key={option} className="self-check__option">
                <Radio.Root value={option} className="self-check__control">
                  <Radio.Indicator className="self-check__indicator" />
                </Radio.Root>
                <span className="self-check__text">{SELF_CHECK_LABELS[option]}</span>
              </label>
            ))}
          </RadioGroup>
        </div>
      </div>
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
