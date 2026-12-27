import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, Camera, ChevronDown, LogIn, MessageSquare } from 'lucide-react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Progress } from '@base-ui/react/progress';
import { ApiError, fetchHomeworks, submitHomework } from '../api';
import { AppHeader } from '../components/AppHeader';
import { formatDate, plural, topicOf } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { QuestionSolutionBlock, QuestionVisualBlock } from '../math/QuestionVisualBlock';
import { isPlainLeftClick, navigate, studentRoutePath } from '../navigation';
import {
  HOMEWORK_FORMAT_LABELS,
  collectQuestionHintIds,
  defaultSubNumber,
  flattenQuestions,
  formatFullQuestionNumber,
  isQuestionGroup,
  resolveHomeworkFormat,
} from '../questions';
import { SolutionUploader } from '../platform/SolutionUploader';
import { renderTypedAnswer } from '../platform/SubmissionReviewView';
import type { ChatContextRef } from '../platform/chatApi';
import { buildChatLink } from '../platform/chat/chatFormat';
import { fetchDraftAttachments } from '../platform/mediaApi';
import { reportPracticeQuestionFeedback } from '../platform/practiceApi';
import { fetchAuthMe, saveAssignmentDraft, submitAssignment } from '../platform/studentApi';
import type {
  AssignmentSubmissionSummary,
  DraftPayload,
  PlatformHomework,
  PlatformLeafQuestion,
  RevisionDraftContext,
  StudentAssignment,
  SubmissionAttachment,
  SubmissionStatus,
} from '../platform/studentTypes';
import type { AdminQuestion, Answers, GrammaticalGender, Homework, QuestionResult, SelfCheck } from '../types';
import { formatHomeworkExamTypeLabel } from '../../shared/homework/examLabels.ts';
import { ExamResultCard } from './ExamResultCard';
import { ExamTimerBar } from './ExamTimerBar';
import { ExamVariantGenerator } from './ExamVariantGenerator';
import { clearExamTimerState, getExamTimerElapsedSeconds, saveExamSubmissionElapsed } from './examResultSummary';
import { HomeworkCatalog } from './HomeworkCatalog';
import { QuestionCard } from './QuestionCard';
import {
  DRAFT_CHANGE_EVENT,
  clearDraft,
  draftKey,
  emptyDraft,
  hasAnswer,
  isDraftEmpty,
  joinFraction,
  readDraft,
  resolveInitialDraft,
  saveDraft,
  serializeDraftContent,
  splitFraction,
  validateAnswers,
} from './draftStorage';
import type { Draft } from './draftStorage';
import './student.css';

export { DRAFT_CHANGE_EVENT, hasHomeworkDraft } from './draftStorage';
export { ExamVariantGenerator } from './ExamVariantGenerator';
export type { ExamVariantGeneratorProps } from './ExamVariantGenerator';
export { HomeworkCatalog } from './HomeworkCatalog';
export type { HomeworkCatalogProps } from './HomeworkCatalog';
export { QuestionCard } from './QuestionCard';
export type { QuestionCardProps } from './QuestionCard';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
const SUBMIT_ERROR = 'Не получилось отправить ответы. Попробуйте ещё раз.';
const NO_ANSWER_ERROR = 'Ответьте хотя бы на одно задание или верните пропущенные';
const UPLOADING_WAIT_MESSAGE = 'Дождитесь завершения загрузки файлов перед отправкой';
const SERVER_DRAFT_DEBOUNCE_MS = 1500;

const inFlightHomeworkDraftAttachments = new Map<string, Promise<SubmissionAttachment[]>>();

function loadHomeworkDraftAttachments(scopeKey: string, homeworkId: string): Promise<SubmissionAttachment[]> {
  const key = `${scopeKey}:${homeworkId}`;
  const existing = inFlightHomeworkDraftAttachments.get(key);
  if (existing) return existing;
  const promise = fetchDraftAttachments({ homeworkId }).finally(() => {
    inFlightHomeworkDraftAttachments.delete(key);
  });
  inFlightHomeworkDraftAttachments.set(key, promise);
  return promise;
}

export function resolveExerciseDraftScope(options: {
  userId?: string | null;
  isAuthenticated?: boolean;
  assignmentId?: string;
  resolvedUserId?: string | null;
}): { scope: string | null; ready: boolean } {
  const { userId, isAuthenticated = false, assignmentId, resolvedUserId } = options;
  const candidate = userId !== undefined ? userId : resolvedUserId;
  if (candidate !== undefined) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    return { scope: trimmed || null, ready: true };
  }
  if (!isAuthenticated || assignmentId) {
    return { scope: null, ready: true };
  }
  return { scope: null, ready: false };
}

export function isHomeworkSubmitBlocked(options: {
  sending: boolean;
  attemptsExhausted: boolean;
  uploadingAttachments: boolean;
}): boolean {
  return options.sending || options.attemptsExhausted || options.uploadingAttachments;
}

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
  userId?: string | null;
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
  onSubmittedSubmission?: (submissionId: string, meta?: { autoGraded?: boolean }) => void;
  onOpenSubmission?: (submissionId: string) => void;
}

