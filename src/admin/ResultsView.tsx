import { useEffect, useState } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { Toast } from '@base-ui/react/toast';
import { Check, ChevronDown, Minus, X } from 'lucide-react';
import { ApiError, saveComment } from '../api';
import { SELF_CHECK_LABELS, formatAnswer, formatDateTime, topicOf } from '../format';
import type { AdminSubmission } from '../types';
import './results.css';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

type SubmissionQuestion = AdminSubmission['data']['questions'][number];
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

  for (const question of submission.data.questions ?? []) {
    const result = submission.results?.[question.id];
    if (typeof result !== 'boolean') continue;
    answered += 1;
    if (result) correct += 1;
  }

  return { correct, answered };
}

function topicStatsOf(
  questions: SubmissionQuestion[],
  results: AdminSubmission['results'],
): TopicStat[] {
  const stats = new Map<string, TopicStat>();

  for (const question of questions) {
    const topic = topicOf(question);
    const stat = stats.get(topic) ?? { topic, correct: 0, answered: 0, skipped: 0 };
    const result = results?.[question.id];

    if (typeof result === 'boolean') {
      stat.answered += 1;
      if (result) stat.correct += 1;
    } else {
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
}: {
  submissions: AdminSubmission[];
  secret: string;
}) {
  const toast = Toast.useToastManager();
  const [savedComments, setSavedComments] = useState<CommentMap>(() =>
    commentsFromSubmissions(submissions),
  );
  const [drafts, setDrafts] = useState<CommentMap>({});
  const [saving, setSaving] = useState<SavingMap>({});

  useEffect(() => {
    setSavedComments(commentsFromSubmissions(submissions));
  }, [submissions]);

  if (submissions.length === 0) {
    return <p className="results-empty muted">Ответов пока нет.</p>;
  }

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

  return (
    <ul className="results-list">
      {submissions.map((submission) => {
        const questions = submission.data.questions ?? [];
        const { correct, answered } = scoreOf(submission);
        const skipped = submission.skipped?.length ?? 0;
        const topics = topicStatsOf(questions, submission.results);

        return (
          <li className="sheet results-card" key={submission.id}>
            <Collapsible.Root>
              <Collapsible.Trigger className="results-trigger">
                <span className="results-main">
                  <span className="results-date meta">
                    {formatDateTime(submission.created_at)}
                  </span>
                  <span className="results-title">{submission.title}</span>
                </span>
                <span className="results-aside">
                  <span className="results-score num">
                    {correct} из {answered}
                  </span>
                  {skipped > 0 && (
                    <span className="results-skipped">пропущено {skipped}</span>
                  )}
                  <ChevronDown className="results-chevron" size={18} aria-hidden="true" />
                </span>
              </Collapsible.Trigger>

              <Collapsible.Panel className="results-panel">
                {topics.length > 0 && (
                  <ul className="results-topics">
                    {topics.map((topic) => (
                      <li className="results-topic" key={topic.topic}>
                        <span className="results-topic__name">{topic.topic}</span>
                        <span className="results-topic__score">
                          <span className="num">
                            {topic.correct}/{topic.answered}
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
                        <span className="results-question__index num">{index + 1}.</span>
                        <div className="results-question__body">
                          <p className="results-question__prompt">{question.prompt}</p>
                          <p className="results-question__given">
                            Ответ: {formatAnswer(submission.answers?.[question.id])}
                          </p>

                          {isCorrect ? (
                            <p className="results-question__verdict results-question__verdict--ok">
                              <Check size={16} aria-hidden="true" />
                              <span>Верно</span>
                            </p>
                          ) : isWrong ? (
                            <p className="results-question__verdict results-question__verdict--bad">
                              <X size={16} aria-hidden="true" />
                              <span>Правильный ответ: {formatAnswer(question.answer)}</span>
                            </p>
                          ) : (
                            <p className="results-question__verdict results-question__verdict--skip muted">
                              <Minus size={16} aria-hidden="true" />
                              <span>Пропущено</span>
                            </p>
                          )}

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
  );
}
