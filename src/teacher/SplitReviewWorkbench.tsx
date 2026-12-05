import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toast } from '@base-ui/react/toast';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Minus,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import { ApiError } from '../api';
import { SELF_CHECK_LABELS, formatAnswer, formatDateTime, topicOf } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { PhotoAnnotator } from './PhotoAnnotator';
import {
  fetchTeacherSubmission,
  finalizeSubmissionReview,
  saveQuestionReview,
} from './teacherApi';
import type {
  PhotoAnnotation,
  QuestionReview,
  ReviewVerdict,
  SubmissionStatus,
  TeacherQuestion,
  TeacherSubmissionDetail,
} from './teacherTypes';

interface QuestionGradeDraft {
  verdict: ReviewVerdict;
  points: string;
  commentMd: string;
  dirty: boolean;
}

const VERDICT_OPTIONS: Array<{
  value: ReviewVerdict;
  label: string;
  tone: 'ok' | 'warn' | 'rev' | 'bad';
}> = [
  { value: 'correct', label: 'Верно', tone: 'ok' },
  { value: 'partial', label: 'Частично', tone: 'warn' },
  { value: 'revision', label: 'На доработку', tone: 'rev' },
  { value: 'incorrect', label: 'Неверно', tone: 'bad' },
];

const QUESTION_TYPE_LABELS: Record<TeacherQuestion['type'], string> = {
  choice: 'Выбор варианта',
  number: 'Число',
  fraction: 'Дробь',
  open: 'Развёрнутый ответ',
};

export const SUBMISSION_STATUS_LABELS: Record<SubmissionStatus, string> = {
  submitted: 'Ждёт проверки',
  in_review: 'Проверяется',
  needs_revision: 'На доработке',
  reviewed: 'Проверено',
};

function questionMaxPoints(q: TeacherQuestion): number {
  return Number.isInteger(q.maxPoints) && (q.maxPoints ?? 0) > 0 ? (q.maxPoints as number) : 1;
}

function buildInitialDrafts(detail: TeacherSubmissionDetail): Record<string, QuestionGradeDraft> {
  const reviewMap = new Map<string, QuestionReview>();
  for (const rev of detail.reviews ?? []) {
    reviewMap.set(rev.questionId, rev);
  }

  const drafts: Record<string, QuestionGradeDraft> = {};
  for (const q of detail.questions ?? []) {
    const existing = reviewMap.get(q.id);
    const maxPts = questionMaxPoints(q);
    if (existing) {
      drafts[q.id] = {
        verdict: existing.verdict,
        points: String(existing.points),
        commentMd: existing.commentMd ?? '',
        dirty: false,
      };
      continue;
    }

    const auto = detail.results?.[q.id];
    const fallbackComment = detail.comments?.[q.id] ?? '';
    if (auto === true) {
      drafts[q.id] = {
        verdict: 'correct',
        points: String(maxPts),
        commentMd: fallbackComment,
        dirty: false,
      };
    } else if (auto === false) {
      drafts[q.id] = {
        verdict: 'incorrect',
        points: '0',
        commentMd: fallbackComment,
        dirty: false,
      };
    } else {
      drafts[q.id] = {
        verdict: 'partial',
        points: '0',
        commentMd: fallbackComment,
        dirty: false,
      };
    }
  }
  return drafts;
}

export interface SplitReviewWorkbenchProps {
  submissionId: string;
  onBack: () => void;
  onSelectSubmission: (id: string) => void;
  onFinalized: (updated: TeacherSubmissionDetail) => void;
}

