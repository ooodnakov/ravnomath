import { CheckCircle2, ChevronLeft, ChevronRight, Paperclip, ScanText, XCircle } from 'lucide-react';
import { formatAnswer, topicOf } from '../format';
import { formatIntervalLatex, parseIntervalSet } from '../../shared/math/interval';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import { QuestionSolutionBlock, QuestionVisualBlock } from '../math/QuestionVisualBlock';
import { QUESTION_TYPE_LABELS } from '../questions';
import { questionMaxPoints } from './ReviewGradingPanel';
import { formatMathAnswerForDisplay, formatStudentSelfCheck } from './teacherFormat';
import type {
  OcrConfidence,
  OcrQuestionMatch,
  OcrRegion,
  QuestionReview,
  TeacherQuestion,
  TeacherSubmissionDetail,
} from './teacherTypes';

const OCR_CONFIDENCE_LABELS: Record<OcrConfidence, string> = {
  high: 'Высокая уверенность',
  medium: 'Средняя уверенность',
  low: 'Низкая уверенность',
};

export interface ReviewQuestionCardProps {
  detail: TeacherSubmissionDetail;
  questions: TeacherQuestion[];
  selectedIndex: number;
  currentQuestion: TeacherQuestion | null;
  reviewByQuestion: Map<string, QuestionReview>;
  ocrMatchByQuestion?: ReadonlyMap<string, OcrQuestionMatch>;
  wholeWorkCount?: number;
  onSelectQuestion: (index: number) => void;
  onJumpToWholeFiles?: (region?: OcrRegion | null) => void;
}

