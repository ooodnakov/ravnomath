import { useCallback, useEffect, useMemo, useState } from 'react';
import { Toast } from '@base-ui/react/toast';
import { Cpu, ExternalLink, RefreshCw, RotateCcw } from 'lucide-react';
import { ApiError } from '../api';
import { formatDateTime, plural } from '../format';
import { fetchOcrStatus, rerunSubmissionOcr } from './teacherApi';
import type {
  OcrDashboardStatus,
  OcrRecentRun,
  OcrRunStatus,
  OcrWorkerSnapshot,
  OcrWorkerState,
} from './teacherTypes';

type RunFilter = 'all' | 'active' | 'done' | 'failed';

export interface OcrMonitorViewProps {
  initialStatus: OcrDashboardStatus | null;
  onStatusUpdated?: (status: OcrDashboardStatus) => void;
  onOpenSubmission: (submissionId: string) => void;
}

const WORKER_STATE_LABELS: Record<OcrWorkerState, string> = {
  processing: 'В работе',
  idle: 'Онлайн',
  gpu_busy: 'GPU занята',
  offline: 'Офлайн',
};

const RUN_STATUS_LABELS: Record<OcrRunStatus, string> = {
  queued: 'В очереди',
  processing: 'Распознаётся',
  done: 'Готово',
  failed: 'Ошибка',
};

function formatDurationSec(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const sec = ms / 1000;
  if (sec < 60) {
    return `${sec.toFixed(1).replace('.', ',')} с`;
  }
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins} мин ${rem} с`;
}

function formatGb(mb: number | null): string {
  if (mb === null || !Number.isFinite(mb)) return '—';
  return `${(mb / 1024).toFixed(1).replace('.', ',')} ГБ`;
}

function formatRelativeAgo(iso: string | null, nowMs: number): string {
  if (!iso) return 'нет данных';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'нет данных';
  const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (diffSec < 10) return 'только что';
  if (diffSec < 60) return `${diffSec} с назад`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} мин назад`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} ч назад`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} ${plural(diffDays, ['день', 'дня', 'дней'])} назад`;
}

