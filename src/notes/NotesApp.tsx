import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { ArrowLeft, BookMarked, BookOpen, Check, ChevronRight, ExternalLink, NotebookPen } from 'lucide-react';
import { ApiError, fetchNoteById, fetchNotes } from '../api';
import { AppHeader } from '../components/AppHeader';
import { MathMarkdown, renderInlineNodes } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { extractHeadings, parseMarkdown, stripDuplicateTextbooksSection } from '../math/markdown';
import { isPlainLeftClick, navigate } from '../navigation';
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
  const [personalNotesCount, setPersonalNotesCount] = useState(0);
  const [notesDrawerOpen, setNotesDrawerOpen] = useState(false);

  const headingIdPrefix = useMemo(() => {
    const cleanUid = uid.replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanNote = (note?.id ?? 'lesson').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `${cleanUid}-${cleanNote}`;
  }, [uid, note?.id]);

  useEffect(() => {
    setCompleted(Boolean(lessonCompleted));
    setProgressError(null);
  }, [lessonCompleted, note?.id]);

  useEffect(() => {
    setPersonalNotesCount(0);
    setNotesDrawerOpen(false);
  }, [note?.id]);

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
      setCompleted(nextStatus === 'completed');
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
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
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

  let majorIndex = 0;

  const content = (
    <div
      className={hasToc ? 'wrap note-reader-wrap note-reader-wrap--with-toc' : 'wrap note-reader-wrap'}
      ref={containerRef}
    >
      {!isSecondaryPane ? (
        <div className="note-breadcrumbs">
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
        </div>
      ) : null}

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
          <div className={hasToc ? 'sheet note-sheet note-sheet--with-toc' : 'sheet note-sheet'}>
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
            </header>

            <hr className="divider note-head__rule" />

            {hasToc ? (
              <nav className="note-toc" aria-label="Оглавление урока">
                <p className="note-toc__title">
                  <BookOpen size={15} aria-hidden="true" />
                  <span>Оглавление</span>
                </p>
                <ol className="note-toc__list">
                  {headings.map((heading) => {
                    const isSub = heading.level >= 3;
                    if (!isSub) majorIndex += 1;
                    const firstNode = heading.children[0];
                    const hasLeadingNumber =
                      !isSub &&
                      firstNode?.type === 'text' &&
                      /^\s*\d+(?:\.\d+)*[.)]\s+/.test(firstNode.value);
                    const scopedId = `${headingIdPrefix}-${heading.id}`;
                    return (
                      <li
                        key={scopedId}
                        className={`note-toc__item${isSub ? ' note-toc__item--sub' : ''}`}
                      >
                        <a
                          className="note-toc__link"
                          href={`#${scopedId}`}
                          onClick={handleJumpHeading(scopedId)}
                        >
                          {!hasLeadingNumber ? (
                            <span className="note-toc__marker num" aria-hidden="true">
                              {isSub ? '—' : majorIndex}
                            </span>
                          ) : null}
                          <span className="note-toc__text">
                            {renderInlineNodes(heading.children)}
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ol>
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
                  const metaParts = [
                    source.grade,
                    source.year ? `${source.year} г.` : '',
                    source.publisher,
                  ].filter(Boolean);
                  const locationParts = [
                    source.section,
                    source.pages ? formatPagesLabel(source.pages) : '',
                  ].filter(Boolean);
                  const safeHref = isSafeHttpsUrl(source.url) ? source.url.trim() : '';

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
                    </li>
                  );
                })}
              </ul>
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
      <main id="main-content" className="page page-enter">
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
