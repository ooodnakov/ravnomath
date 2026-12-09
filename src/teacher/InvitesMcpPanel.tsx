import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { Check, Copy, KeyRound, Link2, Trash2 } from 'lucide-react';
import { ApiError } from '../api';
import { AppSelect } from '../components/AppSelect';
import { formatDate, formatDateTime } from '../format';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  createInvite,
  createMcpToken,
  deleteInvite,
  deleteMcpToken,
  fetchInvites,
  fetchMcpTokens,
} from './teacherApi';
import type { Course, InviteItem, McpTokenItem, PlatformUser, UserRole } from './teacherTypes';

const ROLE_LABELS: Record<UserRole, string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

const DEFAULT_APP_ORIGIN = 'http://localhost:8095';

function resolveAppOrigin(): string {
  if (
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string' &&
    /^https?:\/\//i.test(window.location.origin)
  ) {
    return window.location.origin;
  }
  return DEFAULT_APP_ORIGIN;
}

function useCopyFlag() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copy = useCallback(async (key: string, value: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 2200);
      return true;
    } catch {
      return false;
    }
  }, []);
  return { copiedKey, copy };
}

function CopySecretBtn({
  copied,
  label,
  onClick,
}: {
  copied: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="btn btn--secondary teacher-btn-sm" onClick={onClick}>
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      <span>{copied ? 'Скопировано' : label}</span>
    </button>
  );
}

export interface InvitesMcpPanelProps {
  currentUser: PlatformUser;
  courses: Course[];
}

