import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import {
  ArrowLeft,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ExternalLink,
  NotebookPen,
} from 'lucide-react';
import { ApiError, fetchNoteById, fetchNotes } from '../api';
import { AppHeader } from '../components/AppHeader';
import { plural } from '../format';
import { MathMarkdown, renderInlineNodes } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { extractHeadings, parseMarkdown, stripDuplicateTextbooksSection } from '../math/markdown';
import { isPlainLeftClick, navigate } from '../navigation';
import { generatePractice } from '../platform/practiceApi';
import { fetchLessonProgress, updateLessonProgress } from '../platform/studentApi';
import type { Note } from '../types';
import {
  cleanChapterTitle,
  findNextCurriculumNote,
  formatGradeLabel,
  formatSubjectLabel,
  isChapterRedundantWithSubject,
} from './curriculumOrder';
import type { NextNoteSuggestion } from './curriculumOrder';
import { LessonSelectionNotes } from './LessonSelectionNotes';
import {
  DEFAULT_LESSON_WIDTH,
  clearSavedLessonWidth,
  computeDraggedLessonWidth,
  computeKeyboardLessonWidth,
  getLessonWidthBounds,
  readSavedLessonWidth,
  resolveEffectiveLessonWidth,
  resolveTocPlacement,
  writeSavedLessonWidth,
} from './lessonWidth';
import type { ResizeSide } from './lessonWidth';
import {
  NotesCatalog,
  formatNoteDate,
  formatNoteMeta,
} from './LessonsCatalog';
import './notes.css';

export {
  NotesCatalog,
  formatGradeLabel,
  groupNotesByTopic,
  noteTopic,
  parseStudentGrade,
} from './LessonsCatalog';
export type { NoteTopicGroup, NotesCatalogProps } from './LessonsCatalog';
export {
  CANONICAL_SUBJECTS,
  buildSidebarLessonFolders,
  cleanChapterTitle,
  compareSubjects,
  findNextCurriculumNote,
  formatSubjectLabel,
  groupNotesByGradeCurriculum,
  groupNotesBySubjectAndChapter,
  resolveDefaultGrade,
  sortNotesInCurriculumOrder,
} from './curriculumOrder';
export type {
  CurriculumChapter,
  CurriculumGradeSection,
  CurriculumSubjectSection,
  NextNoteSuggestion,
  SidebarLessonFolder,
  SidebarLessonItem,
} from './curriculumOrder';
export { LessonSelectionNotes } from './LessonSelectionNotes';
export type { LessonSelectionNotesProps } from './LessonSelectionNotes';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить уроки. Попробуйте ещё раз.';
const COMPACT_TOC_QUERY = '(max-width: 768px)';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function useCompactToc(): boolean {
  const [compact, setCompact] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(COMPACT_TOC_QUERY).matches : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia(COMPACT_TOC_QUERY);
    const update = () => setCompact(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, []);

  return compact;
}

interface NotesState {
  status: 'loading' | 'error' | 'ready';
  notes: Note[];
  message: string;
}

function isSafeHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim();
  return /^https:\/\/\S+$/i.test(trimmed);
}

function formatPagesLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^(?:с\.|стр\.)/i.test(trimmed)) return trimmed;
  return `с. ${trimmed}`;
}

export function findNextNote(notes: Note[], current: Note): NextNoteSuggestion | null {
  return findNextCurriculumNote(notes, current);
}

export interface NoteReaderProps {
  status: 'loading' | 'error' | 'ready';
  error: string;
  note: Note | null;
  notes: Note[];
  onRetry: () => void;
  onOpenNote: (id: string) => void;
  onBackToNotes: () => void;
  onBackToHomeworks: () => void;
  isAuthenticated?: boolean;
  lessonCompleted?: boolean;
  onLessonStatusChange?: (lessonId: string, status: 'reading' | 'completed') => void;
  onOpenAssignment?: (assignmentId: string) => void;
  embedded?: boolean;
  isSecondaryPane?: boolean;
}

