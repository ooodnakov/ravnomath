import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Check, Copy, KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import { ApiError } from '../../api';
import { formatDate, formatDateTime } from '../../format';
import { getDefaultMcpEndpoint } from '../hosts';
import { OAuthConnectionsPanel } from '../OAuthConnectionsPanel';
import { createMyMcpToken, deleteMyMcpToken, fetchMyMcpTokens } from '../studentApi';
import type { PersonalMcpToken, PlatformUser } from '../studentTypes';
import { ROLE_LABELS } from './profileShared';
import type { CopyToClipboardFn, ProfileNotice } from './profileShared';

const MCP_SCOPE_DESCRIPTIONS: Record<PlatformUser['role'], string> = {
  student:
    'Подключите ИИ-помощника к вашему личному кабинету. Ключ открывает только ваши данные: учебный план, назначенные задания без ответов и критериев, историю проверок, освоение тем, уроки и личные заметки.',
  teacher:
    'Подключите ИИ-помощника к вашему кабинету преподавателя. Ключ открывает доступ только к вашим ученикам, очереди проверки, учебным планам, работам и банку заданий.',
  admin:
    'Подключите ИИ-помощника с правами администратора. Ключ открывает полный доступ к материалам, работам, ученикам и учебным планам платформы.',
};

function buildMcpConfigSnippet(endpoint: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        anymath: {
          url: endpoint,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

export interface ProfileMcpTokensSectionProps {
  uid: string;
  user: PlatformUser;
  copiedKey: string | null;
  copyToClipboard: CopyToClipboardFn;
}

export function ProfileMcpTokensSection({
  uid,
  user,
  copiedKey,
  copyToClipboard,
}: ProfileMcpTokensSectionProps) {
  const [mcpTokens, setMcpTokens] = useState<PersonalMcpToken[]>([]);
  const [mcpEndpoint, setMcpEndpoint] = useState(() => getDefaultMcpEndpoint());
  const [mcpStatus, setMcpStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [mcpError, setMcpError] = useState('');
  const [mcpReloadToken, setMcpReloadToken] = useState(0);
  const [mcpLabel, setMcpLabel] = useState('');
  const [creatingMcpToken, setCreatingMcpToken] = useState(false);
  const [deletingMcpId, setDeletingMcpId] = useState<string | null>(null);
  const [confirmDeleteMcpId, setConfirmDeleteMcpId] = useState<string | null>(null);
  const [freshMcpToken, setFreshMcpToken] = useState<{
    label: string;
    token: string;
    endpoint: string;
  } | null>(null);
  const [mcpNotice, setMcpNotice] = useState<ProfileNotice | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setMcpStatus('loading');
    setMcpError('');
    fetchMyMcpTokens(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setMcpTokens(res.tokens);
        if (res.endpoint) setMcpEndpoint(res.endpoint);
        setMcpStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setMcpError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить ключи доступа MCP.',
        );
        setMcpStatus('error');
      });
    return () => controller.abort();
  }, [user.id, mcpReloadToken]);

  const handleCopyError = (message: string) => {
    setMcpNotice({ tone: 'error', text: message });
  };

  const handleCreateMcpToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creatingMcpToken) return;
    const cleanLabel = mcpLabel.trim();
    if (!cleanLabel) {
      setMcpNotice({ tone: 'error', text: 'Укажите название ключа.' });
      return;
    }

    setCreatingMcpToken(true);
    setMcpNotice(null);
    try {
      const res = await createMyMcpToken(cleanLabel);
      const endpoint = res.endpoint || mcpEndpoint;
      setMcpEndpoint(endpoint);
      setMcpTokens((prev) => [res.item, ...prev]);
      setFreshMcpToken({
        label: res.item.label,
        token: res.token,
        endpoint,
      });
      setMcpLabel('');
      setMcpNotice({ tone: 'ok', text: `Ключ «${res.item.label}» создан.` });
    } catch (err: unknown) {
      setMcpNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось выпустить ключ доступа MCP.',
      });
    } finally {
      setCreatingMcpToken(false);
    }
  };

  const handleDeleteMcpToken = async (id: string) => {
    if (deletingMcpId) return;
    setDeletingMcpId(id);
    setMcpNotice(null);
    try {
      await deleteMyMcpToken(id);
      setMcpTokens((prev) => prev.filter((item) => item.id !== id));
      setConfirmDeleteMcpId(null);
      setMcpNotice({ tone: 'ok', text: 'Ключ доступа MCP удалён.' });
    } catch (err: unknown) {
      setMcpNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось удалить ключ доступа MCP.',
      });
    } finally {
      setDeletingMcpId(null);
    }
  };

  return (
    <section
      id="profile-section-mcp"
      tabIndex={-1}
      className="sheet profile-card"
      aria-labelledby={`${uid}-mcp-heading`}
    >
      <div className="profile-card__head">
        <div>
          <h2 id={`${uid}-mcp-heading`} className="profile-card__title">
            Ключи доступа MCP
          </h2>
          <p className="profile-card__lead">{MCP_SCOPE_DESCRIPTIONS[user.role]}</p>
        </div>
        <span className="status-pill status-pill--accent">{ROLE_LABELS[user.role]}</span>
      </div>

      <div className="profile-mcp-endpoint">
        <div className="profile-mcp-endpoint__info">
          <span className="meta">Адрес MCP-сервера</span>
          <code className="profile-mcp-code" translate="no">
            {mcpEndpoint}
          </code>
        </div>
        <button
          type="button"
          className="btn btn--secondary profile-mcp-copy"
          onClick={() => void copyToClipboard('mcp-endpoint', mcpEndpoint, handleCopyError)}
        >
          {copiedKey === 'mcp-endpoint' ? (
            <Check size={15} aria-hidden="true" />
          ) : (
            <Copy size={15} aria-hidden="true" />
          )}
          <span>{copiedKey === 'mcp-endpoint' ? 'Скопировано' : 'Скопировать адрес'}</span>
        </button>
      </div>

      {mcpNotice ? (
        <p
          className={`notice${mcpNotice.tone === 'error' ? ' notice--error' : ''}`}
          role={mcpNotice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {mcpNotice.text}
        </p>
      ) : null}

      <form className="profile-inline-form" onSubmit={handleCreateMcpToken} noValidate>
        <div className="field profile-inline-form__field">
          <label className="field__label" htmlFor={`${uid}-mcp-label`}>
            Название нового ключа
          </label>
          <input
            id={`${uid}-mcp-label`}
            type="text"
            autoComplete="off"
            maxLength={100}
            className="input"
            placeholder="Например, Claude Desktop или ChatGPT…"
            value={mcpLabel}
            onChange={(e) => setMcpLabel(e.target.value)}
            required
          />
        </div>
        <button
          type="submit"
          className="btn profile-inline-form__btn"
          disabled={creatingMcpToken || !mcpLabel.trim()}
        >
          <KeyRound size={16} aria-hidden="true" />
          <span>{creatingMcpToken ? 'Создаём…' : 'Выпустить ключ'}</span>
        </button>
      </form>

      {freshMcpToken ? (
        <div className="profile-mcp-secret" role="status" aria-live="polite">
          <div className="profile-mcp-secret__head">
            <div>
              <strong className="profile-mcp-secret__title">
                Ключ «{freshMcpToken.label}» создан
              </strong>
              <p className="meta">
                Скопируйте секрет сейчас — после обновления страницы показать его снова нельзя.
              </p>
            </div>
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => setFreshMcpToken(null)}
            >
              Скрыть
            </button>
          </div>

          <div className="profile-mcp-secret__block">
            <span className="meta">Секретный ключ</span>
            <div className="profile-mcp-secret__row">
              <code className="profile-mcp-code profile-mcp-code--box" translate="no">
                {freshMcpToken.token}
              </code>
              <button
                type="button"
                className="btn btn--secondary profile-mcp-copy"
                onClick={() =>
                  void copyToClipboard('mcp-token', freshMcpToken.token, handleCopyError)
                }
              >
                {copiedKey === 'mcp-token' ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Copy size={15} aria-hidden="true" />
                )}
                <span>{copiedKey === 'mcp-token' ? 'Скопировано' : 'Скопировать ключ'}</span>
              </button>
            </div>
          </div>

          <div className="profile-mcp-secret__block">
            <div className="profile-mcp-secret__snippet-head">
              <span className="meta">Конфигурация MCP (JSON)</span>
              <button
                type="button"
                className="btn btn--secondary profile-mcp-copy"
                onClick={() =>
                  void copyToClipboard(
                    'mcp-json',
                    buildMcpConfigSnippet(freshMcpToken.endpoint, freshMcpToken.token),
                    handleCopyError,
                  )
                }
              >
                {copiedKey === 'mcp-json' ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Copy size={15} aria-hidden="true" />
                )}
                <span>{copiedKey === 'mcp-json' ? 'Скопировано' : 'Скопировать JSON'}</span>
              </button>
            </div>
            <pre className="profile-mcp-pre" translate="no">
              <code>{buildMcpConfigSnippet(freshMcpToken.endpoint, freshMcpToken.token)}</code>
            </pre>
          </div>
        </div>
      ) : null}

      {mcpStatus === 'loading' ? (
        <p className="meta" role="status" aria-live="polite">
          Загружаем ключи доступа…
        </p>
      ) : mcpStatus === 'error' ? (
        <div className="notice notice--error student-error" role="alert">
          <span>{mcpError}</span>
          <button
            type="button"
            className="btn btn--quiet student-error__action"
            onClick={() => setMcpReloadToken((t) => t + 1)}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Повторить</span>
          </button>
        </div>
      ) : mcpTokens.length === 0 ? (
        <p className="meta">Персональных ключей доступа пока нет.</p>
      ) : (
        <div className="profile-mcp-list">
          {mcpTokens.map((tok) => {
            const isConfirming = confirmDeleteMcpId === tok.id;
            const isDeleting = deletingMcpId === tok.id;
            return (
              <div key={tok.id} className="profile-mcp-item">
                <div className="profile-mcp-item__info">
                  <span className="profile-mcp-item__label">{tok.label}</span>
                  <span className="meta num">
                    Создан {formatDate(tok.createdAt)} ·{' '}
                    {tok.lastUsedAt
                      ? `Последнее использование: ${formatDateTime(tok.lastUsedAt)}`
                      : 'Ещё не использовался'}
                  </span>
                </div>
                <div className="profile-mcp-item__actions">
                  {isConfirming ? (
                    <>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteMcpId(null)}
                      >
                        Отмена
                      </button>
                      <button
                        type="button"
                        className="btn profile-danger-btn"
                        disabled={isDeleting}
                        onClick={() => void handleDeleteMcpToken(tok.id)}
                      >
                        {isDeleting ? 'Удаляем…' : 'Подтвердить'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn--quiet profile-danger-link"
                      disabled={deletingMcpId !== null}
                      onClick={() => setConfirmDeleteMcpId(tok.id)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                      <span>Удалить</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <OAuthConnectionsPanel endpoint={mcpEndpoint} />
    </section>
  );
}