export function ReviewQuestionCard({
  detail,
  questions,
  selectedIndex,
  currentQuestion,
  reviewByQuestion,
  ocrMatchByQuestion,
  wholeWorkCount = 0,
  onSelectQuestion,
  onJumpToWholeFiles,
}: ReviewQuestionCardProps) {
  const currentMax = currentQuestion ? questionMaxPoints(currentQuestion) : 1;
  const currentSkipped = currentQuestion ? detail.skipped.includes(currentQuestion.id) : false;
  const currentSelfCheck = currentQuestion ? detail.selfChecks?.[currentQuestion.id] : undefined;
  const currentHintOpened = currentQuestion
    ? detail.hintsOpened.includes(currentQuestion.id)
    : false;
  const currentHasQuestionFiles = currentQuestion
    ? detail.attachments.some(
        (a) => Boolean(a.questionId && a.questionId.trim()) && a.questionId === currentQuestion.id,
      )
    : false;
  const currentOcrMatch = currentQuestion
    ? (ocrMatchByQuestion?.get(currentQuestion.id) ?? null)
    : null;
  const currentRawAnswer = currentQuestion ? detail.answers?.[currentQuestion.id] : undefined;
  const hasManualAnswer = (() => {
    if (currentRawAnswer === undefined || currentRawAnswer === null) return false;
    if (typeof currentRawAnswer === 'string') return currentRawAnswer.trim() !== '';
    if (Array.isArray(currentRawAnswer)) return currentRawAnswer.length > 0;
    if (typeof currentRawAnswer === 'object') return Object.keys(currentRawAnswer).length > 0;
    return true;
  })();
  const studentGender = detail.student?.grammaticalGender;

  return (
    <div className="sheet split-review__card">
      <div className="question-rail-head">
        <div className="question-rail" role="tablist" aria-label="Задания работы">
          {questions.map((q, idx) => {
            const rev = reviewByQuestion.get(q.id);
            const auto = detail.results?.[q.id];
            const hasFiles = detail.attachments.some(
              (a) => Boolean(a.questionId && a.questionId.trim()) && a.questionId === q.id,
            );
            const hasOcr = Boolean(ocrMatchByQuestion?.has(q.id));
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
                onClick={() => onSelectQuestion(idx)}
              >
                <span>{q.displayNumber || q.number || idx + 1}</span>
                <span
                  className={`question-rail__dot question-rail__dot--${dotTone}`}
                  aria-hidden="true"
                />
                {hasFiles ? (
                  <>
                    <Paperclip size={12} className="question-rail__clip" aria-hidden="true" />
                    <span className="sr-only">есть вложения</span>
                  </>
                ) : hasOcr ? (
                  <>
                    <ScanText size={12} className="question-rail__clip" aria-hidden="true" />
                    <span className="sr-only">распознано с фото</span>
                  </>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="question-rail-nav">
          {wholeWorkCount > 0 && onJumpToWholeFiles ? (
            <button
              type="button"
              className="btn btn--quiet teacher-btn-sm split-whole-jump"
              onClick={() => onJumpToWholeFiles(currentOcrMatch?.regions[0] ?? null)}
            >
              <Paperclip size={14} aria-hidden="true" />
              <span className="num">Фото ({wholeWorkCount})</span>
            </button>
          ) : null}
          <button
            type="button"
            className="annotator-icon-btn"
            aria-label="Предыдущее задание (K)"
            disabled={selectedIndex <= 0}
            onClick={() => onSelectQuestion(selectedIndex - 1)}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="annotator-icon-btn"
            aria-label="Следующее задание (J)"
            disabled={selectedIndex >= questions.length - 1}
            onClick={() => onSelectQuestion(selectedIndex + 1)}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      {currentQuestion ? (
        <div className="split-question">
          <div className="split-question__meta">
            <span className="split-question__index num">
              Задание {currentQuestion.displayNumber || currentQuestion.number || selectedIndex + 1}
            </span>
            <span className="topic-tag">{topicOf(currentQuestion)}</span>
            <span className="meta">
              {QUESTION_TYPE_LABELS[currentQuestion.type]} · до {currentMax} б.
            </span>
          </div>

          {currentQuestion.parentPrompt || currentQuestion.parentVisual ? (
            <div className="split-question__parent">
              <span className="split-question__parent-label meta num">
                Общее условие {currentQuestion.parentNumber ? `(${currentQuestion.parentNumber})` : ''}
              </span>
              {currentQuestion.parentPrompt ? (
                /```(?:plot|geometry)\b/i.test(currentQuestion.parentPrompt) ? (
                  <MathMarkdown content={currentQuestion.parentPrompt} />
                ) : (
                  <MathText text={currentQuestion.parentPrompt} />
                )
              ) : null}
              {currentQuestion.parentVisual ? (
                <QuestionVisualBlock visual={currentQuestion.parentVisual} />
              ) : null}
            </div>
          ) : null}

          <div className="split-question__prompt">
            {/```(?:plot|geometry)\b/i.test(currentQuestion.prompt) ? (
              <MathMarkdown content={currentQuestion.prompt} />
            ) : (
              <MathText text={currentQuestion.prompt} />
            )}
          </div>

          {currentQuestion.visual ? (
            <QuestionVisualBlock visual={currentQuestion.visual} />
          ) : null}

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
                  {!currentHasQuestionFiles && wholeWorkCount > 0
                    ? 'Текстовый ответ не заполнен — проверьте прикреплённые фото работы'
                    : 'Текстовый ответ не заполнен (проверьте прикреплённые фото)'}
                </p>
              )
            ) : !hasManualAnswer && wholeWorkCount > 0 ? (
              <p className="split-answer-box__empty muted">
                Ответ не введён вручную — проверьте фото работы
              </p>
            ) : currentQuestion.type === 'interval' &&
              typeof currentRawAnswer === 'string' &&
              currentRawAnswer.trim() ? (
              <div className="split-answer-box__value">
                {(() => {
                  const parsed = parseIntervalSet(currentRawAnswer);
                  return parsed.ok ? (
                    <MathFormula value={formatIntervalLatex(parsed)} />
                  ) : (
                    <MathText text={formatMathAnswerForDisplay(currentRawAnswer)} />
                  );
                })()}
              </div>
            ) : (
              <p className="split-answer-box__value">
                <MathText text={formatMathAnswerForDisplay(formatAnswer(currentRawAnswer))} />
              </p>
            )}

            {currentSelfCheck || currentHintOpened ? (
              <div className="split-answer-box__flags meta">
                {currentSelfCheck ? (
                  <span>
                    Самооценка: {formatStudentSelfCheck(currentSelfCheck, studentGender)}
                  </span>
                ) : null}
                {currentHintOpened ? <span>Подсказка открыта</span> : null}
              </div>
            ) : null}
          </div>

          {currentQuestion.solution ? (
            <QuestionSolutionBlock solution={currentQuestion.solution} />
          ) : null}

          {currentOcrMatch ? (
            <div className="split-ocr-card">
              <div className="split-ocr-card__head">
                <div className="split-ocr-card__title-row">
                  <ScanText size={15} className="split-ocr-card__icon" aria-hidden="true" />
                  <span className="split-ocr-card__title">Распознано с фото</span>
                  {currentOcrMatch.writtenLabel ? (
                    <span className="teacher-pill num">
                      На листе: {currentOcrMatch.writtenLabel}
                    </span>
                  ) : null}
                  <span
                    className={`split-ocr-badge split-ocr-badge--conf-${currentOcrMatch.confidence}`}
                  >
                    {OCR_CONFIDENCE_LABELS[currentOcrMatch.confidence]}
                  </span>
                  {currentOcrMatch.autoCheck === true ? (
                    <span className="split-ocr-badge split-ocr-badge--ok">
                      <CheckCircle2 size={13} aria-hidden="true" />
                      <span>Совпадает с ключом</span>
                    </span>
                  ) : currentOcrMatch.autoCheck === false ? (
                    <span className="split-ocr-badge split-ocr-badge--bad">
                      <XCircle size={13} aria-hidden="true" />
                      <span>Не совпадает с ключом</span>
                    </span>
                  ) : null}
                </div>
                {currentOcrMatch.regions.length > 0 && onJumpToWholeFiles ? (
                  <button
                    type="button"
                    className="btn btn--secondary teacher-btn-sm split-ocr-card__jump"
                    onClick={() => onJumpToWholeFiles(currentOcrMatch.regions[0] ?? null)}
                  >
                    Показать на фото
                  </button>
                ) : null}
              </div>

              {currentOcrMatch.extractedAnswer ? (
                <div className="split-ocr-card__answer">
                  <span className="meta">Извлечённый ответ:</span>{' '}
                  <strong className="split-ocr-card__answer-val">
                    <MathText text={formatMathAnswerForDisplay(currentOcrMatch.extractedAnswer)} />
                  </strong>
                </div>
              ) : null}

              {currentOcrMatch.solutionMd ? (
                <div className="split-ocr-card__solution">
                  <MathMarkdown content={currentOcrMatch.solutionMd} />
                </div>
              ) : null}

              {currentOcrMatch.issues ? (
                <p className="split-ocr-card__issues meta">
                  Примечание распознавания: {currentOcrMatch.issues}
                </p>
              ) : null}
            </div>
          ) : detail.ocr?.status === 'done' && wholeWorkCount > 0 ? (
            <p className="split-ocr-miss meta">
              На распознанных страницах решение для этого номера не найдено.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
