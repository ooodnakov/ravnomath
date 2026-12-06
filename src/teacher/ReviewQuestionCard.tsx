import { ChevronLeft, ChevronRight, Paperclip } from 'lucide-react';
import { formatAnswer, topicOf } from '../format';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { questionMaxPoints } from './ReviewGradingPanel';
import { formatStudentSelfCheck } from './teacherFormat';
import type {
  QuestionReview,
  TeacherQuestion,
  TeacherSubmissionDetail,
} from './teacherTypes';

const QUESTION_TYPE_LABELS: Record<TeacherQuestion['type'], string> = {
  choice: 'Выбор варианта',
  number: 'Число',
  fraction: 'Дробь',
  open: 'Развёрнутый ответ',
  expression: 'Выражение',
};

export interface ReviewQuestionCardProps {
  detail: TeacherSubmissionDetail;
  questions: TeacherQuestion[];
  selectedIndex: number;
  currentQuestion: TeacherQuestion | null;
  reviewByQuestion: Map<string, QuestionReview>;
  wholeWorkCount?: number;
  onSelectQuestion: (index: number) => void;
  onJumpToWholeFiles?: () => void;
}

export function ReviewQuestionCard({
  detail,
  questions,
  selectedIndex,
  currentQuestion,
  reviewByQuestion,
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
              onClick={onJumpToWholeFiles}
            >
              <Paperclip size={14} aria-hidden="true" />
              <span className="num">Общие файлы ({wholeWorkCount})</span>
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

          {currentQuestion.parentPrompt ? (
            <div className="split-question__parent">
              <span className="split-question__parent-label meta num">
                Общее условие {currentQuestion.parentNumber ? `(${currentQuestion.parentNumber})` : ''}
              </span>
              {/```(?:plot|geometry)\b/i.test(currentQuestion.parentPrompt) ? (
                <MathMarkdown content={currentQuestion.parentPrompt} />
              ) : (
                <MathText text={currentQuestion.parentPrompt} />
              )}
            </div>
          ) : null}

          <div className="split-question__prompt">
            {/```(?:plot|geometry)\b/i.test(currentQuestion.prompt) ? (
              <MathMarkdown content={currentQuestion.prompt} />
            ) : (
              <MathText text={currentQuestion.prompt} />
            )}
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
                  {!currentHasQuestionFiles && wholeWorkCount > 0
                    ? 'Текстовый ответ не заполнен — проверьте общие файлы работы ниже'
                    : 'Текстовый ответ не заполнен (проверьте прикреплённые фото)'}
                </p>
              )
            ) : (
              <p className="split-answer-box__value">
                <MathText text={formatAnswer(detail.answers?.[currentQuestion.id])} />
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
        </div>
      ) : null}
    </div>
  );
}
