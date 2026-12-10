import { useEffect, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Collapsible } from '@base-ui/react/collapsible';
import { Toast } from '@base-ui/react/toast';
import { Check, ChevronDown, Clock, Minus, Trash2, X } from 'lucide-react';
import { ApiError, deleteSubmission, saveComment } from '../api';
import { SELF_CHECK_LABELS, formatAnswer, formatDateTime, plural, topicOf } from '../format';
import { MathText } from '../math/MathText';
import { QuestionSolutionBlock, QuestionVisualBlock } from '../math/QuestionVisualBlock';
import { flattenQuestions } from '../questions';
import type { FlattenedQuestion } from '../questions';
import { formatMathAnswerForDisplay } from '../teacher/teacherFormat';
import type { AdminLeafQuestion, AdminSubmission } from '../types';
import './results.css';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

type SubmissionQuestion = FlattenedQuestion<AdminLeafQuestion>;
type CommentMap = Record<string, string>;
type SavingMap = Record<string, boolean>;

interface TopicStat {
  topic: string;
  correct: number;
  answered: number;
  skipped: number;
}

function commentKey(submissionId: string, questionId: string): string {
  return `${submissionId}:${questionId}`;
}

function commentsFromSubmissions(submissions: AdminSubmission[]): CommentMap {
  const map: CommentMap = {};
  for (const submission of submissions) {
    for (const [questionId, comment] of Object.entries(submission.comments ?? {})) {
      map[commentKey(submission.id, questionId)] = comment ?? '';
    }
  }
  return map;
}

function scoreOf(submission: AdminSubmission): { correct: number; answered: number } {
  let correct = 0;
  let answered = 0;

  for (const question of flattenQuestions(submission.data.questions)) {
    const result = submission.results?.[question.id];
    if (typeof result !== 'boolean') continue;
    answered += 1;
    if (result) correct += 1;
  }

  return { correct, answered };
}

function isQuestionSkipped(
  submission: AdminSubmission,
  question: SubmissionQuestion,
): boolean {
  if (Array.isArray(submission.skipped)) {
    return submission.skipped.includes(question.id);
  }
  const qType = (question as { type?: string }).type;
  if (qType === 'open') return false;
  return submission.answers?.[question.id] === undefined;
}

function topicStatsOf(
  questions: SubmissionQuestion[],
  submission: AdminSubmission,
): TopicStat[] {
  const stats = new Map<string, TopicStat>();

  for (const question of questions) {
    const topic = topicOf(question);
    const stat = stats.get(topic) ?? { topic, correct: 0, answered: 0, skipped: 0 };
    const result = submission.results?.[question.id];

    if (typeof result === 'boolean') {
      stat.answered += 1;
      if (result) stat.correct += 1;
    } else if (isQuestionSkipped(submission, question)) {
      stat.skipped += 1;
    }

    stats.set(topic, stat);
  }

  return [...stats.values()].sort(
    (a, b) => b.answered - a.answered || a.topic.localeCompare(b.topic, 'ru'),
  );
}

