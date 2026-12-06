import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { Check, NotebookPen, Pencil, Trash2, X } from 'lucide-react';
import { ApiError } from '../api';
import { formatDateTime } from '../format';
import { MathText } from '../math/MathText';
import {
  createLessonNote,
  deleteLessonNote,
  fetchLessonNotes,
  updateLessonNote,
} from '../platform/studentApi';
import type { LessonNote } from '../platform/studentTypes';
import {
  addGuestLessonNote,
  deleteGuestLessonNote,
  readGuestLessonNotes,
  updateGuestLessonNote,
} from './lessonNotesStorage';
import {
  boundingBoxOfRects,
  extractSelectionAnchor,
  findAnchorRange,
  findHitHighlightId,
  measureHighlightRects,
} from './textAnchor';
import type { HighlightRect, SelectionAnchorData } from './textAnchor';

const MAX_NOTE_LENGTH = 5000;
const POPOVER_WIDTH = 340;

interface MeasuredHighlight {
  id: string;
  note: LessonNote;
  rects: HighlightRect[];
  box: HighlightRect;
  markerTop: number;
}

export interface LessonSelectionNotesProps {
  lessonId: string;
  lessonTitle: string;
  lessonTopic: string;
  contentKey: string;
  isAuthenticated: boolean;
  drawerOpen: boolean;
  onDrawerOpenChange: (open: boolean) => void;
  onCountChange?: (count: number) => void;
  beforeBody?: ReactNode;
  children: ReactNode;
}

function clampPopoverLeft(anchorCenterX: number, stageWidth: number): number {
  const width = Math.min(POPOVER_WIDTH, Math.max(240, stageWidth - 16));
  const raw = anchorCenterX - width / 2;
  return Math.max(8, Math.min(raw, Math.max(8, stageWidth - width - 8)));
}

function clampToolbarLeft(anchorCenterX: number, stageWidth: number): number {
  const toolbarHalf = 86;
  return Math.max(toolbarHalf + 4, Math.min(anchorCenterX, Math.max(toolbarHalf + 4, stageWidth - toolbarHalf - 4)));
}

