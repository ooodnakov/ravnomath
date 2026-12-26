import { Check, Clock, Minus, RotateCcw, Save, X } from 'lucide-react';
import { formatAnswer } from '../format';
import { formatIntervalLatex, parseIntervalSet } from '../../shared/math/interval';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathFormula, MathText } from '../math/MathText';
import type { QuestionResult } from '../types';
import { formatMathAnswerForDisplay } from './teacherFormat';
import type {
  QuestionReview,
  ReviewVerdict,
  TeacherQuestion,
  TeacherSubmissionDetail,
} from './teacherTypes';

export interface QuestionGradeDraft {
  verdict: ReviewVerdict;
  points: string;
  commentMd: string;
  dirty: boolean;
}

export const VERDICT_OPTIONS: Array<{
  value: ReviewVerdict;
  label: string;
  tone: 'ok' | 'warn' | 'rev' | 'bad';
}> = [
  { value: 'correct', label: 'Верно', tone: 'ok' },
  { value: 'partial', label: 'Частично', tone: 'warn' },
  { value: 'revision', label: 'На доработку', tone: 'rev' },
  { value: 'incorrect', label: 'Неверно', tone: 'bad' },
];

export function questionMaxPoints(q: TeacherQuestion): number {
  return Number.isInteger(q.maxPoints) && (q.maxPoints ?? 0) > 0 ? (q.maxPoints as number) : 1;
}

export function buildInitialDrafts(
  detail: TeacherSubmissionDetail,
): Record<string, QuestionGradeDraft> {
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

export interface ReviewGradingPanelProps {
  selectedIndex: number;
  currentQuestion: TeacherQuestion | null;
  currentDraft: QuestionGradeDraft | null;
  currentMax: number;
  currentAuto: QuestionResult | undefined;
  currentSkipped: boolean;
  hasSavedReview: boolean;
  savingQuestionId: string | null;
  lastSavedId: string | null;
  summaryComment: string;
  canSendToChat?: boolean;
  sendToChat: boolean;
  computedTotals: { score: number; max: number };
  finalizing: 'reviewed' | 'needs_revision' | null;
  onVerdictPick: (verdict: ReviewVerdict) => void;
  onUpdateDraft: (patch: Partial<QuestionGradeDraft>) => void;
  onSaveQuestion: (question: TeacherQuestion) => void;
  onSummaryChange: (value: string) => void;
  onSendToChatChange: (checked: boolean) => void;
  onFinalize: (status: 'reviewed' | 'needs_revision') => void;
}

export function ReviewGradingPanel({
  selectedIndex,
  currentQuestion,
  currentDraft,
  currentMax,
  currentAuto,
  currentSkipped,
  hasSavedReview,
  savingQuestionId,
  lastSavedId,
  summaryComment,
  canSendToChat = false,
  sendToChat,
  computedTotals,
  finalizing,
  onVerdictPick,
  onUpdateDraft,
  onSaveQuestion,
  onSummaryChange,
  onSendToChatChange,
  onFinalize,
}: ReviewGradingPanelProps) {
  return (
    <div className="split-review__grading">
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
                {currentQuestion.type === 'interval' && typeof currentQuestion.answer === 'string' ? (
                  (() => {
                    const parsed = parseIntervalSet(currentQuestion.answer);
                    return parsed.ok ? (
                      <MathFormula value={formatIntervalLatex(parsed)} />
                    ) : (
                      <MathText text={formatMathAnswerForDisplay(currentQuestion.answer)} />
                    );
                  })()
                ) : (
                  <MathText text={formatMathAnswerForDisplay(formatAnswer(currentQuestion.answer))} />
                )}
              </div>
            ) : null}

            {currentQuestion.rubric?.trim() ? (
              <div className="split-ref-box__rubric">
                <span className="meta">Критерии проверки</span>
                <MathMarkdown content={currentQuestion.rubric} className="teacher-md-compact" />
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
                    onClick={() => onVerdictPick(opt.value)}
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
                onChange={(event) => onUpdateDraft({ points: event.target.value })}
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
              onChange={(event) => onUpdateDraft({ commentMd: event.target.value })}
            />
            {currentDraft.commentMd.trim() ? (
              <div className="annotator-preview">
                <span className="meta">Предпросмотр</span>
                <MathMarkdown content={currentDraft.commentMd} className="teacher-md-compact" />
              </div>
            ) : null}
          </div>

          <div className="split-grade-actions">
            <span className="meta" role="status" aria-live="polite">
              {savingQuestionId === currentQuestion.id
                ? 'Сохраняем оценку…'
                : currentDraft.dirty
                  ? 'Есть несохранённые изменения'
                  : lastSavedId === currentQuestion.id || hasSavedReview
                    ? 'Оценка сохранена'
                    : 'Оценка пока не записана вручную'}
            </span>
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              disabled={savingQuestionId === currentQuestion.id}
              onClick={() => onSaveQuestion(currentQuestion)}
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
            onChange={(event) => onSummaryChange(event.target.value)}
          />
          {summaryComment.trim() && summaryComment.includes('$') ? (
            <div className="annotator-preview">
              <span className="meta">Предпросмотр</span>
              <MathMarkdown content={summaryComment} className="teacher-md-compact" />
            </div>
          ) : null}
        </div>

        {canSendToChat ? (
          <label className="teacher-checkbox">
            <input
              type="checkbox"
              checked={sendToChat}
              disabled={finalizing !== null}
              onChange={(event) => onSendToChatChange(event.target.checked)}
            />
            <span>Отправить разбор в чат ученику</span>
          </label>
        ) : null}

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
              onClick={() => onFinalize('needs_revision')}
            >
              <RotateCcw size={16} aria-hidden="true" />
              <span>
                {finalizing === 'needs_revision' ? 'Отправляем…' : 'Вернуть на доработку'}
              </span>
            </button>

            <button
              type="button"
              className="btn"
              disabled={finalizing !== null}
              onClick={() => onFinalize('reviewed')}
            >
              <Check size={16} aria-hidden="true" />
              <span>{finalizing === 'reviewed' ? 'Сохраняем…' : 'Завершить проверку'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