export function SplitReviewWorkbench({
  submissionId,
  onBack,
  onSelectSubmission,
  onFinalized,
}: SplitReviewWorkbenchProps) {
  const toast = Toast.useToastManager();

  const [detail, setDetail] = useState<TeacherSubmissionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, QuestionGradeDraft>>({});
  const [summaryComment, setSummaryComment] = useState('');
  const [savingQuestionId, setSavingQuestionId] = useState<string | null>(null);
  const [lastSavedId, setLastSavedId] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState<'reviewed' | 'needs_revision' | null>(null);

  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  const detailRef = useRef(detail);
  detailRef.current = detail;

  const loadSubmission = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchTeacherSubmission(submissionId, signal);
      setDetail(data);
      setDrafts(buildInitialDrafts(data));
      setSummaryComment(data.summaryComment ?? '');
      setSelectedIndex(0);
      setLastSavedId(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Не получилось загрузить работу.');
    } finally {
      setLoading(false);
    }
  }, [submissionId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadSubmission(controller.signal);
    return () => controller.abort();
  }, [loadSubmission]);

  const persistQuestion = useCallback(
    async (question: TeacherQuestion, showToast = false): Promise<boolean> => {
      const currentDetail = detailRef.current;
      const draft = draftsRef.current[question.id];
      if (!currentDetail || !draft) return true;

      const maxPts = questionMaxPoints(question);
      const parsedPoints = Number(draft.points.replace(',', '.'));
      if (!Number.isFinite(parsedPoints) || parsedPoints < 0 || parsedPoints > maxPts) {
        toast.add({
          title: `Баллы должны быть от 0 до ${maxPts}`,
          type: 'error',
          timeout: 4500,
        });
        return false;
      }

      setSavingQuestionId(question.id);
      try {
        const saved = await saveQuestionReview(currentDetail.id, {
          questionId: question.id,
          verdict: draft.verdict,
          points: parsedPoints,
          maxPoints: maxPts,
          commentMd: draft.commentMd.trim(),
        });

        setDetail((prev) => {
          if (!prev) return prev;
          const others = prev.reviews.filter((r) => r.questionId !== question.id);
          const nextStatus = prev.status === 'submitted' ? 'in_review' : prev.status;
          return {
            ...prev,
            status: nextStatus,
            reviews: [...others, saved],
          };
        });

        setDrafts((prev) => ({
          ...prev,
          [question.id]: {
            verdict: saved.verdict,
            points: String(saved.points),
            commentMd: saved.commentMd,
            dirty: false,
          },
        }));
        setLastSavedId(question.id);

        if (showToast) {
          toast.add({ title: 'Оценка сохранена', type: 'success', timeout: 2500 });
        }
        return true;
      } catch (err) {
        toast.add({
          title: 'Не получилось сохранить оценку',
          description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
          type: 'error',
          timeout: 5000,
        });
        return false;
      } finally {
        setSavingQuestionId((cur) => (cur === question.id ? null : cur));
      }
    },
    [toast],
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

      setFinalizing(status);
      try {
        // Flush any dirty question grades before finalizing
        for (const q of curDetail.questions) {
          if (draftsRef.current[q.id]?.dirty) {
            const ok = await persistQuestion(q, false);
            if (!ok) {
              setFinalizing(null);
              return;
            }
          }
        }

        const updated = await finalizeSubmissionReview(curDetail.id, {
          status,
          summaryComment: summaryComment.trim(),
        });

        // Merge finalized status & scores into full detail view
        const merged: TeacherSubmissionDetail = {
          ...curDetail,
          status: updated.status || status,
          manualScore: updated.manualScore ?? curDetail.manualScore,
          maxScore: updated.maxScore ?? curDetail.maxScore,
          summaryComment: summaryComment.trim(),
          reviewedAt: updated.reviewedAt ?? new Date().toISOString(),
        };
        setDetail(merged);
        onFinalized(merged);
        toast.add({
          title:
            status === 'reviewed'
              ? 'Проверка завершена'
              : 'Работа возвращена на доработку',
          type: 'success',
          timeout: 4000,
        });
      } catch (err) {
        toast.add({
          title: 'Не получилось завершить проверку',
          description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
          type: 'error',
          timeout: 5500,
        });
      } finally {
        setFinalizing(null);
      }
    },
    [finalizing, summaryComment, persistQuestion, onFinalized, toast],
  );

  // Keyboard shortcuts: J / K next/prev question, Ctrl/Cmd+Enter finalize reviewed
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
  }, [selectedIndex, selectQuestion, handleFinalize]);

  const reviewByQuestion = useMemo(() => {
    const map = new Map<string, QuestionReview>();
    for (const r of detail?.reviews ?? []) {
      map.set(r.questionId, r);
    }
    return map;
  }, [detail?.reviews]);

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

  const questions = detail.questions ?? [];
  const currentQuestion = questions[selectedIndex] ?? null;
  const currentDraft = currentQuestion ? drafts[currentQuestion.id] : null;
  const currentMax = currentQuestion ? questionMaxPoints(currentQuestion) : 1;
  const currentAuto = currentQuestion ? detail.results?.[currentQuestion.id] : undefined;
  const currentSkipped = currentQuestion ? detail.skipped.includes(currentQuestion.id) : false;
  const currentSelfCheck = currentQuestion ? detail.selfChecks?.[currentQuestion.id] : undefined;
  const currentHintOpened = currentQuestion ? detail.hintsOpened.includes(currentQuestion.id) : false;
  const currentAttachments = currentQuestion
    ? detail.attachments.filter((att) => att.questionId === currentQuestion.id)
    : [];

  const updateCurrentDraft = (patch: Partial<QuestionGradeDraft>) => {
    if (!currentQuestion) return;
    setDrafts((prev) => {
      const existing = prev[currentQuestion.id] ?? {
        verdict: 'partial' as ReviewVerdict,
        points: '0',
        commentMd: '',
        dirty: false,
      };
      return {
        ...prev,
        [currentQuestion.id]: { ...existing, ...patch, dirty: true },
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
      </div>

      {questions.length === 0 ? (
        <div className="sheet teacher-state-card">
          <p className="muted">В этой работе нет заданий.</p>
        </div>
      ) : (
        <div className="split-review__grid">
          {/* LEFT PANE: Question Rail + Student Answer + Interactive Photo Annotator */}
          <div className="split-review__pane split-review__pane--left">
            <div className="sheet split-review__card">
              <div className="question-rail-head">
                <div className="question-rail" role="tablist" aria-label="Задания работы">
                  {questions.map((q, idx) => {
                    const rev = reviewByQuestion.get(q.id);
                    const auto = detail.results?.[q.id];
                    const hasFiles = detail.attachments.some((a) => a.questionId === q.id);
                    let dotTone = 'neutral';
                    if (rev) {
                      dotTone =
                        rev.verdict === 'correct'
                          ? 'ok'
                          : rev.verdict === 'partial'
                            ? 'warn'
                            : 'bad';
                    } else if (auto === true) {
                      dotTone = 'ok';
                    } else if (auto === false) {
                      dotTone = 'bad';
                    }

                    return (
                      <button
                        key={q.id}
                        type="button"
                        role="tab"
                        aria-selected={idx === selectedIndex}
                        className={`question-rail__btn num${idx === selectedIndex ? ' question-rail__btn--active' : ''}`}
                        onClick={() => selectQuestion(idx)}
                      >
                        <span>{idx + 1}</span>
                        <span
                          className={`question-rail__dot question-rail__dot--${dotTone}`}
                          aria-hidden="true"
                        />
                        {hasFiles ? <span className="sr-only">есть вложения</span> : null}
                      </button>
                    );
                  })}
                </div>

                <div className="question-rail-nav">
                  <button
                    type="button"
                    className="annotator-icon-btn"
                    aria-label="Предыдущее задание (K)"
                    disabled={selectedIndex <= 0}
                    onClick={() => selectQuestion(selectedIndex - 1)}
                  >
                    <ChevronLeft size={18} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="annotator-icon-btn"
                    aria-label="Следующее задание (J)"
                    disabled={selectedIndex >= questions.length - 1}
                    onClick={() => selectQuestion(selectedIndex + 1)}
                  >
                    <ChevronRight size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {currentQuestion ? (
                <div className="split-question">
                  <div className="split-question__meta">
                    <span className="split-question__index num">Задание {selectedIndex + 1}</span>
                    <span className="topic-tag">{topicOf(currentQuestion)}</span>
                    <span className="meta">
                      {QUESTION_TYPE_LABELS[currentQuestion.type]} · до {currentMax} б.
                    </span>
                  </div>

                  <div className="split-question__prompt">
                    <MathText text={currentQuestion.prompt} />
                  </div>

                  <div className="split-answer-box">
                    <span className="split-answer-box__label">Ответ ученика</span>
                    {currentSkipped ? (
                      <p className="split-answer-box__empty muted">Задание пропущено</p>
                    ) : currentQuestion.type === 'open' ? (
                      typeof detail.answers?.[currentQuestion.id] === 'string' &&
                      String(detail.answers[currentQuestion.id]).trim() ? (
                        <div className="split-answer-box__prose">
                          <MathText text={String(detail.answers[currentQuestion.id])} />
                        </div>
                      ) : (
                        <p className="split-answer-box__empty muted">
                          Текстовый ответ не заполнен (проверьте прикреплённые фото)
                        </p>
                      )
                    ) : (
                      <p className="split-answer-box__value">
                        <MathText text={formatAnswer(detail.answers?.[currentQuestion.id])} />
                      </p>
                    )}

                    {(currentSelfCheck || currentHintOpened) ? (
                      <div className="split-answer-box__flags meta">
                        {currentSelfCheck ? (
                          <span>Самооценка: {SELF_CHECK_LABELS[currentSelfCheck]}</span>
                        ) : null}
                        {currentHintOpened ? <span>Подсказка открыта</span> : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="sheet split-review__card">
              <PhotoAnnotator
                attachments={currentAttachments}
                allAttachments={detail.attachments}
                onAnnotationCreated={handleAnnotationCreated}
                onAnnotationDeleted={handleAnnotationDeleted}
              />
            </div>
          </div>

          {/* RIGHT PANE: Reference Answer & Rubric + Grading Controls + Finalize Bar */}
          <div className="split-review__pane split-review__pane--right">
            {currentQuestion && currentDraft ? (
              <div className="sheet split-review__card split-grade-card">
                <div className="split-ref-box">
                  <div className="split-ref-box__head">
                    <h3>Эталон и критерии</h3>
                    {currentQuestion.type === 'open' ? (
                      <span className="teacher-auto teacher-auto--manual">
                        <Clock size={14} aria-hidden="true" />
                        <span>Ручная проверка</span>
                      </span>
                    ) : currentSkipped ? (
                      <span className="teacher-auto teacher-auto--skip">
                        <Minus size={14} aria-hidden="true" />
                        <span>Пропущено</span>
                      </span>
                    ) : currentAuto === true ? (
                      <span className="teacher-auto teacher-auto--ok">
                        <Check size={14} aria-hidden="true" />
                        <span>Автопроверка: верно</span>
                      </span>
                    ) : currentAuto === false ? (
                      <span className="teacher-auto teacher-auto--bad">
                        <X size={14} aria-hidden="true" />
                        <span>Автопроверка: неверно</span>
                      </span>
                    ) : null}
                  </div>

                  {currentQuestion.answer !== undefined && String(currentQuestion.answer).trim() ? (
                    <div className="split-ref-box__answer">
                      <span className="meta">Правильный ответ: </span>
                      <MathText text={formatAnswer(currentQuestion.answer)} />
                    </div>
                  ) : null}

                  {currentQuestion.rubric?.trim() ? (
                    <div className="split-ref-box__rubric">
                      <span className="meta">Критерии проверки</span>
                      <MathMarkdown
                        content={currentQuestion.rubric}
                        className="teacher-md-compact"
                      />
                    </div>
                  ) : null}
                </div>

                <hr className="divider" />

                <div className="split-verdict-group">
                  <span className="field__label">Вердикт по заданию {selectedIndex + 1}</span>
                  <div className="verdict-grid" role="group" aria-label="Вердикт по заданию">
                    {VERDICT_OPTIONS.map((opt) => {
                      const active = currentDraft.verdict === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          className={`verdict-btn verdict-btn--${opt.tone}${active ? ' verdict-btn--active' : ''}`}
                          onClick={() => handleVerdictPick(opt.value)}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="split-points-row">
                  <label className="field__label" htmlFor="review-points-input">
                    Баллы
                  </label>
                  <div className="split-points-control">
                    <input
                      id="review-points-input"
                      className="input split-points-input num"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={currentMax}
                      step={0.5}
                      value={currentDraft.points}
                      onChange={(event) => updateCurrentDraft({ points: event.target.value })}
                    />
                    <span className="meta num">из {currentMax}</span>
                  </div>
                </div>

                <div className="field">
                  <label className="field__label" htmlFor="review-question-comment">
                    Комментарий к заданию
                  </label>
                  <textarea
                    id="review-question-comment"
                    className="input split-comment-area"
                    rows={4}
                    value={currentDraft.commentMd}
                    placeholder="Объясните шаг или подскажите, что исправить (поддерживаются Markdown и $...$)…"
                    onChange={(event) => updateCurrentDraft({ commentMd: event.target.value })}
                  />
                  {currentDraft.commentMd.trim() ? (
                    <div className="annotator-preview">
                      <span className="meta">Предпросмотр</span>
                      <MathMarkdown
                        content={currentDraft.commentMd}
                        className="teacher-md-compact"
                      />
                    </div>
                  ) : null}
                </div>

                <div className="split-grade-actions">
                  <span className="meta" role="status" aria-live="polite">
                    {savingQuestionId === currentQuestion.id
                      ? 'Сохраняем оценку…'
                      : currentDraft.dirty
                        ? 'Есть несохранённые изменения'
                        : lastSavedId === currentQuestion.id || reviewByQuestion.has(currentQuestion.id)
                          ? 'Оценка сохранена'
                          : 'Оценка пока не записана вручную'}
                  </span>
                  <button
                    type="button"
                    className="btn btn--secondary teacher-btn-sm"
                    disabled={savingQuestionId === currentQuestion.id}
                    onClick={() => void persistQuestion(currentQuestion, true)}
                  >
                    <Save size={15} aria-hidden="true" />
                    <span>Сохранить оценку</span>
                  </button>
                </div>
              </div>
            ) : null}

            <div className="sheet split-review__card split-finalize-card">
              <div className="field">
                <label className="field__label" htmlFor="review-summary-comment">
                  Итоговый комментарий к работе
                </label>
                <textarea
                  id="review-summary-comment"
                  className="input split-comment-area"
                  rows={3}
                  value={summaryComment}
                  placeholder="Общее впечатление и на что обратить внимание…"
                  onChange={(event) => setSummaryComment(event.target.value)}
                />
                {summaryComment.trim() && summaryComment.includes('$') ? (
                  <div className="annotator-preview">
                    <span className="meta">Предпросмотр</span>
                    <MathMarkdown content={summaryComment} className="teacher-md-compact" />
                  </div>
                ) : null}
              </div>

              <div className="split-finalize-bar">
                <div className="split-finalize-bar__total">
                  <span className="meta">Итог по работе</span>
                  <strong className="num">
                    {computedTotals.score} из {computedTotals.max} б.
                  </strong>
                </div>

                <div className="split-finalize-bar__actions">
                  <button
                    type="button"
                    className="btn btn--secondary split-btn-revision"
                    disabled={finalizing !== null}
                    onClick={() => void handleFinalize('needs_revision')}
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                    <span>
                      {finalizing === 'needs_revision'
                        ? 'Отправляем…'
                        : 'Вернуть на доработку'}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="btn"
                    disabled={finalizing !== null}
                    onClick={() => void handleFinalize('reviewed')}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>
                      {finalizing === 'reviewed' ? 'Сохраняем…' : 'Завершить проверку'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