function truncateQuote(quote: string, max = 140): string {
  const clean = quote.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

export function LessonSelectionNotes({
  lessonId,
  lessonTitle,
  lessonTopic,
  contentKey,
  isAuthenticated,
  drawerOpen,
  onDrawerOpenChange,
  onCountChange,
  beforeBody,
  children,
}: LessonSelectionNotesProps) {
  const uid = useId();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const [notes, setNotes] = useState<LessonNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Selection toolbar vs composer popover state
  const [pendingSelection, setPendingSelection] = useState<SelectionAnchorData | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [savingNew, setSavingNew] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Active viewed/edited note popover
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Measured DOM highlight rectangles
  const [highlights, setHighlights] = useState<MeasuredHighlight[]>([]);
  const [stageWidth, setStageWidth] = useState(640);

  useEffect(() => {
    onCountChange?.(notes.length);
  }, [notes.length, onCountChange]);

  // Reset transient UI when switching lessons
  useEffect(() => {
    setPendingSelection(null);
    setComposerOpen(false);
    setDraftContent('');
    setFormError(null);
    setActiveNoteId(null);
    setEditingNoteId(null);
    setActionError(null);
  }, [lessonId]);

  // Load saved notes (Postgres for signed-in users, localStorage for guests)
  useEffect(() => {
    if (!isAuthenticated) {
      setNotes(readGuestLessonNotes(lessonId));
      setLoading(false);
      setLoadError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    fetchLessonNotes(lessonId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setNotes(res.notes);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof ApiError ? err.message : 'Не получилось загрузить заметки к уроку.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [lessonId, isAuthenticated]);

  // Recompute highlight rectangles whenever notes, lesson content, or layout size changes
  const recomputeHighlights = useCallback(() => {
    const stageEl = stageRef.current;
    const bodyEl = bodyRef.current;
    if (!stageEl || !bodyEl) return;

    setStageWidth(stageEl.clientWidth || 640);

    const measured: MeasuredHighlight[] = [];
    for (const note of notes) {
      if (!note.quote) continue;
      const range = findAnchorRange(bodyEl, {
        quote: note.quote,
        prefix: note.prefix,
        suffix: note.suffix,
      });
      if (!range) continue;
      const rects = measureHighlightRects(stageEl, range);
      const box = boundingBoxOfRects(rects);
      if (!box || rects.length === 0) continue;
      measured.push({ id: note.id, note, rects, box, markerTop: box.top });
    }

    // Sort top-to-bottom and prevent right-margin badge collisions (44px touch targets)
    measured.sort((a, b) => a.box.top - b.box.top);
    let lastMarkerTop = -Infinity;
    for (const item of measured) {
      const target = Math.max(item.box.top, lastMarkerTop + 44);
      item.markerTop = target;
      lastMarkerTop = target;
    }

    setHighlights(measured);
  }, [notes]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(recomputeHighlights);
    const bodyEl = bodyRef.current;
    if (!bodyEl || typeof ResizeObserver === 'undefined') {
      return () => window.cancelAnimationFrame(frame);
    }

    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(recomputeHighlights);
    });
    observer.observe(bodyEl);
    window.addEventListener('resize', recomputeHighlights);

    // Also recompute once webfonts finish loading (KaTeX / Literata metrics)
    let cancelled = false;
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      void document.fonts.ready.then(() => {
        if (!cancelled) recomputeHighlights();
      });
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', recomputeHighlights);
    };
  }, [recomputeHighlights, contentKey]);

  // Read current DOM selection inside lesson body
  const syncSelection = useCallback(() => {
    if (composerOpen) return;
    const bodyEl = bodyRef.current;
    const stageEl = stageRef.current;
    if (!bodyEl || !stageEl) return;

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setPendingSelection(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const extracted = extractSelectionAnchor(bodyEl, stageEl, range);
    if (!extracted) {
      setPendingSelection(null);
      return;
    }

    setActiveNoteId(null);
    setEditingNoteId(null);
    setPendingSelection(extracted);
  }, [composerOpen]);

  useEffect(() => {
    let timer: number | undefined;
    const onSelectionChange = () => {
      if (composerOpen) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(syncSelection, 80);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [composerOpen, syncSelection]);

  // Close popovers on Escape or outside click
  useEffect(() => {
    if (!composerOpen && !activeNoteId && !pendingSelection) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setComposerOpen(false);
      setPendingSelection(null);
      setActiveNoteId(null);
      setEditingNoteId(null);
      setFormError(null);
      setActionError(null);
    };

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (stageRef.current?.contains(target)) return;
      setComposerOpen(false);
      setPendingSelection(null);
      setActiveNoteId(null);
      setEditingNoteId(null);
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [composerOpen, activeNoteId, pendingSelection]);

  // Focus composer textarea and keep opened popover visible inside viewport
  useEffect(() => {
    if (!composerOpen && !activeNoteId) return;
    const frame = window.requestAnimationFrame(() => {
      if (composerOpen) {
        composerRef.current?.focus({ preventScroll: true });
      }
      const pop = popoverRef.current;
      if (!pop) return;
      const rect = pop.getBoundingClientRect();
      const viewportH = window.innerHeight || document.documentElement.clientHeight;
      if (rect.bottom > viewportH - 12 || rect.top < 12) {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        pop.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [composerOpen, activeNoteId]);

  const activeHighlight = useMemo(
    () => (activeNoteId ? highlights.find((h) => h.id === activeNoteId) ?? null : null),
    [activeNoteId, highlights],
  );

  const activeNote = useMemo(
    () => (activeNoteId ? notes.find((n) => n.id === activeNoteId) ?? null : null),
    [activeNoteId, notes],
  );

  const handleOpenComposerFromSelection = () => {
    if (!pendingSelection) return;
    setDraftContent('');
    setFormError(null);
    setActiveNoteId(null);
    setEditingNoteId(null);
    setComposerOpen(true);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
  };

  const handleCancelComposer = () => {
    setComposerOpen(false);
    setPendingSelection(null);
    setDraftContent('');
    setFormError(null);
  };

  const handleCreateNote = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!pendingSelection) return;

    const trimmed = draftContent.trim();
    if (!trimmed) {
      setFormError('Введите текст заметки.');
      return;
    }
    if (trimmed.length > MAX_NOTE_LENGTH) {
      setFormError(`Слишком длинная заметка — максимум ${MAX_NOTE_LENGTH} символов.`);
      return;
    }

    setSavingNew(true);
    setFormError(null);
    try {
      let created: LessonNote;
      if (isAuthenticated) {
        const res = await createLessonNote(lessonId, trimmed, {
          quote: pendingSelection.quote,
          prefix: pendingSelection.prefix,
          suffix: pendingSelection.suffix,
        });
        created = res.note;
      } else {
        created = addGuestLessonNote(lessonId, trimmed, {
          lessonTitle,
          lessonTopic,
          quote: pendingSelection.quote,
          prefix: pendingSelection.prefix,
          suffix: pendingSelection.suffix,
        });
      }
      setNotes((prev) => [created, ...prev]);
      setComposerOpen(false);
      setPendingSelection(null);
      setDraftContent('');
      setActiveNoteId(created.id);
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiError ? err.message : 'Не получилось сохранить заметку. Попробуйте ещё раз.',
      );
    } finally {
      setSavingNew(false);
    }
  };

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleCreateNote();
    }
  };

  const handleStartEdit = (entry: LessonNote) => {
    setEditingNoteId(entry.id);
    setEditContent(entry.content);
    setActionError(null);
  };

  const handleSaveEdit = async (entryId: string) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      setActionError('Текст заметки не может быть пустым.');
      return;
    }
    if (trimmed.length > MAX_NOTE_LENGTH) {
      setActionError(`Слишком длинная заметка — максимум ${MAX_NOTE_LENGTH} символов.`);
      return;
    }

    setBusyId(entryId);
    setActionError(null);
    try {
      let updated: LessonNote | null = null;
      if (isAuthenticated) {
        const res = await updateLessonNote(entryId, trimmed);
        updated = res.note;
      } else {
        updated = updateGuestLessonNote(lessonId, entryId, trimmed);
      }
      if (updated) {
        const saved = updated;
        setNotes((prev) => prev.map((item) => (item.id === entryId ? saved : item)));
      }
      setEditingNoteId(null);
      setEditContent('');
    } catch (err: unknown) {
      setActionError(
        err instanceof ApiError ? err.message : 'Не получилось обновить заметку. Попробуйте ещё раз.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (entryId: string) => {
    setBusyId(entryId);
    setActionError(null);
    try {
      if (isAuthenticated) {
        await deleteLessonNote(entryId);
      } else {
        deleteGuestLessonNote(lessonId, entryId);
      }
      setNotes((prev) => prev.filter((item) => item.id !== entryId));
      if (activeNoteId === entryId) setActiveNoteId(null);
      if (editingNoteId === entryId) setEditingNoteId(null);
    } catch (err: unknown) {
      setActionError(
        err instanceof ApiError ? err.message : 'Не получилось удалить заметку. Попробуйте ещё раз.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (popoverRef.current?.contains(event.target as Node)) return;
    if ((event.target as HTMLElement | null)?.closest('.note-selection-toolbar, .note-margin-marker')) {
      return;
    }

    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
      return;
    }

    const stageEl = stageRef.current;
    if (!stageEl) return;
    const stageBox = stageEl.getBoundingClientRect();
    const x = event.clientX - stageBox.left;
    const y = event.clientY - stageBox.top;

    const hitId = findHitHighlightId(highlights, x, y);
    if (hitId) {
      setComposerOpen(false);
      setPendingSelection(null);
      setEditingNoteId(null);
      setActionError(null);
      setActiveNoteId((prev) => (prev === hitId ? null : hitId));
    } else if (activeNoteId && !editingNoteId) {
      setActiveNoteId(null);
    } else if (composerOpen && !draftContent.trim()) {
      setComposerOpen(false);
      setPendingSelection(null);
      setFormError(null);
    }
  };

  const handleFocusNoteFromDrawer = (entry: LessonNote) => {
    onDrawerOpenChange(false);
    setComposerOpen(false);
    setPendingSelection(null);
    setEditingNoteId(null);
    setActionError(null);
    setActiveNoteId(entry.id);

    const matched = highlights.find((h) => h.id === entry.id);
    const stageEl = stageRef.current;
    if (matched && stageEl) {
      const stageRect = stageEl.getBoundingClientRect();
      const targetY = stageRect.top + matched.box.top;
      const scroller = stageEl.closest('.wb-pane__scroll');
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (scroller instanceof HTMLElement) {
        const scrollerRect = scroller.getBoundingClientRect();
        const nextTop = scroller.scrollTop + (targetY - scrollerRect.top) - 120;
        scroller.scrollTo({ top: Math.max(0, nextTop), behavior: reduceMotion ? 'auto' : 'smooth' });
      } else {
        window.scrollTo({
          top: Math.max(0, window.scrollY + targetY - 140),
          behavior: reduceMotion ? 'auto' : 'smooth',
        });
      }
    }
  };

  const showSelectionPill = Boolean(pendingSelection && !composerOpen);
  const showDraftPreview = draftContent.includes('$');

  const composerStyle = pendingSelection
    ? {
        top: pendingSelection.anchorRect.top + pendingSelection.anchorRect.height + 10,
        left: clampPopoverLeft(
          pendingSelection.anchorRect.left + pendingSelection.anchorRect.width / 2,
          stageWidth,
        ),
      }
    : undefined;

  const activePopoverStyle = activeHighlight
    ? {
        top: activeHighlight.box.top + activeHighlight.box.height + 10,
        left: clampPopoverLeft(
          activeHighlight.box.left + activeHighlight.box.width / 2,
          stageWidth,
        ),
      }
    : { top: 8, left: clampPopoverLeft(stageWidth / 2, stageWidth) };

  return (
    <>
      {drawerOpen ? (
        <section className="note-notes-drawer" aria-label="Заметки к уроку">
          <div className="note-notes-drawer__head">
            <div className="note-notes-drawer__title-row">
              <NotebookPen size={16} className="note-notes-drawer__icon" aria-hidden="true" />
              <span className="note-notes-drawer__title">Заметки к уроку</span>
              {!isAuthenticated ? <span className="meta">· локально в браузере</span> : null}
            </div>
            <button
              type="button"
              className="note-notes-drawer__close"
              aria-label="Скрыть список заметок"
              onClick={() => onDrawerOpenChange(false)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <p className="note-notes-drawer__hint meta">
            Выделите любой фрагмент текста в уроке, чтобы привязать заметку к нужному месту.
          </p>

          {loadError ? (
            <p className="notice notice--error" role="alert">
              {loadError}
            </p>
          ) : loading ? (
            <p className="meta" role="status" aria-live="polite">
              Загружаем заметки…
            </p>
          ) : notes.length === 0 ? (
            <p className="note-notes-drawer__empty meta">
              Пока заметок нет. Выделите формулу или абзац в тексте ниже и нажмите «Добавить заметку».
            </p>
          ) : (
            <ul className="note-notes-drawer__list">
              {notes.map((entry) => {
                const hasAnchor = highlights.some((h) => h.id === entry.id);
                const isEditing = editingNoteId === entry.id;
                const isBusy = busyId === entry.id;

                return (
                  <li key={entry.id} className="note-drawer-item">
                    {entry.quote ? (
                      <button
                        type="button"
                        className="note-drawer-item__quote-btn"
                        onClick={() => handleFocusNoteFromDrawer(entry)}
                      >
                        <span className="note-drawer-item__quote">
                          «{truncateQuote(entry.quote)}»
                        </span>
                        {hasAnchor ? <span className="note-drawer-item__locate">Перейти</span> : null}
                      </button>
                    ) : null}

                    {isEditing ? (
                      <div className="note-popover__edit">
                        <label className="sr-only" htmlFor={`${uid}-drawer-edit-${entry.id}`}>
                          Редактировать заметку
                        </label>
                        <textarea
                          id={`${uid}-drawer-edit-${entry.id}`}
                          className="textarea note-popover__textarea"
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                          maxLength={MAX_NOTE_LENGTH}
                          disabled={isBusy}
                        />
                        {actionError ? (
                          <p className="field__error" role="alert">
                            {actionError}
                          </p>
                        ) : null}
                        <div className="note-popover__actions">
                          <button
                            type="button"
                            className="btn note-popover__btn-sm"
                            disabled={isBusy || !editContent.trim()}
                            onClick={() => void handleSaveEdit(entry.id)}
                          >
                            <Check size={15} aria-hidden="true" />
                            <span>{isBusy ? 'Сохраняем…' : 'Сохранить'}</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn--quiet note-popover__btn-sm"
                            disabled={isBusy}
                            onClick={() => {
                              setEditingNoteId(null);
                              setActionError(null);
                            }}
                          >
                            Отмена
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="note-drawer-item__body">
                          <MathText text={entry.content} />
                        </div>
                        <div className="note-drawer-item__foot">
                          <span className="meta num">
                            {formatDateTime(entry.updatedAt || entry.createdAt)}
                          </span>
                          <div className="note-drawer-item__actions">
                            <button
                              type="button"
                              className="note-popover__icon-btn"
                              disabled={isBusy}
                              onClick={() => handleStartEdit(entry)}
                            >
                              <Pencil size={14} aria-hidden="true" />
                              <span>Изменить</span>
                            </button>
                            <button
                              type="button"
                              className="note-popover__icon-btn note-popover__icon-btn--danger"
                              disabled={isBusy}
                              onClick={() => void handleDelete(entry.id)}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                              <span>Удалить</span>
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {beforeBody}

      <div
        ref={stageRef}
        className="note-body-stage"
        onMouseUp={syncSelection}
        onKeyUp={syncSelection}
        onClick={handleStageClick}
      >
        <div ref={bodyRef} className="note-body">
          {children}
        </div>

        {/* React-safe highlight overlay layer (pointer-events: none, sits above opaque callouts) */}
        <div className="note-highlights-layer" aria-hidden="true">
          {highlights.map((item) => {
            const isActive = activeNoteId === item.id;
            return item.rects.map((rect, idx) => (
              <span
                key={`${item.id}-${idx}`}
                className={`note-hl-rect${isActive ? ' note-hl-rect--active' : ''}`}
                style={{
                  top: `${rect.top}px`,
                  left: `${rect.left}px`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                }}
              />
            ));
          })}

          {composerOpen && pendingSelection
            ? pendingSelection.highlightRects.map((rect, idx) => (
                <span
                  key={`draft-${idx}`}
                  className="note-hl-rect note-hl-rect--draft"
                  style={{
                    top: `${rect.top}px`,
                    left: `${rect.left}px`,
                    width: `${rect.width}px`,
                    height: `${rect.height}px`,
                  }}
                />
              ))
            : null}
        </div>

        {/* Clickable right-margin badges for anchored notes */}
        {highlights.map((item, idx) => {
          const isActive = activeNoteId === item.id;
          return (
            <button
              key={`marker-${item.id}`}
              type="button"
              className={`note-margin-marker${isActive ? ' note-margin-marker--active' : ''}`}
              style={{ top: `${Math.max(0, item.markerTop - 8)}px` }}
              aria-label={`Заметка ${idx + 1}: ${truncateQuote(item.note.quote || item.note.content, 60)}`}
              aria-expanded={isActive}
              onClick={(event) => {
                event.stopPropagation();
                setComposerOpen(false);
                setPendingSelection(null);
                setEditingNoteId(null);
                setActionError(null);
                setActiveNoteId((prev) => (prev === item.id ? null : item.id));
              }}
            >
              <span className="note-margin-marker__dot num" aria-hidden="true">
                {idx + 1}
              </span>
            </button>
          );
        })}

        {/* Floating selection toolbar ("Добавить заметку") */}
        {showSelectionPill && pendingSelection ? (
          <div
            className="note-selection-toolbar"
            role="toolbar"
            aria-label="Действия с выделенным фрагментом"
            style={{
              top: `${pendingSelection.anchorRect.top - 50}px`,
              left: `${clampToolbarLeft(
                pendingSelection.anchorRect.left + pendingSelection.anchorRect.width / 2,
                stageWidth,
              )}px`,
            }}
          >
            <button
              type="button"
              className="note-selection-toolbar__btn"
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleOpenComposerFromSelection}
            >
              <NotebookPen size={15} aria-hidden="true" />
              <span>Добавить заметку</span>
            </button>
          </div>
        ) : null}

        {/* Floating composer popover anchored to selected text */}
        {composerOpen && pendingSelection && composerStyle ? (
          <div
            ref={popoverRef}
            className="note-popover"
            role="dialog"
            aria-label="Новая заметка к выделенному тексту"
            style={{ top: `${composerStyle.top}px`, left: `${composerStyle.left}px` }}
          >
            <div className="note-popover__head">
              <span className="note-popover__title">
                <NotebookPen size={15} aria-hidden="true" />
                <span>Новая заметка</span>
              </span>
              <button
                type="button"
                className="note-popover__close"
                aria-label="Закрыть"
                onClick={handleCancelComposer}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <blockquote className="note-popover__quote">
              «{truncateQuote(pendingSelection.quote, 180)}»
            </blockquote>

            <form className="note-popover__form" onSubmit={(e) => void handleCreateNote(e)}>
              <label className="sr-only" htmlFor={`${uid}-composer-input`}>
                Текст заметки
              </label>
              <textarea
                ref={composerRef}
                id={`${uid}-composer-input`}
                className="textarea note-popover__textarea"
                placeholder="Запишите пояснение или формулу ($x^2$)…"
                value={draftContent}
                onChange={(e) => {
                  setDraftContent(e.target.value);
                  if (formError) setFormError(null);
                }}
                onKeyDown={handleComposerKeyDown}
                maxLength={MAX_NOTE_LENGTH}
                disabled={savingNew}
              />

              {showDraftPreview ? (
                <div className="note-popover__preview">
                  <span className="meta">Формула:</span>
                  <div className="note-popover__preview-body">
                    <MathText text={draftContent} />
                  </div>
                </div>
              ) : null}

              {formError ? (
                <p className="field__error" role="alert">
                  {formError}
                </p>
              ) : null}

              <div className="note-popover__actions">
                <button
                  type="submit"
                  className="btn note-popover__btn-sm"
                  disabled={savingNew || !draftContent.trim()}
                >
                  {savingNew ? 'Сохраняем…' : 'Сохранить'}
                </button>
                <button
                  type="button"
                  className="btn btn--quiet note-popover__btn-sm"
                  disabled={savingNew}
                  onClick={handleCancelComposer}
                >
                  Отмена
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* Floating note viewer / editor popover anchored to clicked highlight */}
        {activeNote && !composerOpen ? (
          <div
            ref={popoverRef}
            className="note-popover"
            role="dialog"
            aria-label="Заметка к фрагменту урока"
            style={{ top: `${activePopoverStyle.top}px`, left: `${activePopoverStyle.left}px` }}
          >
            <div className="note-popover__head">
              <span className="note-popover__title">
                <NotebookPen size={15} aria-hidden="true" />
                <span>Заметка</span>
              </span>
              <button
                type="button"
                className="note-popover__close"
                aria-label="Закрыть заметку"
                onClick={() => {
                  setActiveNoteId(null);
                  setEditingNoteId(null);
                  setActionError(null);
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {activeNote.quote ? (
              <blockquote className="note-popover__quote">
                «{truncateQuote(activeNote.quote, 180)}»
              </blockquote>
            ) : null}

            {editingNoteId === activeNote.id ? (
              <div className="note-popover__edit">
                <label className="sr-only" htmlFor={`${uid}-edit-active`}>
                  Редактировать заметку
                </label>
                <textarea
                  id={`${uid}-edit-active`}
                  className="textarea note-popover__textarea"
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  maxLength={MAX_NOTE_LENGTH}
                  disabled={busyId === activeNote.id}
                />
                {editContent.includes('$') ? (
                  <div className="note-popover__preview">
                    <span className="meta">Формула:</span>
                    <div className="note-popover__preview-body">
                      <MathText text={editContent} />
                    </div>
                  </div>
                ) : null}
                {actionError ? (
                  <p className="field__error" role="alert">
                    {actionError}
                  </p>
                ) : null}
                <div className="note-popover__actions">
                  <button
                    type="button"
                    className="btn note-popover__btn-sm"
                    disabled={busyId === activeNote.id || !editContent.trim()}
                    onClick={() => void handleSaveEdit(activeNote.id)}
                  >
                    <Check size={15} aria-hidden="true" />
                    <span>{busyId === activeNote.id ? 'Сохраняем…' : 'Сохранить'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn--quiet note-popover__btn-sm"
                    disabled={busyId === activeNote.id}
                    onClick={() => {
                      setEditingNoteId(null);
                      setActionError(null);
                    }}
                  >
                    Отмена
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="note-popover__body">
                  <MathText text={activeNote.content} />
                </div>
                {actionError ? (
                  <p className="field__error" role="alert">
                    {actionError}
                  </p>
                ) : null}
                <div className="note-popover__foot">
                  <span className="meta num">
                    {formatDateTime(activeNote.updatedAt || activeNote.createdAt)}
                  </span>
                  <div className="note-popover__foot-actions">
                    <button
                      type="button"
                      className="note-popover__icon-btn"
                      disabled={busyId === activeNote.id}
                      onClick={() => handleStartEdit(activeNote)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                      <span>Изменить</span>
                    </button>
                    <button
                      type="button"
                      className="note-popover__icon-btn note-popover__icon-btn--danger"
                      disabled={busyId === activeNote.id}
                      onClick={() => void handleDelete(activeNote.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Удалить</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    </>
  );
}
