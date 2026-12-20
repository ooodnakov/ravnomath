import { useCallback, useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import {
  Check,
  Megaphone,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ApiError } from '../api';
import { AppSelect } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { DatePicker } from '../components/DatePicker';
import { plural, questionCountLabel } from '../format';
import { isPlainLeftClick, navigate } from '../navigation';
import { sendGroupBroadcast } from '../platform/chatApi';
import { ChatGroupBroadcastModal } from '../platform/chat/ChatGroupBroadcastModal';
import { buildChatLink } from '../platform/chat/chatFormat';
import '../platform/chat.css';
import { countGradableQuestions } from '../questions';
import type { Homework } from '../types';
import {
  addGroupMembers,
  bulkAssignGroupHomework,
  createTeacherGroup,
  deleteTeacherGroup,
  fetchTeacherGroups,
  removeGroupMember,
  updateTeacherGroup,
} from './groupsApi';
import type { StudentGroup } from './groupsApi';
import { fetchHomeworkTemplates } from './teacherApi';
import type { StudentSummary } from './teacherTypes';

function toEndOfDayIso(dateStr: string): string | null {
  if (!dateStr.trim()) return null;
  const parsed = new Date(`${dateStr}T23:59:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export interface GroupsPanelProps {
  students: StudentSummary[];
  onGoToInvites: () => void;
  onAssigned?: () => void;
  onNavigate?: (path: string) => void;
}

export function GroupsPanel({
  students,
  onGoToInvites,
  onAssigned,
  onNavigate,
}: GroupsPanelProps) {
  const uid = useId();

  const [groups, setGroups] = useState<StudentGroup[]>([]);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create group form
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newStudentIds, setNewStudentIds] = useState<Set<string>>(() => new Set());
  const [creating, setCreating] = useState(false);

  // Per-group interactive state
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [membersGroupId, setMembersGroupId] = useState<string | null>(null);
  const [togglingMemberKey, setTogglingMemberKey] = useState<string | null>(null);

  const [assignGroupId, setAssignGroupId] = useState<string | null>(null);
  const [assignHwId, setAssignHwId] = useState('');
  const [assignTitleOverride, setAssignTitleOverride] = useState('');
  const [assignDueDate, setAssignDueDate] = useState('');
  const [assignMaxAttempts, setAssignMaxAttempts] = useState('3');
  const [assignShowAnswers, setAssignShowAnswers] = useState(true);
  const [assigning, setAssigning] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<StudentGroup | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [broadcastGroup, setBroadcastGroup] = useState<StudentGroup | null>(null);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const [groupList, hwList] = await Promise.all([
        fetchTeacherGroups(signal),
        fetchHomeworkTemplates(signal),
      ]);
      if (signal?.aborted) return;
      setGroups(groupList);
      setHomeworks(hwList);
      setAssignHwId((current) => current || hwList[0]?.id || '');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось загрузить группы. Попробуйте ещё раз.',
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const toggleNewStudent = (studentId: string) => {
    setNewStudentIds((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  };

  const handleCreateGroup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title || creating) return;

    setCreating(true);
    try {
      const created = await createTeacherGroup({
        title,
        description: newDescription.trim(),
        studentIds: [...newStudentIds],
      });
      setGroups((prev) => [created, ...prev]);
      setNewTitle('');
      setNewDescription('');
      setNewStudentIds(new Set());
      setCreatingOpen(false);
      showToast({ title: `Группа «${created.title}» создана`, type: 'success', timeout: 3500 });
    } catch (err) {
      showToast({
        title: 'Не получилось создать группу',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setCreating(false);
    }
  };

  const startEditGroup = (group: StudentGroup) => {
    setEditingGroupId(group.id);
    setEditTitle(group.title);
    setEditDescription(group.description);
    setMembersGroupId(null);
    setAssignGroupId(null);
  };

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>, groupId: string) => {
    event.preventDefault();
    const title = editTitle.trim();
    if (!title || savingEdit) return;

    setSavingEdit(true);
    try {
      const updated = await updateTeacherGroup(groupId, {
        title,
        description: editDescription.trim(),
      });
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      setEditingGroupId(null);
      showToast({ title: 'Группа обновлена', type: 'success', timeout: 3000 });
    } catch (err) {
      showToast({
        title: 'Не получилось обновить группу',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleMember = async (group: StudentGroup, studentId: string, isMember: boolean) => {
    const key = `${group.id}:${studentId}`;
    if (togglingMemberKey) return;
    setTogglingMemberKey(key);
    try {
      const updated = isMember
        ? await removeGroupMember(group.id, studentId)
        : await addGroupMembers(group.id, [studentId]);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    } catch (err) {
      showToast({
        title: 'Не получилось изменить состав группы',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setTogglingMemberKey(null);
    }
  };

  const openAssignPanel = (groupId: string) => {
    setAssignGroupId((current) => (current === groupId ? null : groupId));
    setMembersGroupId(null);
    setEditingGroupId(null);
    if (!assignHwId && homeworks[0]) {
      setAssignHwId(homeworks[0].id);
    }
  };

  const handleBulkAssign = async (event: FormEvent<HTMLFormElement>, group: StudentGroup) => {
    event.preventDefault();
    if (!assignHwId || assigning) return;

    const attempts = Number(assignMaxAttempts);
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 50) {
      showToast({ title: 'Число попыток должно быть от 1 до 50', type: 'error', timeout: 4000 });
      return;
    }

    setAssigning(true);
    try {
      const result = await bulkAssignGroupHomework(group.id, {
        homeworkId: assignHwId,
        titleOverride: assignTitleOverride.trim() || undefined,
        dueAt: toEndOfDayIso(assignDueDate),
        maxAttempts: attempts,
        showAnswersAfterReview: assignShowAnswers,
      });
      setAssignTitleOverride('');
      setAssignDueDate('');
      setAssignGroupId(null);
      onAssigned?.();
      showToast({
        title: `Работа назначена: ${result.assignedCount} ${plural(result.assignedCount, ['ученику', 'ученикам', 'ученикам'])}`,
        description: `Группа «${group.title}» получила задание и уведомления.`,
        type: 'success',
        timeout: 4000,
      });
    } catch (err) {
      showToast({
        title: 'Не получилось назначить работу группе',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setAssigning(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      const target = pendingDelete;
      await deleteTeacherGroup(target.id);
      setGroups((prev) => prev.filter((g) => g.id !== target.id));
      setPendingDelete(null);
      showToast({ title: `Группа «${target.title}» удалена`, type: 'success', timeout: 3500 });
    } catch (err) {
      showToast({
        title: 'Не получилось удалить группу',
        description: err instanceof ApiError ? err.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setDeleting(false);
    }
  };

  if (loading && groups.length === 0) {
    return (
      <p className="muted teacher-status-note" role="status">
        Загружаем группы и классы…
      </p>
    );
  }

  if (error && groups.length === 0) {
    return (
      <div className="notice notice--error teacher-error-box" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn--secondary" onClick={() => void loadData()}>
          Повторить
        </button>
      </div>
    );
  }

  return (
    <div className="teacher-stack">
      <div className="teacher-toolbar-row">
        <p className="meta">
          Объединяйте учеников по классам или потокам, чтобы назначать домашние работы всей группе в
          одно нажатие.
        </p>
        {groups.length > 0 || creatingOpen ? (
          <button
            type="button"
            className="btn teacher-btn-sm"
            onClick={() => setCreatingOpen((prev) => !prev)}
          >
            {creatingOpen ? (
              <X size={16} aria-hidden="true" />
            ) : (
              <Plus size={16} aria-hidden="true" />
            )}
            <span>{creatingOpen ? 'Скрыть форму' : 'Создать группу'}</span>
          </button>
        ) : null}
      </div>

      {creatingOpen ? (
        <section className="sheet teacher-panel-card" aria-label="Новая группа учеников">
          <div className="teacher-panel-card__head">
            <h3>Новая группа</h3>
          </div>

          <form className="teacher-form" onSubmit={handleCreateGroup}>
            <div className="teacher-form-row">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-new-title`}>
                  Название группы
                </label>
                <input
                  id={`${uid}-new-title`}
                  className="input"
                  type="text"
                  maxLength={120}
                  autoComplete="off"
                  placeholder="Например: 7А класс или ОГЭ — вторник"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-new-desc`}>
                  Описание
                </label>
                <input
                  id={`${uid}-new-desc`}
                  className="input"
                  type="text"
                  maxLength={500}
                  autoComplete="off"
                  placeholder="Необязательно: расписание или программа…"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                />
              </div>
            </div>

            {students.length > 0 ? (
              <div className="field">
                <span className="field__label">
                  Ученики в группе ({newStudentIds.size})
                </span>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                    gap: '6px 14px',
                  }}
                >
                  {students.map((student) => (
                    <label
                      key={student.id}
                      className="teacher-checkbox"
                      style={{ minHeight: 44 }}
                    >
                      <input
                        type="checkbox"
                        checked={newStudentIds.has(student.id)}
                        onChange={() => toggleNewStudent(student.id)}
                      />
                      <span>
                        {student.fullName}
                        {student.grade ? ` · ${student.grade}` : ''}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <p className="meta">
                Учеников пока нет. Вы можете создать группу сейчас и добавить учеников после их
                регистрации.
              </p>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <button type="submit" className="btn teacher-btn-sm" disabled={creating || !newTitle.trim()}>
                <Check size={16} aria-hidden="true" />
                <span>{creating ? 'Создаём…' : 'Сохранить группу'}</span>
              </button>
              <button
                type="button"
                className="btn btn--secondary teacher-btn-sm"
                disabled={creating}
                onClick={() => setCreatingOpen(false)}
              >
                Отмена
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {groups.length === 0 ? (
        <div className="sheet teacher-empty-card">
          <p className="teacher-empty-card__title">Групп пока нет</p>
          <p className="meta">
            Создайте первую группу или класс, чтобы отмечать учеников и выдавать общие домашние
            работы в одно нажатие.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              className="btn teacher-btn-sm"
              onClick={() => setCreatingOpen(true)}
            >
              <Plus size={16} aria-hidden="true" />
              <span>Создать группу</span>
            </button>
            {students.length === 0 ? (
              <button
                type="button"
                className="btn btn--secondary teacher-btn-sm"
                onClick={onGoToInvites}
              >
                <UserPlus size={16} aria-hidden="true" />
                <span>Пригласить учеников</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="teacher-stack">
          {groups.map((group) => {
            const memberIds = new Set(group.members.map((m) => m.id));
            const isEditing = editingGroupId === group.id;
            const isMembersOpen = membersGroupId === group.id;
            const isAssignOpen = assignGroupId === group.id;

            return (
              <article key={group.id} className="sheet teacher-panel-card">
                {isEditing ? (
                  <form className="teacher-form" onSubmit={(e) => void handleSaveEdit(e, group.id)}>
                    <div className="teacher-form-row">
                      <div className="field">
                        <label className="field__label" htmlFor={`${uid}-edit-title-${group.id}`}>
                          Название группы
                        </label>
                        <input
                          id={`${uid}-edit-title-${group.id}`}
                          className="input"
                          type="text"
                          maxLength={120}
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          required
                        />
                      </div>
                      <div className="field">
                        <label className="field__label" htmlFor={`${uid}-edit-desc-${group.id}`}>
                          Описание
                        </label>
                        <input
                          id={`${uid}-edit-desc-${group.id}`}
                          className="input"
                          type="text"
                          maxLength={500}
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                      <button type="submit" className="btn teacher-btn-sm" disabled={savingEdit}>
                        {savingEdit ? 'Сохраняем…' : 'Сохранить'}
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary teacher-btn-sm"
                        disabled={savingEdit}
                        onClick={() => setEditingGroupId(null)}
                      >
                        Отмена
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="teacher-panel-card__head">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                        <h3>{group.title}</h3>
                        <span className="teacher-pill teacher-pill--accent num">
                          {group.members.length}{' '}
                          {plural(group.members.length, ['ученик', 'ученика', 'учеников'])}
                        </span>
                      </div>
                      {group.description ? <p className="meta">{group.description}</p> : null}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <a
                        href={buildChatLink({ basePath: '/teacher/messages', groupId: group.id })}
                        className="btn btn--secondary teacher-btn-sm"
                        onClick={(event) => {
                          if (!isPlainLeftClick(event)) return;
                          event.preventDefault();
                          const target = buildChatLink({
                            basePath: '/teacher/messages',
                            groupId: group.id,
                          });
                          if (onNavigate) onNavigate(target);
                          else navigate(target);
                        }}
                      >
                        <MessageSquare size={15} aria-hidden="true" />
                        <span>Чат группы</span>
                      </a>
                      <button
                        type="button"
                        className="btn btn--secondary teacher-btn-sm"
                        disabled={group.members.length === 0}
                        title={
                          group.members.length === 0
                            ? 'Добавьте учеников в группу, чтобы отправить рассылку'
                            : undefined
                        }
                        onClick={() => setBroadcastGroup(group)}
                      >
                        <Megaphone size={15} aria-hidden="true" />
                        <span>Рассылка в личку</span>
                      </button>
                      <button
                        type="button"
                        className={isAssignOpen ? 'btn teacher-btn-sm' : 'btn btn--secondary teacher-btn-sm'}
                        onClick={() => openAssignPanel(group.id)}
                      >
                        <Send size={15} aria-hidden="true" />
                        <span>Назначить домашку группе</span>
                      </button>
                      <button
                        type="button"
                        className={
                          isMembersOpen
                            ? 'btn btn--secondary teacher-btn-sm'
                            : 'btn btn--quiet teacher-btn-sm'
                        }
                        onClick={() => {
                          setMembersGroupId((cur) => (cur === group.id ? null : group.id));
                          setAssignGroupId(null);
                          setEditingGroupId(null);
                        }}
                      >
                        <Users size={15} aria-hidden="true" />
                        <span>Состав</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn--quiet teacher-btn-sm"
                        aria-label={`Изменить группу ${group.title}`}
                        onClick={() => startEditGroup(group)}
                      >
                        <Pencil size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="student-card__delete"
                        aria-label={`Удалить группу ${group.title}`}
                        title="Удалить группу"
                        onClick={() => setPendingDelete(group)}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}

                {group.members.length > 0 ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {group.members.map((member) => (
                      <span key={member.id} className="teacher-pill">
                        {member.fullName}
                        {member.grade ? ` · ${member.grade}` : ''}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="meta">
                    В группе пока нет учеников. Нажмите «Состав», чтобы отметить участников.
                  </p>
                )}

                {isMembersOpen ? (
                  <div
                    style={{
                      paddingTop: 14,
                      borderTop: '1px solid var(--line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <p className="field__label">Отметьте учеников в группе «{group.title}»</p>
                    {students.length === 0 ? (
                      <p className="meta">
                        К вашему кабинету пока не привязаны ученики. Пригласите их во вкладке
                        приглашений.
                      </p>
                    ) : (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                          gap: '6px 14px',
                        }}
                      >
                        {students.map((student) => {
                          const checked = memberIds.has(student.id);
                          const busy = togglingMemberKey === `${group.id}:${student.id}`;
                          return (
                            <label
                              key={student.id}
                              className="teacher-checkbox"
                              style={{ minHeight: 44 }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={Boolean(togglingMemberKey)}
                                onChange={() => void handleToggleMember(group, student.id, checked)}
                              />
                              <span>
                                {student.fullName}
                                {student.grade ? ` · ${student.grade}` : ''}
                                {busy ? ' …' : ''}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}

                {isAssignOpen ? (
                  <div
                    style={{
                      paddingTop: 14,
                      borderTop: '1px solid var(--line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                    }}
                  >
                    {group.members.length === 0 ? (
                      <p className="notice" role="status">
                        Добавьте хотя бы одного ученика через кнопку «Состав», чтобы назначить
                        работу группе.
                      </p>
                    ) : homeworks.length === 0 ? (
                      <p className="meta">
                        Опубликованных домашних работ пока нет. Создайте работу в банке задач или
                        админ-панели.
                      </p>
                    ) : (
                      <form
                        className="teacher-form"
                        onSubmit={(e) => void handleBulkAssign(e, group)}
                      >
                        <div className="field">
                          <label className="field__label" htmlFor={`${uid}-hw-${group.id}`}>
                            Домашняя работа для группы ({group.members.length}{' '}
                            {plural(group.members.length, ['ученик', 'ученика', 'учеников'])})
                          </label>
                          <AppSelect
                            id={`${uid}-hw-${group.id}`}
                            className="teacher-select"
                            value={assignHwId}
                            onValueChange={setAssignHwId}
                            options={homeworks.map((hw) => ({
                              value: hw.id,
                              label: `${hw.title} (${questionCountLabel(countGradableQuestions(hw.questions))})`,
                            }))}
                          />
                        </div>

                        <div className="teacher-form-row">
                          <div className="field">
                            <label className="field__label" htmlFor={`${uid}-title-${group.id}`}>
                              Своё название
                            </label>
                            <input
                              id={`${uid}-title-${group.id}`}
                              className="input"
                              type="text"
                              maxLength={160}
                              placeholder="Необязательно…"
                              value={assignTitleOverride}
                              onChange={(e) => setAssignTitleOverride(e.target.value)}
                            />
                          </div>

                          <div className="field">
                            <label className="field__label" htmlFor={`${uid}-due-${group.id}`}>
                              Срок сдачи
                            </label>
                            <DatePicker
                              id={`${uid}-due-${group.id}`}
                              value={assignDueDate}
                              onChange={setAssignDueDate}
                            />
                          </div>

                          <div className="field field--narrow">
                            <label className="field__label" htmlFor={`${uid}-attempts-${group.id}`}>
                              Попыток
                            </label>
                            <input
                              id={`${uid}-attempts-${group.id}`}
                              className="input num"
                              type="number"
                              min={1}
                              max={50}
                              value={assignMaxAttempts}
                              onChange={(e) => setAssignMaxAttempts(e.target.value)}
                            />
                          </div>
                        </div>

                        <div className="teacher-checkbox-group">
                          <label className="teacher-checkbox" style={{ minHeight: 44 }}>
                            <input
                              type="checkbox"
                              checked={assignShowAnswers}
                              onChange={(e) => setAssignShowAnswers(e.target.checked)}
                            />
                            <span>Показывать правильные ответы после проверки</span>
                          </label>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                          <button type="submit" className="btn teacher-btn-sm" disabled={assigning}>
                            <Send size={15} aria-hidden="true" />
                            <span>
                              {assigning
                                ? 'Назначаем…'
                                : `Назначить группе (${group.members.length})`}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="btn btn--secondary teacher-btn-sm"
                            disabled={assigning}
                            onClick={() => setAssignGroupId(null)}
                          >
                            Отмена
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}

      {broadcastGroup ? (
        <ChatGroupBroadcastModal
          groupId={broadcastGroup.id}
          groupName={broadcastGroup.title}
          memberCount={broadcastGroup.members.length}
          onClose={() => setBroadcastGroup(null)}
          onSendBroadcast={sendGroupBroadcast}
        />
      ) : null}

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="teacher-dialog-backdrop" />
          <AlertDialog.Popup className="teacher-dialog-popup">
            <AlertDialog.Title className="teacher-dialog-title">
              Удалить группу?
            </AlertDialog.Title>
            <AlertDialog.Description className="teacher-dialog-text">
              {pendingDelete
                ? `Группа «${pendingDelete.title}» будет удалена. Аккаунты учеников и уже выданные им задания сохранятся.`
                : ''}
            </AlertDialog.Description>
            <div className="teacher-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn teacher-dialog-danger"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
