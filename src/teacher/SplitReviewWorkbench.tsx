import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Paperclip,
  RefreshCw,
  ScanText,
  Trash2,
} from 'lucide-react';
import { ApiError } from '../api';
import { showToast } from '../components/AppToaster';
import { formatDateTime, plural } from '../format';
import { isPlainLeftClick, navigate } from '../navigation';
import { buildChatLink } from '../platform/chat/chatFormat';
import type { OcrHighlightBox } from './AnnotatorSvgLayer';
import { PhotoAnnotator } from './PhotoAnnotator';
import type { PhotoFocusRequest } from './PhotoAnnotator';
import { ReviewGradingPanel, buildInitialDrafts, questionMaxPoints } from './ReviewGradingPanel';
import type { QuestionGradeDraft } from './ReviewGradingPanel';
import { ReviewQuestionCard } from './ReviewQuestionCard';
import { SUBMISSION_STATUS_LABELS } from './teacherFormat';
import {
  deleteTeacherSubmission,
  fetchTeacherSubmission,
  finalizeSubmissionReview,
  rerunSubmissionOcr,
  saveQuestionReview,
} from './teacherApi';
import type {
  OcrQuestionMatch,
  OcrRegion,
  PhotoAnnotation,
  QuestionReview,
  ReviewVerdict,
  SubmissionAttachment,
  TeacherQuestion,
  TeacherSubmissionDetail,
} from './teacherTypes';

function isWholeWorkAttachment(
  att: SubmissionAttachment,
  questionIdSet: ReadonlySet<string>,
): boolean {
  const qid: string | null | undefined = att.questionId;
  if (qid == null || qid.trim() === '') return true;
  return !questionIdSet.has(qid);
}

export { SUBMISSION_STATUS_LABELS };

export interface ReviewSaveStamp {
  submissionId: string;
  epoch: number;
  questionId: string;
  revision: number;
}

export interface ReviewSaveGuardResult {
  matchesSubmission: boolean;
  applyToDetail: boolean;
  applyToDraft: boolean;
}

export function evaluateReviewSaveResponse(
  stamp: ReviewSaveStamp,
  current: {
    submissionId: string;
    epoch: number;
    draftRevision: number;
    appliedDetailRevision: number;
  },
): ReviewSaveGuardResult {
  const matchesSubmission =
    current.submissionId === stamp.submissionId && current.epoch === stamp.epoch;
  if (!matchesSubmission) {
    return { matchesSubmission: false, applyToDetail: false, applyToDraft: false };
  }
  return {
    matchesSubmission: true,
    applyToDetail: stamp.revision >= current.appliedDetailRevision,
    applyToDraft: stamp.revision === current.draftRevision,
  };
}

export interface SplitReviewWorkbenchProps {
  submissionId: string;
  onBack: () => void;
  onSelectSubmission: (id: string) => void;
  onFinalized: (updated: TeacherSubmissionDetail) => void;
  onDeleted?: (submissionId: string) => void;
}

