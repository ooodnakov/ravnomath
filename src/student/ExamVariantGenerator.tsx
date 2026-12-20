import { useEffect, useMemo, useState } from 'react';
import { Award, Clock, FileCheck2, Layers, LogIn, MessageSquare, Play } from 'lucide-react';
import { plural } from '../format';
import { isPlainLeftClick, navigate } from '../navigation';
import { buildChatLink } from '../platform/chat/chatFormat';
import {
  ApiError,
  fetchExamCatalog,
  generateExamVariant,
  type ExamCatalogTrack,
  type ExamKind,
  type ExamMode,
  type GenerateExamResponse,
} from '../platform/examApi';
import './exam-variants.css';

export interface ExamVariantGeneratorProps {
  onOpenAssignment?: (assignmentId: string, meta: GenerateExamResponse) => void;
  onNavigate?: (path: string) => void;
  initialExam?: ExamKind;
  className?: string;
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hours} ч` : `${hours} ч ${rem} мин`;
}

export function ExamVariantGenerator({
  onOpenAssignment,
  onNavigate,
  initialExam = 'oge',
  className = '',
}: ExamVariantGeneratorProps) {
  const [status, setStatus] = useState<'loading' | 'guest' | 'error' | 'ready'>('loading');
  const [tracks, setTracks] = useState<ExamCatalogTrack[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  const [selectedExam, setSelectedExam] = useState<ExamKind>(initialExam);
  const [selectedModes, setSelectedModes] = useState<Partial<Record<ExamKind, ExamMode>>>({});
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setErrorMessage('');

    fetchExamCatalog(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setTracks(res.exams);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          setStatus('guest');
          return;
        }
        setErrorMessage(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить каталог экзаменов. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [reloadNonce]);

  const activeTrack = useMemo(() => {
    if (tracks.length === 0) return null;
    return tracks.find((track) => track.exam === selectedExam) ?? tracks[0];
  }, [tracks, selectedExam]);

  const activeModeSpec = useMemo(() => {
    if (!activeTrack || activeTrack.modes.length === 0) return null;
    const preferred = selectedModes[activeTrack.exam] ?? activeTrack.defaultMode;
    return activeTrack.modes.find((m) => m.mode === preferred) ?? activeTrack.modes[0];
  }, [activeTrack, selectedModes]);

  const handleSelectExam = (exam: ExamKind) => {
    setSelectedExam(exam);
    setGenerateError(null);
  };

  const handleSelectMode = (exam: ExamKind, mode: ExamMode) => {
    setSelectedModes((prev) => ({ ...prev, [exam]: mode }));
    setGenerateError(null);
  };

  const handleGenerate = async () => {
    if (!activeTrack || !activeModeSpec || generating) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await generateExamVariant({
        exam: activeTrack.exam,
        mode: activeModeSpec.mode,
      });
      if (onOpenAssignment) {
        onOpenAssignment(res.assignmentId, res);
      } else {
        const target = `/assignment/${encodeURIComponent(res.assignmentId)}`;
        if (onNavigate) onNavigate(target);
        else navigate(target);
      }
    } catch (err: unknown) {
      setGenerateError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось собрать вариант. Попробуйте ещё раз.',
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleLoginClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    if (onNavigate) onNavigate('/login');
    else navigate('/login');
  };

  const rootClassName = className ? `sheet exam-gen ${className}` : 'sheet exam-gen';

  return (
    <section className={rootClassName} aria-labelledby="exam-gen-heading">
      <div className="exam-gen__header">
        <div className="exam-gen__title-wrap">
          <span className="exam-gen__eyebrow">
            <FileCheck2 size={15} aria-hidden="true" />
            <span>Тренажёр ФИПИ</span>
          </span>
          <h2 id="exam-gen-heading" className="exam-gen__title">
            Варианты ОГЭ, ЕГЭ и ВПР
          </h2>
          <p className="exam-gen__lead">
            Соберите тренировочный вариант по структуре экзамена с автопроверкой заданий с кратким
            ответом и официальной шкалой перевода баллов.
          </p>
        </div>
      </div>

      {status === 'loading' ? (
        <p className="exam-gen__status" role="status" aria-live="polite">
          Загружаем структуру экзаменов и доступные задания…
        </p>
      ) : null}

      {status === 'guest' ? (
        <div className="exam-gen__guest">
          <p className="exam-gen__guest-text">
            Войдите в аккаунт, чтобы собирать персональные варианты ОГЭ, ЕГЭ и ВПР, сохранять
            черновик и видеть разбор ответов.
          </p>
          <a href="/login" className="btn btn--secondary" onClick={handleLoginClick}>
            <LogIn size={16} aria-hidden="true" />
            <span>Войти</span>
          </a>
        </div>
      ) : null}

      {status === 'error' ? (
        <div className="notice notice--error student-error" role="alert">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="btn btn--quiet student-error__action"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            Повторить
          </button>
        </div>
      ) : null}

      {status === 'ready' && activeTrack && activeModeSpec ? (
        <>
          <div className="exam-gen__tracks" role="group" aria-label="Выбор экзамена">
            {tracks.map((track) => {
              const isActive = track.exam === activeTrack.exam;
              return (
                <button
                  key={track.exam}
                  type="button"
                  className={`exam-gen__track-btn${isActive ? ' exam-gen__track-btn--active' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => handleSelectExam(track.exam)}
                >
                  <span>{track.shortTitle}</span>
                  <span className="exam-gen__track-count num">{track.availableQuestions}</span>
                </button>
              );
            })}
          </div>

          <div className="exam-gen__panel">
            <div className="exam-gen__panel-top">
              <div className="exam-gen__panel-heading">
                <h3 className="exam-gen__panel-title">{activeTrack.title}</h3>
                <p className="exam-gen__panel-desc">{activeModeSpec.description}</p>
              </div>

              {activeTrack.modes.length > 1 ? (
                <div className="exam-gen__mode-switch" role="group" aria-label="Режим варианта">
                  {activeTrack.modes.map((modeItem) => {
                    const isModeActive = modeItem.mode === activeModeSpec.mode;
                    return (
                      <button
                        key={modeItem.mode}
                        type="button"
                        className={`exam-gen__mode-btn${
                          isModeActive ? ' exam-gen__mode-btn--active' : ''
                        }`}
                        aria-pressed={isModeActive}
                        onClick={() => handleSelectMode(activeTrack.exam, modeItem.mode)}
                      >
                        {modeItem.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div className="exam-gen__metrics">
              <div className="exam-gen__metric">
                <span className="exam-gen__metric-label">
                  <Layers size={14} aria-hidden="true" />
                  <span>Заданий в варианте</span>
                </span>
                <span className="exam-gen__metric-val num">
                  {activeModeSpec.matchedSlots} из {activeModeSpec.slotCount}
                </span>
                <span className="exam-gen__metric-sub num">
                  В банке: {activeModeSpec.availableQuestions}{' '}
                  {plural(activeModeSpec.availableQuestions, ['задача', 'задачи', 'задач'])}
                </span>
              </div>

              <div className="exam-gen__metric">
                <span className="exam-gen__metric-label">
                  <Clock size={14} aria-hidden="true" />
                  <span>Рекомендуемое время</span>
                </span>
                <span className="exam-gen__metric-val num">
                  {formatDuration(activeModeSpec.durationMinutes)}
                </span>
                <span className="exam-gen__metric-sub num">
                  {activeModeSpec.durationMinutes} мин по регламенту
                </span>
              </div>

              <div className="exam-gen__metric">
                <span className="exam-gen__metric-label">
                  <Award size={14} aria-hidden="true" />
                  <span>Первичный максимум</span>
                </span>
                <span className="exam-gen__metric-val num">
                  {activeModeSpec.maxPrimaryScore}{' '}
                  {plural(activeModeSpec.maxPrimaryScore, ['балл', 'балла', 'баллов'])}
                </span>
                <span className="exam-gen__metric-sub">
                  {activeModeSpec.autoGradableOnly
                    ? 'Автопроверка сразу после сдачи'
                    : 'Часть 1 проверяется автоматически'}
                </span>
              </div>
            </div>

            <div className="exam-gen__scale">
              <p className="exam-gen__scale-note">{activeTrack.scoringScale.note}</p>
              {activeTrack.scoringScale.gradeThresholds &&
              activeTrack.scoringScale.gradeThresholds.length > 0 ? (
                <div className="exam-gen__thresholds">
                  {activeTrack.scoringScale.gradeThresholds.map((band) => (
                    <span
                      key={band.grade}
                      className={`exam-gen__threshold-chip num${
                        band.grade >= 4 ? ' exam-gen__threshold-chip--pass' : ''
                      }`}
                    >
                      «{band.grade}»: {band.minPrimary}–{band.maxPrimary}
                    </span>
                  ))}
                </div>
              ) : activeTrack.scoringScale.kind === 'test_100' ? (
                <div className="exam-gen__thresholds">
                  <span className="exam-gen__threshold-chip num">
                    Порог аттестата: {activeTrack.scoringScale.minPassPrimary} перв. (
                    {activeTrack.scoringScale.minPassTestScore ?? 27} тест.)
                  </span>
                  {activeTrack.scoringScale.universityPassPrimary ? (
                    <span className="exam-gen__threshold-chip num">
                      Минимум вуза: {activeTrack.scoringScale.universityPassPrimary} перв. (
                      {activeTrack.scoringScale.universityPassTestScore ?? 40} тест.)
                    </span>
                  ) : null}
                  <span className="exam-gen__threshold-chip exam-gen__threshold-chip--pass num">
                    Вся часть 1: 12 перв. (70 тест.)
                  </span>
                </div>
              ) : null}
            </div>

            {generateError ? (
              <p className="notice notice--error" role="alert">
                {generateError}
              </p>
            ) : null}

            <div className="exam-gen__footer">
              {activeTrack.availableQuestions === 0 ? (
                <p className="exam-gen__availability-hint exam-gen__availability-hint--warn">
                  Для этого экзамена в банке пока нет загруженных заданий.
                </p>
              ) : activeModeSpec.matchedSlots < activeModeSpec.slotCount ? (
                <p className="exam-gen__availability-hint">
                  Будет собран сокращённый вариант из {activeModeSpec.matchedSlots}{' '}
                  {plural(activeModeSpec.matchedSlots, ['доступного задания', 'доступных заданий', 'доступных заданий'])}.
                </p>
              ) : (
                <p className="exam-gen__availability-hint">
                  Вариант создаётся персонально для вас и сразу открывается в рабочей тетради.
                </p>
              )}

              <div className="exam-gen__actions">
                {(() => {
                  const examChatHref = buildChatLink({
                    basePath: '/messages',
                    contextRef: {
                      type: 'exam_variant',
                      id: `${activeTrack.exam}:${activeModeSpec.mode}`,
                      examType: activeTrack.shortTitle,
                      title: `${activeTrack.title} · ${activeModeSpec.label}`,
                      url: `/?exam=${encodeURIComponent(activeTrack.exam)}`,
                    },
                  });
                  return (
                    <a
                      href={examChatHref}
                      className="btn btn--secondary exam-gen__chat"
                      onClick={(event) => {
                        if (!isPlainLeftClick(event)) return;
                        event.preventDefault();
                        if (onNavigate) onNavigate(examChatHref);
                        else navigate(examChatHref);
                      }}
                    >
                      <MessageSquare size={16} aria-hidden="true" />
                      <span>Обсудить в чате</span>
                    </a>
                  );
                })()}
                <button
                  type="button"
                  className="btn exam-gen__submit"
                  disabled={generating || activeTrack.availableQuestions === 0}
                  onClick={() => {
                    void handleGenerate();
                  }}
                >
                  <Play size={16} aria-hidden="true" />
                  <span>{generating ? 'Собираем вариант…' : 'Собрать вариант'}</span>
                </button>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
