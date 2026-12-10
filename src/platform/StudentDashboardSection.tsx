import { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  Calendar,
  ChevronRight,
  Target,
} from 'lucide-react';
import { ApiError } from '../api';
import {
  ActivityBarChart,
  HorizontalBarChart,
  ScoreTrendChart,
} from '../components/EditorialCharts';
import { formatDate, plural } from '../format';
import { fetchMyDashboard } from './analyticsApi';
import type { StudentDashboardData } from './analyticsApi';

export interface StudentDashboardSectionProps {
  userId: string;
  onOpenNote: (lessonId: string) => void;
  onOpenSubmission: (submissionId: string) => void;
  onNavigate: (to: string) => void;
}

export function StudentDashboardSection({
  userId,
  onOpenNote,
  onOpenSubmission,
  onNavigate,
}: StudentDashboardSectionProps) {
  const [data, setData] = useState<StudentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    fetchMyDashboard(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            err instanceof ApiError
              ? err.message
              : 'Не получилось загрузить обзор прогресса.',
          );
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [userId, reloadNonce]);

  if (loading && !data) {
    return (
      <section
        className="dash-section dash-student-wrap"
        aria-label="Обзор прогресса"
        aria-busy="true"
      >
        <span className="sr-only" role="status">
          Загружаем обзор прогресса…
        </span>
        <div className="dash-kpi-grid" aria-hidden="true">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="dash-kpi dash-kpi--skeleton">
              <span className="dash-skel dash-skel--label" />
              <span className="dash-skel dash-skel--value" />
              <span className="dash-skel dash-skel--sub" />
            </div>
          ))}
        </div>
        <div className="dash-charts-grid" aria-hidden="true">
          {[0, 1].map((idx) => (
            <div key={idx} className="sheet dash-card dash-card--skeleton">
              <span className="dash-skel dash-skel--title" />
              <span className="dash-skel dash-skel--chart" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (error && !data) {
    return (
      <section className="dash-section dash-student-wrap" aria-label="Обзор прогресса">
        <div className="notice notice--error dash-inline-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet dash-inline-error__action"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            Повторить
          </button>
        </div>
      </section>
    );
  }

  if (!data) {
    return null;
  }

  const { summary, activitySeries, scoreHistory, weakTopics, recentLessons } = data;
  const activityItems = activitySeries.map((pt) => ({
    key: pt.date,
    label: pt.label,
    primary: pt.submissions,
    secondary: pt.lessons,
  }));

  const scorePoints = scoreHistory.map((item) => ({
    id: item.submissionId,
    label: item.title,
    dateLabel: formatDate(item.submittedAt).split(' ').slice(0, 2).join(' '),
    pct: item.pct,
    detail: `${item.score} из ${item.maxScore}`,
  }));

  const topicRows = weakTopics.map((t) => ({
    id: t.topic,
    label: t.topic,
    value: t.masteryPct,
    maxValue: 100,
    rightText: `${t.masteryPct}%`,
    subText: t.dueForReview
      ? `Пора повторить · попыток: ${t.attempts}`
      : `Попыток: ${t.attempts}`,
    tone: (t.masteryPct >= 80 ? 'success' : t.masteryPct >= 55 ? 'accent' : 'warn') as
      | 'success'
      | 'accent'
      | 'warn',
  }));

  return (
    <section className="dash-section dash-student-wrap" aria-label="Обзор прогресса">
      <div className="dash-kpi-grid">
        <div className="dash-kpi">
          <span className="dash-kpi__top">
            <span>Серия занятий</span>
            <Calendar size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value num">
            {summary.streakDays} {plural(summary.streakDays, ['день', 'дня', 'дней'])}
          </span>
          <span className="dash-kpi__sub num">
            Активных дней за 2 недели: {summary.activeDays14} из 14
          </span>
        </div>

        <button
          type="button"
          className="dash-kpi dash-kpi--interactive"
          onClick={() => onNavigate('/courses')}
        >
          <span className="dash-kpi__top">
            <span>Уроки и курсы</span>
            <BookOpen size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value num">{summary.completedLessons}</span>
          <span className="dash-kpi__sub num">
            {summary.totalEnrolledCourses > 0
              ? `Курсов в работе: ${summary.totalEnrolledCourses}`
              : 'Запишитесь на курс своего класса'}
          </span>
        </button>

        <div className="dash-kpi">
          <span className="dash-kpi__top">
            <span>Средний результат</span>
            <Award size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value dash-kpi__value--accent num">
            {summary.avgScorePct !== null ? `${summary.avgScorePct}%` : '—'}
          </span>
          <span className="dash-kpi__sub num">
            Проверено работ: {summary.reviewedCount}
            {summary.pendingCount > 0 ? ` · на проверке: ${summary.pendingCount}` : ''}
          </span>
        </div>

        <button
          type="button"
          className="dash-kpi dash-kpi--interactive"
          onClick={() => onNavigate('/mastery')}
        >
          <span className="dash-kpi__top">
            <span>Освоение тем</span>
            <Target size={16} aria-hidden="true" />
          </span>
          <span
            className={`dash-kpi__value num${
              summary.dueTopicsCount > 0 ? ' dash-kpi__value--warn' : ''
            }`}
          >
            {summary.avgMasteryPct !== null ? `${summary.avgMasteryPct}%` : '—'}
          </span>
          <span className="dash-kpi__sub num">
            {summary.dueTopicsCount > 0
              ? `К повторению: ${summary.dueTopicsCount}`
              : summary.trackedTopicsCount > 0
                ? `Тем в статистике: ${summary.trackedTopicsCount}`
                : 'Решите задания, чтобы увидеть прогресс'}
          </span>
        </button>
      </div>

      <div className="dash-charts-grid">
        <div className="sheet dash-card">
          <div className="dash-card__head">
            <h2 className="dash-card__title">Активность за 14 дней</h2>
          </div>
          <ActivityBarChart
            items={activityItems}
            primaryLabel="Сдачи работ"
            secondaryLabel="Уроки"
            emptyText="Решите задание или отметьте урок пройденным — график заполнится автоматически."
            ariaLabel="График активности ученика за последние 14 дней"
          />
        </div>

        <div className="sheet dash-card">
          {scorePoints.length >= 2 ? (
            <>
              <div className="dash-card__head">
                <h2 className="dash-card__title">Динамика оценок</h2>
              </div>
              <ScoreTrendChart
                points={scorePoints}
                onSelectPoint={onOpenSubmission}
                ariaLabel="График динамики результатов по проверенным работам"
              />
            </>
          ) : topicRows.length > 0 ? (
            <>
              <div className="dash-card__head">
                <h2 className="dash-card__title">Темы для повторения</h2>
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={() => onNavigate('/mastery')}
                >
                  Все темы
                </button>
              </div>
              <HorizontalBarChart rows={topicRows} />
            </>
          ) : (
            <>
              <div className="dash-card__head">
                <h2 className="dash-card__title">Недавние уроки</h2>
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={() => onNavigate('/notes')}
                >
                  Все уроки
                </button>
              </div>
              {recentLessons.length > 0 ? (
                <ul className="dash-attention-list">
                  {recentLessons.map((lesson) => (
                    <li key={lesson.id} className="dash-attention-row">
                      <div className="dash-attention-row__main">
                        <span className="dash-attention-row__name">{lesson.title}</span>
                        {lesson.topic ? <span className="meta">{lesson.topic}</span> : null}
                      </div>
                      <button
                        type="button"
                        className="btn btn--quiet"
                        onClick={() => onOpenNote(lesson.id)}
                      >
                        <span>Открыть</span>
                        <ChevronRight size={15} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ed-chart__empty">
                  <p className="meta">
                    После проверки первых работ здесь появится график результатов.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
