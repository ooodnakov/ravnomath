import { useEffect, useState } from 'react';
import { Clock, Pause, Play, RotateCcw } from 'lucide-react';
import type { HomeworkExamMeta } from '../../shared/homework/types.ts';
import { EXAM_KIND_LABELS } from '../../shared/homework/examLabels.ts';
import {
  EXAM_MODE_LABELS,
  computeElapsedSeconds,
  formatExamDurationHuman,
  formatExamTimer,
  readExamTimerState,
  writeExamTimerState,
  type ExamTimerState,
} from './examResultSummary';
import './exam-variants.css';

interface ExamTimerBarProps {
  scopeId: string;
  examMeta: HomeworkExamMeta;
}

function initTimerState(scopeId: string): ExamTimerState {
  const existing = readExamTimerState(scopeId);
  if (existing) {
    if (!existing.paused && existing.runningSinceMs === null) {
      const next: ExamTimerState = {
        elapsedBeforePauseSec: existing.elapsedBeforePauseSec,
        runningSinceMs: Date.now(),
        paused: false,
      };
      writeExamTimerState(scopeId, next);
      return next;
    }
    return existing;
  }
  const initial: ExamTimerState = {
    elapsedBeforePauseSec: 0,
    runningSinceMs: Date.now(),
    paused: false,
  };
  writeExamTimerState(scopeId, initial);
  return initial;
}

export function ExamTimerBar({ scopeId, examMeta }: ExamTimerBarProps) {
  const durationSec = Math.max(60, examMeta.durationMinutes * 60);
  const [timerState, setTimerState] = useState<ExamTimerState>(() => initTimerState(scopeId));
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const restored = initTimerState(scopeId);
    setTimerState(restored);
    setNowMs(Date.now());
  }, [scopeId]);

  useEffect(() => {
    if (timerState.paused) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerState.paused]);

  const elapsedSec = computeElapsedSeconds(timerState, nowMs);
  const remainingSec = durationSec - elapsedSec;
  const isOvertime = remainingSec < 0;
  const isLowTime = !isOvertime && remainingSec <= 600;
  const overtimeSec = isOvertime ? Math.abs(remainingSec) : 0;

  const handleTogglePause = () => {
    const now = Date.now();
    setNowMs(now);
    setTimerState((prev) => {
      const next: ExamTimerState = prev.paused
        ? {
            elapsedBeforePauseSec: prev.elapsedBeforePauseSec,
            runningSinceMs: now,
            paused: false,
          }
        : {
            elapsedBeforePauseSec: computeElapsedSeconds(prev, now),
            runningSinceMs: null,
            paused: true,
          };
      writeExamTimerState(scopeId, next);
      return next;
    });
  };

  const handleReset = () => {
    const now = Date.now();
    setNowMs(now);
    const next: ExamTimerState = {
      elapsedBeforePauseSec: 0,
      runningSinceMs: now,
      paused: false,
    };
    writeExamTimerState(scopeId, next);
    setTimerState(next);
  };

  const toneClass = isOvertime
    ? 'exam-timer--overtime'
    : isLowTime
      ? 'exam-timer--warn'
      : timerState.paused
        ? 'exam-timer--paused'
        : '';

  return (
    <section className={`exam-timer ${toneClass}`.trim()} aria-label="Таймер экзамена">
      <div className="exam-timer__info">
        <div className="exam-timer__badges">
          <span className="exam-timer__badge">{EXAM_KIND_LABELS[examMeta.exam]}</span>
          <span className="exam-timer__mode">{EXAM_MODE_LABELS[examMeta.mode]}</span>
          <span className="exam-timer__limit meta num">
            Регламент: {formatExamDurationHuman(durationSec)}
          </span>
        </div>
        <div className="exam-timer__readout">
          <Clock size={16} aria-hidden="true" className="exam-timer__icon" />
          {isOvertime ? (
            <span className="exam-timer__clock num" role="status">
              Время вышло · +{formatExamTimer(overtimeSec)}
            </span>
          ) : (
            <span className="exam-timer__clock num">
              Осталось {formatExamTimer(remainingSec)}
            </span>
          )}
          {timerState.paused ? <span className="exam-timer__state">На паузе</span> : null}
          {!timerState.paused && isLowTime ? (
            <span className="exam-timer__state">Менее 10 минут</span>
          ) : null}
        </div>
      </div>

      <div className="exam-timer__controls">
        <button
          type="button"
          className="btn btn--quiet exam-timer__btn"
          onClick={handleTogglePause}
          aria-pressed={timerState.paused}
        >
          {timerState.paused ? (
            <>
              <Play size={15} aria-hidden="true" />
              <span>Продолжить</span>
            </>
          ) : (
            <>
              <Pause size={15} aria-hidden="true" />
              <span>Пауза</span>
            </>
          )}
        </button>
        <button
          type="button"
          className="btn btn--quiet exam-timer__btn"
          onClick={handleReset}
          aria-label="Сбросить таймер экзамена"
        >
          <RotateCcw size={15} aria-hidden="true" />
          <span>Сбросить</span>
        </button>
      </div>
    </section>
  );
}
