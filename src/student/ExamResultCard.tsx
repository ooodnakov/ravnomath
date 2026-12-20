import { Award, CheckCircle2, Clock, Compass, Info, ShieldAlert } from 'lucide-react';
import type { HomeworkExamMeta } from '../../shared/homework/types.ts';
import { plural } from '../format';
import type { QuestionReview } from '../platform/studentTypes';
import type { QuestionResult } from '../types';
import {
  computeExamResultSummary,
  formatExamDurationHuman,
  type ExamQuestionLite,
  type ExamSlotOutcome,
} from './examResultSummary';
import './exam-variants.css';

interface ExamResultCardProps {
  examMeta: HomeworkExamMeta;
  questions: readonly ExamQuestionLite[];
  results?: Record<string, QuestionResult | undefined> | null;
  reviews?: readonly QuestionReview[];
  skippedIds?: readonly string[];
  fallbackPrimaryScore?: number | null;
  answersVisible?: boolean;
  elapsedSeconds?: number | null;
}

function slotStateLabel(slot: ExamSlotOutcome): string {
  switch (slot.state) {
    case 'correct':
      return `${slot.label}: верно (${slot.earned}/${slot.maxPoints})`;
    case 'partial':
      return `${slot.label}: частично (${slot.earned}/${slot.maxPoints})`;
    case 'wrong':
      return `${slot.label}: ошибка (0/${slot.maxPoints})`;
    case 'skipped':
      return `${slot.label}: пропущено (0/${slot.maxPoints})`;
    case 'pending':
      return `${slot.label}: ожидает проверки преподавателем`;
  }
}

