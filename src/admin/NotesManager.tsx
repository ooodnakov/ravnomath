import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Toast } from '@base-ui/react/toast';
import { Download, ExternalLink, FileText, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { ApiError, createNote, deleteNote } from '../api';
import type { ContentApiMode } from '../api';
import { TOPIC_FALLBACK, formatDate, noteCountLabel, sectionCountLabel } from '../format';
import { humanizeSlug, numericPrefixOf, parseNoteMarkdown } from '../math/frontmatter';
import { MathText } from '../math/MathText';
import type { Note, NoteInput } from '../types';
import { LessonEditorForm } from './LessonEditorForm';
import {
  countNoteSections,
  downloadNoteMarkdown,
  isMarkdownFile,
  noteTopic,
  sortAdminNotes,
  validateDraft,
} from './lessonImportExport';
import './admin-dialog.css';
import './notes-admin.css';

const ALL_TOPICS = '__all__';

export interface NotesManagerProps {
  secret: string;
  apiMode?: ContentApiMode;
  notes: Note[];
  topics: string[];
  canManageNote?: (note: Note) => boolean;
  onNoteSaved: (note: Note) => void;
  onNoteDeleted: (id: string) => void;
}

export function NotesManager({
  secret,
  apiMode = 'admin',
  notes,
  topics,
  canManageNote = () => true,
  onNoteSaved,
  onNoteDeleted,
}: NotesManagerProps) {
  const toast = Toast.useToastManager();
  const [editing, setEditing] = useState<'new' | Note | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedTopic, setSelectedTopic] = useState<string>(ALL_TOPICS);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      map.set(note.id, countNoteSections(note.content));
    }
    return map;
  }, [notes]);

  const topicStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) {
      const topic = noteTopic(note);
      counts.set(topic, (counts.get(topic) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => {
        if (a.topic === TOPIC_FALLBACK) return 1;
        if (b.topic === TOPIC_FALLBACK) return -1;
        return a.topic.localeCompare(b.topic, 'ru');
      });
  }, [notes]);

  useEffect(() => {
    if (
      selectedTopic !== ALL_TOPICS &&
      !topicStats.some((item) => item.topic === selectedTopic)
    ) {
      setSelectedTopic(ALL_TOPICS);
    }
  }, [selectedTopic, topicStats]);

  const visibleNotes = useMemo(() => {
    const filtered =
      selectedTopic === ALL_TOPICS
        ? notes
        : notes.filter((note) => noteTopic(note) === selectedTopic);
    return sortAdminNotes(filtered);
  }, [notes, selectedTopic]);

  const importMarkdownFiles = async (files: File[]) => {
    if (importing || files.length === 0) return;
    setImporting(true);
    let imported = 0;
    const skipped: string[] = [];

    try {
      for (const file of files) {
        if (!isMarkdownFile(file)) {
          skipped.push(`${file.name}: нужен файл .md`);
          continue;
        }

        let raw = '';
        try {
          raw = await file.text();
        } catch {
          skipped.push(`${file.name}: не удалось прочитать файл`);
          continue;
        }

        const parsed = parseNoteMarkdown(raw, {
          fallbackTitle: humanizeSlug(file.name),
          fallbackOrder: numericPrefixOf(file.name),
        });

        const payload: NoteInput = {
          title: parsed.title,
          topic: parsed.topic,
          summary: parsed.summary,
          content: parsed.content,
          ...(parsed.order !== null ? { order: parsed.order } : {}),
        };

        const validationErrors = validateDraft(payload);
        const firstError = Object.values(validationErrors)[0];
        if (firstError) {
          skipped.push(`${file.name}: ${firstError}`);
          continue;
        }

        try {
          const response = await createNote(secret, payload, apiMode);
          onNoteSaved(response.note);
          imported += 1;
        } catch (error) {
          const reason =
            error instanceof ApiError ? error.message : 'не удалось сохранить урок';
          skipped.push(`${file.name}: ${reason}`);
        }
      }
    } finally {
      setImporting(false);
    }

    const skippedPreview =
      skipped.length > 3
        ? `${skipped.slice(0, 3).join('; ')} и ещё ${skipped.length - 3}`
        : skipped.join('; ');

    if (imported > 0 && skipped.length === 0) {
      toast.add({
        title: `Импортировано: ${noteCountLabel(imported)}`,
        type: 'success',
        timeout: 4500,
      });
    } else if (imported > 0 && skipped.length > 0) {
      toast.add({
        title: `Импортировано: ${noteCountLabel(imported)}, пропущено: ${skipped.length}`,
        description: skippedPreview,
        type: 'success',
        timeout: 7000,
      });
    } else if (skipped.length > 0) {
      toast.add({
        title: 'Не получилось импортировать файлы',
        description: skippedPreview,
        type: 'error',
        timeout: 7000,
      });
    }
  };

  const handleImportInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (selected.length > 0) {
      void importMarkdownFiles(selected);
    }
  };

  const hasDraggedFiles = (event: DragEvent<HTMLDivElement>): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length > 0) {
      void importMarkdownFiles(dropped);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteNote(secret, pendingDelete.id, apiMode);
      onNoteDeleted(pendingDelete.id);
      toast.add({ title: 'Урок удалён', type: 'success', timeout: 4000 });
      setPendingDelete(null);
    } catch (error) {
      toast.add({
        title: 'Не получилось удалить урок',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setDeleting(false);
    }
  };

  if (editing !== null) {
    return (
      <LessonEditorForm
        secret={secret}
        apiMode={apiMode}
        initialNote={editing === 'new' ? null : editing}
        topics={topics}
        onCancel={() => setEditing(null)}
        onSaved={(saved) => {
          onNoteSaved(saved);
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div
      className={`admin-notes${dragging ? ' admin-notes--dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="admin-notes__toolbar">
        <p className="meta num" role="status" aria-live="polite">
          {notes.length === 0
            ? 'Уроков пока нет'
            : selectedTopic !== ALL_TOPICS
              ? `Показано: ${noteCountLabel(visibleNotes.length)} из ${notes.length}`
              : noteCountLabel(notes.length)}
        </p>
        <div className="admin-notes__toolbar-actions">
          <input
            ref={importInputRef}
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={handleImportInputChange}
          />
          <button
            type="button"
            className="btn btn--secondary"
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
          >
            <Upload size={17} aria-hidden="true" />
            {importing ? 'Импортируем…' : 'Импорт .md'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={importing}
            onClick={() => setEditing('new')}
          >
            <Plus size={18} aria-hidden="true" />
            Новый урок
          </button>
        </div>
      </div>

      {dragging ? (
        <div className="admin-notes__drop-banner" role="status" aria-live="polite">
          Отпустите файлы .md, чтобы импортировать уроки
        </div>
      ) : null}

      {topicStats.length > 1 ? (
        <div className="admin-notes__topics" role="group" aria-label="Фильтр по темам">
          <button
            type="button"
            className={`admin-topic-pill${selectedTopic === ALL_TOPICS ? ' admin-topic-pill--active' : ''}`}
            aria-pressed={selectedTopic === ALL_TOPICS}
            onClick={() => setSelectedTopic(ALL_TOPICS)}
          >
            <span>Все темы</span>
            <span className="admin-topic-pill__count num">{notes.length}</span>
          </button>
          {topicStats.map(({ topic, count }) => (
            <button
              key={topic}
              type="button"
              className={`admin-topic-pill${selectedTopic === topic ? ' admin-topic-pill--active' : ''}`}
              aria-pressed={selectedTopic === topic}
              onClick={() => setSelectedTopic(topic)}
            >
              <span>{topic}</span>
              <span className="admin-topic-pill__count num">{count}</span>
            </button>
          ))}
        </div>
      ) : null}

      {notes.length === 0 ? (
        <div className="sheet admin-notes__empty">
          <p className="admin-notes__empty-title">Уроков пока нет</p>
          <p className="meta">
            Добавьте первый урок с правилами, примерами и формулами в формате Markdown и KaTeX.
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => setEditing('new')}
          >
            Создать урок
          </button>
        </div>
      ) : (
        <div className="sheet admin-notes__sheet">
          <ul className="admin-notes__list">
            {visibleNotes.map((note) => {
              const topic = note.topic.trim();
              const date = formatDate(note.updatedAt || note.createdAt);
              const sections = sectionCountById.get(note.id) ?? 0;
              const metaParts = [
                sections > 0 ? sectionCountLabel(sections) : '',
                typeof note.order === 'number' && note.order !== 1000
                  ? `порядок ${note.order}`
                  : '',
                date,
              ].filter(Boolean);

              const canManage = canManageNote(note);

              return (
                <li className="admin-note" key={note.id}>
                  <span className="admin-note__icon" aria-hidden="true">
                    <FileText size={18} />
                  </span>
                  <div className="admin-note__main">
                    <div className="admin-note__head">
                      {topic ? <span className="topic-tag">{topic}</span> : null}
                      {note.source === 'repo' ? (
                        <span className="admin-note__source">Из файла</span>
                      ) : null}
                      {metaParts.length > 0 ? (
                        <span className="meta num">{metaParts.join(', ')}</span>
                      ) : null}
                    </div>
                    <p className="admin-note__title">{note.title}</p>
                    {note.summary ? (
                      <p className="admin-note__summary">
                        <MathText text={note.summary} />
                      </p>
                    ) : null}
                  </div>

                  <div className="admin-note__actions">
                    <a
                      className="btn btn--quiet admin-note__action"
                      href={`/notes/${encodeURIComponent(note.id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Открыть урок «${note.title}» на сайте`}
                    >
                      <ExternalLink size={16} aria-hidden="true" />
                      <span>Открыть</span>
                    </a>
                    <button
                      type="button"
                      className="btn btn--quiet admin-note__action"
                      onClick={() => downloadNoteMarkdown(note)}
                      aria-label={`Скачать урок «${note.title}» в формате .md`}
                    >
                      <Download size={16} aria-hidden="true" />
                      <span>Скачать .md</span>
                    </button>
                    {canManage ? (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary admin-note__action"
                          onClick={() => setEditing(note)}
                        >
                          <Pencil size={16} aria-hidden="true" />
                          <span>Изменить</span>
                        </button>
                        <button
                          type="button"
                          className="admin-note__delete"
                          onClick={() => setPendingDelete(note)}
                          aria-label={`Удалить урок «${note.title}»`}
                        >
                          <Trash2 size={17} aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="results-dialog-backdrop" />
          <AlertDialog.Popup className="results-dialog-popup">
            <AlertDialog.Title className="results-dialog-title">
              Удалить урок?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              {pendingDelete
                ? `Урок «${pendingDelete.title}» будет удалён с сайта. Отменить это действие нельзя.`
                : ''}
            </AlertDialog.Description>
            <div className="results-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn results-dialog-confirm"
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
