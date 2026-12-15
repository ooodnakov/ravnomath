import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { BookOpen, Play, RefreshCw } from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, plural } from '../format';
import { isPlainLeftClick } from '../navigation';
import type { Note } from '../types';
import { generatePractice } from './practiceApi';
import { fetchMyMastery } from './studentApi';
import type { PlatformUser, TopicMastery } from './studentTypes';

export interface MasteryViewProps {
  user: PlatformUser | null;
  notes: Note[];
  onOpenNote: (noteId: string) => void;
  onNavigate: (to: string) => void;
  onOpenAssignment?: (assignmentId: string) => void;
}

function attemptCountLabel(count: number): string {
  return `${count} ${plural(count, ['задание', 'задания', 'заданий'])}`;
}

export function MasteryView({
  user,
  notes,
  onOpenNote,
  onNavigate,
  onOpenAssignment,
}: MasteryViewProps) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [topics, setTopics] = useState<TopicMastery[]>([]);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [generatingKey, setGeneratingKey] = useState<string | null>(null);
  const [practiceError, setPracticeError] = useState('');

  useEffect(() => {
    if (!user) {
      setStatus('ready');
      setTopics([]);
      return;
    }

    const controller = new AbortController();
    setStatus('loading');
    setError('');

    fetchMyMastery(controller.signal)
      .then((res) => {
        setTopics(res.topics);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить статистику по темам. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [user, reloadToken]);

  const dueTopics = useMemo(
    () =>
      topics
        .filter((t) => t.dueForReview)
        .sort((a, b) => a.masteryScore - b.masteryScore),
    [topics],
  );

  const otherTopics = useMemo(
    () =>
      topics
        .filter((t) => !t.dueForReview)
        .sort((a, b) => a.masteryScore - b.masteryScore),
    [topics],
  );

  const findNoteForTopic = (topic: string): Note | null => {
    const target = topic.trim().toLowerCase();
    return (
      notes.find((note) => note.topic.trim().toLowerCase() === target) ??
      notes.find((note) => note.title.toLowerCase().includes(target)) ??
      null
    );
  };

  const handleOpenTopicNotes = (topic: string) => {
    const matched = findNoteForTopic(topic);
    if (matched) {
      onOpenNote(matched.id);
      return;
    }
    onNavigate(`/notes?topic=${encodeURIComponent(topic)}`);
  };

  const handleStartPractice = async (topic?: string) => {
    if (generatingKey !== null) return;
    const key = topic ?? '__weak__';
    setGeneratingKey(key);
    setPracticeError('');

    try {
      const res = await generatePractice({
        ...(topic ? { topics: [topic] } : {}),
        count: 5,
      });
      if (onOpenAssignment) {
        onOpenAssignment(res.assignmentId);
      } else {
        onNavigate(`/assignment/${res.assignmentId}`);
      }
    } catch (err: unknown) {
      setPracticeError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось подобрать задания. Попробуйте ещё раз.',
      );
      setGeneratingKey(null);
    }
  };

  const handleNavClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  if (!user) {
    return (
      <div className="page page-enter student-catalog--embedded">
        <div className="wrap">
          <header className="student-intro">
            <h1>Прогресс по темам</h1>
            <p className="student-lead">
              Войдите в аккаунт, чтобы отслеживать освоение тем и напоминания о повторении.
            </p>
          </header>
          <div className="sheet plan-guest">
            <p className="student-empty__title">Личная карта знаний</p>
            <p className="meta">
              Система оценивает прочность знаний по темам и подсказывает, что пора освежить.
            </p>
            <div className="plan-guest__actions">
              <a href="/login" className="btn" onClick={handleNavClick('/login')}>
                Войти
              </a>
              <a
                href="/notes"
                className="btn btn--secondary"
                onClick={handleNavClick('/notes')}
              >
                Открыть уроки
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const ctaSubtitle =
    dueTopics.length > 0
      ? `Подборка из 5 заданий по темам для повторения: ${dueTopics
          .slice(0, 3)
          .map((item) => item.topic)
          .join(', ')}.`
      : topics.length > 0
        ? 'Подборка из 5 заданий по темам с наименьшим уровнем освоения.'
        : 'Диагностическая подборка из 5 заданий по основным темам курса.';

  return (
    <div className="page page-enter student-catalog--embedded">
      <div className="wrap">
        <header className="student-intro">
          <h1>Прогресс по темам</h1>
          <p className="student-lead">
            Освоение материала по результатам сданных и проверенных заданий.
          </p>
        </header>

        {status === 'loading' ? (
          <p className="notice" role="status" aria-live="polite">
            Загружаем статистику…
          </p>
        ) : status === 'error' ? (
          <div className="notice notice--error student-error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="btn btn--quiet student-error__action"
              onClick={() => setReloadToken((t) => t + 1)}
            >
              Повторить
            </button>
          </div>
        ) : (
          <div className="mastery-sections">
            <section className="sheet mastery-cta" aria-label="Быстрая тренировка">
              <div className="mastery-cta__copy">
                <h2 className="mastery-cta__title">Потренировать слабые темы</h2>
                <p className="meta">{ctaSubtitle}</p>
              </div>
              <button
                type="button"
                className="btn mastery-cta__btn"
                disabled={generatingKey !== null}
                onClick={() => handleStartPractice()}
              >
                <Play size={16} aria-hidden="true" />
                <span>
                  {generatingKey === '__weak__'
                    ? 'Подбираем задания…'
                    : 'Начать тренировку'}
                </span>
              </button>
            </section>

            {practiceError ? (
              <div className="notice notice--error" role="alert">
                {practiceError}
              </div>
            ) : null}

            {topics.length === 0 ? (
              <div className="sheet student-empty">
                <p className="student-empty__title">Пока нет данных по темам</p>
                <p className="meta">
                  Пройдите быструю тренировку выше, изучите уроки или решите задания — после
                  проверки здесь появится карта освоения тем.
                </p>
                <div className="plan-guest__actions">
                  <a
                    href="/notes"
                    className="btn btn--secondary"
                    onClick={handleNavClick('/notes')}
                  >
                    Открыть уроки
                  </a>
                  <a
                    href="/"
                    className="btn btn--secondary"
                    onClick={handleNavClick('/')}
                  >
                    Открыть задания
                  </a>
                  <a
                    href="/plan"
                    className="btn btn--quiet"
                    onClick={handleNavClick('/plan')}
                  >
                    К учебному плану
                  </a>
                </div>
              </div>
            ) : (
              <>
                {dueTopics.length > 0 ? (
                  <section className="plan-group" aria-label="Пора повторить">
                    <header className="plan-group__head">
                      <h2 className="plan-group__title">Пора повторить</h2>
                      <span className="plan-group__rule" aria-hidden="true" />
                      <span className="plan-group__count num">{dueTopics.length}</span>
                    </header>
                    <div className="sheet mastery-due-list">
                      {dueTopics.map((item) => {
                        const score = Math.max(0, Math.min(100, Math.round(item.masteryScore)));
                        const accuracyPct = Math.round(
                          item.accuracy <= 1 ? item.accuracy * 100 : item.accuracy,
                        );
                        const matchedNote = findNoteForTopic(item.topic);
                        const isBusy = generatingKey === item.topic;
                        return (
                          <div key={item.topic} className="mastery-due-row">
                            <div className="mastery-due-row__info">
                              <div className="mastery-due-row__head">
                                <RefreshCw
                                  size={15}
                                  className="mastery-due-row__icon"
                                  aria-hidden="true"
                                />
                                <span className="mastery-due-row__topic">{item.topic}</span>
                                <span className="mastery-score-tag num">{score}%</span>
                              </div>
                              <div className="mastery-bar mastery-bar--due" aria-hidden="true">
                                <div
                                  className="mastery-bar__fill mastery-bar__fill--warn"
                                  style={{ width: `${score}%` }}
                                />
                              </div>
                              <p className="meta num">
                                Точность {accuracyPct}% · {attemptCountLabel(item.attempts)}
                              </p>
                            </div>
                            <div className="mastery-due-row__actions">
                              <button
                                type="button"
                                className="btn btn--secondary mastery-due-row__btn"
                                disabled={generatingKey !== null}
                                onClick={() => handleStartPractice(item.topic)}
                              >
                                <RefreshCw size={15} aria-hidden="true" />
                                <span>{isBusy ? 'Создаём…' : 'Повторить'}</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn--quiet mastery-due-row__btn"
                                onClick={() => handleOpenTopicNotes(item.topic)}
                              >
                                <BookOpen size={16} aria-hidden="true" />
                                <span>{matchedNote ? 'Открыть урок' : 'К урокам'}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                {otherTopics.length > 0 ? (
                  <section
                    className="plan-group"
                    aria-label={dueTopics.length > 0 ? 'Остальные темы' : 'Все темы'}
                  >
                    <header className="plan-group__head">
                      <h2 className="plan-group__title">
                        {dueTopics.length > 0 ? 'Остальные темы' : 'Все темы'}
                      </h2>
                      <span className="plan-group__rule" aria-hidden="true" />
                      <span className="plan-group__count num">{otherTopics.length}</span>
                    </header>
                    <div className="sheet mastery-list">
                      {otherTopics.map((item) => {
                        const score = Math.max(0, Math.min(100, Math.round(item.masteryScore)));
                        const accuracyPct = Math.round(
                          item.accuracy <= 1 ? item.accuracy * 100 : item.accuracy,
                        );
                        const strong = score >= 80;
                        const nextDate = item.nextReviewAt ? formatDate(item.nextReviewAt) : '';
                        const isBusy = generatingKey === item.topic;

                        return (
                          <div key={item.topic} className="mastery-row">
                            <div className="mastery-row__top">
                              <div className="mastery-row__name-wrap">
                                <span className="mastery-row__topic">{item.topic}</span>
                              </div>
                              <div className="mastery-row__right">
                                <span className="mastery-row__score num">{score}%</span>
                                <button
                                  type="button"
                                  className="btn btn--quiet mastery-row__repeat"
                                  disabled={generatingKey !== null}
                                  onClick={() => handleStartPractice(item.topic)}
                                >
                                  <RefreshCw size={14} aria-hidden="true" />
                                  <span>{isBusy ? 'Создаём…' : 'Повторить'}</span>
                                </button>
                              </div>
                            </div>
                            <div className="mastery-bar" aria-hidden="true">
                              <div
                                className={`mastery-bar__fill${strong ? ' mastery-bar__fill--strong' : ''}`}
                                style={{ width: `${score}%` }}
                              />
                            </div>
                            <div className="mastery-row__meta meta num">
                              <span>
                                Точность {accuracyPct}% · {attemptCountLabel(item.attempts)}
                              </span>
                              {nextDate ? <span>Повторение {nextDate}</span> : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