export function InvitesMcpPanel({ currentUser, courses }: InvitesMcpPanelProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const toast = Toast.useToastManager();
  const { copiedKey, copy } = useCopyFlag();
  const isAdmin = currentUser.role === 'admin';

  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(true);
  const [inviteRole, setInviteRole] = useState<'student' | 'teacher'>('student');
  const [inviteCourseId, setInviteCourseId] = useState('');
  const [inviteMaxUses, setInviteMaxUses] = useState('1');
  const [inviteDays, setInviteDays] = useState('14');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [freshInvite, setFreshInvite] = useState<{ code: string; url: string } | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);

  const [tokens, setTokens] = useState<McpTokenItem[]>([]);
  const [tokensLoading, setTokensLoading] = useState(true);
  const [tokenLabel, setTokenLabel] = useState('');
  const [creatingToken, setCreatingToken] = useState(false);
  const [freshToken, setFreshToken] = useState<{
    token: string;
    url: string;
    label: string;
  } | null>(null);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<
    | { kind: 'invite'; id: string; label: string }
    | { kind: 'token'; id: string; label: string }
    | null
  >(null);

  const appOrigin = resolveAppOrigin();
  const mcpEndpoint = `${appOrigin}/api/mcp`;

  const courseNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of courses) map.set(c.id, c.title);
    return map;
  }, [courses]);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setInvitesLoading(true);
    setTokensLoading(true);
    try {
      const [invList, tokList] = await Promise.all([
        fetchInvites(signal).catch(() => [] as InviteItem[]),
        fetchMcpTokens(signal).catch(() => [] as McpTokenItem[]),
      ]);
      if (signal?.aborted) return;
      setInvites(invList);
      setTokens(tokList);
    } finally {
      if (!signal?.aborted) {
        setInvitesLoading(false);
        setTokensLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const handleCreateInvite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creatingInvite) return;
    const maxUses = Number(inviteMaxUses);
    const expiresInDays = Number(inviteDays);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      toast.add({ title: 'Лимит использований должен быть от 1 до 100', type: 'error', timeout: 4000 });
      return;
    }
    if (!Number.isFinite(expiresInDays) || expiresInDays < 1 || expiresInDays > 365) {
      toast.add({ title: 'Срок действия должен быть от 1 до 365 дней', type: 'error', timeout: 4000 });
      return;
    }

    setCreatingInvite(true);
    try {
      const res = await createInvite({
        role: isAdmin ? inviteRole : 'student',
        courseId: inviteCourseId || undefined,
        maxUses,
        expiresInDays,
      });
      const url = `${appOrigin}/invite/${encodeURIComponent(res.code)}`;
      setFreshInvite({ code: res.code, url });
      setInvites((prev) => [res.invite, ...prev]);
      toast.add({ title: 'Приглашение создано', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось создать приглашение',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (id: string) => {
    if (revokingInviteId) return;
    setRevokingInviteId(id);
    try {
      await deleteInvite(id);
      setInvites((prev) => prev.filter((item) => item.id !== id));
      toast.add({ title: 'Приглашение отозвано', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось отозвать приглашение',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setRevokingInviteId(null);
    }
  };

  const handleCreateToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const label = tokenLabel.trim();
    if (!label || creatingToken) return;
    setCreatingToken(true);
    try {
      const res = await createMcpToken(label);
      const url = `${mcpEndpoint}?key=${encodeURIComponent(res.token)}`;
      setFreshToken({ token: res.token, url, label: res.item.label });
      setTokens((prev) => [res.item, ...prev]);
      setTokenLabel('');
      toast.add({ title: 'Персональный MCP-токен создан', type: 'success', timeout: 3500 });
    } catch (err) {
      toast.add({
        title: 'Не получилось создать MCP-токен',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string) => {
    if (revokingTokenId) return;
    setRevokingTokenId(id);
    try {
      await deleteMcpToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
      toast.add({ title: 'MCP-токен отозван', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось отозвать токен',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setRevokingTokenId(null);
    }
  };

  return (
    <div className="teacher-stack">
      <section className="sheet teacher-panel-card" aria-label="Ссылки-приглашения">
        <div className="teacher-panel-card__head">
          <h2>Приглашения</h2>
          <span className="meta">
            Ученик переходит по ссылке, задаёт пароль и автоматически привязывается к вашему
            кабинету.
          </span>
        </div>

        <form className="teacher-form" onSubmit={handleCreateInvite}>
          <div className="teacher-form-row">
            {isAdmin ? (
              <div className="field field--kind">
                <label className="field__label" htmlFor={`${uid}-inv-role`}>
                  Роль
                </label>
                <AppSelect
                  id={`${uid}-inv-role`}
                  className="teacher-select"
                  value={inviteRole}
                  onValueChange={(nextValue) =>
                    setInviteRole(nextValue as 'student' | 'teacher')
                  }
                  options={[
                    { value: 'student', label: 'Ученик' },
                    { value: 'teacher', label: 'Преподаватель' },
                  ]}
                />
              </div>
            ) : null}

            {courses.length > 0 ? (
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-inv-course`}>
                  Зачислить на курс
                </label>
                <AppSelect
                  id={`${uid}-inv-course`}
                  className="teacher-select"
                  value={inviteCourseId}
                  onValueChange={setInviteCourseId}
                  options={[
                    { value: '', label: 'Без курса' },
                    ...courses.map((c) => ({
                      value: c.id,
                      label: c.title,
                    })),
                  ]}
                />
              </div>
            ) : null}

            <div className="field field--narrow">
              <label className="field__label" htmlFor={`${uid}-inv-uses`}>
                Использований
              </label>
              <input
                id={`${uid}-inv-uses`}
                className="input num"
                type="number"
                min={1}
                max={100}
                value={inviteMaxUses}
                onChange={(event) => setInviteMaxUses(event.target.value)}
              />
            </div>

            <div className="field field--narrow">
              <label className="field__label" htmlFor={`${uid}-inv-days`}>
                Дней
              </label>
              <input
                id={`${uid}-inv-days`}
                className="input num"
                type="number"
                min={1}
                max={365}
                value={inviteDays}
                onChange={(event) => setInviteDays(event.target.value)}
              />
            </div>
          </div>

          <div>
            <button type="submit" className="btn teacher-btn-sm" disabled={creatingInvite}>
              <Link2 size={16} aria-hidden="true" />
              <span>{creatingInvite ? 'Создаём…' : 'Сгенерировать ссылку'}</span>
            </button>
          </div>
        </form>

        {freshInvite ? (
          <div className="secret-reveal" role="status" aria-live="polite">
            <div className="secret-reveal__head">
              <strong>Ссылка-приглашение готова</strong>
              <span className="meta">Полный код показывается один раз.</span>
            </div>
            <div className="secret-reveal__row">
              <code className="secret-reveal__code" translate="no">
                {freshInvite.url}
              </code>
              <CopySecretBtn
                copied={copiedKey === 'invite-url'}
                label="Скопировать ссылку"
                onClick={() => void copy('invite-url', freshInvite.url)}
              />
            </div>
          </div>
        ) : null}

        {invitesLoading && invites.length === 0 ? (
          <p className="meta" role="status">
            Загружаем приглашения…
          </p>
        ) : invites.length === 0 ? (
          <p className="meta">Активных приглашений пока нет.</p>
        ) : (
          <div className="teacher-table-wrap">
            <table className="teacher-table teacher-table--responsive">
              <thead>
                <tr>
                  <th>Код</th>
                  <th>Роль</th>
                  <th>Курс</th>
                  <th>Использовано</th>
                  <th>Действует до</th>
                  <th className="teacher-table__action-col">Действие</th>
                </tr>
              </thead>
              <tbody>
                {invites.map((inv) => (
                  <tr key={inv.id}>
                    <td data-label="Код">
                      <code className="teacher-code" translate="no">
                        {inv.codePreview || '—'}
                      </code>
                    </td>
                    <td data-label="Роль">{ROLE_LABELS[inv.role]}</td>
                    <td data-label="Курс">
                      {inv.courseId ? courseNameMap.get(inv.courseId) ?? 'Курс' : '—'}
                    </td>
                    <td data-label="Использовано" className="num">
                      {inv.usedCount} / {inv.maxUses}
                    </td>
                    <td data-label="Действует до">
                      {inv.expiresAt ? formatDate(inv.expiresAt) : 'Бессрочно'}
                    </td>
                    <td className="teacher-table__action-col">
                      <button
                        type="button"
                        className="btn btn--quiet teacher-btn-sm teacher-danger-link teacher-danger-link--visible"
                        disabled={revokingInviteId === inv.id}
                        onClick={() =>
                          setConfirmRevoke({
                            kind: 'invite',
                            id: inv.id,
                            label: inv.codePreview || ROLE_LABELS[inv.role],
                          })
                        }
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Отозвать</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="sheet teacher-panel-card" aria-label="Персональные MCP-токены">
        <div className="teacher-panel-card__head">
          <h2>Персональные MCP-токены</h2>
          <span className="meta">
            Доступ ИИ-помощника только к вашим ученикам, работам и банку заданий.
          </span>
        </div>

        <div className="mcp-endpoint-box">
          <div className="mcp-endpoint-box__row">
            <span className="mcp-endpoint-box__label">Адрес MCP-сервера</span>
            <CopySecretBtn
              copied={copiedKey === 'mcp-endpoint'}
              label="Скопировать адрес"
              onClick={() => void copy('mcp-endpoint', mcpEndpoint)}
            />
          </div>
          <code className="mcp-endpoint-box__code" translate="no">
            {mcpEndpoint}
          </code>
          <p className="meta">
            Передавайте токен в заголовке{' '}
            <code className="teacher-code" translate="no">
              Authorization: Bearer &lt;токен&gt;
            </code>{' '}
            или параметром{' '}
            <code className="teacher-code" translate="no">
              ?key=&lt;токен&gt;
            </code>
            .
            {appOrigin !== DEFAULT_APP_ORIGIN ? (
              <>
                {' '}
                Основной адрес платформы:{' '}
                <code className="teacher-code" translate="no">
                  {DEFAULT_APP_ORIGIN}/api/mcp
                </code>
                .
              </>
            ) : null}
          </p>
          <p className="meta mcp-profile-note">
            Персональные MCP-ключи для преподавателей, администраторов и учеников также можно
            выпускать и отзывать в{' '}
            <a
              href="/profile"
              className="teacher-inline-link"
              onClick={(event) => {
                if (!isPlainLeftClick(event)) return;
                event.preventDefault();
                navigate('/profile');
              }}
            >
              профиле
            </a>
            .
          </p>
        </div>

        <form className="token-create-row" onSubmit={handleCreateToken}>
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-mcp-label`}>
              Название токена
            </label>
            <input
              id={`${uid}-mcp-label`}
              className="input"
              type="text"
              autoComplete="off"
              value={tokenLabel}
              placeholder="Например, Claude Desktop на ноутбуке…"
              onChange={(event) => setTokenLabel(event.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn teacher-btn-sm token-create-row__btn"
            disabled={creatingToken || !tokenLabel.trim()}
          >
            <KeyRound size={16} aria-hidden="true" />
            <span>{creatingToken ? 'Создаём…' : 'Выпустить токен'}</span>
          </button>
        </form>

        {freshToken ? (
          <div className="secret-reveal" role="status" aria-live="polite">
            <div className="secret-reveal__head">
              <strong>Токен «{freshToken.label}» создан</strong>
              <span className="meta">
                Скопируйте его сейчас — повторно посмотреть значение нельзя.
              </span>
            </div>

            <div className="secret-reveal__group">
              <span className="meta">Секретный токен</span>
              <div className="secret-reveal__row">
                <code className="secret-reveal__code" translate="no">
                  {freshToken.token}
                </code>
                <CopySecretBtn
                  copied={copiedKey === 'mcp-token'}
                  label="Скопировать токен"
                  onClick={() => void copy('mcp-token', freshToken.token)}
                />
              </div>
            </div>

            <div className="secret-reveal__group">
              <span className="meta">Адрес MCP-сервера</span>
              <div className="secret-reveal__row">
                <code className="secret-reveal__code" translate="no">
                  {freshToken.url}
                </code>
                <CopySecretBtn
                  copied={copiedKey === 'mcp-url'}
                  label="Скопировать URL"
                  onClick={() => void copy('mcp-url', freshToken.url)}
                />
              </div>
            </div>
          </div>
        ) : null}

        {tokensLoading && tokens.length === 0 ? (
          <p className="meta" role="status">
            Загружаем токены…
          </p>
        ) : tokens.length === 0 ? (
          <p className="meta">Персональных MCP-токенов пока нет.</p>
        ) : (
          <div className="teacher-table-wrap">
            <table className="teacher-table teacher-table--responsive">
              <thead>
                <tr>
                  <th>Название</th>
                  <th>Создан</th>
                  <th>Последнее использование</th>
                  <th className="teacher-table__action-col">Действие</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((tok) => (
                  <tr key={tok.id}>
                    <td className="teacher-table__primary-cell">{tok.label}</td>
                    <td data-label="Создан">{formatDate(tok.createdAt)}</td>
                    <td data-label="Последнее использование">
                      {tok.lastUsedAt ? formatDateTime(tok.lastUsedAt) : 'Ещё не использовался'}
                    </td>
                    <td className="teacher-table__action-col">
                      <button
                        type="button"
                        className="btn btn--quiet teacher-btn-sm teacher-danger-link teacher-danger-link--visible"
                        disabled={revokingTokenId === tok.id}
                        onClick={() =>
                          setConfirmRevoke({
                            kind: 'token',
                            id: tok.id,
                            label: tok.label,
                          })
                        }
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Отозвать</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <AlertDialog.Root
        open={confirmRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmRevoke(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              {confirmRevoke?.kind === 'invite' ? 'Отозвать приглашение?' : 'Отозвать MCP-токен?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {confirmRevoke?.kind === 'invite'
                ? `Ссылка «${confirmRevoke.label}» перестанет работать для новых регистраций.`
                : confirmRevoke
                  ? `Токен «${confirmRevoke.label}» сразу потеряет доступ к MCP-серверу.`
                  : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary">Отмена</AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                disabled={revokingInviteId !== null || revokingTokenId !== null}
                onClick={async () => {
                  if (!confirmRevoke) return;
                  if (confirmRevoke.kind === 'invite') {
                    await handleRevokeInvite(confirmRevoke.id);
                  } else {
                    await handleRevokeToken(confirmRevoke.id);
                  }
                  setConfirmRevoke(null);
                }}
              >
                Отозвать
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
