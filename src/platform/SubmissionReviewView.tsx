import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  FileText,
  Flag,
  MessageSquare,
  RotateCcw,
  X,
  ZoomIn,
} from 'lucide-react';
import { Dialog } from '@base-ui/react/dialog';
import { ApiError } from '../api';
import { formatAnswer, formatDateTime, plural, topicOf } from '../format';
import { ExamResultCard } from '../student/ExamResultCard';
import { readExamSubmissionElapsed } from '../student/examResultSummary';
import { formatIntervalLatex, parseIntervalSet } from '../../shared/math/interval';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import { QuestionSolutionBlock, QuestionVisualBlock } from '../math/QuestionVisualBlock';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  defaultSubNumber,
  flattenQuestions,
  isQuestionGroup,
} from '../questions';
import type { AnswerValue } from '../types';
import { buildChatLink } from './chat/chatFormat';
import { reportPracticeQuestionFeedback } from './practiceApi';
import { formatFileSize, isImageMime } from './SolutionUploader';
import { fetchSubmissionDetail } from './studentApi';
import type {
  AttachmentAnnotation,
  PlatformLeafQuestion,
  QuestionReview,
  ReviewVerdict,
  RevisionDraftContext,
  SubmissionAttachment,
  SubmissionDetail,
  SubmissionStatus,
} from './studentTypes';
import './submission-review.css';

export interface SubmissionReviewViewProps {
  submissionId: string;
  onBack: () => void;
  onRevise?: (context: RevisionDraftContext) => void;
  embedded?: boolean;
  isSecondaryPane?: boolean;
}

function reviewStatusOf(status: SubmissionStatus | 'revision' | 'accepted'): SubmissionStatus {
  if (status === 'revision') return 'needs_revision';
  if (status === 'accepted') return 'reviewed';
  return status;
}

const SUBMISSION_STATUS_META: Record<
  SubmissionStatus,
  { label: string; tone: 'neutral' | 'accent' | 'warn' | 'success' }
> = {
  submitted: { label: 'На проверке', tone: 'accent' },
  in_review: { label: 'Проверяется', tone: 'accent' },
  needs_revision: { label: 'На доработке', tone: 'warn' },
  reviewed: { label: 'Проверено', tone: 'success' },
};

const VERDICT_META: Record<
  ReviewVerdict,
  { label: string; tone: 'success' | 'accent' | 'warn' | 'danger' }
> = {
  correct: { label: 'Верно', tone: 'success' },
  partial: { label: 'Частично', tone: 'accent' },
  revision: { label: 'На доработку', tone: 'warn' },
  incorrect: { label: 'Неверно', tone: 'danger' },
};

function pointsLabel(score: number, max: number): string {
  const formattedScore = Number.isInteger(score)
    ? String(score)
    : score.toFixed(1).replace('.', ',');
  const formattedMax = Number.isInteger(max)
    ? String(max)
    : max.toFixed(1).replace('.', ',');
  const word = plural(Math.round(max), ['балл', 'балла', 'баллов']);
  return `${formattedScore} из ${formattedMax} ${word}`;
}

