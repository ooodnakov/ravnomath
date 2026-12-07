import { useEffect, useId, useState } from 'react';
import { RefreshCw, Unlink } from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, formatDateTime } from '../format';
import { getDefaultMcpEndpoint } from './hosts';
import {
  fetchOAuthConnections,
  revokeOAuthConnection,
  type OAuthConnection,
} from './oauthApi';
import './platform.css';

export interface OAuthConnectionsPanelProps {
  endpoint?: string;
}

export function OAuthConnectionsPanel({
  endpoint = getDefaultMcpEndpoint(),
}: OAuthConnectionsPanelProps) {
  const uid = useId();
  const [connections, setConnections] = useState<OAuthConnection[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setError('');
    fetchOAuthConnections(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setConnections(list);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setStatus('error');
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить список подключённых приложений.',
        );
      });
    return () => controller.abort();
  }, [reloadToken]);

  const handleRevoke = async (conn: OAuthConnection) => {
    if (revokingId) return;
    setNotice(null);
    setRevokingId(conn.id);
    try {
      await revokeOAuthConnection(conn.id);
      setConnections((prev) => prev.filter((item) => item.id !== conn.id));
      setConfirmId(null);
      setNotice({
        tone: 'ok',
        text: `Подключение «${conn.clientName}» отключено.`,
      });
    } catch (err: unknown) {
      setNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось отключить приложение. Попробуйте ещё раз.',
      });
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="oauth-panel" aria-labelledby={`${uid}-oauth-heading`}>
      <div className="oauth-panel__head">
        <h3 id={`${uid}-oauth-heading`} className="oauth-panel__title">
          Подключения OAuth
        </h3>
        <p className="oauth-panel__hint">
          В ChatGPT Web и Claude.ai укажите адрес{' '}
          <code className="oauth-code" translate="no">
            {endpoint}
          </code>{' '}
          и выберите OAuth.
        </p>
      </div>

      {notice ? (
        <p
          className={`notice${notice.tone === 'error' ? ' notice--error' : ''}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {notice.text}
        </p>
      ) : null}

      {status === 'loading' ? (
        <p className="meta" role="status" aria-live="polite">
          Загружаем подключённые приложения…
        </p>
      ) : status === 'error' ? (
        <div className="notice notice--error student-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet student-error__action"
            onClick={() => setReloadToken((n) => n + 1)}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Повторить</span>
          </button>
        </div>
      ) : connections.length === 0 ? (
        <p className="meta">Подключённых приложений OAuth пока нет.</p>
      ) : (
        <div className="oauth-conn-list">
          {connections.map((conn) => {
            const isConfirming = confirmId === conn.id;
            const isRevoking = revokingId === conn.id;
            return (
              <div key={conn.id} className="oauth-conn-item">
                <div className="oauth-conn-item__info">
                  <span className="oauth-conn-item__name">{conn.clientName}</span>
                  <span className="meta num">
                    Подключено {formatDate(conn.createdAt)} ·{' '}
                    {conn.lastUsedAt
                      ? `Последнее использование: ${formatDateTime(conn.lastUsedAt)}`
                      : 'Ещё не использовалось'}
                  </span>
                </div>
                <div className="oauth-conn-item__actions">
                  {isConfirming ? (
                    <>
                      <button
                        type="button"
                        className="btn btn--secondary oauth-conn-btn"
                        disabled={isRevoking}
                        onClick={() => setConfirmId(null)}
                      >
                        Отмена
                      </button>
                      <button
                        type="button"
                        className="btn oauth-danger-btn oauth-conn-btn"
                        disabled={isRevoking}
                        onClick={() => void handleRevoke(conn)}
                      >
                        {isRevoking ? 'Отключаем…' : 'Подтвердить'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn--quiet oauth-danger-link oauth-conn-btn"
                      disabled={revokingId !== null}
                      onClick={() => setConfirmId(conn.id)}
                    >
                      <Unlink size={15} aria-hidden="true" />
                      <span>Отключить</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
