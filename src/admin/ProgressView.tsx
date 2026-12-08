import { useMemo } from 'react';
import { formatDateTime, topicOf } from '../format';
import { flattenQuestions } from '../questions';
import type { AdminSubmission } from '../types';
import './results.css';

interface Attempt {
  submissionId: string;
  createdAt: string;
  correct: number;
  answered: number;
}

interface TopicProgress {
  topic: string;
  correct: number;
  answered: number;
  attempts: Attempt[];
}

type TrendKind = 'up' | 'down' | 'flat' | 'none';

interface Trend {
  label: string;
  kind: TrendKind;
}

function timeOf(iso: string): number {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
}

function oldestFirst(a: AdminSubmission, b: AdminSubmission): number {
  const delta = timeOf(a.created_at) - timeOf(b.created_at);
  return delta !== 0 ? delta : a.id.localeCompare(b.id);
}

function trendOf(attempts: Attempt[]): Trend {
  if (attempts.length < 2) return { label: '—', kind: 'none' };

  const previous = attempts[attempts.length - 2];
  const last = attempts[attempts.length - 1];
  const previousRate = previous.correct / previous.answered;
  const lastRate = last.correct / last.answered;
  const delta = Math.round((lastRate - previousRate) * 100);

  if (delta > 0) return { label: `+${delta} п.п.`, kind: 'up' };
  if (delta < 0) return { label: `−${Math.abs(delta)} п.п.`, kind: 'down' };
  return { label: '0 п.п.', kind: 'flat' };
}

function collectProgress(submissions: AdminSubmission[]): TopicProgress[] {
  const byTopic = new Map<string, TopicProgress>();

  for (const submission of [...submissions].sort(oldestFirst)) {
    const perTopic = new Map<string, { correct: number; answered: number }>();

    for (const question of flattenQuestions(submission.data.questions)) {
      const topic = topicOf(question);
      const stat = perTopic.get(topic) ?? { correct: 0, answered: 0 };
      const result = submission.results?.[question.id];

      if (typeof result === 'boolean') {
        stat.answered += 1;
        if (result) stat.correct += 1;
      }

      perTopic.set(topic, stat);
    }

    for (const [topic, stat] of perTopic) {
      const row = byTopic.get(topic) ?? {
        topic,
        correct: 0,
        answered: 0,
        attempts: [],
      };
      row.correct += stat.correct;
      row.answered += stat.answered;
      if (stat.answered > 0) {
        row.attempts.push({
          submissionId: submission.id,
          createdAt: submission.created_at,
          correct: stat.correct,
          answered: stat.answered,
        });
      }
      byTopic.set(topic, row);
    }
  }

  return [...byTopic.values()].sort((a, b) => a.topic.localeCompare(b.topic, 'ru'));
}

export function ProgressView({ submissions }: { submissions: AdminSubmission[] }) {
  const rows = useMemo(() => collectProgress(submissions), [submissions]);

  if (rows.length === 0) {
    return <p className="progress-empty muted">Пока нет данных по темам.</p>;
  }

  return (
    <div className="sheet progress-table">
      <div className="progress-head">
        <span>Тема</span>
        <span>Верно</span>
        <span>История</span>
        <span>Динамика</span>
      </div>

      <ul className="progress-list">
        {rows.map((row) => {
          const trend = trendOf(row.attempts);

          return (
            <li className="progress-row" key={row.topic}>
              <span className="progress-row__name">{row.topic}</span>
              <span className="progress-row__total num">
                <span className="progress-row__mobile-label">Верно: </span>
                {row.correct}/{row.answered}
              </span>
              <span className="progress-history">
                {row.attempts.map((attempt, index) => (
                  <span
                    className={
                      index === row.attempts.length - 1
                        ? 'progress-chip progress-chip--last num'
                        : 'progress-chip num'
                    }
                    key={attempt.submissionId}
                    title={formatDateTime(attempt.createdAt)}
                  >
                    {attempt.correct}/{attempt.answered}
                  </span>
                ))}
              </span>
              <span className={`progress-trend progress-trend--${trend.kind} num`}>
                {trend.label}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
