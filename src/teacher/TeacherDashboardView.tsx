import { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  ClipboardCheck,
  FileCheck2,
  MessageSquare,
  Users,
} from 'lucide-react';
import { ApiError } from '../api';
import {
  ActivityBarChart,
  DonutMetricChart,
  HorizontalBarChart,
} from '../components/EditorialCharts';
import { fetchTeacherAnalytics } from '../platform/analyticsApi';
import type { TeacherAnalyticsData } from '../platform/analyticsApi';

export interface TeacherDashboardViewProps {
  isAdmin: boolean;
  refreshToken: number;
  onOpenQueue: () => void;
  onOpenMessages: (peerId?: string) => void;
  onOpenStudent: (studentId: string) => void;
  onOpenCourses: () => void;
}

type PeriodDays = 7 | 30 | 90;
type ActivitySeriesMode = 'learning' | 'messages' | 'users';
type GradeChartMode = 'notes' | 'bank';

export function TeacherDashboardView({
  isAdmin,
  refreshToken,
  onOpenQueue,
  onOpenMessages,
  onOpenStudent,
  onOpenCourses,
}: TeacherDashboardViewProps) {
  const [days, setDays] = useState<PeriodDays>(30);
  const [activityMode, setActivityMode] = useState<ActivitySeriesMode>('learning');
  const [gradeMode, setGradeMode] = useState<GradeChartMode>('notes');
  const [data, setData] = useState<TeacherAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    fetchTeacherAnalytics(days, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить статистику. Попробуйте ещё раз.',
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [days, refreshToken, reloadNonce]);

  if (loading && !data) {
    return (
      <p className="muted teacher-status-note" role="status">
        Загружаем аналитику…
      </p>
    );
  }

  if (error && !data) {
    return (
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
    );
  }

  if (!data) return null;

  const {
    kpis,
    dailyActivity,
    scoreDistribution,
    submissionBreakdown,
    topTopics,
    studentsNeedingAttention,
    contentByGrade,
  } = data;

  const activityItems = dailyActivity.map((pt) => {
    if (activityMode === 'messages') {
      return { key: pt.date, label: pt.label, primary: pt.messages };
    }
    if (activityMode === 'users') {
      return { key: pt.date, label: pt.label, primary: pt.newUsers };
    }
    return {
      key: pt.date,
      label: pt.label,
      primary: pt.submissions,
      secondary: pt.lessons,
    };
  });

  const maxBucket = Math.max(1, ...scoreDistribution.map((b) => b.count));
  const scoreBucketRows = scoreDistribution.map((b) => ({
    id: b.label,
    label: b.label,
    value: b.count,
    maxValue: maxBucket,
    rightText: String(b.count),
    tone: b.tone,
  }));

  const topicRows = topTopics.map((t) => ({
    id: t.topic,
    label: t.topic,
    value: t.avgMasteryPct,
    maxValue: 100,
    rightText: `${t.avgMasteryPct}%`,
    subText: `Попыток: ${t.attempts} · учеников: ${t.studentCount}`,
    tone: (t.avgMasteryPct >= 80 ? 'success' : t.avgMasteryPct >= 60 ? 'accent' : 'warn') as
      | 'success'
      | 'accent'
      | 'warn',
  }));

  const gradeItems = contentByGrade.map((g) =>
    gradeMode === 'notes'
      ? { key: String(g.grade), label: g.label, primary: g.notesCount }
      : {
          key: String(g.grade),
          label: g.label,
          primary: g.verifiedBankCount,
          secondary: Math.max(0, g.bankCount - g.verifiedBankCount),
        },
  );

  const displayedDays = data.days;
  const periodLabel =
    displayedDays === 7 ? 'за 7 дней' : displayedDays === 90 ? 'за 90 дней' : 'за 30 дней';

  return (
    <div className="dash-section" aria-busy={loading}>
      <div className="dash-head">
        <div>
          <h2 className="dash-head__title">
            {isAdmin ? 'Обзор платформы' : 'Обзор преподавателя'}
          </h2>
          <p className="dash-head__sub">
            {isAdmin
              ? `Сводка по всем ученикам, проверкам, чату и банку заданий ${periodLabel}`
              : `Сводка по вашим ученикам, работам и урокам ${periodLabel}`}
            {loading ? (
              <span className="dash-head__status" role="status">
                {' '}
                · Обновляем…
              </span>
            ) : null}
          </p>
        </div>

        <div className="dash-period-group" role="group" aria-label="Период статистики">
          {([7, 30, 90] as const).map((val) => (
            <button
              key={val}
              type="button"
              className="dash-period-btn num"
              aria-pressed={days === val}
              onClick={() => setDays(val)}
            >
              {val} дней
            </button>
          ))}
        </div>
      </div>

      {error ? (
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
      ) : null}

      <div className="dash-kpi-grid dash-kpi-grid--3">
        <div className="dash-kpi">
          <span className="dash-kpi__top">
            <span>Активные ученики</span>
            <Users size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value num">
            {kpis.activeStudentsInPeriod}{' '}
            <span className="meta">/ {kpis.totalStudents}</span>
          </span>
          <span className="dash-kpi__sub num">
            {isAdmin
              ? `Преподавателей: ${kpis.totalTeachers} · записей на курсы: ${kpis.totalEnrollments}`
              : `Всего привязанных учеников: ${kpis.totalStudents}`}
          </span>
        </div>

        <button
          type="button"
          className="dash-kpi dash-kpi--interactive"
          onClick={onOpenQueue}
        >
          <span className="dash-kpi__top">
            <span>Очередь проверки</span>
            <ClipboardCheck size={16} aria-hidden="true" />
          </span>
          <span
            className={`dash-kpi__value num${
              kpis.pendingReviewCount > 0 ? ' dash-kpi__value--warn' : ''
            }`}
          >
            {kpis.pendingReviewCount}
          </span>
          <span className="dash-kpi__sub num">
            На доработке: {kpis.needsRevisionCount} · открыть очередь
          </span>
        </button>

        <div className="dash-kpi">
          <span className="dash-kpi__top">
            <span>Сдано работ</span>
            <FileCheck2 size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value num">{kpis.submissionsInPeriod}</span>
          <span className="dash-kpi__sub num">
            Всего за всё время: {kpis.submissionsTotal}
          </span>
        </div>

        <div className="dash-kpi">
          <span className="dash-kpi__top">
            <span>Средний результат</span>
            <Award size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value dash-kpi__value--accent num">
            {kpis.avgScorePct !== null ? `${kpis.avgScorePct}%` : '—'}
          </span>
          <span className="dash-kpi__sub num">
            Авто-тестов: {submissionBreakdown.autoGraded} · с проверкой:{' '}
            {submissionBreakdown.manualGraded}
          </span>
        </div>

        <button
          type="button"
          className="dash-kpi dash-kpi--interactive"
          onClick={onOpenCourses}
        >
          <span className="dash-kpi__top">
            <span>Уроки и база</span>
            <BookOpen size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value num">{kpis.lessonsCompletedInPeriod}</span>
          <span className="dash-kpi__sub num">
            Пройдено {periodLabel} · всего уроков: {kpis.totalNotes}, банк: {kpis.totalBankItems}
          </span>
        </button>

        <button
          type="button"
          className="dash-kpi dash-kpi--interactive"
          onClick={() => onOpenMessages()}
        >
          <span className="dash-kpi__top">
            <span>Сообщения в чате</span>
            <MessageSquare size={16} aria-hidden="true" />
          </span>
          <span className="dash-kpi__value num">{kpis.chatMessagesInPeriod}</span>
          <span className="dash-kpi__sub num">
            Непрочитанных у вас: {kpis.unreadMessages}
          </span>
        </button>
      </div>

      <div className="dash-charts-grid">
        <div className="sheet dash-card">
          <div className="dash-card__head">
            <h3 className="dash-card__title">Активность по дням</h3>
            <div className="dash-card__tabs" role="group" aria-label="Метрика графика">
              <button
                type="button"
                className="dash-chip-btn"
                aria-pressed={activityMode === 'learning'}
                onClick={() => setActivityMode('learning')}
              >
                Работы и уроки
              </button>
              <button
                type="button"
                className="dash-chip-btn"
                aria-pressed={activityMode === 'messages'}
                onClick={() => setActivityMode('messages')}
              >
                Чат
              </button>
              {isAdmin ? (
                <button
                  type="button"
                  className="dash-chip-btn"
                  aria-pressed={activityMode === 'users'}
                  onClick={() => setActivityMode('users')}
                >
                  Регистрации
                </button>
              ) : null}
            </div>
          </div>

          <ActivityBarChart
            items={activityItems}
            primaryLabel={
              activityMode === 'messages'
                ? 'Сообщения'
                : activityMode === 'users'
                  ? 'Новые ученики'
                  : 'Сдачи работ'
            }
            secondaryLabel={activityMode === 'learning' ? 'Уроки' : undefined}
            ariaLabel="График дневной активности"
          />
        </div>

        <div className="sheet dash-card">
          <div className="dash-card__head">
            <h3 className="dash-card__title">Статусы и оценки работ</h3>
          </div>
          <DonutMetricChart
            centerValue={kpis.avgScorePct !== null ? `${kpis.avgScorePct}%` : '—'}
            centerCaption="средний балл"
            ariaLabel="Распределение статусов сданных работ"
            segments={[
              { label: 'Проверено', value: submissionBreakdown.reviewed, tone: 'success' },
              { label: 'Ждут проверки', value: submissionBreakdown.pending, tone: 'accent' },
              { label: 'На доработке', value: submissionBreakdown.needsRevision, tone: 'warn' },
            ]}
          />
          <HorizontalBarChart
            rows={scoreBucketRows}
            emptyText="Проверенных работ с баллами пока нет."
          />
        </div>

        <div className="sheet dash-card">
          <div className="dash-card__head">
            <h3 className="dash-card__title">Покрытие программы по классам</h3>
            <div className="dash-card__tabs" role="group" aria-label="Срез контента">
              <button
                type="button"
                className="dash-chip-btn"
                aria-pressed={gradeMode === 'notes'}
                onClick={() => setGradeMode('notes')}
              >
                Уроки ({kpis.totalNotes})
              </button>
              <button
                type="button"
                className="dash-chip-btn"
                aria-pressed={gradeMode === 'bank'}
                onClick={() => setGradeMode('bank')}
              >
                Банк ({kpis.totalBankItems})
              </button>
            </div>
          </div>

          <ActivityBarChart
            items={gradeItems}
            primaryLabel={gradeMode === 'notes' ? 'Уроков' : 'Проверено задач'}
            secondaryLabel={gradeMode === 'bank' ? 'Остальные задачи' : undefined}
            emptyText={
              gradeMode === 'notes'
                ? 'Уроков по классам пока нет.'
                : 'Заданий по классам пока нет.'
            }
            ariaLabel="Распределение уроков и банка заданий по 5–11 классам"
          />
        </div>

        <div className="sheet dash-card">
          <div className="dash-card__head">
            <h3 className="dash-card__title">Освоение тем учениками</h3>
          </div>
          <HorizontalBarChart
            rows={topicRows}
            emptyText="Статистика по темам появится после первых решённых заданий."
          />
        </div>
      </div>

      {studentsNeedingAttention.length > 0 ? (
        <section className="sheet dash-card" aria-label="Ученики, требующие внимания">
          <div className="dash-card__head">
            <h3 className="dash-card__title">Требуют внимания</h3>
            <span className="meta num">{studentsNeedingAttention.length}</span>
          </div>
          <ul className="dash-attention-list">
            {studentsNeedingAttention.map((st) => (
              <li key={st.id} className="dash-attention-row">
                <div className="dash-attention-row__main">
                  <span className="dash-attention-row__name">
                    {st.fullName}
                    {st.grade ? <span className="meta"> · {st.grade}</span> : null}
                  </span>
                  <div className="dash-attention-row__pills">
                    {st.pendingCount > 0 ? (
                      <span className="teacher-pill num">На проверке: {st.pendingCount}</span>
                    ) : null}
                    {st.revisionCount > 0 ? (
                      <span className="teacher-pill num">Доработка: {st.revisionCount}</span>
                    ) : null}
                    {st.avgMasteryPct !== null ? (
                      <span className="meta num">Освоение: {st.avgMasteryPct}%</span>
                    ) : null}
                  </div>
                </div>
                <div className="dash-attention-row__actions">
                  <button
                    type="button"
                    className="btn btn--quiet teacher-btn-sm"
                    onClick={() => onOpenMessages(st.id)}
                  >
                    Написать
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary teacher-btn-sm"
                    onClick={() => onOpenStudent(st.id)}
                  >
                    Открыть
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
