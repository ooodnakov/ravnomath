import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Columns2, PenTool, Plus, Search, Trash2, Users } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import type { AppSelectOption } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { formatDateTime } from '../format';
import { ApiError, isAbortError } from '../http';
import {
  createWhiteboard,
  deleteWhiteboard,
  fetchWhiteboards,
} from './whiteboardApi';
import type { LinkedTeacherOption, WhiteboardSummary } from './whiteboardApi';
import './whiteboard.css';

export interface WhiteboardStudentOption {
  id: string;
  fullName: string;
}

export interface WhiteboardsCatalogProps {
  mode: 'student' | 'teacher';
  studentIdFilter?: string;
  students?: WhiteboardStudentOption[];
  canSplit?: boolean;
  onOpenBoard: (board: WhiteboardSummary) => void;
  onOpenBoardInSplit?: (board: WhiteboardSummary) => void;
  onBoardsChanged?: (boards: WhiteboardSummary[]) => void;
}

export function WhiteboardsCatalog({
  mode,
  studentIdFilter,
  students = [],
  canSplit = false,
  onOpenBoard,
  onOpenBoardInSplit,
  onBoardsChanged,
}: WhiteboardsCatalogProps) {
  const [boards, setBoards] = useState<WhiteboardSummary[]>([]);
  const [linkedTeachers, setLinkedTeachers] = useState<LinkedTeacherOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const [newTitle, setNewTitle] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState(studentIdFilter ?? '');
  const [shareWithTeacher, setShareWithTeacher] = useState(true);
  const [creating, setCreating] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState<WhiteboardSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const onBoardsChangedRef = useRef(onBoardsChanged);
  onBoardsChangedRef.current = onBoardsChanged;

  useEffect(() => {
    if (studentIdFilter !== undefined) {
      setSelectedStudentId(studentIdFilter);
    }
  }, [studentIdFilter]);

  const loadBoards = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchWhiteboards({
          studentId: studentIdFilter || undefined,
          signal,
        });
        setBoards(res.boards);
        setLinkedTeachers(res.linkedTeachers);
        onBoardsChangedRef.current?.(res.boards);
      } catch (err) {
        if (isAbortError(err)) return;
        setError(err instanceof ApiError ? err.message : 'Не получилось загрузить доски.');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [studentIdFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadBoards(controller.signal);
    return () => controller.abort();
  }, [loadBoards]);

  const studentSelectOptions = useMemo<AppSelectOption[]>(() => {
    const items: AppSelectOption[] = [{ value: '', label: 'Личная доска (без ученика)' }];
    for (const s of students) {
      items.push({ value: s.id, label: `Общая с ${s.fullName}` });
    }
    return items;
  }, [students]);

  const filteredBoards = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return boards;
    return boards.filter(
      (board) =>
        board.title.toLowerCase().includes(q) ||
        (board.studentName ?? '').toLowerCase().includes(q) ||
        (board.teacherName ?? '').toLowerCase().includes(q) ||
        (board.groupName ?? '').toLowerCase().includes(q),
    );
  }, [boards, query]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    try {
      const created = await createWhiteboard({
        title: newTitle.trim() || 'Новая доска',
        ...(mode === 'teacher'
          ? { studentId: selectedStudentId || null }
          : {
              shareWithTeacher: linkedTeachers.length > 0 ? shareWithTeacher : false,
              teacherId: linkedTeachers[0]?.id ?? null,
            }),
      });
      setNewTitle('');
      const nextBoards = [created, ...boards];
      setBoards(nextBoards);
      onBoardsChangedRef.current?.(nextBoards);
      onOpenBoard(created);
    } catch (err) {
      showToast({
        title: err instanceof ApiError ? err.message : 'Не получилось создать доску.',
        type: 'error',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteWhiteboard(confirmDelete.id);
      const nextBoards = boards.filter((item) => item.id !== confirmDelete.id);
      setBoards(nextBoards);
      onBoardsChangedRef.current?.(nextBoards);
      setConfirmDelete(null);
      showToast({ title: 'Доска удалена.', type: 'success' });
    } catch (err) {
      showToast({
        title: err instanceof ApiError ? err.message : 'Не получилось удалить доску.',
        type: 'error',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="wb-boards-catalog">
      <div className="wb-boards-head">
        <div>
          <h1 className="wb-boards-head__title">Интерактивные доски</h1>
          <p className="wb-boards-head__sub">
            {mode === 'teacher'
              ? 'Общие холсты для совместного разбора задач, чертежей и формул в реальном времени.'
              : 'Рисуйте чертежи, решайте задачи вместе с преподавателем и открывайте доску рядом с уроком.'}
          </p>
        </div>

        <div className="wb-boards-toolbar">
          <div className="wb-boards-search">
            <Search size={15} className="wb-boards-search__icon" aria-hidden="true" />
            <input
              type="search"
              className="wb-boards-search__input"
              placeholder="Поиск доски или участника"
              aria-label="Поиск доски"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
      </div>

      <form className="sheet wb-boards-create" onSubmit={handleCreate}>
        <div className="wb-boards-create__row">
          <input
            type="text"
            className="wb-boards-create__input"
            placeholder="Название новой доски, например: Разбор квадратных уравнений"
            aria-label="Название новой доски"
            maxLength={140}
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
          />

          {mode === 'teacher' && !studentIdFilter && students.length > 0 ? (
            <div className="wb-boards-create__select">
              <AppSelect
                value={selectedStudentId}
                onValueChange={setSelectedStudentId}
                options={studentSelectOptions}
                ariaLabel="Доступ к доске"
              />
            </div>
          ) : null}

          {mode === 'student' && linkedTeachers.length > 0 ? (
            <label className="wb-boards-create__toggle">
              <input
                type="checkbox"
                checked={shareWithTeacher}
                onChange={(event) => setShareWithTeacher(event.target.checked)}
              />
              <span>Общая с преподавателем ({linkedTeachers[0].fullName})</span>
            </label>
          ) : null}

          <button type="submit" className="btn" disabled={creating}>
            <Plus size={16} aria-hidden="true" />
            <span>{creating ? 'Создаём…' : 'Новая доска'}</span>
          </button>
        </div>
      </form>

      {error ? (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="notice" role="status" aria-live="polite">
          Загружаем доски…
        </p>
      ) : filteredBoards.length === 0 ? (
        <div className="sheet wb-boards-empty">
          <p className="muted" style={{ margin: 0 }}>
            {boards.length === 0
              ? 'Пока нет ни одной доски. Создайте первую выше, чтобы начать рисовать и разбирать формулы.'
              : 'По вашему запросу досок не найдено.'}
          </p>
        </div>
      ) : (
        <div className="wb-boards-grid">
          {filteredBoards.map((board) => (
            <article key={board.id} className="sheet wb-board-card">
              <div>
                <div className="wb-board-card__top">
                  <h2 className="wb-board-card__title">{board.title}</h2>
                </div>

                <div className="wb-board-card__badges">
                  {board.activeCount > 0 ? (
                    <span className="wb-board-badge wb-board-badge--live num">
                      Сейчас онлайн: {board.activeCount}
                    </span>
                  ) : null}

                  <span
                    className={`wb-board-badge${board.isShared ? ' wb-board-badge--shared' : ''}`}
                  >
                    <Users size={12} aria-hidden="true" />
                    <span>
                      {board.groupId
                        ? board.groupName
                          ? `Группа «${board.groupName}»`
                          : 'Доска группы'
                        : board.isShared
                          ? mode === 'teacher'
                            ? board.studentName || 'Общая с учеником'
                            : board.teacherName
                              ? `С ${board.teacherName}`
                              : 'Общая с преподавателем'
                          : 'Личная'}
                    </span>
                  </span>

                  <span className="wb-board-badge num">Элементов: {board.elementCount}</span>
                </div>
              </div>

              <p className="wb-board-card__meta">Обновлена {formatDateTime(board.updatedAt)}</p>

              <div className="wb-board-card__actions">
                <button
                  type="button"
                  className="btn wb-board-card__open"
                  onClick={() => onOpenBoard(board)}
                >
                  <PenTool size={15} aria-hidden="true" />
                  <span>Открыть доску</span>
                </button>

                {canSplit && onOpenBoardInSplit ? (
                  <button
                    type="button"
                    className="btn btn--secondary wb-board-card__icon-btn"
                    title="Открыть справа рядом с уроком"
                    aria-label={`Открыть доску «${board.title}» в правой панели`}
                    onClick={() => onOpenBoardInSplit(board)}
                  >
                    <Columns2 size={16} aria-hidden="true" />
                  </button>
                ) : null}

                <button
                  type="button"
                  className="btn btn--quiet wb-board-card__icon-btn wb-board-card__icon-btn--danger"
                  title="Удалить доску"
                  aria-label={`Удалить доску «${board.title}»`}
                  onClick={() => setConfirmDelete(board)}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <AlertDialog.Root
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => {
          if (!open && !deleting) setConfirmDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="wb-formula-backdrop" />
          <AlertDialog.Popup className="sheet wb-formula-dialog">
            <AlertDialog.Title className="wb-formula-dialog__title">
              Удалить доску
            </AlertDialog.Title>
            <AlertDialog.Description className="muted" style={{ margin: 0 }}>
              Доска «{confirmDelete?.title}» и все её элементы будут удалены без возможности
              восстановления.
            </AlertDialog.Description>
            <div className="wb-formula-dialog__foot" style={{ justifyContent: 'flex-end' }}>
              <AlertDialog.Close type="button" className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn wb-btn-danger"
                disabled={deleting}
                onClick={handleDelete}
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