function formatScoreValue(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

export function ExamResultCard({
  examMeta,
  questions,
  results = null,
  reviews = [],
  skippedIds = [],
  fallbackPrimaryScore = null,
  answersVisible = true,
  elapsedSeconds = null,
}: ExamResultCardProps) {
  const summary = computeExamResultSummary({
    examMeta,
    questions,
    results,
    reviews,
    skippedIds,
    fallbackPrimaryScore,
    answersVisible,
  });

  const { conversion } = summary;
  const isEgeProfile = summary.exam === 'ege_profile';

  let verdictPillLabel: string;
  let verdictTone: 'success' | 'warn' | 'danger' | 'neutral';

  if (summary.isPreliminary) {
    verdictPillLabel = 'Предварительно · часть 1';
    verdictTone = 'neutral';
  } else if (isEgeProfile) {
    if (summary.passedUniversity) {
      verdictPillLabel = 'Выше порога вуза';
      verdictTone = 'success';
    } else if (conversion.passed) {
      verdictPillLabel = 'Порог аттестата пройден';
      verdictTone = 'warn';
    } else {
      verdictPillLabel = 'Ниже порога аттестата';
      verdictTone = 'danger';
    }
  } else if (conversion.passed) {
    verdictPillLabel = 'Порог зачёта пройден';
    verdictTone = 'success';
  } else {
    verdictPillLabel = 'Порог зачёта не пройден';
    verdictTone = 'danger';
  }

  const heroToneClass =
    verdictTone === 'success'
      ? 'exam-result__hero--success'
      : verdictTone === 'danger'
        ? 'exam-result__hero--danger'
        : verdictTone === 'warn'
          ? 'exam-result__hero--warn'
          : '';

  const durationSec = examMeta.durationMinutes * 60;

  return (
    <section className="sheet exam-result" aria-label="Итоговый результат экзамена ФИПИ">
      <div className="exam-result__top">
        <div className="exam-result__badges">
          <span className="exam-result__kind">{summary.examLabel}</span>
          <span className="exam-result__mode">{summary.modeLabel}</span>
          {examMeta.seed ? (
            <span className="exam-result__seed meta num">Вариант {examMeta.seed}</span>
          ) : null}
        </div>
        <span className={`status-pill status-pill--${verdictTone}`}>{verdictPillLabel}</span>
      </div>

      <div className={`exam-result__hero ${heroToneClass}`.trim()}>
        <div className="exam-result__headline">
          <div className="exam-result__score-row">
            <Award size={24} aria-hidden="true" className="exam-result__award-icon" />
            {isEgeProfile ? (
              <div className="exam-result__big num">
                <span className="exam-result__big-value">{conversion.testScore ?? 0}</span>
                <span className="exam-result__big-unit">из 100 тестовых баллов</span>
              </div>
            ) : (
              <div className="exam-result__big num">
                <span className="exam-result__big-value">Оценка {conversion.grade ?? 2}</span>
                <span className="exam-result__big-unit">по шкале ФИПИ</span>
              </div>
            )}
          </div>
          <p className="exam-result__sub">
            {isEgeProfile
              ? 'Порог аттестата — 27 тестовых баллов (5 первичных), порог вуза — 40 (7 первичных).'
              : summary.exam === 'oge'
                ? 'Зачёт от 8 первичных баллов при условии не менее 2 баллов за задания по геометрии.'
                : `Шкала пересчёта: ${summary.examLabel}, максимум ${summary.maxPrimaryScore} ${plural(summary.maxPrimaryScore, ['первичный балл', 'первичных балла', 'первичных баллов'])}.`}
          </p>
        </div>

        <div className="exam-result__primary-box num">
          <span className="exam-result__primary-label">Первичный балл</span>
          <strong className="exam-result__primary-value">
            {formatScoreValue(summary.primaryScore)} из {summary.maxPrimaryScore}
          </strong>
          <span className="exam-result__primary-pct">{summary.pct}%</span>
        </div>
      </div>

      <div className="exam-result__metrics">
        <div className="exam-result__metric">
          <span className="exam-result__metric-label">Задания</span>
          <span className="exam-result__metric-value num">
            Верно: {summary.correctCount} · Ошибок: {summary.wrongCount}
            {summary.skippedCount > 0 ? ` · Пропущено: ${summary.skippedCount}` : ''}
            {summary.pendingManualCount > 0 ? ` · На проверке: ${summary.pendingManualCount}` : ''}
          </span>
        </div>

        {summary.hasGeometryBreakdown ? (
          <div
            className={`exam-result__metric ${
              summary.hasGeometryShortfall
                ? 'exam-result__metric--danger'
                : 'exam-result__metric--success'
            }`}
          >
            <span className="exam-result__metric-label">
              <Compass size={14} aria-hidden="true" />
              <span>Модуль «Геометрия» (ОГЭ)</span>
            </span>
            <span className="exam-result__metric-value num">
              {formatScoreValue(summary.geometryPrimaryScore)} из {summary.geometryMaxPrimaryScore}{' '}
              · {summary.hasGeometryShortfall ? 'нужно не менее 2' : 'порог ≥ 2 пройден'}
            </span>
          </div>
        ) : null}

        {elapsedSeconds !== null && elapsedSeconds > 0 ? (
          <div className="exam-result__metric">
            <span className="exam-result__metric-label">
              <Clock size={14} aria-hidden="true" />
              <span>Затрачено времени</span>
            </span>
            <span className="exam-result__metric-value num">
              {formatExamDurationHuman(elapsedSeconds)} из {formatExamDurationHuman(durationSec)}
            </span>
          </div>
        ) : null}
      </div>

      {summary.isPreliminary ? (
        <div className="exam-result__note exam-result__note--info" role="status">
          <Info size={16} aria-hidden="true" className="exam-result__note-icon" />
          <span>
            Показан предварительный пересчёт по автопроверяемой части. Задания с развёрнутым ответом (
            {summary.pendingManualCount}) добавятся к первичному баллу после проверки преподавателем.
          </span>
        </div>
      ) : null}

      {summary.hasGeometryShortfall ? (
        <div className="exam-result__note exam-result__note--danger" role="status">
          <ShieldAlert size={16} aria-hidden="true" className="exam-result__note-icon" />
          <span>
            Даже при достаточной сумме первичных баллов оценка на ОГЭ снижается до 2, если за блок
            геометрии набрано меньше 2 баллов.
          </span>
        </div>
      ) : null}

      {summary.nextThresholdHint && !summary.hasGeometryShortfall ? (
        <div className="exam-result__note">
          <CheckCircle2 size={16} aria-hidden="true" className="exam-result__note-icon" />
          <span>{summary.nextThresholdHint}</span>
        </div>
      ) : null}

      {summary.slotBreakdown.length > 0 ? (
        <div className="exam-result__slots" aria-label="Карта заданий варианта">
          <span className="exam-result__slots-title">Карта заданий</span>
          <div className="exam-result__slot-list">
            {summary.slotBreakdown.map((slot) => (
              <span
                key={slot.id}
                className={`exam-result__slot exam-result__slot--${slot.state} num`}
                title={slotStateLabel(slot)}
                aria-label={slotStateLabel(slot)}
              >
                <span>№{slot.slotNumber}</span>
                {slot.isGeometry ? (
                  <span className="exam-result__slot-geo" aria-hidden="true">
                    Г
                  </span>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