function GroupHint({ hint, hintOpened, onOpen }: { hint: string; hintOpened: boolean; onOpen: () => void }) {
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
  userId,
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

  const [resolvedUserId, setResolvedUserId] = useState<string | null | undefined>(() =>
    userId !== undefined ? userId : isAuthenticated && !assignmentId ? undefined : null,
  );

  useEffect(() => {
    if (userId !== undefined) {
      setResolvedUserId(userId);
      return;
    }
    if (!isAuthenticated || assignmentId) {
      setResolvedUserId(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    fetchAuthMe(controller.signal)
      .then((res) => {
        if (!cancelled) {
          setResolvedUserId(res.user?.id ?? null);
        }
      })
      .catch(() => {
        // Keep scope unresolved rather than mixing authenticated state into guest storage.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [userId, isAuthenticated, assignmentId]);

  const { scope: draftScope, ready: draftScopeReady } = resolveExerciseDraftScope({
    userId,
    isAuthenticated,
    assignmentId,
    resolvedUserId,
  });
  const activeDraftKey = draftScopeReady ? draftKey(storageId, draftScope) : null;

  const initialResolutionRef = useRef<{
    draft: Draft;
    shouldClearLocal: boolean;
  } | null>(null);
  if (!initialResolutionRef.current) {
    initialResolutionRef.current = draftScopeReady
      ? resolveInitialDraft(storageId, initialDraft, revisionContext, initialDraftUpdatedAt, draftScope)
      : { draft: emptyDraft(), shouldClearLocal: false };
  }

  const [draft, setDraft] = useState<Draft>(() => initialResolutionRef.current!.draft);
  const [attachments, setAttachments] = useState<SubmissionAttachment[]>(() => initialAttachments ?? []);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const handleAttachmentsChange = useCallback((updater: (prev: SubmissionAttachment[]) => SubmissionAttachment[]) => {
    setAttachments(updater);
    setFormMessage(null);
    setErrors({});
  }, []);
  const [syncState, setSyncState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [submittedAttachedCount, setSubmittedAttachedCount] = useState(0);
  const [submittedAutoResult, setSubmittedAutoResult] = useState<{
    autoScore: number;
    maxScore: number;
    answersVisible: boolean;
    results?: Record<string, QuestionResult | undefined>;
    skipped?: string[];
    elapsedSeconds?: number | null;
  } | null>(null);
  const [standaloneTestResult, setStandaloneTestResult] = useState<{
    autoScore: number;
    maxScore: number;
    results: Record<string, QuestionResult | undefined>;
    answers: Answers;
    skipped: string[];
    questions: AdminQuestion[];
    elapsedSeconds?: number | null;
  } | null>(null);
  const [offTopicIds, setOffTopicIds] = useState<Set<string>>(() => new Set());
  const [offTopicBusyId, setOffTopicBusyId] = useState<string | null>(null);
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);

  const controlRefs = useRef<Record<string, HTMLElement | null>>({});
  const lastSerializedRef = useRef<string | null>(isDraftEmpty(draft) ? null : serializeDraftContent(draft));
  const userEditedRef = useRef(false);
  const draftSaveTimerRef = useRef<number | null>(null);
  const draftSaveAbortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const pendingSubmitRef = useRef<{
    signature: string;
    key: string;
    elapsedSeconds: number | null;
  } | null>(null);
  const prevDraftKeyRef = useRef<string | null>(activeDraftKey);

  const revisionQuestionSet = useMemo(() => new Set(revisionContext?.revisionQuestionIds ?? []), [revisionContext]);

  const flatQuestions = useMemo(() => flattenQuestions(homework.questions), [homework.questions]);

  const activeQuestionMeta = useMemo(() => {
    if (!activeQuestionId) return null;
    let leafIdx = 0;
    for (let i = 0; i < homework.questions.length; i += 1) {
      const item = homework.questions[i];
      const topNumber = item.number?.trim() || String(i + 1);
      if (isQuestionGroup(item)) {
        for (let j = 0; j < item.subquestions.length; j += 1) {
          const sub = item.subquestions[j];
          if (sub.id === activeQuestionId) {
            const subNumber = sub.number?.trim() || defaultSubNumber(j);
            return {
              index: leafIdx,
              label: formatFullQuestionNumber(topNumber, subNumber),
            };
          }
          leafIdx += 1;
        }
      } else {
        if (item.id === activeQuestionId) {
          return { index: leafIdx, label: topNumber };
        }
        leafIdx += 1;
      }
    }
    return null;
  }, [activeQuestionId, homework.questions]);

  const discussChatHref = useMemo(() => {
    if (!signedIn) return null;
    const rawExam = typeof homework.examMeta?.exam === 'string' ? homework.examMeta.exam.trim() : '';
    const isExamVariant = Boolean(rawExam) || homework.id.startsWith('prac-exam-');
    const targetUrl = assignmentId
      ? `/assignment/${encodeURIComponent(assignmentId)}`
      : `/homework/${encodeURIComponent(homework.id)}`;

    let contextRef: ChatContextRef;
    if (isExamVariant) {
      const examLabel = rawExam ? formatHomeworkExamTypeLabel(rawExam) : undefined;
      const parsedTaskNum = activeQuestionMeta ? Number.parseInt(activeQuestionMeta.label, 10) : NaN;
      contextRef = {
        type: 'exam_variant',
        id: assignmentId || homework.id,
        ...(examLabel ? { examType: examLabel } : {}),
        title: homework.title,
        ...(Number.isFinite(parsedTaskNum) && parsedTaskNum >= 0 ? { taskNumber: parsedTaskNum } : {}),
        url: targetUrl,
      };
    } else {
      contextRef = {
        type: 'assignment',
        id: assignmentId || homework.id,
        homeworkId: homework.id,
        title: homework.title,
        ...(activeQuestionMeta
          ? {
              questionIndex: activeQuestionMeta.index,
              questionLabel: activeQuestionMeta.label,
            }
          : {}),
        url: targetUrl,
      };
    }

    return buildChatLink({ basePath: '/messages', contextRef });
  }, [signedIn, homework, assignmentId, activeQuestionMeta]);

  const isPracticeHomework = homework.id.startsWith('prac-');
  const effectiveGradingMode = assignment?.gradingMode ?? (homework as Homework).gradingMode;
  const homeworkFormat = useMemo(
    () =>
      resolveHomeworkFormat({
        gradingMode: effectiveGradingMode,
        allowAttachments: hwAllowsAttachments,
        questions: homework.questions,
      }),
    [effectiveGradingMode, hwAllowsAttachments, homework.questions],
  );
  const hasOpenQuestion = useMemo(() => flatQuestions.some((q) => q.type === 'open'), [flatQuestions]);
  const willAutoGradeOnSubmit = !hasOpenQuestion && effectiveGradingMode !== 'manual' && attachments.length === 0;

  const handleReportOffTopic = async (questionId: string) => {
    if (!isPracticeHomework || !signedIn || offTopicBusyId || offTopicIds.has(questionId)) return;
    setOffTopicBusyId(questionId);
    try {
      await reportPracticeQuestionFeedback({
        homeworkId: homework.id,
        assignmentId,
        questionId,
        reason: 'off_topic',
      });
      setOffTopicIds((prev) => {
        const next = new Set(prev);
        next.add(questionId);
        return next;
      });
    } catch {
      // Non-blocking feedback action.
    } finally {
      setOffTopicBusyId(null);
    }
  };

  const wholeWorkAttachmentCount = useMemo(() => attachments.filter((att) => !att.questionId).length, [attachments]);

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

  // Hydrate homework-scoped draft attachments only when signed in with a resolved user scope.
  // Deduplicated without AbortController so React StrictMode never triggers aborted /api/media/draft requests.
  useEffect(() => {
    if (assignmentId || submitted) return;
    if (!allowAttachments || !isAuthenticated || !draftScopeReady || !draftScope) {
      if (!allowAttachments) {
        setAttachments([]);
      }
      return;
    }
    let cancelled = false;
    loadHomeworkDraftAttachments(draftScope, homework.id)
      .then((fetched) => {
        if (!cancelled) {
          setAttachments(fetched);
        }
      })
      .catch(() => {
        // Ignore transient draft fetch failures; uploading still works.
      });
    return () => {
      cancelled = true;
    };
  }, [assignmentId, allowAttachments, isAuthenticated, draftScopeReady, draftScope, homework.id, submitted]);

  const total = flatQuestions.length;
  const skippedSet = new Set(draft.skipped);
  const skippedCount = flatQuestions.filter((question) => skippedSet.has(question.id)).length;
  const answered = flatQuestions.filter(
    (question) => !skippedSet.has(question.id) && hasAnswer(question, draft.answers, attachmentsCountByQuestion),
  ).length;

  const attemptsExhausted = Boolean(assignment && assignment.attemptsUsed >= assignment.maxAttempts);

  useEffect(() => {
    if (embedded) return;
    document.title = `${homework.title} | ${BASE_TITLE}`;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [embedded, homework.title]);

  const cancelPendingDraftSync = useCallback(() => {
    if (draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    if (draftSaveAbortRef.current) {
      draftSaveAbortRef.current.abort();
      draftSaveAbortRef.current = null;
    }
  }, []);

  useEffect(
    () => cancelPendingDraftSync,
    [cancelPendingDraftSync, activeDraftKey, assignmentId, attemptsExhausted, submitted],
  );

  const syncDraft = useCallback(async () => {
    if (
      !assignmentId ||
      !draftScopeReady ||
      !userEditedRef.current ||
      attemptsExhausted ||
      submitted ||
      submittingRef.current ||
      draftSaveAbortRef.current
    )
      return;

    const controller = new AbortController();
    draftSaveAbortRef.current = controller;
    setSyncState('saving');
    try {
      await saveAssignmentDraft(assignmentId, draft, controller.signal);
      if (!controller.signal.aborted) setSyncState('saved');
    } catch {
      if (!controller.signal.aborted) setSyncState('error');
    } finally {
      if (draftSaveAbortRef.current === controller) draftSaveAbortRef.current = null;
    }
  }, [assignmentId, draftScopeReady, attemptsExhausted, submitted, draft]);

  useEffect(() => {
    if (syncState !== 'error') return;
    window.addEventListener('online', syncDraft);
    return () => window.removeEventListener('online', syncDraft);
  }, [syncState, syncDraft]);

  useEffect(() => {
    if (!uploadingAttachments) {
      setFormMessage((cur) => (cur === UPLOADING_WAIT_MESSAGE ? null : cur));
    }
  }, [uploadingAttachments]);

  // Reload scoped draft whenever the active account/guest storage key changes,
  // and clear stale local drafts superseded by an explicit server clear.
  useEffect(() => {
    if (activeDraftKey === prevDraftKeyRef.current) {
      if (activeDraftKey !== null && initialResolutionRef.current?.shouldClearLocal) {
        initialResolutionRef.current.shouldClearLocal = false;
        clearDraft(storageId, draftScope, initialDraftUpdatedAt ?? undefined);
      }
      return;
    }
    prevDraftKeyRef.current = activeDraftKey;
    pendingSubmitRef.current = null;
    userEditedRef.current = false;
    setErrors({});
    setFormMessage(null);
    setSubmitError(null);
    setSyncState('idle');
    if (activeDraftKey === null) {
      lastSerializedRef.current = null;
      setDraft(emptyDraft());
      return;
    }
    const resolved = resolveInitialDraft(storageId, initialDraft, revisionContext, initialDraftUpdatedAt, draftScope);
    lastSerializedRef.current = isDraftEmpty(resolved.draft) ? null : serializeDraftContent(resolved.draft);
    setDraft(resolved.draft);
    if (resolved.shouldClearLocal) {
      clearDraft(storageId, draftScope, initialDraftUpdatedAt ?? undefined);
    }
  }, [activeDraftKey, storageId, draftScope, initialDraft, revisionContext, initialDraftUpdatedAt]);

  // Save draft to localStorage + debounced server sync (1500ms) for assignments.
  // Gated by userEditedRef + content equality so React StrictMode remounts never fire PUT /draft.
  useEffect(() => {
    if (!draftScopeReady || !userEditedRef.current) return;
    const contentSig = isDraftEmpty(draft) ? null : serializeDraftContent(draft);
    if (contentSig === lastSerializedRef.current) return;

    // Both storage helpers synchronously notify all panes, including this one.
    // Mark our write first so our listener cannot replace the draft and cancel its PUT.
    lastSerializedRef.current = contentSig;
    if (contentSig === null) {
      clearDraft(storageId, draftScope);
    } else {
      saveDraft(storageId, draft, draftScope);
    }

    if (!assignmentId || submitted || attemptsExhausted || submittingRef.current) return;

    cancelPendingDraftSync();
    setSyncState('saving');
    draftSaveTimerRef.current = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      void syncDraft();
    }, SERVER_DRAFT_DEBOUNCE_MS);
  }, [
    storageId,
    draftScope,
    draftScopeReady,
    assignmentId,
    draft,
    submitted,
    attemptsExhausted,
    cancelPendingDraftSync,
    syncDraft,
  ]);

  useEffect(() => {
    if (!draftScopeReady || !activeDraftKey) return;
    const syncFromStorage = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== storageId) return;
      if (event instanceof StorageEvent && event.key !== null && event.key !== activeDraftKey) {
        return;
      }
      try {
        const nextDraft = readDraft(storageId, draftScope);
        const nextSig = isDraftEmpty(nextDraft) ? null : serializeDraftContent(nextDraft);
        if (nextSig === lastSerializedRef.current) return;
        cancelPendingDraftSync();
        setSyncState('idle');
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
  }, [storageId, draftScope, draftScopeReady, activeDraftKey, cancelPendingDraftSync]);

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
    setActiveQuestionId(questionId);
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

  const handleFractionChange = (questionId: string, part: 'numerator' | 'denominator', raw: string) => {
    userEditedRef.current = true;
    setActiveQuestionId(questionId);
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
    setActiveQuestionId(questionId);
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

  const submitBlocked = isHomeworkSubmitBlocked({
    sending,
    attemptsExhausted,
    uploadingAttachments,
  });

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (submittingRef.current || submitBlocked) {
      if (uploadingAttachments) {
        setFormMessage(UPLOADING_WAIT_MESSAGE);
      }
      return;
    }

    const knownIds = new Set(flatQuestions.map((question) => question.id));
    const knownHintIds = collectQuestionHintIds(homework.questions);
    const skipped = draft.skipped.filter((id) => knownIds.has(id));
    const skippedIds = new Set(skipped);

    const allSkipped = flatQuestions.length === 0 || skipped.length === flatQuestions.length;
    const hasAttachments = attachments.length > 0;
    const canSubmitAttachmentsOnly = hasAttachments && flatQuestions.length > 0;
    if (allSkipped && !canSubmitAttachmentsOnly) {
      setErrors({});
      setFormMessage(NO_ANSWER_ERROR);
      return;
    }

    const result = validateAnswers(flatQuestions, draft.answers, skippedIds, attachmentsCountByQuestion, {
      allowBlank: hasAttachments,
    });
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

    submittingRef.current = true;
    cancelPendingDraftSync();
    // A lost POST response may already have cleared the server draft. Never replay its PUT.
    setSyncState('idle');
    setErrors({});
    setFormMessage(null);
    setSubmitError(null);
    setSending(true);
    const examTimerScopeId = assignmentId ?? homework.id;

    try {
      const payload = { answers: result.answers, skipped, selfChecks, hintsOpened };
      const attachmentIds = attachments.map((att) => att.id);
      const signature = JSON.stringify([activeDraftKey, signedIn, assignmentId, homework.id, payload, attachmentIds]);
      if (pendingSubmitRef.current?.signature !== signature) {
        // Keep answers and identity in memory only. Anonymous replay requires at least 24 characters.
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        pendingSubmitRef.current = {
          signature,
          key: Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
          elapsedSeconds: homework.examMeta ? getExamTimerElapsedSeconds(examTimerScopeId) : null,
        };
      }
      const { key, elapsedSeconds: elapsedBeforeSubmit } = pendingSubmitRef.current;
      if (assignmentId) {
        const res = await submitAssignment(assignmentId, { ...payload, attachmentIds }, key);
        pendingSubmitRef.current = null;
        const attachedNow = attachments.length;
        userEditedRef.current = false;
        lastSerializedRef.current = null;
        clearDraft(storageId, draftScope);
        if (homework.examMeta) {
          if (elapsedBeforeSubmit !== null) {
            saveExamSubmissionElapsed(res.submission.id, elapsedBeforeSubmit);
          }
          clearExamTimerState(examTimerScopeId);
        }
        setDraft(emptyDraft());
        setAttachments([]);
        setSubmittedAttachedCount(attachedNow);
        setSubmittedAutoResult(
          res.submission.autoGraded
            ? {
                autoScore: res.submission.autoScore ?? 0,
                maxScore: res.submission.maxScore ?? 0,
                answersVisible: res.submission.answersVisible !== false,
                results: res.submission.results,
                skipped,
                elapsedSeconds: elapsedBeforeSubmit,
              }
            : null,
        );
        setSubmitted(true);
        setSubmittedId(res.submission.id);
        onSubmittedSubmission?.(res.submission.id, {
          autoGraded: Boolean(res.submission.autoGraded),
        });
      } else {
        const res = await submitHomework(
          {
            homeworkId: homework.id,
            ...payload,
            ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          },
          key,
        );
        pendingSubmitRef.current = null;
        userEditedRef.current = false;
        lastSerializedRef.current = null;
        clearDraft(storageId, draftScope);
        if (homework.examMeta) {
          if (res.submissionId && elapsedBeforeSubmit !== null) {
            saveExamSubmissionElapsed(res.submissionId, elapsedBeforeSubmit);
          }
          clearExamTimerState(examTimerScopeId);
        }
        setDraft(emptyDraft());
        setAttachments([]);
        setSubmittedAttachedCount(res.attachedCount ?? 0);
        setSubmittedId(isAuthenticated ? (res.submissionId ?? null) : null);
        if (res.autoGraded && res.results && res.homework) {
          setStandaloneTestResult({
            autoScore: res.autoScore ?? 0,
            maxScore: res.maxScore ?? 0,
            results: res.results,
            answers: res.answers ?? result.answers,
            skipped: res.skipped ?? skipped,
            questions: res.homework.questions,
            elapsedSeconds: elapsedBeforeSubmit,
          });
        } else {
          setStandaloneTestResult(null);
        }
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
    if (standaloneTestResult) {
      const {
        autoScore,
        maxScore,
        results,
        answers: gradedAnswers,
        skipped: gradedSkipped,
        questions: gradedQuestions,
      } = standaloneTestResult;
      const flatGraded = flattenQuestions(gradedQuestions as PlatformHomework['questions']);
      const skipSet = new Set(gradedSkipped);
      let correctCount = 0;
      let wrongCount = 0;
      for (const q of flatGraded) {
        if (skipSet.has(q.id)) continue;
        if (results[q.id] === true) correctCount += 1;
        else if (results[q.id] === false) wrongCount += 1;
      }
      const pct = maxScore > 0 ? Math.round((autoScore / maxScore) * 100) : 0;
      const scoreWord = plural(Math.round(maxScore), ['балл', 'балла', 'баллов']);

      const renderStandaloneLeaf = (
        question: PlatformLeafQuestion,
        gutterLabel: string,
        isSub: boolean,
        inheritedTopic?: string,
      ) => {
        const isSkipped = skipSet.has(question.id);
        const verdict = results[question.id];
        const studentAnswer = gradedAnswers[question.id];
        const effectiveTopic = question.topic?.trim() || inheritedTopic || '';
        const promptHasDiagram = /```(?:plot|geometry)\b/i.test(question.prompt);
        const badge = isSkipped
          ? { label: 'Пропущено', tone: 'neutral' as const }
          : verdict === true
            ? { label: 'Верно', tone: 'success' as const }
            : { label: 'Неверно', tone: 'danger' as const };

        return (
          <div key={question.id} className={isSub ? 'question question--sub' : 'question'}>
            <div className="question__gutter num" aria-hidden="true">
              {isSub ? <span className="question__sub-num">{gutterLabel}</span> : gutterLabel}
            </div>
            <div className="question__content">
              <div className="review-q__top">
                <div className="review-q__prompt-wrap">
                  {!isSub && effectiveTopic ? (
                    <span className="topic-tag">{topicOf({ topic: effectiveTopic })}</span>
                  ) : isSub && question.topic?.trim() ? (
                    <span className="topic-tag">{topicOf(question)}</span>
                  ) : null}
                  {promptHasDiagram ? (
                    <div className="question__prompt">
                      <MathMarkdown content={question.prompt} className="question__prompt-md" />
                    </div>
                  ) : (
                    <p className="question__prompt">
                      <MathText text={question.prompt} />
                    </p>
                  )}
                </div>
                <div className="review-q__badges">
                  <span className={`status-pill status-pill--${badge.tone}`}>{badge.label}</span>
                </div>
              </div>

              {question.visual ? <QuestionVisualBlock visual={question.visual} /> : null}

              <div className="review-q__answers">
                <div className="review-answer-box">
                  <span className="review-answer-box__label meta">Ваш ответ</span>
                  <div className="review-answer-box__val">
                    {isSkipped ? (
                      <span className="meta">Пропущено</span>
                    ) : (
                      renderTypedAnswer(question.type, studentAnswer)
                    )}
                  </div>
                </div>
                {question.answer !== undefined ? (
                  <div className="review-answer-box review-answer-box--ref">
                    <span className="review-answer-box__label meta">Эталонный ответ</span>
                    <div className="review-answer-box__val">{renderTypedAnswer(question.type, question.answer)}</div>
                  </div>
                ) : null}
              </div>

              {question.solution ? <QuestionSolutionBlock solution={question.solution} /> : null}
            </div>
          </div>
        );
      };

      const testResultBody = (
        <div className="wrap">
          <div className="review-view" role="status">
            <header className="review-head">
              <div className="review-head__top">
                <HeadingTag className="student-head__title">{homework.title}</HeadingTag>
                <span className="status-pill status-pill--success">Тест проверен</span>
              </div>
              {homework.examMeta ? (
                <ExamResultCard
                  examMeta={homework.examMeta}
                  questions={flatGraded}
                  results={results}
                  skippedIds={gradedSkipped}
                  fallbackPrimaryScore={autoScore}
                  answersVisible={true}
                  elapsedSeconds={standaloneTestResult.elapsedSeconds ?? null}
                />
              ) : (
                <div className="review-score-strip">
                  <span className="review-score-value num">
                    {autoScore} из {maxScore} {scoreWord}
                  </span>
                  <span className="review-score-pct num">{pct}%</span>
                  <span className="review-score-breakdown meta num">
                    Верно: {correctCount} · Ошибок: {wrongCount}
                    {gradedSkipped.length > 0 ? ` · Пропущено: ${gradedSkipped.length}` : ''}
                  </span>
                </div>
              )}
              <div className="student-success__actions review-next-actions" role="group" aria-label="Следующий шаг">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    submittingRef.current = false;
                    setStandaloneTestResult(null);
                    setSubmitted(false);
                  }}
                >
                  Пройти ещё раз
                </button>
                <button type="button" className="btn btn--secondary" onClick={onBack}>
                  {isSecondaryPane ? 'Закрыть вторую панель' : 'К домашним работам'}
                </button>
              </div>
            </header>

            <div className="sheet question-sheet">
              {(gradedQuestions as PlatformHomework['questions']).map((item, index) => {
                const topNumber = item.number?.trim() || String(index + 1);
                if (isQuestionGroup(item)) {
                  const groupHasDiagram = /```(?:plot|geometry)\b/i.test(item.prompt);
                  return (
                    <section key={item.id} className="question-group">
                      <div className="question-group__head">
                        <div className="question__gutter question-group__gutter num" aria-hidden="true">
                          {topNumber}
                        </div>
                        <div className="question-group__stem">
                          {item.topic?.trim() ? (
                            <span className="topic-tag question-group__topic">{item.topic.trim()}</span>
                          ) : null}
                          {groupHasDiagram ? (
                            <div className="question__prompt question-group__prompt">
                              <MathMarkdown content={item.prompt} className="question__prompt-md" />
                            </div>
                          ) : (
                            <p className="question__prompt question-group__prompt">
                              <MathText text={item.prompt} />
                            </p>
                          )}
                          {item.visual ? <QuestionVisualBlock visual={item.visual} /> : null}
                          {item.solution ? <QuestionSolutionBlock solution={item.solution} /> : null}
                        </div>
                      </div>
                      <div className="question-group__items">
                        {item.subquestions.map((sub, subIdx) =>
                          renderStandaloneLeaf(
                            sub,
                            sub.number?.trim() || defaultSubNumber(subIdx),
                            true,
                            item.topic?.trim(),
                          ),
                        )}
                      </div>
                    </section>
                  );
                }
                return renderStandaloneLeaf(item, topNumber, false);
              })}
            </div>
          </div>
        </div>
      );

      if (embedded) {
        return <div className="page page-enter student-success-page--embedded">{testResultBody}</div>;
      }

      return (
        <div className="student-app">
          <AppHeader activeSection="homeworks" onBrandClick={onBack} />
          <main className="page page-enter">{testResultBody}</main>
        </div>
      );
    }

    const openSubmittedWork =
      submittedId && onOpenSubmission
        ? () => onOpenSubmission(submittedId)
        : submittedId && isAuthenticated && onNavigate
          ? () => onNavigate(studentRoutePath({ view: 'submission', id: submittedId }))
          : null;
    const returnButtonClass = openSubmittedWork ? 'btn btn--secondary' : 'btn';

    const successBody = (
      <div className="wrap">
        <div className="sheet student-success" role="status">
          <HeadingTag className="student-head__title">
            {submittedAutoResult
              ? homework.examMeta
                ? 'Вариант проверен'
                : 'Тест проверен'
              : submittedAttachedCount > 0 || revisionContext
                ? 'Работа отправлена'
                : 'Ответы отправлены'}
          </HeadingTag>
          {submittedAutoResult && homework.examMeta ? (
            <ExamResultCard
              examMeta={homework.examMeta}
              questions={flatQuestions}
              results={submittedAutoResult.results ?? null}
              skippedIds={submittedAutoResult.skipped ?? []}
              fallbackPrimaryScore={submittedAutoResult.autoScore}
              answersVisible={submittedAutoResult.answersVisible}
              elapsedSeconds={submittedAutoResult.elapsedSeconds ?? null}
            />
          ) : submittedAutoResult ? (
            <div className="review-score-strip">
              <span className="review-score-value num">
                {submittedAutoResult.autoScore} из {submittedAutoResult.maxScore}{' '}
                {plural(Math.round(submittedAutoResult.maxScore), ['балл', 'балла', 'баллов'])}
              </span>
              {submittedAutoResult.maxScore > 0 ? (
                <span className="review-score-pct num">
                  {Math.round((submittedAutoResult.autoScore / submittedAutoResult.maxScore) * 100)}%
                </span>
              ) : null}
            </div>
          ) : null}
          <p className="student-success__text">
            {submittedAutoResult
              ? submittedAutoResult.answersVisible
                ? 'Результат готов.'
                : 'Результат подсчитан автоматически. Правильные ответы скрыты настройками преподавателя.'
              : openSubmittedWork
                ? 'Работа на проверке. После проверки откройте её снова, чтобы увидеть результат.'
                : 'Работа отправлена на проверку.'}
            {submittedAttachedCount > 0 ? ` Прикреплено файлов: ${submittedAttachedCount}.` : ''}
          </p>
          <div className="student-success__actions review-next-actions" role="group" aria-label="Следующий шаг">
            {openSubmittedWork ? (
              <button type="button" className="btn" onClick={openSubmittedWork}>
                {submittedAutoResult?.answersVisible ? 'Открыть подробный разбор' : 'Открыть отправленную работу'}
              </button>
            ) : null}
            {isSecondaryPane ? (
              <button
                type="button"
                className={returnButtonClass}
                onClick={() => {
                  submittingRef.current = false;
                  setSubmitted(false);
                }}
              >
                Открыть задания снова
              </button>
            ) : (
              <button type="button" className={returnButtonClass} onClick={onBack}>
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
          <div className="student-head__top">
            <HeadingTag className="student-head__title">{homework.title}</HeadingTag>
            <span className={`hw-format-tag${homeworkFormat === 'test' ? ' hw-format-tag--test' : ''}`}>
              {homeworkFormat === 'test' ? 'Тест · автопроверка' : HOMEWORK_FORMAT_LABELS[homeworkFormat]}
            </span>
            {discussChatHref ? (
              <a
                href={discussChatHref}
                className="btn btn--secondary student-chat-link"
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                  if (onNavigate) onNavigate(discussChatHref);
                  else navigate(discussChatHref);
                }}
              >
                <MessageSquare size={16} aria-hidden="true" />
                <span>Обсудить в чате</span>
              </a>
            ) : null}
          </div>
          {homework.description ? (
            <p className="student-desc">
              <MathText text={homework.description} />
            </p>
          ) : null}

          {assignment ? (
            <div className="student-assignment-meta meta num">
              <span>
                Попытка {Math.min(assignment.attemptsUsed + 1, assignment.maxAttempts)} из {assignment.maxAttempts}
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

          {homework.examMeta ? (
            <ExamTimerBar scopeId={assignmentId ?? homework.id} examMeta={homework.examMeta} />
          ) : null}

          <div className="student-progress-row">
            <span className="student-progress-text num">
              {answered} из {total}
            </span>
            <Progress.Root className="student-progress" value={answered} max={total || 1} aria-label="Отвечено заданий">
              <Progress.Track className="student-progress__track">
                <Progress.Indicator className="student-progress__indicator" />
              </Progress.Track>
            </Progress.Root>
          </div>
        </header>

        {revisionContext ? (
          <div className="student-revision-banner" role="status">
            <span>
              Доработка после попытки {revisionContext.attemptNo}.
              {!attemptsExhausted && revisionQuestionSet.size > 0 ? ' Исправьте отмеченные задания.' : null}
              {!attemptsExhausted && allowAttachments && attachments.length === 0
                ? ' Если решение на бумаге, прикрепите исправленные страницы заново.'
                : null}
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
            Проверьте ответы: {errorCount} {plural(errorCount, ['задание', 'задания', 'заданий'])}.
          </p>
        ) : null}

        <div className="sheet question-sheet">
          {homework.questions.map((question, index) => {
            const topNumber = question.number?.trim() || String(index + 1);

            if (isQuestionGroup(question)) {
              const hasDiagram = /```(?:plot|geometry)\b/i.test(question.prompt);
              const groupHintOpen = draft.hintsOpened.includes(question.id);
              return (
                <section key={question.id} className="question-group" data-group-id={question.id}>
                  <div className="question-group__head">
                    <div className="question__gutter question-group__gutter num" aria-hidden="true">
                      {topNumber}
                    </div>
                    <div className="question-group__stem">
                      {question.topic?.trim() ? (
                        <span className="topic-tag question-group__topic">{question.topic.trim()}</span>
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
                      {question.visual ? <QuestionVisualBlock visual={question.visual} /> : null}
                      {question.hint ? (
                        <GroupHint
                          hint={question.hint}
                          hintOpened={groupHintOpen}
                          onOpen={() => handleGroupHintOpen(question.id)}
                        />
                      ) : null}
                      {question.solution ? <QuestionSolutionBlock solution={question.solution} /> : null}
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
                          answered={hasAnswer(sub, draft.answers, attachmentsCountByQuestion)}
                          needsRevision={revisionQuestionSet.has(sub.id)}
                          error={errors[sub.id]}
                          onAnswerChange={handleAnswerChange}
                          onFractionChange={handleFractionChange}
                          onSelfCheckChange={handleSelfCheckChange}
                          onHintOpen={handleHintOpen}
                          onToggleSkip={handleToggleSkip}
                          offTopicFlagged={offTopicIds.has(sub.id)}
                          offTopicBusy={offTopicBusyId === sub.id}
                          onReportOffTopic={
                            isPracticeHomework && signedIn ? (qId) => void handleReportOffTopic(qId) : undefined
                          }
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
                answered={hasAnswer(question, draft.answers, attachmentsCountByQuestion)}
                needsRevision={revisionQuestionSet.has(question.id)}
                error={errors[question.id]}
                onAnswerChange={handleAnswerChange}
                onFractionChange={handleFractionChange}
                onSelfCheckChange={handleSelfCheckChange}
                onHintOpen={handleHintOpen}
                onToggleSkip={handleToggleSkip}
                offTopicFlagged={offTopicIds.has(question.id)}
                offTopicBusy={offTopicBusyId === question.id}
                onReportOffTopic={isPracticeHomework && signedIn ? (qId) => void handleReportOffTopic(qId) : undefined}
                registerControl={(element) => {
                  controlRefs.current[question.id] = element;
                }}
              />
            );
          })}
        </div>

        {allowAttachments ? (
          <section className="sheet solution-upload-card" aria-labelledby={`${paneUid}-upload-heading`}>
            <div className="solution-upload-card__head">
              <div className="solution-upload-card__title-group">
                <span className="solution-upload-card__icon" aria-hidden="true">
                  <Camera size={18} />
                </span>
                <div className="solution-upload-card__titles">
                  <h2 className="solution-upload-card__title" id={`${paneUid}-upload-heading`}>
                    Фото или PDF всей работы
                  </h2>
                  <p className="meta solution-upload-card__desc">
                    Прикрепите все страницы тетради или PDF одним набором — номера заданий, решения и ответы
                    распознаются автоматически. Если решения на фото, поля выше можно оставить пустыми.
                  </p>
                </div>
              </div>
              {attachments.length > 0 ? (
                <span className="solution-upload-card__badge num">Файлов: {attachments.length}</span>
              ) : null}
            </div>

            <SolutionUploader
              assignmentId={assignmentId}
              homeworkId={assignmentId ? undefined : homework.id}
              questionId=""
              attachments={attachments}
              onAttachmentsChange={handleAttachmentsChange}
              onUploadingChange={setUploadingAttachments}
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
                    Прикреплять фото тетради, PDF и снимать с телефона по QR можно после входа в аккаунт.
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
              disabled={sending || uploadingAttachments}
            >
              Повторить
            </button>
          </div>
        </div>
      ) : null}

      <div className="submit-bar">
        <div className="wrap wrap--exercise submit-bar__inner">
          <div className="submit-bar__status">
            <div className="submit-bar__progress-group">
              <span className="submit-bar__progress-track" aria-hidden="true">
                <span
                  className="submit-bar__progress-fill"
                  style={{
                    width: `${total > 0 ? Math.min(100, Math.round((answered / total) * 100)) : 0}%`,
                  }}
                />
              </span>
              <span
                className={`submit-bar__count num${total > 0 && answered === total ? ' submit-bar__count--done' : ''}`}
              >
                Отвечено {answered} из {total}
              </span>
            </div>
            {skippedCount > 0 || attachments.length > 0 ? (
              <span className="submit-bar__extra meta num">
                {skippedCount > 0 ? `Пропущено ${skippedCount}` : ''}
                {skippedCount > 0 && attachments.length > 0 ? ' · ' : ''}
                {attachments.length > 0
                  ? `${attachments.length} ${plural(attachments.length, ['файл', 'файла', 'файлов'])}`
                  : ''}
              </span>
            ) : null}
            {uploadingAttachments ? (
              <span className="student-draft-sync meta" role="status" aria-live="polite">
                Загружаем файлы, отправка откроется после завершения…
              </span>
            ) : assignmentId && !attemptsExhausted && syncState !== 'idle' ? (
              <>
                <span className="student-draft-sync meta" role="status">
                  {syncState === 'saving'
                    ? 'Сохраняем черновик…'
                    : syncState === 'saved'
                      ? 'Черновик сохранён'
                      : 'Черновик не синхронизирован. Повторим при подключении.'}
                </span>
                {syncState === 'error' ? (
                  <button type="button" className="btn btn--quiet" onClick={syncDraft}>
                    Повторить сохранение
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
          <button type="submit" className="btn" disabled={submitBlocked}>
            {uploadingAttachments
              ? 'Загружаем файлы…'
              : sending
                ? willAutoGradeOnSubmit
                  ? 'Проверяем…'
                  : 'Отправляем…'
                : willAutoGradeOnSubmit
                  ? 'Проверить ответы'
                  : revisionContext
                    ? 'Отправить заново'
                    : 'Отправить ответы'}
          </button>
        </div>
      </div>
    </form>
  );

  if (embedded) {
    return <div className="page student-exercise student-exercise--embedded">{formContent}</div>;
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
      <div className="student-app">
        <AppHeader activeSection="homeworks" />
        <main className="page page-enter">
          <div className="wrap">
            <ExamVariantGenerator
              onOpenAssignment={(assignmentId) => navigate(`/assignment/${encodeURIComponent(assignmentId)}`)}
            />
          </div>
          <HomeworkCatalog
            status={state.status}
            homeworks={state.homeworks}
            error={state.message}
            onRetry={() => setReloadToken((token) => token + 1)}
            onOpen={setActive}
            embedded
          />
        </main>
      </div>
    );
  }

  return <ExerciseSheet key={active.id} homework={active} onBack={() => setActive(null)} />;
}