export function NoteReader({
  status,
  error,
  note,
  notes,
  onRetry,
  onOpenNote,
  onBackToNotes,
  onBackToHomeworks,
  isAuthenticated = false,
  lessonCompleted,
  onLessonStatusChange,
  onOpenAssignment,
  embedded = false,
  isSecondaryPane = false,
}: NoteReaderProps) {
  const uid = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const blocks = useMemo(() => {
    if (!note) return [];
    const parsed = parseMarkdown(note.content);
    return note.textbooks && note.textbooks.length > 0
      ? stripDuplicateTextbooksSection(parsed)
      : parsed;
  }, [note]);
  const headings = useMemo(() => extractHeadings(blocks), [blocks]);
  const [completed, setCompleted] = useState(Boolean(lessonCompleted));
  const [progressSaving, setProgressSaving] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [justCompleted, setJustCompleted] = useState(false);
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizTextbookId, setQuizTextbookId] = useState<string | null>(null);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [personalNotesCount, setPersonalNotesCount] = useState(0);
  const [notesDrawerOpen, setNotesDrawerOpen] = useState(false);
  const isNarrowViewport = useCompactToc();
  const [tocExpanded, setTocExpanded] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState('');
  const [preferredWidth, setPreferredWidth] = useState<number>(() => readSavedLessonWidth());
  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  const [draggingSide, setDraggingSide] = useState<ResizeSide | null>(null);
  const dragStateRef = useRef<{
    side: ResizeSide;
    startX: number;
    startWidth: number;
  } | null>(null);
  const latestWidthRef = useRef<number>(preferredWidth);
  const containerWidthRef = useRef<number | null>(containerWidth);
  containerWidthRef.current = containerWidth;
  latestWidthRef.current = preferredWidth;

  const headingIdPrefix = useMemo(() => {
    const cleanUid = uid.replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanNote = (note?.id ?? 'lesson').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `${cleanUid}-${cleanNote}`;
  }, [uid, note?.id]);

  useEffect(() => {
    setCompleted(Boolean(lessonCompleted));
    if (!lessonCompleted) {
      setJustCompleted(false);
    }
  }, [lessonCompleted]);

  useEffect(() => {
    setProgressError(null);
    setJustCompleted(false);
    setQuizError(null);
    setPersonalNotesCount(0);
    setNotesDrawerOpen(false);
    setTocExpanded(false);
  }, [note?.id]);

  useIsomorphicLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === 'undefined') return;

    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) {
        setContainerWidth((prev) => (prev === next ? prev : next));
      }
    };

    measure();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure, { passive: true });
      return () => window.removeEventListener('resize', measure);
    }

    const observer = new ResizeObserver((entries) => {
      const entryWidth = entries[0]?.contentRect.width;
      const next = entryWidth && entryWidth > 0 ? Math.round(entryWidth) : Math.round(el.clientWidth);
      if (next > 0) {
        setContainerWidth((prev) => (prev === next ? prev : next));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!draggingSide || typeof window === 'undefined') return;

    document.body.classList.add('note-resizing');

    const handlePointerMove = (event: globalThis.PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const nextWidth = computeDraggedLessonWidth(
        drag.startWidth,
        drag.startX,
        event.clientX,
        drag.side,
        containerWidthRef.current,
      );
      latestWidthRef.current = nextWidth;
      setPreferredWidth(nextWidth);
    };

    const finishDrag = () => {
      if (dragStateRef.current) {
        writeSavedLessonWidth(latestWidthRef.current);
      }
      dragStateRef.current = null;
      setDraggingSide(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('blur', finishDrag);

    return () => {
      document.body.classList.remove('note-resizing');
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('blur', finishDrag);
    };
  }, [draggingSide]);

  useEffect(() => {
    if (status !== 'ready' || !note || headings.length < 2) {
      setActiveHeadingId('');
      return;
    }
    const scopedIds = headings.map((heading) => `${headingIdPrefix}-${heading.id}`);
    setActiveHeadingId(scopedIds[0] ?? '');

    if (typeof window === 'undefined') return;
    const scope = containerRef.current;
    const scrollPane = scope?.closest<HTMLElement>('.wb-pane__scroll') ?? null;
    const scrollTarget: HTMLElement | Window = scrollPane ?? window;

    let rafId = 0;
    const updateActive = () => {
      rafId = 0;
      const root = containerRef.current;
      if (!root) return;
      const threshold = scrollPane ? scrollPane.getBoundingClientRect().top + 120 : 120;
      const idSet = new Set(scopedIds);
      const elements = Array.from(root.querySelectorAll<HTMLElement>('h2[id], h3[id], h4[id]')).filter(
        (el) => idSet.has(el.id),
      );
      if (elements.length === 0) return;

      let current = elements[0].id;
      for (const el of elements) {
        if (el.getBoundingClientRect().top <= threshold) {
          current = el.id;
        } else {
          break;
        }
      }
      setActiveHeadingId((prev) => (prev === current ? prev : current));
    };

    const scheduleUpdate = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(updateActive);
    };

    scheduleUpdate();
    scrollTarget.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, [status, note?.id, headings, headingIdPrefix]);

  useEffect(() => {
    if (!isAuthenticated || !note) return;
    const controller = new AbortController();
    fetchLessonProgress(note.id, controller.signal)
      .then((progress) => {
        const isDone = progress.status === 'completed';
        setCompleted(isDone);
        if (isDone) onLessonStatusChange?.(note.id, 'completed');
      })
      .catch(() => {
        // Non-blocking progress lookup.
      });
    return () => controller.abort();
  }, [isAuthenticated, note?.id]);

  const handleToggleCompleted = async () => {
    if (!isAuthenticated || !note || progressSaving) return;
    const nextStatus = completed ? 'reading' : 'completed';
    setProgressSaving(true);
    setProgressError(null);
    try {
      await updateLessonProgress(note.id, {
        status: nextStatus,
        scrollPct: nextStatus === 'completed' ? 100 : 50,
      });
      const nowDone = nextStatus === 'completed';
      setCompleted(nowDone);
      setJustCompleted(nowDone);
      setQuizError(null);
      onLessonStatusChange?.(note.id, nextStatus);
    } catch (err: unknown) {
      setProgressError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось сохранить отметку об изучении. Попробуйте ещё раз.',
      );
    } finally {
      setProgressSaving(false);
    }
  };

  const handleStartLessonQuiz = async (textbookId?: string) => {
    if (!isAuthenticated || !note || quizLoading) return;
    setQuizLoading(true);
    setQuizTextbookId(textbookId ?? null);
    setQuizError(null);
    try {
      const res = await generatePractice({
        lessonId: note.id,
        ...(textbookId ? { textbookId } : {}),
        count: 4,
        autoOnly: true,
      });
      if (onOpenAssignment) {
        onOpenAssignment(res.assignmentId);
      } else {
        navigate(`/assignment/${encodeURIComponent(res.assignmentId)}`);
      }
    } catch (err: unknown) {
      setQuizError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось собрать мини-тест по этой теме. Попробуйте ещё раз.',
      );
    } finally {
      setQuizLoading(false);
      setQuizTextbookId(null);
    }
  };

  const nextSuggestion = useMemo(
    () => (note ? findNextNote(notes, note) : null),
    [notes, note],
  );

  useEffect(() => {
    if (!note) return;
    if (embedded) {
      const scroller = containerRef.current?.closest('.wb-pane__scroll');
      if (scroller) {
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      }
      return;
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [embedded, note?.id]);

  const handleBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onBackToNotes();
  };

  const handleHomeworks = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onBackToHomeworks();
  };

  const handleOpenNote = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onOpenNote(id);
  };

  const handleJumpHeading = (headingId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    const scope = containerRef.current;
    const target = scope
      ? Array.from(scope.querySelectorAll<HTMLElement>('h2[id], h3[id], h4[id]')).find(
          (element) => element.id === headingId,
        ) ?? null
      : document.getElementById(headingId);
    if (!target) return;
    event.preventDefault();
    setActiveHeadingId(headingId);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const scrollToTarget = () => {
      target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    };
    if (!useSideRailToc && tocExpanded) {
      setTocExpanded(false);
      requestAnimationFrame(scrollToTarget);
    } else {
      scrollToTarget();
    }
    if (!isSecondaryPane) {
      window.history.replaceState(null, '', `#${headingId}`);
    }
  };

  const handleToggleNotesDrawer = () => {
    setNotesDrawerOpen((prev) => !prev);
  };

  const sectionCount = useMemo(() => {
    if (!note) return 0;
    const major = headings.filter((heading) => heading.level <= 2).length;
    return major > 0 ? major : headings.length;
  }, [note, headings]);

  const noteMeta = note ? formatNoteMeta(sectionCount, formatNoteDate(note)) : '';
  const noteTopicText = note ? note.topic.trim() : '';
  const noteSubjectText = note ? (note.subject ?? '').trim() : '';
  const noteGrade = note && typeof note.grade === 'number' ? note.grade : null;
  const cleanedChapterText = note ? cleanChapterTitle(note.topic, noteSubjectText) : '';
  const displayChapterText =
    cleanedChapterText && !isChapterRedundantWithSubject(cleanedChapterText, noteSubjectText)
      ? cleanedChapterText
      : '';
  const breadcrumbParts = [
    noteGrade !== null ? formatGradeLabel(noteGrade) : '',
    noteSubjectText ? formatSubjectLabel(noteSubjectText, true) : '',
    displayChapterText,
  ].filter(Boolean);
  const HeadingTag = isSecondaryPane ? 'h2' : 'h1';
  const hasToc = status === 'ready' && Boolean(note) && headings.length >= 2;
  const resizeBounds = useMemo(() => getLessonWidthBounds(containerWidth), [containerWidth]);
  const effectiveWidth = useMemo(
    () => resolveEffectiveLessonWidth(preferredWidth, containerWidth),
    [preferredWidth, containerWidth],
  );
  const canResize = !isNarrowViewport && resizeBounds.canResize;
  const tocPlacement = useMemo(
    () => resolveTocPlacement(containerWidth, effectiveWidth, isNarrowViewport),
    [containerWidth, effectiveWidth, isNarrowViewport],
  );
  const useSideRailToc = hasToc && tocPlacement === 'rail';
  const readerStyle = useMemo(
    () => ({ '--note-article-width': `${effectiveWidth}px` }) as CSSProperties,
    [effectiveWidth],
  );

  const handleResizePointerDown =
    (side: ResizeSide) => (event: PointerEvent<HTMLDivElement>) => {
      if (!canResize || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore environments where pointer capture is unavailable.
      }
      dragStateRef.current = {
        side,
        startX: event.clientX,
        startWidth: effectiveWidth,
      };
      latestWidthRef.current = effectiveWidth;
      setDraggingSide(side);
    };

  const handleResetWidth = useCallback(() => {
    dragStateRef.current = null;
    setDraggingSide(null);
    latestWidthRef.current = DEFAULT_LESSON_WIDTH;
    setPreferredWidth(DEFAULT_LESSON_WIDTH);
    clearSavedLessonWidth();
  }, []);

  const handleResizeKeyDown =
    (side: ResizeSide) => (event: KeyboardEvent<HTMLDivElement>) => {
      if (!canResize) return;
      const result = computeKeyboardLessonWidth(
        effectiveWidth,
        event.key,
        side,
        containerWidthRef.current,
      );
      if (!result) return;
      event.preventDefault();
      if (result.reset) {
        latestWidthRef.current = DEFAULT_LESSON_WIDTH;
        setPreferredWidth(DEFAULT_LESSON_WIDTH);
        clearSavedLessonWidth();
      } else {
        latestWidthRef.current = result.width;
        setPreferredWidth(result.width);
        writeSavedLessonWidth(result.width);
      }
    };

  const renderTocList = () => {
    let majorIndex = 0;
    return (
      <ol id={`${headingIdPrefix}-toc-list`} className="note-toc__list">
        {headings.map((heading) => {
          const isSub = heading.level >= 3;
          if (!isSub) majorIndex += 1;
          const firstNode = heading.children[0];
          const hasLeadingNumber =
            !isSub &&
            firstNode?.type === 'text' &&
            /^\s*\d+(?:\.\d+)*[.)]\s+/.test(firstNode.value);
          const scopedId = `${headingIdPrefix}-${heading.id}`;
          const isActive = activeHeadingId === scopedId;
          return (
            <li
              key={scopedId}
              className={`note-toc__item${isSub ? ' note-toc__item--sub' : ''}`}
            >
              <a
                className={`note-toc__link${isActive ? ' note-toc__link--active' : ''}`}
                href={`#${scopedId}`}
                aria-current={isActive ? 'location' : undefined}
                onClick={handleJumpHeading(scopedId)}
              >
                {!hasLeadingNumber ? (
                  <span className="note-toc__marker num" aria-hidden="true">
                    {isSub ? '—' : majorIndex}
                  </span>
                ) : null}
                <span className="note-toc__text">{renderInlineNodes(heading.children)}</span>
              </a>
            </li>
          );
        })}
      </ol>
    );
  };

  const content = (
    <div
      className={`note-reader-wrap${useSideRailToc ? ' note-reader-wrap--with-toc' : ''}${draggingSide ? ' note-reader-wrap--resizing' : ''}`}
      ref={containerRef}
      style={readerStyle}
    >
      <div
        className={`note-reader-grid${useSideRailToc ? ' note-reader-grid--with-rail' : ''}`}
      >
        {!isSecondaryPane ? (
          <nav className="note-breadcrumbs" aria-label="Навигация по уроку">
            <a href="/notes" className="btn btn--quiet note-back" onClick={handleBack}>
              <ArrowLeft size={17} aria-hidden="true" />
              <span>Все уроки</span>
            </a>
            {breadcrumbParts.length > 0 ? (
              <>
                <span
                  className="note-breadcrumbs__sep note-breadcrumbs__sep--lead"
                  aria-hidden="true"
                >
                  /
                </span>
                <span className="note-breadcrumbs__trail">
                  {breadcrumbParts.map((part, idx) => (
                    <span key={`${part}-${idx}`} className="note-breadcrumbs__item">
                      <span className="note-breadcrumbs__topic meta">{part}</span>
                    </span>
                  ))}
                </span>
              </>
            ) : noteTopicText ? (
              <>
                <span
                  className="note-breadcrumbs__sep note-breadcrumbs__sep--lead"
                  aria-hidden="true"
                >
                  /
                </span>
                <span className="note-breadcrumbs__trail">
                  <span className="note-breadcrumbs__topic meta">{noteTopicText}</span>
                </span>
              </>
            ) : null}
          </nav>
        ) : null}

        {useSideRailToc ? (
          <aside className="note-toc-rail">
            <nav className="note-toc note-toc--rail" aria-label="Оглавление урока">
              <p className="note-toc__title">
                <BookOpen size={15} aria-hidden="true" />
                <span>Оглавление</span>
              </p>
              {renderTocList()}
            </nav>
          </aside>
        ) : null}

        <div className="note-reader-main">
          {status === 'loading' ? (
            <p className="notice" role="status" aria-live="polite">
              Загружаем урок…
            </p>
          ) : null}

          {status === 'error' ? (
            <div className="notice notice--error notes-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="btn btn--quiet notes-error__action"
                onClick={onRetry}
              >
                Повторить
              </button>
            </div>
          ) : null}

          {status === 'ready' && !note ? (
            <div className="sheet notes-empty">
              <p className="notes-empty__title">Урок не найден</p>
              <p className="meta">Возможно, его удалили или ссылка устарела.</p>
              {!isSecondaryPane ? (
                <a
                  href="/notes"
                  className="btn btn--secondary notes-empty__reset"
                  onClick={handleBack}
                >
                  Вернуться к списку
                </a>
              ) : null}
            </div>
          ) : null}

          {status === 'ready' && note ? (
            <article className="note-article">
              <div className="note-sheet-frame">
                {canResize ? (
                  <>
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="Изменить ширину текста урока"
                      aria-valuemin={resizeBounds.min}
                      aria-valuemax={resizeBounds.max}
                      aria-valuenow={effectiveWidth}
                      aria-valuetext={`${effectiveWidth} пикселей`}
                      tabIndex={0}
                      title="Потяните, чтобы изменить ширину. Двойной клик — сбросить"
                      className={`note-resize-handle note-resize-handle--left${draggingSide === 'left' ? ' note-resize-handle--active' : ''}`}
                      data-resize-side="left"
                      onPointerDown={handleResizePointerDown('left')}
                      onDoubleClick={handleResetWidth}
                      onKeyDown={handleResizeKeyDown('left')}
                    />
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="Изменить ширину текста урока"
                      aria-valuemin={resizeBounds.min}
                      aria-valuemax={resizeBounds.max}
                      aria-valuenow={effectiveWidth}
                      aria-valuetext={`${effectiveWidth} пикселей`}
                      tabIndex={0}
                      title="Потяните, чтобы изменить ширину. Двойной клик — сбросить"
                      className={`note-resize-handle note-resize-handle--right${draggingSide === 'right' ? ' note-resize-handle--active' : ''}`}
                      data-resize-side="right"
                      onPointerDown={handleResizePointerDown('right')}
                      onDoubleClick={handleResetWidth}
                      onKeyDown={handleResizeKeyDown('right')}
                    />
                  </>
                ) : null}

                <div className="sheet note-sheet">
            <header className="note-head">
              {displayChapterText || noteGrade !== null || noteSubjectText || noteMeta ? (
                <div className="note-head__meta">
                  {noteGrade !== null ? (
                    <span className="note-meta-badge num">{formatGradeLabel(noteGrade)}</span>
                  ) : null}
                  {noteSubjectText ? <span className="note-meta-badge">{noteSubjectText}</span> : null}
                  {displayChapterText ? <span className="topic-tag">{displayChapterText}</span> : null}
                  {noteMeta ? <span className="meta num">{noteMeta}</span> : null}
                </div>
              ) : null}
              <HeadingTag className="note-head__title">{note.title}</HeadingTag>
              {note.summary ? (
                <p className="note-head__summary">
                  <MathText text={note.summary} />
                </p>
              ) : null}
              <div className="note-progress-row note-header-actions">
                {isAuthenticated ? (
                  <button
                    type="button"
                    className="note-complete-btn"
                    aria-pressed={completed}
                    disabled={progressSaving}
                    onClick={() => void handleToggleCompleted()}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>
                      {progressSaving
                        ? 'Сохраняем…'
                        : completed
                          ? 'Изучено'
                          : 'Отметить изученным'}
                    </span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="note-jump-notes-btn num"
                  aria-expanded={notesDrawerOpen}
                  onClick={handleToggleNotesDrawer}
                >
                  <NotebookPen size={16} aria-hidden="true" />
                  <span>
                    {personalNotesCount > 0
                      ? `Заметки · ${personalNotesCount}`
                      : 'Заметки'}
                  </span>
                </button>
              </div>
              {progressError ? (
                <p className="field__error" role="alert" aria-live="polite">
                  {progressError}
                </p>
              ) : null}
              {isAuthenticated && justCompleted ? (
                <div className="note-quiz-banner" role="status">
                  <div className="note-quiz-banner__copy">
                    <p className="note-quiz-banner__title">Урок отмечен пройденным</p>
                    <p className="meta">
                      Закрепите тему коротким тестом из 4 заданий с мгновенной автопроверкой.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={quizLoading}
                    onClick={() => void handleStartLessonQuiz()}
                  >
                    <ClipboardCheck size={16} aria-hidden="true" />
                    <span>{quizLoading ? 'Подбираем задания…' : 'Пройти мини-тест'}</span>
                  </button>
                </div>
              ) : null}
              {quizError ? (
                <p className="field__error" role="alert" aria-live="polite">
                  {quizError}
                </p>
              ) : null}
            </header>

            <hr className="divider note-head__rule" />

            {hasToc && !useSideRailToc ? (
              <nav
                className={`note-toc note-toc--compact${tocExpanded ? ' note-toc--open' : ''}`}
                aria-label="Оглавление урока"
              >
                <button
                  type="button"
                  className="note-toc__toggle"
                  aria-expanded={tocExpanded}
                  aria-controls={`${headingIdPrefix}-toc-list`}
                  onClick={() => setTocExpanded((prev) => !prev)}
                >
                  <span className="note-toc__toggle-label">
                    <BookOpen size={15} aria-hidden="true" />
                    <span>Оглавление</span>
                    <span className="note-toc__count meta num">{headings.length}</span>
                  </span>
                  <ChevronDown size={16} className="note-toc__chevron" aria-hidden="true" />
                </button>
                {tocExpanded ? renderTocList() : null}
              </nav>
            ) : null}

            <div className="note-sheet__body">
              <LessonSelectionNotes
                lessonId={note.id}
                lessonTitle={note.title}
                lessonTopic={noteTopicText}
                contentKey={note.content}
                isAuthenticated={isAuthenticated}
                drawerOpen={notesDrawerOpen}
                onDrawerOpenChange={setNotesDrawerOpen}
                onCountChange={setPersonalNotesCount}
              >
                <MathMarkdown
                  content={note.content}
                  blocks={blocks}
                  headingIdPrefix={headingIdPrefix}
                  noteKey={note.id}
                />
              </LessonSelectionNotes>
            </div>
          </div>
          </div>

          {note.textbooks && note.textbooks.length > 0 ? (
            <section
              className="sheet note-sources"
              aria-labelledby={`${headingIdPrefix}-sources`}
            >
              <header className="note-sources__head">
                <BookMarked size={17} className="note-sources__icon" aria-hidden="true" />
                <h2 id={`${headingIdPrefix}-sources`} className="note-sources__title">
                  Учебники и источники
                </h2>
              </header>
              <ul className="note-sources__list">
                {note.textbooks.map((source) => {
                  const bankCount =
                    typeof source.questionCount === 'number' && source.questionCount > 0
                      ? source.questionCount
                      : 0;
                  const metaParts = [
                    source.grade,
                    source.year ? `${source.year} г.` : '',
                    source.publisher,
                    bankCount > 0
                      ? `${bankCount} ${plural(bankCount, ['задача', 'задачи', 'задач'])} в банке`
                      : '',
                  ].filter(Boolean);
                  const locationParts = [
                    source.section,
                    source.pages ? formatPagesLabel(source.pages) : '',
                  ].filter(Boolean);
                  const safeHref = isSafeHttpsUrl(source.url) ? source.url.trim() : '';
                  const canPracticeTextbook = isAuthenticated && bankCount > 0;
                  const loadingThisTextbook = quizLoading && quizTextbookId === source.textbookId;

                  return (
                    <li
                      key={`${source.textbookId}:${source.section}`}
                      className="note-source"
                    >
                      <div className="note-source__body">
                        <p className="note-source__heading">
                          {source.authors ? (
                            <>
                              <span className="note-source__authors">{source.authors}</span>
                              <span className="note-source__sep" aria-hidden="true">
                                {' · '}
                              </span>
                            </>
                          ) : null}
                          <span className="note-source__title">{source.title}</span>
                        </p>
                        {metaParts.length > 0 ? (
                          <p className="note-source__meta meta num">{metaParts.join(' · ')}</p>
                        ) : null}
                        {locationParts.length > 0 ? (
                          <p className="note-source__location num">
                            {locationParts.join(' · ')}
                          </p>
                        ) : null}
                      </div>
                      {canPracticeTextbook || safeHref ? (
                        <div className="note-source__actions">
                          {canPracticeTextbook ? (
                            <button
                              type="button"
                              className="btn btn--quiet note-source__link"
                              disabled={quizLoading}
                              onClick={() => void handleStartLessonQuiz(source.textbookId)}
                            >
                              <ClipboardCheck size={15} aria-hidden="true" />
                              <span>
                                {loadingThisTextbook ? 'Подбираем…' : 'Задачи по учебнику'}
                              </span>
                            </button>
                          ) : null}
                          {safeHref ? (
                            <a
                              href={safeHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn--quiet note-source__link"
                            >
                              <span>Источник</span>
                              <ExternalLink size={15} aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {isAuthenticated ? (
            <section
              className={`sheet note-finish-card${completed ? ' note-finish-card--done' : ''}`}
              aria-label="Завершение урока и проверка знаний"
            >
              <div className="note-finish-card__copy">
                <h2 className="note-finish-card__title">
                  {completed ? 'Урок пройден' : 'Закончили изучать урок?'}
                </h2>
                <p className="meta">
                  {completed
                    ? 'Проверьте себя на мини-тесте из 4 заданий — результат и разбор откроются сразу.'
                    : 'Отметьте урок пройденным, чтобы сохранить прогресс, и при желании проверьте тему на коротком тесте с автопроверкой.'}
                </p>
              </div>
              <div className="note-finish-card__actions">
                {!completed ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={progressSaving}
                    onClick={() => void handleToggleCompleted()}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>{progressSaving ? 'Сохраняем…' : 'Отметить урок пройденным'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className={completed ? 'btn' : 'btn btn--secondary'}
                  disabled={quizLoading}
                  onClick={() => void handleStartLessonQuiz()}
                >
                  <ClipboardCheck size={16} aria-hidden="true" />
                  <span>
                    {quizLoading && quizTextbookId === null
                      ? 'Подбираем задания…'
                      : 'Мини-тест по теме'}
                  </span>
                </button>
                {completed ? (
                  <button
                    type="button"
                    className="btn btn--quiet"
                    disabled={progressSaving}
                    onClick={() => void handleToggleCompleted()}
                  >
                    Снять отметку
                  </button>
                ) : null}
              </div>
              {quizError ? (
                <p className="field__error" role="alert" aria-live="polite">
                  {quizError}
                </p>
              ) : null}
            </section>
          ) : null}

          {nextSuggestion ? (
            <nav className="note-next-wrap" aria-label="Дальше">
              <a
                href={`/notes/${encodeURIComponent(nextSuggestion.note.id)}`}
                className="sheet note-next"
                onClick={handleOpenNote(nextSuggestion.note.id)}
              >
                <span className="note-next__body">
                  <span className="note-next__head">
                    <span className="meta">{nextSuggestion.label}</span>
                    {!nextSuggestion.sameTopic && nextSuggestion.chapterTag ? (
                      <span className="topic-tag">{nextSuggestion.chapterTag}</span>
                    ) : null}
                  </span>
                  <span className="note-next__title">{nextSuggestion.note.title}</span>
                </span>
                <ChevronRight className="note-next__chevron" size={18} aria-hidden="true" />
              </a>
            </nav>
          ) : null}

          {!isSecondaryPane ? (
            <footer className="note-footer">
              <a href="/notes" className="btn btn--secondary" onClick={handleBack}>
                <ArrowLeft size={16} aria-hidden="true" />
                Все уроки
              </a>
              <a href="/" className="btn btn--quiet" onClick={handleHomeworks}>
                К домашним работам
              </a>
            </footer>
          ) : null}
            </article>
          ) : null}
        </div>
      </div>
    </div>
  );

  if (embedded) {
    return <div className="page page-enter note-reader--embedded">{content}</div>;
  }

  return (
    <div className="notes-app">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <AppHeader activeSection="notes" />
      <main id="main-content" className="page page-enter note-reader-page">
        {content}
      </main>
    </div>
  );
}

interface NotesAppProps {
  noteId: string | null;
}

interface SingleNoteState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  note: Note | null;
  message: string;
}

export function NotesApp({ noteId }: NotesAppProps) {
  const [state, setState] = useState<NotesState>({
    status: 'loading',
    notes: [],
    message: '',
  });
  const [fullNotesById, setFullNotesById] = useState<Record<string, Note>>({});
  const [singleState, setSingleState] = useState<SingleNoteState>({
    status: 'idle',
    note: null,
    message: '',
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading', notes: [], message: '' });

    fetchNotes({ signal: controller.signal, slim: true })
      .then((response) => {
        setState({ status: 'ready', notes: response.notes, message: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          notes: [],
          message: error instanceof ApiError ? error.message : LIST_ERROR,
        });
      });

    return () => controller.abort();
  }, [reloadToken]);

  useEffect(() => {
    if (!noteId) {
      setSingleState({ status: 'idle', note: null, message: '' });
      return;
    }

    const cached = fullNotesById[noteId];
    if (cached && cached.content.trim().length > 0) {
      setSingleState({ status: 'ready', note: cached, message: '' });
      return;
    }

    const controller = new AbortController();
    setSingleState({ status: 'loading', note: null, message: '' });

    fetchNoteById(noteId, controller.signal)
      .then((response) => {
        setFullNotesById((prev) => ({ ...prev, [noteId]: response.note }));
        setSingleState({ status: 'ready', note: response.note, message: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) {
          setSingleState({ status: 'ready', note: null, message: '' });
          return;
        }
        setSingleState({
          status: 'error',
          note: null,
          message: error instanceof ApiError ? error.message : LIST_ERROR,
        });
      });

    return () => controller.abort();
  }, [noteId, reloadToken]);

  const activeNote = useMemo(() => {
    if (!noteId) return null;
    return fullNotesById[noteId] ?? singleState.note ?? null;
  }, [noteId, fullNotesById, singleState.note]);

  useEffect(() => {
    if (activeNote) {
      document.title = `${activeNote.title} — ${BASE_TITLE}`;
    } else {
      document.title = `Уроки — ${BASE_TITLE}`;
    }
    return () => {
      document.title = BASE_TITLE;
    };
  }, [activeNote]);

  const handleRetry = () => {
    setFullNotesById({});
    setReloadToken((token) => token + 1);
  };
  const handleOpenNote = (id: string) => navigate(`/notes/${encodeURIComponent(id)}`);

  if (noteId) {
    const readerStatus: 'loading' | 'error' | 'ready' =
      singleState.status === 'idle' ? 'loading' : singleState.status;
    return (
      <NoteReader
        status={readerStatus}
        error={singleState.message}
        note={activeNote}
        notes={state.notes}
        onRetry={handleRetry}
        onOpenNote={handleOpenNote}
        onBackToNotes={() => navigate('/notes')}
        onBackToHomeworks={() => navigate('/')}
      />
    );
  }

  return (
    <NotesCatalog
      status={state.status}
      notes={state.notes}
      error={state.message}
      onRetry={handleRetry}
      onOpenNote={handleOpenNote}
    />
  );
}
