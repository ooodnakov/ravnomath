import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { Check, Copy, KeyRound, Link2, Plus, Search, Trash2, Unlink } from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, formatDateTime } from '../format';
import {
  createInvite,
  createMcpToken,
  deleteInvite,
  deleteMcpToken,
  fetchAdminUsers,
  fetchInvites,
  fetchMcpTokens,
  linkTeacherStudent,
  patchAdminUser,
  unlinkTeacherStudent,
} from './teacherApi';
import type {
  Course,
  InviteItem,
  McpTokenItem,
  PlatformUser,
  TeacherStudentLink,
  UserRole,
} from './teacherTypes';

const ROLE_LABELS: Record<UserRole, string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

export interface UsersAdminViewProps {
  mode: 'invites' | 'users';
  currentUser: PlatformUser;
  courses: Course[];
  onUsersMutated?: () => void;
}

export function UsersAdminView({
  mode,
  currentUser,
  courses,
  onUsersMutated,
}: UsersAdminViewProps) {
  if (mode === 'users') {
    return <AdminUsersSection currentUser={currentUser} onUsersMutated={onUsersMutated} />;
  }
  return <InvitesAndMcpSection currentUser={currentUser} courses={courses} />;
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

function InvitesAndMcpSection({
  currentUser,
  courses,
}: {
  currentUser: PlatformUser;
  courses: Course[];
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const toast = Toast.useToastManager();
  const { copiedKey, copy } = useCopyFlag();
  const isAdmin = currentUser.role === 'admin';

  // Invites
  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(true);
  const [inviteRole, setInviteRole] = useState<'student' | 'teacher'>('student');
  const [inviteCourseId, setInviteCourseId] = useState('');
  const [inviteMaxUses, setInviteMaxUses] = useState('1');
  const [inviteDays, setInviteDays] = useState('14');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [freshInvite, setFreshInvite] = useState<{ code: string; url: string } | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);

  // MCP Tokens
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
      setInvites(invList);
      setTokens(tokList);
    } finally {
      setInvitesLoading(false);
      setTokensLoading(false);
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
      const url = `${window.location.origin}/invite/${encodeURIComponent(res.code)}`;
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
      const url = `${window.location.origin}/api/mcp?key=${encodeURIComponent(res.token)}`;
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
      {/* Invite Link Generator */}
      <section className="sheet teacher-panel-card" aria-label="Ссылки-приглашения">
        <div className="teacher-panel-card__head">
          <h3>Приглашения</h3>
          <span className="meta">
            Ученик переходит по ссылке, задаёт пароль и автоматически привязывается к вашему кабинету.
          </span>
        </div>

        <form className="teacher-form" onSubmit={handleCreateInvite}>
          <div className="teacher-form-row">
            <div className="field field--kind">
              <label className="field__label" htmlFor={`${uid}-inv-role`}>
                Роль
              </label>
              <select
                id={`${uid}-inv-role`}
                className="input teacher-select"
                value={isAdmin ? inviteRole : 'student'}
                disabled={!isAdmin}
                onChange={(event) => setInviteRole(event.target.value as 'student' | 'teacher')}
              >
                <option value="student">Ученик</option>
                {isAdmin ? <option value="teacher">Преподаватель</option> : null}
              </select>
            </div>

            {courses.length > 0 ? (
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-inv-course`}>
                  Зачислить на курс
                </label>
                <select
                  id={`${uid}-inv-course`}
                  className="input teacher-select"
                  value={inviteCourseId}
                  onChange={(event) => setInviteCourseId(event.target.value)}
                >
                  <option value="">Без курса</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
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
              <button
                type="button"
                className="btn btn--secondary teacher-btn-sm"
                onClick={() => void copy('invite-url', freshInvite.url)}
              >
                {copiedKey === 'invite-url' ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Copy size={15} aria-hidden="true" />
                )}
                <span>{copiedKey === 'invite-url' ? 'Скопировано' : 'Скопировать ссылку'}</span>
              </button>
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
            <table className="teacher-table">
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
                    <td>
                      <code className="teacher-code" translate="no">
                        {inv.codePreview || '—'}
                      </code>
                    </td>
                    <td>{ROLE_LABELS[inv.role]}</td>
                    <td>{inv.courseId ? courseNameMap.get(inv.courseId) ?? 'Курс' : '—'}</td>
                    <td className="num">
                      {inv.usedCount} / {inv.maxUses}
                    </td>
                    <td>{inv.expiresAt ? formatDate(inv.expiresAt) : 'Бессрочно'}</td>
                    <td className="teacher-table__action-col">
                      <button
                        type="button"
                        className="btn btn--quiet teacher-btn-sm teacher-danger-link"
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

      {/* Personal MCP Tokens */}
      <section className="sheet teacher-panel-card" aria-label="Персональные MCP-токены">
        <div className="teacher-panel-card__head">
          <h3>Персональные MCP-токены</h3>
          <span className="meta">
            Доступ ИИ-помощника только к вашим ученикам, работам и банку заданий.
          </span>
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
                <button
                  type="button"
                  className="btn btn--secondary teacher-btn-sm"
                  onClick={() => void copy('mcp-token', freshToken.token)}
                >
                  {copiedKey === 'mcp-token' ? (
                    <Check size={15} aria-hidden="true" />
                  ) : (
                    <Copy size={15} aria-hidden="true" />
                  )}
                  <span>{copiedKey === 'mcp-token' ? 'Скопировано' : 'Скопировать токен'}</span>
                </button>
              </div>
            </div>

            <div className="secret-reveal__group">
              <span className="meta">Адрес MCP-сервера</span>
              <div className="secret-reveal__row">
                <code className="secret-reveal__code" translate="no">
                  {freshToken.url}
                </code>
                <button
                  type="button"
                  className="btn btn--secondary teacher-btn-sm"
                  onClick={() => void copy('mcp-url', freshToken.url)}
                >
                  {copiedKey === 'mcp-url' ? (
                    <Check size={15} aria-hidden="true" />
                  ) : (
                    <Copy size={15} aria-hidden="true" />
                  )}
                  <span>{copiedKey === 'mcp-url' ? 'Скопировано' : 'Скопировать URL'}</span>
                </button>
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
            <table className="teacher-table">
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
                    <td>{tok.label}</td>
                    <td>{formatDate(tok.createdAt)}</td>
                    <td>
                      {tok.lastUsedAt ? formatDateTime(tok.lastUsedAt) : 'Ещё не использовался'}
                    </td>
                    <td className="teacher-table__action-col">
                      <button
                        type="button"
                        className="btn btn--quiet teacher-btn-sm teacher-danger-link"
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

function AdminUsersSection({
  currentUser,
  onUsersMutated,
}: {
  currentUser: PlatformUser;
  onUsersMutated?: () => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const toast = Toast.useToastManager();

  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [links, setLinks] = useState<TeacherStudentLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Teacher-student link form
  const [linkTeacherId, setLinkTeacherId] = useState('');
  const [linkStudentId, setLinkStudentId] = useState('');
  const [linkNotes, setLinkNotes] = useState('');
  const [linking, setLinking] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState<{
    teacherId: string;
    studentId: string;
    label: string;
  } | null>(null);

  const loadUsers = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminUsers(signal);
      setUsers(data.users);
      setLinks(data.teacherStudents);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Не получилось загрузить пользователей.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadUsers(controller.signal);
    return () => controller.abort();
  }, [loadUsers]);

  const userById = useMemo(() => {
    const map = new Map<string, PlatformUser>();
    for (const u of users) map.set(u.id, u);
    return map;
  }, [users]);

  const teachers = useMemo(
    () => users.filter((u) => u.role === 'teacher' || u.role === 'admin'),
    [users],
  );

  const students = useMemo(() => users.filter((u) => u.role === 'student'), [users]);

  useEffect(() => {
    if (!linkTeacherId && teachers.length > 0) setLinkTeacherId(teachers[0].id);
    if (!linkStudentId && students.length > 0) setLinkStudentId(students[0].id);
  }, [teachers, students, linkTeacherId, linkStudentId]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (q) {
        if (!u.fullName.toLowerCase().includes(q) && !u.email.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [users, query, roleFilter]);

  const handleRoleChange = async (user: PlatformUser, nextRole: UserRole) => {
    if (busyUserId || user.role === nextRole) return;
    setBusyUserId(user.id);
    try {
      const updated = await patchAdminUser(user.id, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      onUsersMutated?.();
      toast.add({ title: `Роль обновлена: ${updated.fullName}`, type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось сменить роль',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleActive = async (user: PlatformUser) => {
    if (busyUserId || user.id === currentUser.id) return;
    setBusyUserId(user.id);
    try {
      const updated = await patchAdminUser(user.id, { active: !user.active });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      onUsersMutated?.();
      toast.add({
        title: updated.active ? 'Аккаунт включён' : 'Аккаунт отключён',
        type: 'success',
        timeout: 3000,
      });
    } catch (err) {
      toast.add({
        title: 'Не получилось обновить статус',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!linkTeacherId || !linkStudentId || linking) return;
    setLinking(true);
    try {
      await linkTeacherStudent({
        teacherId: linkTeacherId,
        studentId: linkStudentId,
        notes: linkNotes.trim() || undefined,
      });
      await loadUsers();
      setLinkNotes('');
      onUsersMutated?.();
      toast.add({ title: 'Ученик закреплён за преподавателем', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось создать связь',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setLinking(false);
    }
  };

  const handleUnlink = async (teacherId: string, studentId: string) => {
    try {
      await unlinkTeacherStudent(teacherId, studentId);
      setLinks((prev) =>
        prev.filter((l) => !(l.teacherId === teacherId && l.studentId === studentId)),
      );
      onUsersMutated?.();
      toast.add({ title: 'Связь удалена', type: 'success', timeout: 3000 });
    } catch (err) {
      toast.add({
        title: 'Не получилось удалить связь',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    }
  };

  if (loading && users.length === 0) {
    return (
      <p className="muted teacher-status-note" role="status">
        Загружаем пользователей…
      </p>
    );
  }

  if (error && users.length === 0) {
    return (
      <div className="notice notice--error teacher-error-box" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn--secondary" onClick={() => void loadUsers()}>
          Повторить
        </button>
      </div>
    );
  }

  return (
    <div className="teacher-stack">
      <section className="sheet teacher-panel-card" aria-label="Пользователи платформы">
        <div className="teacher-panel-card__head">
          <h3>Пользователи ({users.length})</h3>
        </div>

        <div className="queue-controls">
          <div className="teacher-search-wrap">
            <Search size={16} className="teacher-search-icon" aria-hidden="true" />
            <label className="sr-only" htmlFor={`${uid}-users-search`}>
              Поиск пользователя
            </label>
            <input
              id={`${uid}-users-search`}
              className="input teacher-search-input"
              type="search"
              autoComplete="off"
              value={query}
              placeholder="Поиск по имени или email…"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <label className="sr-only" htmlFor={`${uid}-users-role`}>
            Фильтр по роли
          </label>
          <select
            id={`${uid}-users-role`}
            className="input teacher-select"
            value={roleFilter}
            onChange={(event) => setRoleFilter(event.target.value)}
          >
            <option value="">Все роли</option>
            <option value="student">Ученики</option>
            <option value="teacher">Преподаватели</option>
            <option value="admin">Администраторы</option>
          </select>
        </div>

        <div className="teacher-table-wrap">
          <table className="teacher-table">
            <thead>
              <tr>
                <th>Пользователь</th>
                <th>Роль</th>
                <th>Статус</th>
                <th>Регистрация</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => {
                const isSelf = u.id === currentUser.id;
                const isBusy = busyUserId === u.id;
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="user-cell">
                        <span className="user-cell__name">
                          {u.fullName}
                          {isSelf ? ' (вы)' : ''}
                        </span>
                        <span className="meta" translate="no">
                          {u.email}
                        </span>
                      </div>
                    </td>
                    <td>
                      <select
                        className="input teacher-select teacher-select--compact"
                        aria-label={`Роль пользователя ${u.fullName}`}
                        value={u.role}
                        disabled={isBusy || isSelf}
                        onChange={(event) =>
                          void handleRoleChange(u, event.target.value as UserRole)
                        }
                      >
                        <option value="student">Ученик</option>
                        <option value="teacher">Преподаватель</option>
                        <option value="admin">Администратор</option>
                      </select>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`teacher-status-toggle${u.active ? ' teacher-status-toggle--on' : ' teacher-status-toggle--off'}`}
                        disabled={isBusy || isSelf}
                        onClick={() => void handleToggleActive(u)}
                      >
                        {u.active ? 'Активен' : 'Отключён'}
                      </button>
                    </td>
                    <td>{formatDate(u.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sheet teacher-panel-card" aria-label="Связи преподаватель и ученик">
        <div className="teacher-panel-card__head">
          <h3>Закрепление учеников за преподавателями</h3>
        </div>

        {teachers.length > 0 && students.length > 0 ? (
          <form className="teacher-form" onSubmit={handleLink}>
            <div className="teacher-form-row">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-link-teacher`}>
                  Преподаватель
                </label>
                <select
                  id={`${uid}-link-teacher`}
                  className="input teacher-select"
                  value={linkTeacherId}
                  onChange={(event) => setLinkTeacherId(event.target.value)}
                >
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName} ({ROLE_LABELS[t.role]})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-link-student`}>
                  Ученик
                </label>
                <select
                  id={`${uid}-link-student`}
                  className="input teacher-select"
                  value={linkStudentId}
                  onChange={(event) => setLinkStudentId(event.target.value)}
                >
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} ({s.email})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-link-notes`}>
                  Заметка
                </label>
                <input
                  id={`${uid}-link-notes`}
                  className="input"
                  type="text"
                  autoComplete="off"
                  value={linkNotes}
                  placeholder="Необязательно…"
                  onChange={(event) => setLinkNotes(event.target.value)}
                />
              </div>
            </div>

            <div>
              <button type="submit" className="btn btn--secondary teacher-btn-sm" disabled={linking}>
                <Plus size={15} aria-hidden="true" />
                <span>{linking ? 'Сохраняем…' : 'Связать'}</span>
              </button>
            </div>
          </form>
        ) : (
          <p className="meta">
            Чтобы создать связь, в системе нужен хотя бы один преподаватель и один ученик.
          </p>
        )}

        {links.length === 0 ? (
          <p className="meta">Связей преподаватель — ученик пока нет.</p>
        ) : (
          <div className="teacher-table-wrap">
            <table className="teacher-table">
              <thead>
                <tr>
                  <th>Преподаватель</th>
                  <th>Ученик</th>
                  <th>Заметка</th>
                  <th className="teacher-table__action-col">Действие</th>
                </tr>
              </thead>
              <tbody>
                {links.map((link) => {
                  const teacher = userById.get(link.teacherId);
                  const student = userById.get(link.studentId);
                  return (
                    <tr key={`${link.teacherId}:${link.studentId}`}>
                      <td>{teacher ? teacher.fullName : link.teacherId}</td>
                      <td>{student ? student.fullName : link.studentId}</td>
                      <td className="meta">{link.notes || '—'}</td>
                      <td className="teacher-table__action-col">
                        <button
                          type="button"
                          className="btn btn--quiet teacher-btn-sm teacher-danger-link"
                          onClick={() =>
                            setConfirmUnlink({
                              teacherId: link.teacherId,
                              studentId: link.studentId,
                              label: `${teacher ? teacher.fullName : link.teacherId} — ${student ? student.fullName : link.studentId}`,
                            })
                          }
                        >
                          <Unlink size={14} aria-hidden="true" />
                          <span>Отвязать</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <AlertDialog.Root
        open={confirmUnlink !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmUnlink(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              Удалить связь преподаватель — ученик?
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {confirmUnlink
                ? `Связь «${confirmUnlink.label}» будет удалена. Преподаватель потеряет доступ к работам ученика.`
                : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary">Отмена</AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                onClick={async () => {
                  if (!confirmUnlink) return;
                  await handleUnlink(confirmUnlink.teacherId, confirmUnlink.studentId);
                  setConfirmUnlink(null);
                }}
              >
                Отвязать
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