export function SplitReviewWorkbench({
  submissionId,
  onBack,
  onSelectSubmission,
  onFinalized,
  onDeleted,
}: SplitReviewWorkbenchProps) {
  const [detail, setDetail] = useState<TeacherSubmissionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, QuestionGradeDraft>>({});
  const [summaryComment, setSummaryComment] = useState('');
  const [sendToChat, setSendToChat] = useState(false);
  const [savingQuestionId, setSavingQuestionId] = useState<string | null>(null);
  const [lastSavedId, setLastSavedId] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState<'reviewed' | 'needs_revision' | null>(null);
  const [wholeWorkExpanded, setWholeWorkExpanded] = useState(true);
  const [photoFocusRequest, setPhotoFocusRequest] = useState<PhotoFocusRequest | null>(null);
  const [rerunningOcr, setRerunningOcr] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingSubmission, setDeletingSubmission] = useState(false);
  const [questionAnnotatorDirty, setQuestionAnnotatorDirty] = useState(false);
  const [wholeAnnotatorDirty, setWholeAnnotatorDirty] = useState(false);

  const photoFocusSeqRef = useRef(0);

  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  const detailRef = useRef(detail);
  detailRef.current = detail;

  const activeSubmissionIdRef = useRef(submissionId);
  activeSubmissionIdRef.current = submissionId;

  const submissionEpochRef = useRef(0);
  const revisionCounterRef = useRef(0);
  const questionRevisionRef = useRef<Record<string, number>>({});
  const appliedReviewRevisionRef = useRef<Record<string, number>>({});
  const inFlightSaveTokenRef = useRef<Record<string, number>>({});

  const loadSubmission = useCallback(
    async (signal?: AbortSignal) => {
      submissionEpochRef.current += 1;
      const loadEpoch = submissionEpochRef.current;
      const loadSubmissionId = submissionId;
      questionRevisionRef.current = {};
      appliedReviewRevisionRef.current = {};
      inFlightSaveTokenRef.current = {};
      setSavingQuestionId(null);
      setFinalizing(null);
      setRerunningOcr(false);
      setDeletingSubmission(false);
      setLoading(true);
      setError(null);
      try {
        const data = await fetchTeacherSubmission(submissionId, signal);
        if (
          signal?.aborted ||
          activeSubmissionIdRef.current !== loadSubmissionId ||
          submissionEpochRef.current !== loadEpoch
        ) {
          return;
        }
        questionRevisionRef.current = {};
        appliedReviewRevisionRef.current = {};
        setDetail(data);
        setDrafts(buildInitialDrafts(data));
        setSummaryComment(data.summaryComment ?? '');
        setSendToChat(false);
        setSelectedIndex(0);
        setLastSavedId(null);
        setWholeWorkExpanded(true);
        setPhotoFocusRequest(null);
        setConfirmDeleteOpen(false);
        setQuestionAnnotatorDirty(false);
        setWholeAnnotatorDirty(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (
          activeSubmissionIdRef.current !== loadSubmissionId ||
          submissionEpochRef.current !== loadEpoch
        ) {
          return;
        }
        setError(err instanceof ApiError ? err.message : 'Не получилось загрузить работу.');
      } finally {
        if (
          !signal?.aborted &&
          activeSubmissionIdRef.current === loadSubmissionId &&
          submissionEpochRef.current === loadEpoch
        ) {
          setLoading(false);
        }
      }
    },
    [submissionId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSubmission(controller.signal);
    return () => controller.abort();
  }, [loadSubmission]);

  const persistQuestion = useCallback(
    async (
      question: TeacherQuestion,
      notifySaved = false,
    ): Promise<{ ok: true; review?: QuestionReview; stale?: boolean } | { ok: false }> => {
      const currentDetail = detailRef.current;
      const draft = draftsRef.current[question.id];
      if (!currentDetail || !draft) return { ok: true };

      const maxPts = questionMaxPoints(question);
      const parsedPoints = Number(draft.points.replace(',', '.'));
      if (!Number.isFinite(parsedPoints) || parsedPoints < 0 || parsedPoints > maxPts) {
        showToast({
          title: `Баллы должны быть от 0 до ${maxPts}`,
          type: 'error',
          timeout: 4500,
        });
        return { ok: false };
      }

      const stamp: ReviewSaveStamp = {
        submissionId: currentDetail.id,
        epoch: submissionEpochRef.current,
        questionId: question.id,
        revision: questionRevisionRef.current[question.id] ?? 0,
      };
      const saveToken = ++revisionCounterRef.current;
      inFlightSaveTokenRef.current[question.id] = saveToken;

      setSavingQuestionId(question.id);
      try {
        const saved = await saveQuestionReview(stamp.submissionId, {
          questionId: question.id,
          verdict: draft.verdict,
          points: parsedPoints,
          maxPoints: maxPts,
          commentMd: draft.commentMd.trim(),
        });

        const guard = evaluateReviewSaveResponse(stamp, {
          submissionId: activeSubmissionIdRef.current,
          epoch: submissionEpochRef.current,
          draftRevision: questionRevisionRef.current[question.id] ?? 0,
          appliedDetailRevision: appliedReviewRevisionRef.current[question.id] ?? -1,
        });

        if (!guard.matchesSubmission || detailRef.current?.id !== stamp.submissionId) {
          return { ok: false };
        }

        if (guard.applyToDetail) {
          appliedReviewRevisionRef.current[question.id] = stamp.revision;
          setDetail((prev) => {
            if (!prev || prev.id !== stamp.submissionId) return prev;
            const others = prev.reviews.filter((r) => r.questionId !== question.id);
            const nextStatus = prev.status === 'submitted' ? 'in_review' : prev.status;
            return {
              ...prev,
              status: nextStatus,
              reviews: [...others, saved],
            };
          });
        }

        if (guard.applyToDraft) {
          setDrafts((prev) => {
            if (
              activeSubmissionIdRef.current !== stamp.submissionId ||
              submissionEpochRef.current !== stamp.epoch ||
              (questionRevisionRef.current[question.id] ?? 0) !== stamp.revision
            ) {
              return prev;
            }
            return {
              ...prev,
              [question.id]: {
                verdict: saved.verdict,
                points: String(saved.points),
                commentMd: saved.commentMd,
                dirty: false,
              },
            };
          });
          setLastSavedId(question.id);

          if (notifySaved) {
            showToast({ title: 'Оценка сохранена', type: 'success', timeout: 2500 });
          }
          return { ok: true, review: saved };
        }

        return { ok: true, review: saved, stale: true };
      } catch (err) {
        if (
          activeSubmissionIdRef.current !== stamp.submissionId ||
          submissionEpochRef.current !== stamp.epoch
        ) {
          return { ok: false };
        }
        showToast({
          title: 'Не получилось сохранить оценку',
          description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
          type: 'error',
          timeout: 5000,
        });
        return { ok: false };
      } finally {
        if (
          activeSubmissionIdRef.current === stamp.submissionId &&
          submissionEpochRef.current === stamp.epoch &&
          inFlightSaveTokenRef.current[question.id] === saveToken
        ) {
          setSavingQuestionId((cur) => (cur === question.id ? null : cur));
        }
      }
    },
    [],
  );

  const selectQuestion = useCallback(
    (nextIdx: number) => {
      const curDetail = detailRef.current;
      if (!curDetail || curDetail.questions.length === 0) return;
      const clamped = Math.max(0, Math.min(curDetail.questions.length - 1, nextIdx));
      if (clamped === selectedIndex) return;

      const prevQ = curDetail.questions[selectedIndex];
      if (prevQ && draftsRef.current[prevQ.id]?.dirty) {
        void persistQuestion(prevQ, false);
      }
      setSelectedIndex(clamped);
    },
    [selectedIndex, persistQuestion],
  );

  const handleFinalize = useCallback(
    async (status: 'reviewed' | 'needs_revision') => {
      const curDetail = detailRef.current;
      if (!curDetail || finalizing) return;
      const targetSubmissionId = curDetail.id;
      const targetEpoch = submissionEpochRef.current;

      setFinalizing(status);
      try {
        const flushedReviews = new Map<string, QuestionReview>();
        for (let pass = 0; pass < 3; pass += 1) {
          let flushedAny = false;
          for (const q of curDetail.questions) {
            if (
              activeSubmissionIdRef.current !== targetSubmissionId ||
              submissionEpochRef.current !== targetEpoch
            ) {
              return;
            }
            if (draftsRef.current[q.id]?.dirty) {
              flushedAny = true;
              const result = await persistQuestion(q, false);
              if (
                activeSubmissionIdRef.current !== targetSubmissionId ||
                submissionEpochRef.current !== targetEpoch
              ) {
                return;
              }
              if (!result.ok) {
                setFinalizing(null);
                return;
              }
              if (result.review) {
                flushedReviews.set(q.id, result.review);
              }
            }
          }
          if (!flushedAny) break;
        }

        const shouldSendToChat = sendToChat && Boolean(curDetail.studentId);
        const { submission: updated, chatSent } = await finalizeSubmissionReview(
          targetSubmissionId,
          {
            status,
            summaryComment: summaryComment.trim(),
            sendToChat: shouldSendToChat,
          },
        );

        if (
          activeSubmissionIdRef.current !== targetSubmissionId ||
          submissionEpochRef.current !== targetEpoch
        ) {
          return;
        }

        const latestDetail = detailRef.current ?? curDetail;
        const mergeReviews = (base: QuestionReview[]): QuestionReview[] => {
          if (flushedReviews.size === 0) return base;
          const byQuestion = new Map<string, QuestionReview>();
          for (const rev of base) byQuestion.set(rev.questionId, rev);
          for (const [qId, rev] of flushedReviews) byQuestion.set(qId, rev);
          return [...byQuestion.values()];
        };

        const trimmedSummary = summaryComment.trim();
        const finalizedAt = updated.reviewedAt ?? new Date().toISOString();
        const merged: TeacherSubmissionDetail = {
          ...latestDetail,
          reviews: mergeReviews(latestDetail.reviews),
          status: updated.status || status,
          manualScore: updated.manualScore ?? latestDetail.manualScore,
          maxScore: updated.maxScore ?? latestDetail.maxScore,
          summaryComment: trimmedSummary,
          reviewedAt: finalizedAt,
        };
        setDetail((prev) =>
          prev && prev.id === targetSubmissionId
            ? {
                ...prev,
                reviews: mergeReviews(prev.reviews),
                status: merged.status,
                manualScore: merged.manualScore,
                maxScore: merged.maxScore,
                summaryComment: trimmedSummary,
                reviewedAt: finalizedAt,
              }
            : prev,
        );
        onFinalized(merged);
        showToast({
          title:
            status === 'reviewed'
              ? 'Проверка завершена'
              : 'Работа возвращена на доработку',
          description: shouldSendToChat
            ? chatSent
              ? 'Разбор отправлен ученику в чат.'
              : 'Проверка сохранена, но отправить сообщение в чат не получилось.'
            : undefined,
          type: 'success',
          timeout: 4000,
        });
      } catch (err) {
        if (
          activeSubmissionIdRef.current !== targetSubmissionId ||
          submissionEpochRef.current !== targetEpoch
        ) {
          return;
        }
        showToast({
          title: 'Не получилось завершить проверку',
          description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
          type: 'error',
          timeout: 5500,
        });
      } finally {
        if (
          activeSubmissionIdRef.current === targetSubmissionId &&
          submissionEpochRef.current === targetEpoch
        ) {
          setFinalizing(null);
        }
      }
    },
    [finalizing, summaryComment, sendToChat, persistQuestion, onFinalized],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (confirmDeleteOpen) return;
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        const target = event.target as HTMLElement | null;
        if (target?.closest('.annotator-composer')) return;
        event.preventDefault();
        void handleFinalize('reviewed');
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'j' || key === 'о') {
        event.preventDefault();
        selectQuestion(selectedIndex + 1);
      } else if (key === 'k' || key === 'л') {
        event.preventDefault();
        selectQuestion(selectedIndex - 1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDeleteOpen, selectedIndex, selectQuestion, handleFinalize]);

  const reviewByQuestion = useMemo(() => {
    const map = new Map<string, QuestionReview>();
    for (const r of detail?.reviews ?? []) {
      map.set(r.questionId, r);
    }
    return map;
  }, [detail?.reviews]);

  const baseline = useMemo(
    () => (detail ? buildInitialDrafts(detail) : null),
    [detail],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (!detail || !baseline) return false;
    if (questionAnnotatorDirty || wholeAnnotatorDirty) return true;
    const savedSummary = (detail.summaryComment ?? '').trim();
    if (summaryComment.trim() !== savedSummary) return true;
    for (const q of detail.questions) {
      const draft = drafts[q.id];
      if (!draft?.dirty) continue;
      const base = baseline[q.id];
      if (!base) return true;
      const draftPts = Number(draft.points.replace(',', '.'));
      const basePts = Number(base.points.replace(',', '.'));
      const pointsDiffer =
        Number.isFinite(draftPts) && Number.isFinite(basePts)
          ? Math.abs(draftPts - basePts) > 1e-6
          : draft.points.trim() !== base.points.trim();
      if (
        draft.verdict !== base.verdict ||
        pointsDiffer ||
        draft.commentMd.trim() !== base.commentMd.trim()
      ) {
        return true;
      }
    }
    return false;
  }, [detail, baseline, drafts, summaryComment, questionAnnotatorDirty, wholeAnnotatorDirty]);

  useEffect(() => {
    if (!hasUnsavedChanges || deletingSubmission) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedChanges, deletingSubmission]);

  const computedTotals = useMemo(() => {
    if (!detail) return { score: 0, max: 0 };
    let score = 0;
    let max = 0;
    for (const q of detail.questions) {
      const qMax = questionMaxPoints(q);
      max += qMax;
      const draft = drafts[q.id];
      const review = reviewByQuestion.get(q.id);
      if (draft?.dirty) {
        const parsed = Number(draft.points.replace(',', '.'));
        if (Number.isFinite(parsed)) score += parsed;
      } else if (review) {
        score += review.points;
      } else if (detail.results?.[q.id] === true) {
        score += qMax;
      }
    }
    return { score: Math.round(score * 100) / 100, max };
  }, [detail, drafts, reviewByQuestion]);

  const handleAnnotationCreated = useCallback((attachmentId: string, annotation: PhotoAnnotation) => {
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        attachments: prev.attachments.map((att) =>
          att.id === attachmentId
            ? { ...att, annotations: [...att.annotations, annotation] }
            : att,
        ),
      };
    });
  }, []);

  const handleAnnotationDeleted = useCallback((attachmentId: string, annotationId: string) => {
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        attachments: prev.attachments.map((att) =>
          att.id === attachmentId
            ? { ...att, annotations: att.annotations.filter((ann) => ann.id !== annotationId) }
            : att,
        ),
      };
    });
  }, []);

  const questionIdSet = useMemo(
    () => new Set((detail?.questions ?? []).map((q) => q.id)),
    [detail?.questions],
  );

  const wholeWorkAttachments = useMemo(
    () => detail?.attachments.filter((att) => isWholeWorkAttachment(att, questionIdSet)) ?? [],
    [detail?.attachments, questionIdSet],
  );

  const questionAttachments = useMemo(
    () => detail?.attachments.filter((att) => !isWholeWorkAttachment(att, questionIdSet)) ?? [],
    [detail?.attachments, questionIdSet],
  );

  const wholeWorkAnnotationCount = useMemo(
    () => wholeWorkAttachments.reduce((sum, att) => sum + (att.annotations?.length ?? 0), 0),
    [wholeWorkAttachments],
  );

  const ocrMatchByQuestion = useMemo(() => {
    const map = new Map<string, OcrQuestionMatch>();
    for (const match of detail?.ocr?.matches ?? []) {
      map.set(match.questionId, match);
    }
    return map;
  }, [detail?.ocr?.matches]);

  // Poll quietly while OCR is queued or running so results appear automatically without losing drafts
  useEffect(() => {
    const status = detail?.ocr?.status;
    if (status !== 'queued' && status !== 'processing') return;
    const targetSubmissionId = submissionId;
    const targetEpoch = submissionEpochRef.current;
    let inFlight = false;
    let pollController: AbortController | null = null;

    const pollOnce = () => {
      if (inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      inFlight = true;
      const controller = new AbortController();
      pollController = controller;
      void fetchTeacherSubmission(targetSubmissionId, controller.signal)
        .then((fresh) => {
          if (
            controller.signal.aborted ||
            activeSubmissionIdRef.current !== targetSubmissionId ||
            submissionEpochRef.current !== targetEpoch
          ) {
            return;
          }
          setDetail((prev) =>
            prev && prev.id === targetSubmissionId
              ? {
                  ...prev,
                  ocr: fresh.ocr,
                  ocrWorkerOnline: fresh.ocrWorkerOnline,
                }
              : prev,
          );
        })
        .catch(() => {
          // Ignore aborted or transient poll errors.
        })
        .finally(() => {
          if (pollController === controller) {
            pollController = null;
          }
          inFlight = false;
        });
    };

    const timer = window.setInterval(pollOnce, 4000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        pollOnce();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      pollController?.abort();
      pollController = null;
    };
  }, [detail?.ocr?.status, submissionId]);

  const handleRerunOcr = useCallback(async () => {
    if (rerunningOcr) return;
    const targetSubmissionId = submissionId;
    const targetEpoch = submissionEpochRef.current;
    setRerunningOcr(true);
    try {
      const nextOcr = await rerunSubmissionOcr(targetSubmissionId);
      if (
        activeSubmissionIdRef.current !== targetSubmissionId ||
        submissionEpochRef.current !== targetEpoch
      ) {
        return;
      }
      setDetail((prev) =>
        prev && prev.id === targetSubmissionId ? { ...prev, ocr: nextOcr } : prev,
      );
      showToast({ title: 'Распознавание поставлено в очередь', type: 'success', timeout: 3000 });
    } catch (err) {
      if (
        activeSubmissionIdRef.current !== targetSubmissionId ||
        submissionEpochRef.current !== targetEpoch
      ) {
        return;
      }
      showToast({
        title: 'Не получилось запустить распознавание',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      if (
        activeSubmissionIdRef.current === targetSubmissionId &&
        submissionEpochRef.current === targetEpoch
      ) {
        setRerunningOcr(false);
      }
    }
  }, [rerunningOcr, submissionId]);

  const handleDeleteSubmission = useCallback(async () => {
    const curDetail = detailRef.current;
    if (!curDetail || deletingSubmission) return;
    const targetSubmissionId = curDetail.id;
    const targetEpoch = submissionEpochRef.current;
    setDeletingSubmission(true);
    try {
      await deleteTeacherSubmission(targetSubmissionId);
      if (
        activeSubmissionIdRef.current !== targetSubmissionId ||
        submissionEpochRef.current !== targetEpoch
      ) {
        return;
      }
      setConfirmDeleteOpen(false);
      showToast({ title: 'Ответы удалены', type: 'success', timeout: 3000 });
      if (onDeleted) {
        onDeleted(targetSubmissionId);
      } else {
        onBack();
      }
    } catch (err) {
      if (
        activeSubmissionIdRef.current !== targetSubmissionId ||
        submissionEpochRef.current !== targetEpoch
      ) {
        return;
      }
      showToast({
        title: 'Не получилось удалить ответы',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      if (
        activeSubmissionIdRef.current === targetSubmissionId &&
        submissionEpochRef.current === targetEpoch
      ) {
        setDeletingSubmission(false);
      }
    }
  }, [deletingSubmission, onDeleted, onBack]);

  const questions = detail?.questions ?? [];
  const currentQuestion = questions[selectedIndex] ?? null;
  const currentOcrMatch = currentQuestion
    ? (ocrMatchByQuestion.get(currentQuestion.id) ?? null)
    : null;
  const currentQuestionLabel = currentQuestion
    ? currentOcrMatch?.writtenLabel ||
      `№ ${currentQuestion.displayNumber || currentQuestion.number || selectedIndex + 1}`
    : '';
  const ocrHighlightsByAttachment = useMemo(() => {
    const map = new Map<string, OcrHighlightBox[]>();
    if (!currentOcrMatch) return map;
    currentOcrMatch.regions.forEach((reg, idx) => {
      const list = map.get(reg.attachmentId) ?? [];
      list.push({
        id: `ocr-${currentOcrMatch.questionId}-${idx}`,
        label: currentQuestionLabel,
        x: reg.x,
        y: reg.y,
        w: reg.w,
        h: reg.h,
      });
      map.set(reg.attachmentId, list);
    });
    return map;
  }, [currentOcrMatch, currentQuestionLabel]);
  const preferredWholeWorkAttachmentId = useMemo(() => {
    if (!currentOcrMatch) return null;
    const wholeIds = new Set(wholeWorkAttachments.map((att) => att.id));
    for (const reg of currentOcrMatch.regions) {
      if (wholeIds.has(reg.attachmentId)) return reg.attachmentId;
    }
    return null;
  }, [currentOcrMatch, wholeWorkAttachments]);

  const handleJumpToWholeFiles = useCallback(
    (region?: OcrRegion | null) => {
      setWholeWorkExpanded(true);
      photoFocusSeqRef.current += 1;
      const targetRegion = region ?? currentOcrMatch?.regions[0] ?? null;
      setPhotoFocusRequest({
        seq: photoFocusSeqRef.current,
        attachmentId: targetRegion?.attachmentId ?? preferredWholeWorkAttachmentId,
        region: targetRegion
          ? { x: targetRegion.x, y: targetRegion.y, w: targetRegion.w, h: targetRegion.h }
          : null,
      });
      window.requestAnimationFrame(() => {
        const section = document.getElementById('split-whole-files');
        if (!section) return;
        const mediaPane = section.closest('.split-review__pane--media');
        if (mediaPane && mediaPane.scrollHeight > mediaPane.clientHeight) {
          const paneRect = mediaPane.getBoundingClientRect();
          const secRect = section.getBoundingClientRect();
          const relTop = secRect.top - paneRect.top + mediaPane.scrollTop;
          mediaPane.scrollTo({ top: Math.max(0, relTop - 4), behavior: 'smooth' });
        }
        const rect = section.getBoundingClientRect();
        const alreadyVisible = rect.top >= 0 && rect.top < window.innerHeight * 0.6;
        if (!alreadyVisible) {
          section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    },
    [currentOcrMatch, preferredWholeWorkAttachmentId],
  );

  if (loading) {
    return (
      <div className="teacher-state-card sheet" role="status">
        <p className="muted">Загружаем работу для проверки…</p>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="teacher-state-card sheet">
        <div className="notice notice--error" role="alert">
          {error ?? 'Работа не найдена.'}
        </div>
        <div className="teacher-state-card__actions">
          <button type="button" className="btn btn--secondary" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            <span>К очереди</span>
          </button>
          <button type="button" className="btn" onClick={() => void loadSubmission()}>
            Повторить
          </button>
        </div>
      </div>
    );
  }

  const currentDraft = currentQuestion ? drafts[currentQuestion.id] : null;
  const currentMax = currentQuestion ? questionMaxPoints(currentQuestion) : 1;
  const currentAuto = currentQuestion ? detail.results?.[currentQuestion.id] : undefined;
  const currentSkipped = currentQuestion ? detail.skipped.includes(currentQuestion.id) : false;
  const currentAttachments = currentQuestion
    ? questionAttachments.filter((att) => att.questionId === currentQuestion.id)
    : [];

  const updateCurrentDraft = (patch: Partial<QuestionGradeDraft>) => {
    if (!currentQuestion) return;
    const questionId = currentQuestion.id;
    revisionCounterRef.current += 1;
    questionRevisionRef.current[questionId] = revisionCounterRef.current;
    setDrafts((prev) => {
      const existing = prev[questionId] ?? {
        verdict: 'partial' as ReviewVerdict,
        points: '0',
        commentMd: '',
        dirty: false,
      };
      return {
        ...prev,
        [questionId]: { ...existing, ...patch, dirty: true },
      };
    });
  };

  const handleVerdictPick = (verdict: ReviewVerdict) => {
    if (!currentQuestion) return;
    const maxPts = questionMaxPoints(currentQuestion);
    let suggestedPoints = currentDraft?.points ?? '0';
    if (verdict === 'correct') {
      suggestedPoints = String(maxPts);
    } else if (verdict === 'incorrect' || verdict === 'revision') {
      suggestedPoints = '0';
    } else if (verdict === 'partial') {
      const half = Math.max(0.5, Math.round((maxPts / 2) * 2) / 2);
      suggestedPoints = String(half < maxPts ? half : Math.max(0, maxPts - 1));
    }
    updateCurrentDraft({ verdict, points: suggestedPoints });
  };

  const allAttempts = [
    ...detail.previousAttempts,
    {
      id: detail.id,
      attemptNo: detail.attemptNo,
      status: detail.status,
      autoScore: detail.autoScore,
      manualScore: detail.manualScore,
      maxScore: detail.maxScore,
      submittedAt: detail.submittedAt,
      reviewedAt: detail.reviewedAt,
    },
  ]
    .filter((att, idx, arr) => arr.findIndex((other) => other.id === att.id) === idx)
    .sort((a, b) => a.attemptNo - b.attemptNo);

  const wholeWorkSection =
    wholeWorkAttachments.length > 0 ? (
      <section
        id="split-whole-files"
        className="sheet split-review__card split-whole-files"
        aria-label="Общие файлы работы"
      >
        <div className="split-whole-files__head">
          <div className="split-whole-files__title-wrap">
            <div className="split-whole-files__title-row">
              <Paperclip size={16} className="split-whole-files__icon" aria-hidden="true" />
              <h3 className="split-whole-files__title">Общие файлы работы</h3>
              <span className="teacher-pill num">
                {wholeWorkAttachments.length}{' '}
                {plural(wholeWorkAttachments.length, ['файл', 'файла', 'файлов'])}
              </span>
              {wholeWorkAnnotationCount > 0 ? (
                <span className="teacher-pill teacher-pill--accent num">
                  {wholeWorkAnnotationCount}{' '}
                  {plural(wholeWorkAnnotationCount, ['пометка', 'пометки', 'пометок'])}
                </span>
              ) : null}
            </div>
            <p className="meta">
              Страницы тетради, прикреплённые ко всей работе. При выборе задания нужная страница и
              область решения подсвечиваются автоматически.
            </p>
          </div>

          <button
            type="button"
            className="btn btn--quiet teacher-btn-sm"
            aria-expanded={wholeWorkExpanded}
            onClick={() => setWholeWorkExpanded((v) => !v)}
          >
            {wholeWorkExpanded ? (
              <>
                <ChevronUp size={16} aria-hidden="true" />
                <span>Свернуть</span>
              </>
            ) : (
              <>
                <ChevronDown size={16} aria-hidden="true" />
                <span>Развернуть</span>
              </>
            )}
          </button>
        </div>

        <div className="split-ocr-bar" role="status" aria-live="polite">
          <div className="split-ocr-bar__info">
            <ScanText size={15} className="split-ocr-bar__icon" aria-hidden="true" />
            {detail.ocr?.status === 'done' ? (
              <span>
                Распознано заданий:{' '}
                <strong className="num">
                  {detail.ocr.matches.length} из {questions.length}
                </strong>
                {detail.ocr.durationMs ? (
                  <span className="meta num">
                    {' '}
                    · {(detail.ocr.durationMs / 1000).toFixed(1).replace('.', ',')} с
                  </span>
                ) : null}
                {detail.ocr.model ? <span className="meta"> · {detail.ocr.model}</span> : null}
              </span>
            ) : detail.ocr?.status === 'processing' ? (
              <span>Распознаём страницы работы…</span>
            ) : detail.ocr?.status === 'queued' ? (
              <span>
                В очереди на распознавание
                <span className="meta">
                  {' '}
                  ·{' '}
                  {detail.ocrWorkerOnline
                    ? 'локальный воркер онлайн'
                    : 'воркер сейчас не в сети — разберёт при включении ПК'}
                </span>
              </span>
            ) : detail.ocr?.status === 'failed' ? (
              <span className="split-ocr-bar__err">
                Не удалось распознать: {detail.ocr.error || 'ошибка воркера'}
              </span>
            ) : (
              <span className="meta">
                Распознавание ещё не запускалось
                {detail.ocrWorkerOnline ? ' · воркер онлайн' : ' · воркер оффлайн'}
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn btn--quiet teacher-btn-sm"
            disabled={
              rerunningOcr ||
              detail.ocr?.status === 'queued' ||
              detail.ocr?.status === 'processing'
            }
            onClick={() => void handleRerunOcr()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>
              {rerunningOcr
                ? 'Запускаем…'
                : detail.ocr
                  ? 'Распознать повторно'
                  : 'Распознать фото'}
            </span>
          </button>
        </div>

        {wholeWorkExpanded ? (
          <PhotoAnnotator
            key={`whole-${detail.id}`}
            attachments={wholeWorkAttachments}
            preferredAttachmentId={preferredWholeWorkAttachmentId}
            focusRequest={photoFocusRequest}
            ocrHighlightsByAttachment={ocrHighlightsByAttachment}
            shortcutsDisabled={confirmDeleteOpen}
            onHasPendingDraftChange={setWholeAnnotatorDirty}
            onAnnotationCreated={handleAnnotationCreated}
            onAnnotationDeleted={handleAnnotationDeleted}
          />
        ) : null}
      </section>
    ) : null;

  const discussChatHref = detail.studentId
    ? buildChatLink({
        basePath: '/teacher/messages',
        peerId: detail.studentId,
        contextRef: {
          type: 'submission',
          id: detail.id,
          ...(detail.assignmentId ? { assignmentId: detail.assignmentId } : {}),
          title: detail.homeworkTitle,
          status: detail.status,
          score: computedTotals.score,
          maxScore: computedTotals.max,
          url: `/submission/${encodeURIComponent(detail.id)}`,
        },
      })
    : null;

  return (
    <div className="split-review">
      <header className="split-review__topbar sheet">
        <div className="split-review__top-left">
          <button type="button" className="btn btn--quiet teacher-btn-sm" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            <span>К очереди</span>
          </button>
          <div className="split-review__identity">
            <h2 className="split-review__title">{detail.homeworkTitle}</h2>
            <p className="split-review__sub meta">
              <span>{detail.studentName}</span>
              {detail.student?.grade ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{detail.student.grade}</span>
                </>
              ) : null}
              {detail.studentEmail ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span translate="no">{detail.studentEmail}</span>
                </>
              ) : null}
              {detail.submittedAt ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{formatDateTime(detail.submittedAt)}</span>
                </>
              ) : null}
            </p>
          </div>
        </div>

        <div className="split-review__top-right">
          {allAttempts.length > 1 ? (
            <div className="split-review__attempts" aria-label="Попытки сдачи">
              {allAttempts.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  className={`teacher-chip-btn${att.id === detail.id ? ' teacher-chip-btn--active' : ''}`}
                  aria-current={att.id === detail.id ? 'true' : undefined}
                  onClick={() => {
                    if (att.id !== detail.id) onSelectSubmission(att.id);
                  }}
                >
                  Попытка {att.attemptNo}
                </button>
              ))}
            </div>
          ) : (
            <span className="meta">Попытка {detail.attemptNo}</span>
          )}

          <span className={`teacher-status teacher-status--${detail.status}`}>
            {SUBMISSION_STATUS_LABELS[detail.status]}
          </span>

          <span className="split-review__score num">
            {computedTotals.score} / {computedTotals.max} б.
          </span>

          {discussChatHref ? (
            <a
              href={discussChatHref}
              className="btn btn--secondary teacher-btn-sm"
              onClick={(event) => {
                if (!isPlainLeftClick(event)) return;
                event.preventDefault();
                navigate(discussChatHref);
              }}
            >
              <MessageSquare size={15} aria-hidden="true" />
              <span>Обсудить в чате</span>
            </a>
          ) : null}

          <button
            type="button"
            className="btn btn--quiet teacher-btn-sm teacher-danger-link"
            disabled={deletingSubmission || finalizing !== null}
            onClick={() => setConfirmDeleteOpen(true)}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Удалить ответы</span>
          </button>
        </div>
      </header>

      <div className="split-review__shortcuts meta" aria-label="Горячие клавиши">
        <span>
          <kbd className="teacher-kbd">J</kbd> / <kbd className="teacher-kbd">K</kbd> следующее или
          предыдущее задание
        </span>
        <span>
          <kbd className="teacher-kbd">Ctrl</kbd>+<kbd className="teacher-kbd">Enter</kbd> завершить
          проверку
        </span>
        {detail.attachments.length > 0 ? (
          <span>
            <kbd className="teacher-kbd">V</kbd> / <kbd className="teacher-kbd">P</kbd> /{' '}
            <kbd className="teacher-kbd">R</kbd> разметка · <kbd className="teacher-kbd">+</kbd> /{' '}
            <kbd className="teacher-kbd">−</kbd> / <kbd className="teacher-kbd">0</kbd> масштаб
          </span>
        ) : null}
      </div>

      {questions.length === 0 ? (
        <div className="split-review__pane">
          <div className="sheet teacher-state-card">
            <p className="muted">В этой работе нет заданий.</p>
          </div>
          {wholeWorkSection}
        </div>
      ) : detail.attachments.length > 0 ? (
        <div className="split-review__grid split-review__grid--with-media">
          <div className="split-review__pane split-review__pane--media">
            {wholeWorkAttachments.length > 0 ? (
              <>
                {currentAttachments.length > 0 ? (
                  <div className="sheet split-review__card split-question-files">
                    <div className="split-question-files__head">
                      <h3 className="split-question-files__title num">
                        Файлы к заданию{' '}
                        {currentQuestion?.displayNumber ||
                          currentQuestion?.number ||
                          selectedIndex + 1}
                      </h3>
                      <span className="meta num">
                        {currentAttachments.length}{' '}
                        {plural(currentAttachments.length, ['файл', 'файла', 'файлов'])}
                      </span>
                    </div>
                    <PhotoAnnotator
                      key={`question-${detail.id}`}
                      attachments={currentAttachments}
                      allAttachments={questionAttachments}
                      shortcutsDisabled={confirmDeleteOpen}
                      onHasPendingDraftChange={setQuestionAnnotatorDirty}
                      onAnnotationCreated={handleAnnotationCreated}
                      onAnnotationDeleted={handleAnnotationDeleted}
                    />
                  </div>
                ) : null}

                {wholeWorkSection}
              </>
            ) : (
              <div className="sheet split-review__card split-media-card">
                <PhotoAnnotator
                  key={`all-${detail.id}`}
                  attachments={currentAttachments}
                  allAttachments={detail.attachments}
                  focusRequest={photoFocusRequest}
                  shortcutsDisabled={confirmDeleteOpen}
                  onHasPendingDraftChange={setQuestionAnnotatorDirty}
                  onAnnotationCreated={handleAnnotationCreated}
                  onAnnotationDeleted={handleAnnotationDeleted}
                />
              </div>
            )}
          </div>

          <div className="split-review__pane split-review__pane--work">
            <ReviewQuestionCard
              detail={detail}
              questions={questions}
              selectedIndex={selectedIndex}
              currentQuestion={currentQuestion}
              reviewByQuestion={reviewByQuestion}
              ocrMatchByQuestion={ocrMatchByQuestion}
              wholeWorkCount={wholeWorkAttachments.length}
              onSelectQuestion={selectQuestion}
              onJumpToWholeFiles={handleJumpToWholeFiles}
            />

            <ReviewGradingPanel
              selectedIndex={selectedIndex}
              currentQuestion={currentQuestion}
              currentDraft={currentDraft}
              currentMax={currentMax}
              currentAuto={currentAuto}
              currentSkipped={currentSkipped}
              hasSavedReview={currentQuestion ? reviewByQuestion.has(currentQuestion.id) : false}
              savingQuestionId={savingQuestionId}
              lastSavedId={lastSavedId}
              summaryComment={summaryComment}
              canSendToChat={Boolean(detail.studentId)}
              sendToChat={sendToChat}
              computedTotals={computedTotals}
              finalizing={finalizing}
              onVerdictPick={handleVerdictPick}
              onUpdateDraft={updateCurrentDraft}
              onSaveQuestion={(q) => void persistQuestion(q, true)}
              onSummaryChange={setSummaryComment}
              onSendToChatChange={setSendToChat}
              onFinalize={(status) => void handleFinalize(status)}
            />
          </div>
        </div>
      ) : (
        <div className="split-review__grid split-review__grid--no-media">
          <div className="split-review__pane split-review__pane--work">
            <ReviewQuestionCard
              detail={detail}
              questions={questions}
              selectedIndex={selectedIndex}
              currentQuestion={currentQuestion}
              reviewByQuestion={reviewByQuestion}
              ocrMatchByQuestion={ocrMatchByQuestion}
              wholeWorkCount={0}
              onSelectQuestion={selectQuestion}
            />
          </div>

          <div className="split-review__pane split-review__pane--grading">
            <ReviewGradingPanel
              selectedIndex={selectedIndex}
              currentQuestion={currentQuestion}
              currentDraft={currentDraft}
              currentMax={currentMax}
              currentAuto={currentAuto}
              currentSkipped={currentSkipped}
              hasSavedReview={currentQuestion ? reviewByQuestion.has(currentQuestion.id) : false}
              savingQuestionId={savingQuestionId}
              lastSavedId={lastSavedId}
              summaryComment={summaryComment}
              canSendToChat={Boolean(detail.studentId)}
              sendToChat={sendToChat}
              computedTotals={computedTotals}
              finalizing={finalizing}
              onVerdictPick={handleVerdictPick}
              onUpdateDraft={updateCurrentDraft}
              onSaveQuestion={(q) => void persistQuestion(q, true)}
              onSummaryChange={setSummaryComment}
              onSendToChatChange={setSendToChat}
              onFinalize={(status) => void handleFinalize(status)}
            />
          </div>
        </div>
      )}

      <AlertDialog.Root
        open={confirmDeleteOpen}
        onOpenChange={(open) => {
          if (!open && !deletingSubmission) setConfirmDeleteOpen(false);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              Удалить ответы ученика?
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              Ответы по работе «{detail.homeworkTitle}» (попытка {detail.attemptNo}), выставленные
              оценки, комментарии и загруженные фото будут удалены без возможности восстановления.
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deletingSubmission}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                disabled={deletingSubmission}
                onClick={() => void handleDeleteSubmission()}
              >
                {deletingSubmission ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