function annotationColor(color?: string): string {
  if (color && /^#[0-9a-f]{3,8}$/i.test(color.trim())) return color.trim();
  return '#1f4fd8';
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

interface AnnotatedPhotoProps {
  attachment: SubmissionAttachment;
  large?: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onZoom?: () => void;
}

function AnnotatedPhotoCanvas({
  attachment,
  large = false,
  selectedId,
  onSelect,
  onZoom,
}: AnnotatedPhotoProps) {
  const annotations = attachment.annotations;

  return (
    <div className={`annot-stage${large ? ' annot-stage--large' : ''}`}>
      <img
        src={attachment.url}
        alt={attachment.originalName}
        width={attachment.width && attachment.width > 0 ? attachment.width : 1200}
        height={attachment.height && attachment.height > 0 ? attachment.height : 900}
        className="annot-stage__img"
        loading={large ? 'eager' : 'lazy'}
        decoding="async"
      />

      {annotations.length > 0 ? (
        <svg
          className="annot-stage__svg"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {annotations.map((ann) => {
            if (ann.kind !== 'rect') return null;
            const x = clamp01(ann.geometry.x) * 100;
            const y = clamp01(ann.geometry.y) * 100;
            const w = clamp01(ann.geometry.w ?? 0) * 100;
            const h = clamp01(ann.geometry.h ?? 0) * 100;
            const active = selectedId === ann.id;
            const stroke = annotationColor(ann.color);
            return (
              <rect
                key={ann.id}
                x={x}
                y={y}
                width={w}
                height={h}
                fill={stroke}
                fillOpacity={active ? 0.18 : 0.08}
                stroke={stroke}
                strokeWidth={active ? 0.9 : 0.55}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      ) : null}

      {annotations.map((ann, idx) => {
        const number = idx + 1;
        const active = selectedId === ann.id;
        const color = annotationColor(ann.color);
        const xPct = clamp01(ann.geometry.x) * 100;
        const yPct = clamp01(ann.geometry.y) * 100;

        if (ann.kind === 'rect') {
          const wPct = clamp01(ann.geometry.w ?? 0) * 100;
          const hPct = clamp01(ann.geometry.h ?? 0) * 100;
          return (
            <button
              key={ann.id}
              type="button"
              className={`annot-rect-hit${active ? ' annot-rect-hit--active' : ''}`}
              style={{
                left: `${xPct}%`,
                top: `${yPct}%`,
                width: `${Math.max(wPct, 4)}%`,
                height: `${Math.max(hPct, 4)}%`,
              }}
              aria-pressed={active}
              aria-label={`Выделенная область ${number}`}
              onClick={() => onSelect(ann.id)}
            >
              <span
                className="annot-pin-badge num"
                style={{ backgroundColor: color }}
                data-active={active || undefined}
              >
                {number}
              </span>
            </button>
          );
        }

        return (
          <button
            key={ann.id}
            type="button"
            className="annot-pin-hit"
            style={{ left: `${xPct}%`, top: `${yPct}%` }}
            aria-pressed={active}
            aria-label={`Метка ${number} на фото`}
            onClick={() => onSelect(ann.id)}
          >
            <span
              className="annot-pin-badge num"
              style={{ backgroundColor: color }}
              data-active={active || undefined}
            >
              {number}
            </span>
          </button>
        );
      })}

      {onZoom ? (
        <button
          type="button"
          className="annot-zoom-btn"
          aria-label={`Увеличить «${attachment.originalName}»`}
          title="Увеличить"
          onClick={onZoom}
        >
          <ZoomIn size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function AnnotatedAttachmentBlock({ attachment }: { attachment: SubmissionAttachment }) {
  const [selectedId, setSelectedId] = useState<string | null>(
    () => attachment.annotations[0]?.id ?? null,
  );
  const [zoomOpen, setZoomOpen] = useState(false);

  const selectedAnnotation: AttachmentAnnotation | null = useMemo(
    () =>
      attachment.annotations.find((a) => a.id === selectedId) ??
      attachment.annotations[0] ??
      null,
    [attachment.annotations, selectedId],
  );

  if (!isImageMime(attachment.mimeType)) {
    return (
      <a
        href={attachment.url}
        target="_blank"
        rel="noopener noreferrer"
        className="review-pdf-row"
      >
        <FileText size={18} aria-hidden="true" />
        <span className="review-pdf-row__name">{attachment.originalName}</span>
        <span className="meta num">{formatFileSize(attachment.sizeBytes)}</span>
      </a>
    );
  }

  return (
    <div className="annot-card">
      <div className="annot-card__layout">
        <AnnotatedPhotoCanvas
          attachment={attachment}
          selectedId={selectedAnnotation?.id ?? null}
          onSelect={setSelectedId}
          onZoom={() => setZoomOpen(true)}
        />

        {attachment.annotations.length > 0 ? (
          <div className="annot-panel" aria-label="Замечания на фотографии">
            <p className="annot-panel__head num">
              Пометки на фото ({attachment.annotations.length})
            </p>
            <div className="annot-panel__chips" role="tablist" aria-label="Выбор пометки">
              {attachment.annotations.map((ann, idx) => {
                const active = selectedAnnotation?.id === ann.id;
                const color = annotationColor(ann.color);
                return (
                  <button
                    key={ann.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`annot-chip${active ? ' annot-chip--active' : ''}`}
                    onClick={() => setSelectedId(ann.id)}
                  >
                    <span
                      className="annot-chip__dot num"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    >
                      {idx + 1}
                    </span>
                    <span>{ann.kind === 'rect' ? 'Фрагмент' : 'Метка'}</span>
                  </button>
                );
              })}
            </div>

            {selectedAnnotation ? (
              <div className="annot-comment" role="tabpanel">
                {selectedAnnotation.commentMd.trim() ? (
                  <MathMarkdown content={selectedAnnotation.commentMd} />
                ) : (
                  <p className="meta">Комментарий без текста</p>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="annot-card__foot">
        <span className="meta">{attachment.originalName}</span>
        <span className="meta num">{formatFileSize(attachment.sizeBytes)}</span>
      </div>

      <Dialog.Root open={zoomOpen} onOpenChange={setZoomOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="pf-dialog-backdrop" />
          <Dialog.Popup className="pf-dialog-popup pf-dialog-popup--wide">
            <div className="pf-dialog-head">
              <Dialog.Title className="pf-dialog-title">
                {attachment.originalName}
              </Dialog.Title>
              <Dialog.Close className="wb-icon-btn" aria-label="Закрыть просмотр">
                <X size={18} aria-hidden="true" />
              </Dialog.Close>
            </div>
            <div className="annot-zoom-body">
              <AnnotatedPhotoCanvas
                attachment={attachment}
                large
                selectedId={selectedAnnotation?.id ?? null}
                onSelect={setSelectedId}
              />
              {selectedAnnotation ? (
                <div className="annot-comment annot-comment--modal">
                  <p className="field__label num">
                    Пометка №
                    {attachment.annotations.findIndex((a) => a.id === selectedAnnotation.id) + 1}
                  </p>
                  {selectedAnnotation.commentMd.trim() ? (
                    <MathMarkdown content={selectedAnnotation.commentMd} />
                  ) : (
                    <p className="meta">Комментарий без текста</p>
                  )}
                </div>
              ) : null}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export function renderTypedAnswer(
  type: PlatformLeafQuestion['type'],
  value: AnswerValue | undefined,
) {
  if (type === 'interval' && typeof value === 'string' && value.trim()) {
    const parsed = parseIntervalSet(value);
    if (parsed.ok) {
      return <MathFormula value={formatIntervalLatex(parsed)} />;
    }
    return <MathText text={value} />;
  }
  if (
    type === 'choice' ||
    type === 'multi_choice' ||
    type === 'matching' ||
    typeof value === 'string'
  ) {
    return <MathText text={formatAnswer(value)} />;
  }
  return <span className="num">{formatAnswer(value)}</span>;
}

export function SubmissionReviewView({
  submissionId,
  onBack,
  onRevise,
  embedded = false,
  isSecondaryPane = false,
}: SubmissionReviewViewProps) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [submission, setSubmission] = useState<SubmissionDetail | null>(null);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [offTopicIds, setOffTopicIds] = useState<Set<string>>(() => new Set());
  const [offTopicBusyId, setOffTopicBusyId] = useState<string | null>(null);

  useEffect(() => {
    setOffTopicIds(new Set());
    setOffTopicBusyId(null);
  }, [submissionId]);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setError('');

    fetchSubmissionDetail(submissionId, controller.signal)
      .then((detail) => {
        setSubmission(detail);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить работу. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [submissionId, reloadToken]);

  const reviewByQuestion = useMemo(() => {
    const map = new Map<string, QuestionReview>();
    if (!submission) return map;
    for (const review of submission.reviews) {
      map.set(review.questionId, review);
    }
    return map;
  }, [submission]);

  const flatQuestions = useMemo(
    () => (submission ? flattenQuestions(submission.questions) : []),
    [submission],
  );

  const { attachmentsByQuestion, wholeWorkAttachments } = useMemo(() => {
    const map = new Map<string, SubmissionAttachment[]>();
    const wholeWork: SubmissionAttachment[] = [];
    if (!submission) return { attachmentsByQuestion: map, wholeWorkAttachments: wholeWork };
    const questionIdSet = new Set(flatQuestions.map((q) => q.id));
    for (const att of submission.attachments) {
      if (!att.questionId || !questionIdSet.has(att.questionId)) {
        wholeWork.push(att);
        continue;
      }
      const list = map.get(att.questionId) ?? [];
      list.push(att);
      map.set(att.questionId, list);
    }
    return { attachmentsByQuestion: map, wholeWorkAttachments: wholeWork };
  }, [submission, flatQuestions]);

  const isPracticeSubmission = Boolean(submission?.homeworkId.startsWith('prac-'));

  const handleReportOffTopic = async (questionId: string) => {
    if (!submission || !isPracticeSubmission || offTopicBusyId || offTopicIds.has(questionId)) return;
    setOffTopicBusyId(questionId);
    try {
      await reportPracticeQuestionFeedback({
        homeworkId: submission.homeworkId,
        assignmentId: submission.assignmentId,
        submissionId: submission.id,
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

  const testBreakdown = useMemo(() => {
    if (!submission || !submission.results) return null;
    let correct = 0;
    let wrong = 0;
    let skipped = 0;
    const skipSet = new Set(submission.skipped);
    for (const q of flatQuestions) {
      if (skipSet.has(q.id)) {
        skipped += 1;
      } else if (submission.results[q.id] === true) {
        correct += 1;
      } else if (submission.results[q.id] === false) {
        wrong += 1;
      }
    }
    return { correct, wrong, skipped };
  }, [submission, flatQuestions]);

  const HeadingTag = isSecondaryPane ? 'h2' : 'h1';

  const discussChatHref = useMemo(() => {
    if (!submission) return null;
    return buildChatLink({
      basePath: '/messages',
      contextRef: {
        type: 'submission',
        id: submission.id,
        ...(submission.assignmentId ? { assignmentId: submission.assignmentId } : {}),
        title: submission.homeworkTitle,
        status: submission.status,
        score: submission.manualScore ?? submission.autoScore ?? null,
        maxScore: submission.maxScore,
        url: `/submission/${encodeURIComponent(submission.id)}`,
      },
    });
  }, [submission]);

  const handleReviseClick = () => {
    if (!submission || !submission.assignmentId || !onRevise) return;
    const revisionQuestionIds: string[] = [];
    for (const q of flatQuestions) {
      const rev = reviewByQuestion.get(q.id);
      if (rev && (rev.verdict === 'revision' || rev.verdict === 'incorrect')) {
        revisionQuestionIds.push(q.id);
      } else if (!rev && submission.results?.[q.id] === false) {
        revisionQuestionIds.push(q.id);
      }
    }
    onRevise({
      assignmentId: submission.assignmentId,
      submissionId: submission.id,
      attemptNo: submission.attemptNo,
      previousAnswers: submission.answers,
      revisionQuestionIds,
    });
  };

  const reviewStatus = reviewStatusOf(submission?.status ?? 'submitted');
  const reviewStatusMeta = SUBMISSION_STATUS_META[reviewStatus] ?? SUBMISSION_STATUS_META.submitted;
  const needsRevision = reviewStatus === 'needs_revision';
  const canRevise = needsRevision && submission?.assignmentId && onRevise;
  const returnLabel = isSecondaryPane ? 'Закрыть вторую панель' : embedded ? 'К учебному плану' : 'Назад';

  return (
    <div className={`page page-enter${embedded ? ' student-catalog--embedded' : ''}`}>
      <div className="wrap">
        {!isSecondaryPane && (status !== 'ready' || canRevise) ? (
          <button type="button" className="btn btn--quiet student-back" onClick={onBack}>
            <ArrowLeft size={18} aria-hidden="true" />
            Назад
          </button>
        ) : null}

        {status === 'loading' ? (
          <p className="notice" role="status" aria-live="polite">
            Загружаем результаты проверки…
          </p>
        ) : status === 'error' || !submission ? (
          <div className="notice notice--error student-error" role="alert">
            <span>{error || 'Работа не найдена.'}</span>
            <button
              type="button"
              className="btn btn--quiet student-error__action"
              onClick={() => setReloadToken((t) => t + 1)}
            >
              Повторить
            </button>
          </div>
        ) : (
          <div className="review-view">
            <header className="review-head">
              <div className="review-head__top">
                <HeadingTag className="student-head__title">
                  {submission.homeworkTitle}
                </HeadingTag>
                <span className={`status-pill status-pill--${reviewStatusMeta.tone}`}>
                  {submission.autoGraded ? 'Тест проверен' : reviewStatusMeta.label}
                </span>
              </div>

              <div className="review-head__meta meta num">
                {submission.autoGraded ? (
                  <span>Автопроверка</span>
                ) : (
                  <span>Попытка {submission.attemptNo}</span>
                )}
                {submission.submittedAt ? (
                  <span>Отправлено {formatDateTime(submission.submittedAt)}</span>
                ) : null}
                {submission.reviewedAt && !submission.autoGraded ? (
                  <span>Проверено {formatDateTime(submission.reviewedAt)}</span>
                ) : null}
              </div>

              {submission.examMeta &&
              submission.maxScore !== null &&
              (submission.manualScore !== null || submission.autoScore !== null) ? (
                <ExamResultCard
                  examMeta={submission.examMeta}
                  questions={flatQuestions}
                  results={submission.results}
                  reviews={submission.reviews}
                  skippedIds={submission.skipped}
                  fallbackPrimaryScore={submission.manualScore ?? submission.autoScore}
                  answersVisible={submission.answersVisible}
                  elapsedSeconds={readExamSubmissionElapsed(submission.id)}
                />
              ) : submission.maxScore !== null &&
                (submission.manualScore !== null || submission.autoScore !== null) ? (
                <div className="review-score-strip">
                  <span className="review-score-value num">
                    {pointsLabel(
                      submission.manualScore ?? submission.autoScore ?? 0,
                      submission.maxScore,
                    )}
                  </span>
                  {submission.maxScore > 0 ? (
                    <span className="review-score-pct num">
                      {Math.round(
                        ((submission.manualScore ?? submission.autoScore ?? 0) /
                          submission.maxScore) *
                          100,
                      )}
                      %
                    </span>
                  ) : null}
                  {submission.autoGraded && testBreakdown ? (
                    <span className="review-score-breakdown meta num">
                      Верно: {testBreakdown.correct} · Ошибок: {testBreakdown.wrong}
                      {testBreakdown.skipped > 0 ? ` · Пропущено: ${testBreakdown.skipped}` : ''}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {submission.autoGraded && !submission.answersVisible ? (
                <p className="meta">
                  Правильные ответы и подробный разбор скрыты настройками преподавателя.
                </p>
              ) : null}

              <div
                className={`review-head__actions review-next-actions${needsRevision ? ' review-revise-bar' : ''}`}
                role="group"
                aria-label="Следующий шаг"
              >
                {canRevise ? (
                  <>
                    <p className="review-revise-bar__text">
                      {submission.attachments.length > 0
                        ? 'Если решение на бумаге, прикрепите исправленные страницы к новой попытке.'
                        : 'Преподаватель вернул работу на доработку. Проверьте решение перед повторной отправкой.'}
                    </p>
                    <button type="button" className="btn" onClick={handleReviseClick}>
                      <RotateCcw size={16} aria-hidden="true" />
                      <span>Исправить и отправить заново</span>
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn" onClick={onBack}>
                    {isSecondaryPane ? <X size={16} aria-hidden="true" /> : <ArrowLeft size={16} aria-hidden="true" />}
                    <span>{returnLabel}</span>
                  </button>
                )}
                {discussChatHref ? (
                  <a
                    href={discussChatHref}
                    className="btn btn--secondary review-chat-link"
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      navigate(discussChatHref);
                    }}
                  >
                    <MessageSquare size={16} aria-hidden="true" />
                    <span>Обсудить в чате</span>
                  </a>
                ) : null}
              </div>
            </header>

            {submission.summaryComment.trim() ? (
              <section className="sheet review-summary" aria-label="Комментарий преподавателя">
                <p className="review-summary__label">Общий комментарий преподавателя</p>
                <MathMarkdown content={submission.summaryComment} />
              </section>
            ) : null}

            {wholeWorkAttachments.length > 0 ? (
              <section className="sheet review-summary" aria-label="Общие файлы работы">
                <p className="review-summary__label">Общие файлы работы</p>
                <div className="review-attachments">
                  {wholeWorkAttachments.map((att) => (
                    <AnnotatedAttachmentBlock key={att.id} attachment={att} />
                  ))}
                </div>
              </section>
            ) : null}

            <div className="sheet question-sheet">
              {submission.questions.map((item, index) => {
                const topNumber = item.number?.trim() || String(index + 1);

                const renderReviewLeaf = (
                  question: PlatformLeafQuestion,
                  gutterLabel: string,
                  isSub: boolean,
                  inheritedTopic?: string,
                ) => {
                  const review = reviewByQuestion.get(question.id);
                  const autoResult = submission.results?.[question.id];
                  const isSkipped = submission.skipped.includes(question.id);
                  const studentAnswer = submission.answers[question.id];
                  const qAttachments = attachmentsByQuestion.get(question.id) ?? [];
                  const commentText =
                    review?.commentMd.trim() || submission.comments[question.id]?.trim() || '';
                  const effectiveTopic = question.topic?.trim() || inheritedTopic || '';
                  const promptHasDiagram = /```(?:plot|geometry)\b/i.test(question.prompt);

                  let verdictBadge: {
                    label: string;
                    tone: 'success' | 'accent' | 'warn' | 'danger' | 'neutral';
                  } | null = null;
                  if (review) {
                    verdictBadge = VERDICT_META[review.verdict];
                  } else if (isSkipped) {
                    verdictBadge = { label: 'Пропущено', tone: 'neutral' };
                  } else if (autoResult === true) {
                    verdictBadge = { label: 'Верно', tone: 'success' };
                  } else if (autoResult === false) {
                    verdictBadge = { label: 'Неверно', tone: 'danger' };
                  } else if (submission.status === 'submitted' || submission.status === 'in_review') {
                    verdictBadge = { label: 'Ожидает проверки', tone: 'neutral' };
                  }

                  const maxPts = review?.maxPoints ?? question.maxPoints ?? 1;
                  const earnedPts =
                    review !== undefined
                      ? review.points
                      : autoResult === true
                        ? maxPts
                        : autoResult === false
                          ? 0
                          : null;

                  return (
                    <div
                      key={question.id}
                      className={isSub ? 'question question--sub' : 'question'}
                    >
                      <div className="question__gutter num" aria-hidden="true">
                        {isSub ? (
                          <span className="question__sub-num">{gutterLabel}</span>
                        ) : (
                          gutterLabel
                        )}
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
                                <MathMarkdown
                                  content={question.prompt}
                                  className="question__prompt-md"
                                />
                              </div>
                            ) : (
                              <p className="question__prompt">
                                <MathText text={question.prompt} />
                              </p>
                            )}
                          </div>

                          <div className="review-q__badges">
                            {verdictBadge ? (
                              <span className={`status-pill status-pill--${verdictBadge.tone}`}>
                                {verdictBadge.label}
                              </span>
                            ) : null}
                            {earnedPts !== null ? (
                              <span className="meta num review-q__points">
                                {earnedPts} / {maxPts} б.
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {question.visual ? <QuestionVisualBlock visual={question.visual} /> : null}

                        <div className="review-q__answers">
                          <div className="review-answer-box">
                            <span className="review-answer-box__label meta">Ваш ответ</span>
                            <div className="review-answer-box__val">
                              {isSkipped ? (
                                <span className="meta">Пропущено</span>
                              ) : question.type === 'open' ? (
                                typeof studentAnswer === 'string' && studentAnswer.trim() ? (
                                  <MathText text={studentAnswer} />
                                ) : qAttachments.length > 0 ? (
                                  <span className="meta">Решение приложено файлом ниже</span>
                                ) : (
                                  <span className="meta">Нет ответа</span>
                                )
                              ) : (
                                renderTypedAnswer(question.type, studentAnswer)
                              )}
                            </div>
                          </div>

                          {submission.answersVisible && question.answer !== undefined ? (
                            <div className="review-answer-box review-answer-box--ref">
                              <span className="review-answer-box__label meta">Эталонный ответ</span>
                              <div className="review-answer-box__val">
                                {renderTypedAnswer(question.type, question.answer)}
                              </div>
                            </div>
                          ) : null}
                        </div>

                        {submission.answersVisible && question.solution ? (
                          <QuestionSolutionBlock solution={question.solution} />
                        ) : null}

                        {commentText ? (
                          <div className="review-comment-box">
                            <span className="review-comment-box__label">Комментарий преподавателя</span>
                            <MathMarkdown content={commentText} />
                          </div>
                        ) : null}

                        {qAttachments.length > 0 ? (
                          <div className="review-attachments">
                            {qAttachments.map((att) => (
                              <AnnotatedAttachmentBlock key={att.id} attachment={att} />
                            ))}
                          </div>
                        ) : null}

                        {isPracticeSubmission ? (
                          <div className="review-q__feedback-row">
                            <button
                              type="button"
                              className={`question__offtopic${offTopicIds.has(question.id) ? ' question__offtopic--flagged' : ''}`}
                              aria-pressed={offTopicIds.has(question.id)}
                              disabled={
                                offTopicIds.has(question.id) || offTopicBusyId === question.id
                              }
                              onClick={() => void handleReportOffTopic(question.id)}
                            >
                              {offTopicIds.has(question.id) ? (
                                <Check size={14} aria-hidden="true" />
                              ) : (
                                <Flag size={14} aria-hidden="true" />
                              )}
                              <span>
                                {offTopicBusyId === question.id
                                  ? 'Отправляем…'
                                  : offTopicIds.has(question.id)
                                    ? 'Отмечено: не по теме'
                                    : 'Не по теме'}
                              </span>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                };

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
                            <span className="topic-tag question-group__topic">
                              {item.topic.trim()}
                            </span>
                          ) : null}
                          {groupHasDiagram ? (
                            <div className="question__prompt question-group__prompt">
                              <MathMarkdown
                                content={item.prompt}
                                className="question__prompt-md"
                              />
                            </div>
                          ) : (
                            <p className="question__prompt question-group__prompt">
                              <MathText text={item.prompt} />
                            </p>
                          )}
                          {item.visual ? <QuestionVisualBlock visual={item.visual} /> : null}
                          {submission.answersVisible && item.solution ? (
                            <QuestionSolutionBlock solution={item.solution} />
                          ) : null}
                        </div>
                      </div>
                      <div className="question-group__items">
                        {item.subquestions.map((sub, subIdx) =>
                          renderReviewLeaf(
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

                return renderReviewLeaf(item, topNumber, false);
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