export function OcrMonitorView({
  initialStatus,
  onStatusUpdated,
  onOpenSubmission,
}: OcrMonitorViewProps) {
  const toast = Toast.useToastManager();
  const [status, setStatus] = useState<OcrDashboardStatus | null>(initialStatus);
  const [loading, setLoading] = useState(!initialStatus);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runFilter, setRunFilter] = useState<RunFilter>('all');
  const [rerunningId, setRerunningId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (initialStatus) {
      setStatus(initialStatus);
      setLoading(false);
    }
  }, [initialStatus]);

  const reload = useCallback(
    async (silent = false, signal?: AbortSignal) => {
      if (!silent) setRefreshing(true);
      try {
        const fresh = await fetchOcrStatus(signal);
        if (signal?.aborted) return;
        setStatus(fresh);
        setError(null);
        setNowMs(Date.now());
        onStatusUpdated?.(fresh);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!silent) {
          setError(err instanceof ApiError ? err.message : 'Не получилось загрузить статус OCR.');
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [onStatusUpdated],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reload(Boolean(initialStatus), controller.signal);

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void reload(true);
      }
    }, 10_000);

    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
    // Run on mount and poll every 10s while the OCR tab is mounted
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);

  const handleRerun = async (run: OcrRecentRun) => {
    if (rerunningId) return;
    setRerunningId(run.id);
    try {
      await rerunSubmissionOcr(run.submissionId);
      toast.add({
        title: 'Работа поставлена в очередь OCR',
        description: `${run.homeworkTitle} · ${run.studentName}`,
        type: 'success',
        timeout: 3500,
      });
      await reload(true);
    } catch (err) {
      toast.add({
        title: 'Не получилось перезапустить OCR',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setRerunningId(null);
    }
  };

  const filteredRuns = useMemo(() => {
    const list = status?.recentRuns ?? [];
    return list.filter((run) => {
      if (runFilter === 'active') return run.status === 'queued' || run.status === 'processing';
      if (runFilter === 'done') return run.status === 'done';
      if (runFilter === 'failed') return run.status === 'failed';
      return true;
    });
  }, [status, runFilter]);

  if (loading && !status) {
    return (
      <p className="muted teacher-status-note" role="status">
        Загружаем статистику OCR-воркеров…
      </p>
    );
  }

  if (error && !status) {
    return (
      <div className="notice notice--error teacher-error-box" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn--secondary" onClick={() => void reload(false)}>
          Повторить
        </button>
      </div>
    );
  }

  if (!status) return null;

  const data = status;
  const summary = data.summary;

  return (
    <section className="teacher-section ocr-monitor" aria-label="Статистика и воркеры OCR">
      <div className="ocr-monitor__head">
        <div>
          <h2 className="ocr-monitor__title">Распознавание рукописных работ</h2>
          <p className="muted ocr-monitor__subtitle">
            Состояние подключённых GPU-воркеров, очередь задач и журнал последних запусков.
            Автообновление каждые 10 секунд.
          </p>
        </div>
        <button
          type="button"
          className="btn btn--secondary ocr-monitor__refresh"
          disabled={refreshing}
          onClick={() => void reload(false)}
        >
          <RefreshCw size={16} aria-hidden="true" />
          <span>{refreshing ? 'Обновляем…' : 'Обновить'}</span>
        </button>
      </div>

      {!data.configured ? (
        <div className="notice ocr-monitor__notice" role="status">
          <p>
            На сервере не задан ключ <code>OCR_WORKER_SECRET</code>. Добавьте секрет длиной от 32
            символов в окружение сервера, чтобы подключать локальные GPU-воркеры.
          </p>
        </div>
      ) : null}

      <div className="ocr-kpi-grid">
        <article className="card ocr-kpi-card">
          <div className="ocr-kpi-card__label">Воркеры онлайн</div>
          <div className="ocr-kpi-card__value num">
            <span
              className={`ocr-dot ocr-dot--${data.onlineWorkersCount > 0 ? 'online' : 'offline'}`}
              aria-hidden="true"
            />
            <span>{data.onlineWorkersCount}</span>
            <span className="ocr-kpi-card__denom">из {data.totalWorkersCount}</span>
          </div>
          <div className="ocr-kpi-card__hint muted">
            {data.onlineWorkersCount > 0
              ? `Последний сигнал: ${formatRelativeAgo(data.lastSeenAt, nowMs)}`
              : 'Ни один воркер сейчас не в сети'}
          </div>
        </article>

        <article className="card ocr-kpi-card">
          <div className="ocr-kpi-card__label">Очередь сейчас</div>
          <div className="ocr-kpi-card__value num">{data.queuedCount + data.processingCount}</div>
          <div className="ocr-kpi-card__hint muted">
            В очереди: {data.queuedCount} · в работе: {data.processingCount}
          </div>
        </article>

        <article className="card ocr-kpi-card">
          <div className="ocr-kpi-card__label">Распознано работ</div>
          <div className="ocr-kpi-card__value num">{summary.doneRuns}</div>
          <div className="ocr-kpi-card__hint muted">
            {summary.successRate !== null
              ? `Успешно ${summary.successRate}% · за 24 ч: ${summary.runsLast24h} · за 7 дн.: ${summary.runsLast7d}`
              : 'Завершённых запусков пока нет'}
          </div>
        </article>

        <article className="card ocr-kpi-card">
          <div className="ocr-kpi-card__label">Средняя скорость</div>
          <div className="ocr-kpi-card__value num">{formatDurationSec(summary.avgDurationMs)}</div>
          <div className="ocr-kpi-card__hint muted">
            {summary.avgPageMs !== null
              ? `${formatDurationSec(summary.avgPageMs)} / стр. · всего ${summary.totalPages} стр.`
              : `Всего обработано: ${summary.totalPages} стр.`}
          </div>
        </article>
      </div>

      <section className="ocr-block" aria-labelledby="ocr-workers-heading">
        <div className="ocr-block__head">
          <h3 id="ocr-workers-heading" className="ocr-block__title">
            Подключённые воркеры
          </h3>
          <span className="muted ocr-block__meta num">
            {data.workers.length}{' '}
            {plural(data.workers.length, ['воркер', 'воркера', 'воркеров'])}
          </span>
        </div>

        {data.workers.length === 0 ? (
          <div className="card ocr-empty">
            <Cpu size={20} aria-hidden="true" />
            <p>
              Воркеры ещё не подключались к этому серверу. Запустите иконку «AnyMath OCR» на одном
              или нескольких ПК с GPU — каждый компьютер появится здесь со своим именем и
              статистикой.
            </p>
          </div>
        ) : (
          <div className="ocr-workers-grid">
            {data.workers.map((worker) => (
              <WorkerCard
                key={worker.workerId}
                worker={worker}
                nowMs={nowMs}
                onOpenSubmission={onOpenSubmission}
              />
            ))}
          </div>
        )}
      </section>

      <section className="ocr-block" aria-labelledby="ocr-runs-heading">
        <div className="ocr-block__head ocr-block__head--wrap">
          <h3 id="ocr-runs-heading" className="ocr-block__title">
            Последние запуски
          </h3>
          <div className="teacher-segmented" role="group" aria-label="Фильтр запусков OCR">
            {(
              [
                ['all', 'Все', data.recentRuns.length],
                [
                  'active',
                  'Активные',
                  data.recentRuns.filter((r) => r.status === 'queued' || r.status === 'processing')
                    .length,
                ],
                ['done', 'Готово', data.recentRuns.filter((r) => r.status === 'done').length],
                ['failed', 'Ошибки', data.recentRuns.filter((r) => r.status === 'failed').length],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={`teacher-segmented__btn${runFilter === key ? ' teacher-segmented__btn--active' : ''}`}
                aria-pressed={runFilter === key}
                onClick={() => setRunFilter(key)}
              >
                <span>{label}</span>
                <span className="teacher-segmented__count num">{count}</span>
              </button>
            ))}
          </div>
        </div>

        {filteredRuns.length === 0 ? (
          <div className="card ocr-empty">
            <p className="muted">В выбранной категории запусков пока нет.</p>
          </div>
        ) : (
          <div className="card ocr-runs-card">
            <div className="ocr-runs-list" role="list">
              {filteredRuns.map((run) => (
                <div key={run.id} className="ocr-run-row" role="listitem">
                  <div className="ocr-run-row__main">
                    <button
                      type="button"
                      className="ocr-run-row__link"
                      onClick={() => onOpenSubmission(run.submissionId)}
                    >
                      <span className="ocr-run-row__hw">{run.homeworkTitle}</span>
                      <ExternalLink size={14} aria-hidden="true" />
                    </button>
                    <div className="ocr-run-row__meta muted">
                      <span>{run.studentName}</span>
                      <span>·</span>
                      <span>{formatDateTime(run.completedAt || run.createdAt)}</span>
                      {run.workerId ? (
                        <>
                          <span>·</span>
                          <span className="ocr-mono">{run.workerId}</span>
                        </>
                      ) : null}
                      {run.model ? (
                        <>
                          <span>·</span>
                          <span className="ocr-mono">{run.model}</span>
                        </>
                      ) : null}
                    </div>
                    {run.error ? (
                      <div className="ocr-run-row__error" role="alert">
                        {run.error}
                      </div>
                    ) : null}
                  </div>

                  <div className="ocr-run-row__side">
                    <span className={`ocr-pill ocr-pill--run-${run.status}`}>
                      {RUN_STATUS_LABELS[run.status]}
                    </span>
                    <div className="ocr-run-row__metrics num muted">
                      {run.status === 'done' ? (
                        <>
                          <span>{run.pagesCount} стр.</span>
                          <span>·</span>
                          <span>{run.matchesCount} зад.</span>
                          <span>·</span>
                          <span>{formatDurationSec(run.durationMs)}</span>
                        </>
                      ) : (
                        <span>{formatDurationSec(run.durationMs)}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn--secondary ocr-run-row__rerun"
                      disabled={rerunningId === run.id || run.status === 'processing'}
                      onClick={() => void handleRerun(run)}
                      title="Перезапустить OCR для этой работы"
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      <span>Повторить</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </section>
  );
}

function WorkerCard({
  worker,
  nowMs,
  onOpenSubmission,
}: {
  worker: OcrWorkerSnapshot;
  nowMs: number;
  onOpenSubmission: (submissionId: string) => void;
}) {
  const usedPct =
    worker.online &&
    worker.gpuFreeMb !== null &&
    worker.gpuTotalMb !== null &&
    worker.gpuTotalMb > 0
      ? Math.max(0, Math.min(100, Math.round(((worker.gpuTotalMb - worker.gpuFreeMb) / worker.gpuTotalMb) * 100)))
      : null;

  return (
    <article className="card ocr-worker-card">
      <div className="ocr-worker-card__head">
        <div className="ocr-worker-card__id">
          <span className={`ocr-dot ocr-dot--${worker.state}`} aria-hidden="true" />
          <span className="ocr-worker-card__name">{worker.workerId}</span>
        </div>
        <span className={`ocr-pill ocr-pill--worker-${worker.state}`}>
          {WORKER_STATE_LABELS[worker.state]}
        </span>
      </div>

      <div className="ocr-worker-card__model muted">
        {worker.model ? (
          <code className="ocr-mono">{worker.model}</code>
        ) : (
          <span>Модель не указана</span>
        )}
      </div>

      {worker.online && worker.gpuFreeMb !== null ? (
        <div className="ocr-vram">
          <div className="ocr-vram__row">
            <span className="muted">Видеопамять свободно</span>
            <span className="num">
              {worker.gpuTotalMb !== null
                ? `${formatGb(worker.gpuFreeMb)} из ${formatGb(worker.gpuTotalMb)}`
                : formatGb(worker.gpuFreeMb)}
            </span>
          </div>
          {usedPct !== null ? (
            <div className="ocr-vram__track" aria-hidden="true">
              <div
                className={`ocr-vram__fill${worker.state === 'gpu_busy' ? ' ocr-vram__fill--busy' : ''}`}
                style={{ width: `${usedPct}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {worker.state === 'processing' && worker.currentSubmissionId ? (
        <button
          type="button"
          className="ocr-worker-card__active"
          onClick={() => onOpenSubmission(worker.currentSubmissionId!)}
        >
          <span>Сейчас распознаёт: {worker.currentHomeworkTitle || 'работу ученика'}</span>
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      ) : null}

      <dl className="ocr-worker-stats">
        <div>
          <dt>Работ</dt>
          <dd className="num">{worker.stats.doneCount}</dd>
        </div>
        <div>
          <dt>Страниц</dt>
          <dd className="num">{worker.stats.pagesProcessed}</dd>
        </div>
        <div>
          <dt>Ср. время</dt>
          <dd className="num">{formatDurationSec(worker.stats.avgDurationMs)}</dd>
        </div>
        <div>
          <dt>Ошибок</dt>
          <dd className="num">{worker.stats.failedCount}</dd>
        </div>
      </dl>

      <div className="ocr-worker-card__foot muted">
        <span>Сигнал: {formatRelativeAgo(worker.lastSeenAt, nowMs)}</span>
        {worker.stats.avgPageMs !== null ? (
          <span className="num">{formatDurationSec(worker.stats.avgPageMs)} / стр.</span>
        ) : null}
      </div>
    </article>
  );
}