export function ResultsView({
  submissions,
  secret,
  onDeleted,
  onRequestClearAll,
  clearingAll = false,
}: {
  submissions: AdminSubmission[];
  secret: string;
  onDeleted: (id: string) => void;
  onRequestClearAll?: () => void;
  clearingAll?: boolean;
}) {
  const toast = Toast.useToastManager();
  const [savedComments, setSavedComments] = useState<CommentMap>(() =>
    commentsFromSubmissions(submissions),
  );
  const [drafts, setDrafts] = useState<CommentMap>({});
  const [saving, setSaving] = useState<SavingMap>({});
  const [pendingDelete, setPendingDelete] = useState<AdminSubmission | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setSavedComments(commentsFromSubmissions(submissions));
  }, [submissions]);

  if (submissions.length === 0) {
    return <p className="results-empty muted">Ответов пока нет.</p>;
  }

  const handleDelete = async () => {
    if (!pendingDelete || deletingId !== null) return;

    const id = pendingDelete.id;
    setDeletingId(id);

    try {
      await deleteSubmission(secret, id);
      toast.add({ title: 'Ответы удалены', type: 'success', timeout: 4000 });
      setPendingDelete(null);
      onDeleted(id);
    } catch (error) {
      toast.add({
        title:
          error instanceof ApiError && error.message ? error.message : GENERIC_ERROR,
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleSave = async (submissionId: string, questionId: string) => {
    const key = commentKey(submissionId, questionId);
    if (saving[key]) return;

    const value = (drafts[key] ?? savedComments[key] ?? '').trim();
    setSaving((prev) => ({ ...prev, [key]: true }));

    try {
      await saveComment(secret, submissionId, questionId, value);
      setSavedComments((prev) => ({ ...prev, [key]: value }));
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      toast.add({ title: 'Комментарий сохранён', type: 'success', timeout: 4000 });
    } catch (error) {
      toast.add({
        title:
          error instanceof ApiError && error.message ? error.message : GENERIC_ERROR,
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setSaving((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const awaitingManualCount = submissions.reduce((count, submission) => {
    const questions = flattenQuestions(submission.data.questions);
    const hasOpenPending = questions.some(
      (q) =>
        typeof submission.results?.[q.id] !== 'boolean' && !isQuestionSkipped(submission, q),
    );
    return count + (hasOpenPending ? 1 : 0);
  }, 0);

  return (
    <>
      <div className="results-toolbar" role="region" aria-label="Сводка ответов">
        <div className="results-toolbar__summary">
          <span className="results-toolbar__count num">
            {submissions.length} {plural(submissions.length, ['ответ', 'ответа', 'ответов'])}
          </span>
          {awaitingManualCount > 0 ? (
            <span className="results-toolbar__meta meta num">
              · На ручной проверке: {awaitingManualCount}
            </span>
          ) : null}
        </div>
        {onRequestClearAll ? (
          <div className="results-toolbar__actions">
            <button
              className="btn btn--quiet results-toolbar__clear"
              type="button"
              onClick={onRequestClearAll}
              disabled={clearingAll}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>{clearingAll ? 'Удаляем…' : 'Удалить все ответы'}</span>
            </button>
          </div>
        ) : null}
      </div>

      <ul className="results-list">
      {submissions.map((submission) => {
        const questions = flattenQuestions(submission.data.questions);
        const { correct, answered } = scoreOf(submission);
        const skipped = submission.skipped?.length ?? 0;
        const topics = topicStatsOf(questions, submission);

        return (
          <li className="sheet results-card" key={submission.id}>
            <Collapsible.Root>
              <div className="results-header">
                <Collapsible.Trigger className="results-trigger">
                  <span className="results-main">
                    <span className="results-date meta">
                      {formatDateTime(submission.created_at)}
                    </span>
                    <span className="results-title">{submission.title}</span>
                  </span>
                  <span className="results-aside">
                    <span className="results-score num">
                      {answered > 0 ? `${correct} из ${answered}` : 'На проверке'}
                    </span>
                    {skipped > 0 && (
                      <span className="results-skipped">пропущено {skipped}</span>
                    )}
                    <ChevronDown className="results-chevron" size={18} aria-hidden="true" />
                  </span>
                </Collapsible.Trigger>
                <button
                  type="button"
                  className="results-delete"
                  aria-label="Удалить ответы"
                  onClick={() => setPendingDelete(submission)}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>

              <Collapsible.Panel className="results-panel">
                {topics.length > 0 && (
                  <ul className="results-topics">
                    {topics.map((topic) => (
                      <li className="results-topic" key={topic.topic}>
                        <span className="results-topic__name">{topic.topic}</span>
                        <span className="results-topic__score">
                          <span className="num">
                            {topic.answered > 0 ? `${topic.correct}/${topic.answered}` : 'На проверке'}
                          </span>
                          {topic.skipped > 0 && (
                            <span className="results-topic__skipped muted">
                              пропущено {topic.skipped}
                            </span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="results-questions">
                  {questions.map((question, index) => {
                    const result = submission.results?.[question.id];
                    const isCorrect = result === true;
                    const isWrong = result === false;
                    const isSkipped = !isCorrect && !isWrong && isQuestionSkipped(submission, question);
                    const key = commentKey(submission.id, question.id);
                    const selfCheck = submission.self_checks?.[question.id];
                    const hintOpened = submission.hints_opened?.includes(question.id) ?? false;
                    const savedComment = savedComments[key] ?? '';
                    const draft = drafts[key] ?? savedComment;
                    const isSaving = saving[key] === true;
                    const unchanged = draft.trim() === savedComment.trim();
                    const commentId = `comment-${submission.id}-${question.id}`;

                    return (
                      <div className="results-question" key={question.id}>
                        <span className="results-question__index num">
                          {question.displayNumber || index + 1}.
                        </span>
                        <div className="results-question__body">
                          {question.parentPrompt ? (
                            <p className="results-question__parent meta">
                              <MathText text={question.parentPrompt} />
                            </p>
                          ) : null}
                          {question.parentVisual ? (
                            <QuestionVisualBlock visual={question.parentVisual} />
                          ) : null}
                          <p className="results-question__prompt">
                            <MathText text={question.prompt} />
                          </p>
                          {question.visual ? (
                            <QuestionVisualBlock visual={question.visual} />
                          ) : null}
                          <p className="results-question__given">
                            Ответ:{' '}
                            <MathText
                              text={formatMathAnswerForDisplay(
                                formatAnswer(submission.answers?.[question.id]),
                              )}
                            />
                          </p>

                          {isCorrect ? (
                            <p className="results-question__verdict results-question__verdict--ok">
                              <Check size={16} aria-hidden="true" />
                              <span>Верно</span>
                            </p>
                          ) : isWrong ? (
                            <p className="results-question__verdict results-question__verdict--bad">
                              <X size={16} aria-hidden="true" />
                              <span>
                                Правильный ответ:{' '}
                                <MathText
                                  text={formatMathAnswerForDisplay(formatAnswer(question.answer))}
                                />
                              </span>
                            </p>
                          ) : isSkipped ? (
                            <p className="results-question__verdict results-question__verdict--skip muted">
                              <Minus size={16} aria-hidden="true" />
                              <span>Пропущено</span>
                            </p>
                          ) : (
                            <p className="results-question__verdict results-question__verdict--skip muted">
                              <Clock size={16} aria-hidden="true" />
                              <span>Открытый ответ · на проверке</span>
                            </p>
                          )}

                          {question.solution ? (
                            <QuestionSolutionBlock solution={question.solution} />
                          ) : null}

                          {(selfCheck || hintOpened) && (
                            <p className="results-question__flags">
                              {selfCheck && (
                                <span>Самооценка: {SELF_CHECK_LABELS[selfCheck]}</span>
                              )}
                              {hintOpened && <span>Подсказка открыта</span>}
                            </p>
                          )}

                          <div className="admin-comment">
                            <label className="admin-comment__label" htmlFor={commentId}>
                              Комментарий
                            </label>
                            <textarea
                              id={commentId}
                              className="admin-comment__input"
                              rows={3}
                              value={draft}
                              onChange={(event) => {
                                const value = event.target.value;
                                setDrafts((prev) => ({ ...prev, [key]: value }));
                              }}
                            />
                            {draft.includes('$') && draft.trim() ? (
                              <p className="admin-comment__preview">
                                <MathText text={draft.trim()} />
                              </p>
                            ) : null}
                            <div className="admin-comment__actions">
                              <button
                                type="button"
                                className="admin-comment__save"
                                disabled={isSaving || unchanged}
                                onClick={() => {
                                  void handleSave(submission.id, question.id);
                                }}
                              >
                                Сохранить
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Collapsible.Panel>
            </Collapsible.Root>
          </li>
        );
      })}
      </ul>

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="results-dialog-backdrop" />
          <AlertDialog.Popup className="results-dialog-popup">
            <AlertDialog.Title className="results-dialog-title">
              Удалить ответы?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              Попытка и комментарии будут удалены без возможности восстановления.
            </AlertDialog.Description>
            <div className="results-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary">
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn results-dialog-confirm"
                disabled={deletingId !== null}
                onClick={() => {
                  void handleDelete();
                }}
              >
                Удалить
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}
