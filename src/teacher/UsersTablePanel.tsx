import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { Plus, Search, Trash2, Unlink } from 'lucide-react';
import { ApiError } from '../api';
import { AppSelect } from '../components/AppSelect';
import { formatDate } from '../format';
import {
  deleteAdminUser,
  fetchAdminUsers,
  linkTeacherStudent,
  patchAdminUser,
  unlinkTeacherStudent,
} from './teacherApi';
import type { PlatformUser, TeacherStudentLink, UserRole } from './teacherTypes';

const ROLE_LABELS: Record<UserRole, string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

export interface UsersTablePanelProps {
  currentUser: PlatformUser;
  onUsersMutated?: () => void;
}

export function UsersTablePanel({ currentUser, onUsersMutated }: UsersTablePanelProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const toast = Toast.useToastManager();

  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [links, setLinks] = useState<TeacherStudentLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const [linkTeacherId, setLinkTeacherId] = useState('');
  const [linkStudentId, setLinkStudentId] = useState('');
  const [linkNotes, setLinkNotes] = useState('');
  const [linking, setLinking] = useState(false);

  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'unlink'; teacherId: string; studentId: string; label: string }
    | { kind: 'deleteUser'; user: PlatformUser }
    | null
  >(null);
  const [confirming, setConfirming] = useState(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const isAdmin = currentUser.role === 'admin';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadUsers = useCallback(
    async (force = false) => {
      if (!isAdmin) {
        if (mountedRef.current) setLoading(false);
        return;
      }
      if (!force && inFlightRef.current) {
        return inFlightRef.current;
      }
      if (mountedRef.current) {
        setLoading(true);
        setError(null);
      }
      let req: Promise<void> | null = null;
      req = (async () => {
        try {
          const data = await fetchAdminUsers();
          if (!mountedRef.current) return;
          setUsers(data.users);
          setLinks(data.teacherStudents);
        } catch (err) {
          if (!mountedRef.current) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setError(err instanceof ApiError ? err.message : 'Не получилось загрузить пользователей.');
        } finally {
          if (inFlightRef.current === req) {
            inFlightRef.current = null;
          }
          if (mountedRef.current) setLoading(false);
        }
      })();
      inFlightRef.current = req;
      return req;
    },
    [isAdmin],
  );

  useEffect(() => {
    void loadUsers();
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
    if ((!linkTeacherId || !teachers.some((t) => t.id === linkTeacherId)) && teachers.length > 0) {
      setLinkTeacherId(teachers[0].id);
    } else if (teachers.length === 0 && linkTeacherId) {
      setLinkTeacherId('');
    }
    if ((!linkStudentId || !students.some((s) => s.id === linkStudentId)) && students.length > 0) {
      setLinkStudentId(students[0].id);
    } else if (students.length === 0 && linkStudentId) {
      setLinkStudentId('');
    }
  }, [teachers, students, linkTeacherId, linkStudentId]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (q) {
        if (
          !u.fullName.toLowerCase().includes(q) &&
          !u.email.toLowerCase().includes(q) &&
          !(u.grade ?? '').toLowerCase().includes(q)
        ) {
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
      await loadUsers(true);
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

  const handleConfirmAction = async () => {
    if (!confirmAction || confirming) return;
    setConfirming(true);
    try {
      if (confirmAction.kind === 'unlink') {
        const { teacherId, studentId } = confirmAction;
        await unlinkTeacherStudent(teacherId, studentId);
        setLinks((prev) =>
          prev.filter((l) => !(l.teacherId === teacherId && l.studentId === studentId)),
        );
        onUsersMutated?.();
        toast.add({ title: 'Связь удалена', type: 'success', timeout: 3000 });
      } else {
        const deletedId = confirmAction.user.id;
        await deleteAdminUser(deletedId);
        setUsers((prev) => prev.filter((u) => u.id !== deletedId));
        setLinks((prev) =>
          prev.filter((l) => l.teacherId !== deletedId && l.studentId !== deletedId),
        );
        onUsersMutated?.();
        toast.add({ title: 'Пользователь удалён', type: 'success', timeout: 3500 });
      }
      setConfirmAction(null);
    } catch (err) {
      toast.add({
        title:
          confirmAction.kind === 'unlink'
            ? 'Не получилось удалить связь'
            : 'Не получилось удалить пользователя',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setConfirming(false);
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
        <button type="button" className="btn btn--secondary" onClick={() => void loadUsers(true)}>
          Повторить
        </button>
      </div>
    );
  }

  return (
    <div className="teacher-stack">
      <section className="sheet teacher-panel-card" aria-label="Пользователи платформы">
        <div className="teacher-panel-card__head">
          <h2>Пользователи ({users.length})</h2>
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
          <AppSelect
            id={`${uid}-users-role`}
            className="teacher-select"
            value={roleFilter}
            onValueChange={setRoleFilter}
            options={[
              { value: '', label: 'Все роли' },
              { value: 'student', label: 'Ученики' },
              { value: 'teacher', label: 'Преподаватели' },
              { value: 'admin', label: 'Администраторы' },
            ]}
          />
        </div>

        <div className="teacher-table-wrap">
          <table className="teacher-table teacher-table--responsive">
            <thead>
              <tr>
                <th>Пользователь</th>
                <th>Роль</th>
                <th>Статус</th>
                <th>Регистрация</th>
                <th className="teacher-table__action-col">Действие</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => {
                const isSelf = u.id === currentUser.id;
                const isBusy = busyUserId === u.id;
                return (
                  <tr key={u.id}>
                    <td className="teacher-table__primary-cell">
                      <div className="user-cell">
                        <span className="user-cell__name">
                          {u.fullName}
                          {isSelf ? ' (вы)' : ''}
                        </span>
                        <span className="meta">
                          <span translate="no">{u.email}</span>
                          {u.grade ? (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{u.grade}</span>
                            </>
                          ) : null}
                        </span>
                      </div>
                    </td>
                    <td data-label="Роль">
                      <AppSelect
                        className="teacher-select teacher-select--compact"
                        ariaLabel={`Роль пользователя ${u.fullName}`}
                        value={u.role}
                        disabled={isBusy || isSelf}
                        onValueChange={(nextValue) =>
                          void handleRoleChange(u, nextValue as UserRole)
                        }
                        options={[
                          { value: 'student', label: 'Ученик' },
                          { value: 'teacher', label: 'Преподаватель' },
                          { value: 'admin', label: 'Администратор' },
                        ]}
                      />
                    </td>
                    <td data-label="Статус">
                      <button
                        type="button"
                        className={`teacher-status-toggle${u.active ? ' teacher-status-toggle--on' : ' teacher-status-toggle--off'}`}
                        disabled={isBusy || isSelf}
                        onClick={() => void handleToggleActive(u)}
                      >
                        {u.active ? 'Активен' : 'Отключён'}
                      </button>
                    </td>
                    <td data-label="Регистрация">{formatDate(u.createdAt)}</td>
                    <td className="teacher-table__action-col">
                      {isSelf ? (
                        <span className="meta">—</span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--quiet teacher-btn-sm teacher-danger-link teacher-danger-link--visible"
                          aria-label={`Удалить пользователя ${u.fullName}`}
                          disabled={isBusy}
                          onClick={() => setConfirmAction({ kind: 'deleteUser', user: u })}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>Удалить</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sheet teacher-panel-card" aria-label="Связи преподаватель и ученик">
        <div className="teacher-panel-card__head">
          <h2>Закрепление учеников за преподавателями</h2>
        </div>

        {teachers.length > 0 && students.length > 0 ? (
          <form className="teacher-form" onSubmit={handleLink}>
            <div className="teacher-form-row">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-link-teacher`}>
                  Преподаватель
                </label>
                <AppSelect
                  id={`${uid}-link-teacher`}
                  className="teacher-select"
                  value={linkTeacherId}
                  onValueChange={setLinkTeacherId}
                  options={teachers.map((t) => ({
                    value: t.id,
                    label: `${t.fullName} (${ROLE_LABELS[t.role]})`,
                  }))}
                />
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-link-student`}>
                  Ученик
                </label>
                <AppSelect
                  id={`${uid}-link-student`}
                  className="teacher-select"
                  value={linkStudentId}
                  onValueChange={setLinkStudentId}
                  options={students.map((s) => ({
                    value: s.id,
                    label: `${s.fullName} (${s.email})`,
                  }))}
                />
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
            <table className="teacher-table teacher-table--responsive">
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
                      <td data-label="Преподаватель">
                        {teacher ? teacher.fullName : link.teacherId}
                      </td>
                      <td data-label="Ученик">
                        {student ? student.fullName : link.studentId}
                      </td>
                      <td data-label="Заметка" className="meta">
                        {link.notes || '—'}
                      </td>
                      <td className="teacher-table__action-col">
                        <button
                          type="button"
                          className="btn btn--quiet teacher-btn-sm teacher-danger-link teacher-danger-link--visible"
                          onClick={() =>
                            setConfirmAction({
                              kind: 'unlink',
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
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && !confirming) setConfirmAction(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              {confirmAction?.kind === 'deleteUser'
                ? 'Удалить пользователя?'
                : 'Удалить связь преподаватель — ученик?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {confirmAction?.kind === 'deleteUser'
                ? `Учётная запись «${confirmAction.user.fullName}» (${confirmAction.user.email}), назначения, сдачи, учебные планы и загруженные файлы будут удалены без возможности восстановления.`
                : confirmAction
                  ? `Связь «${confirmAction.label}» будет удалена. Преподаватель потеряет доступ к работам ученика.`
                  : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={confirming}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                disabled={confirming}
                onClick={() => void handleConfirmAction()}
              >
                {confirming
                  ? 'Удаляем…'
                  : confirmAction?.kind === 'deleteUser'
                    ? 'Удалить'
                    : 'Отвязать'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
