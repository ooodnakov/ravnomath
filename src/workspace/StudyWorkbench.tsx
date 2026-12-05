import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Columns2,
  FileText,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  X,
} from 'lucide-react';
import { ApiError, fetchHomeworks, fetchNotes } from '../api';
import { isPlainLeftClick, navigate, studentRoutePath } from '../navigation';
import type { StudentRoute } from '../navigation';
import {
  DRAFT_CHANGE_EVENT,
  ExerciseSheet,
  HomeworkCatalog,
  hasHomeworkDraft,
} from '../student/StudentApp';
import {
  NoteReader,
  NotesCatalog,
  groupNotesByTopic,
} from '../notes/NotesApp';
import type { Homework, Note } from '../types';
import './workbench.css';

const BASE_TITLE = 'Математика';
const STORAGE_KEY = 'study-workbench-v1';
const HOMEWORKS_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
const NOTES_ERROR = 'Не получилось загрузить конспекты. Попробуйте ещё раз.';
const MOBILE_DRAWER_QUERY = '(max-width: 960px)';
const DESKTOP_SPLIT_QUERY = '(min-width: 1100px)';

type ItemKind = 'homework' | 'note';
type ItemKey = `${ItemKind}:${string}`;
type ActiveKey = 'overview:homeworks' | 'overview:notes' | ItemKey;

interface WorkbenchTab {
  kind: ItemKind;
  id: string;
}

interface PersistedState {
  tabs: WorkbenchTab[];
  activeKey: ActiveKey;
  splitKey: ItemKey | null;
  sidebarCollapsed: boolean;
}

interface ResourceState<T> {
  status: 'loading' | 'error' | 'ready';
  items: T[];
  error: string;
}

function makeItemKey(kind: ItemKind, id: string): ItemKey {
  return `${kind}:${id}`;
}

function parseItemKey(raw: unknown): WorkbenchTab | null {
  if (typeof raw !== 'string') return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const kind = raw.slice(0, colon);
  const id = raw.slice(colon + 1);
  if ((kind !== 'homework' && kind !== 'note') || !id) return null;
  return { kind, id };
}

function routeToActiveKey(route: StudentRoute): ActiveKey {
  switch (route.view) {
    case 'homeworks':
      return 'overview:homeworks';
    case 'notes':
      return 'overview:notes';
    case 'homework':
      return makeItemKey('homework', route.id);
    case 'note':
      return makeItemKey('note', route.id);
  }
}

function routeToItem(route: StudentRoute): WorkbenchTab | null {
  if (route.view === 'homework') return { kind: 'homework', id: route.id };
  if (route.view === 'note') return { kind: 'note', id: route.id };
  return null;
}

function itemPath(item: WorkbenchTab): string {
  return item.kind === 'homework'
    ? studentRoutePath({ view: 'homework', id: item.id })
    : studentRoutePath({ view: 'note', id: item.id });
}

function dedupeTabs(items: WorkbenchTab[]): WorkbenchTab[] {
  const seen = new Set<ItemKey>();
  const result: WorkbenchTab[] = [];
  for (const item of items) {
    const key = makeItemKey(item.kind, item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function readPersistedState(initialRoute: StudentRoute): PersistedState {
  const fallback: PersistedState = {
    tabs: [],
    activeKey: routeToActiveKey(initialRoute),
    splitKey: null,
    sidebarCollapsed: false,
  };

  let parsed: unknown = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }

  let tabs: WorkbenchTab[] = [];
  let splitKey: ItemKey | null = null;
  let sidebarCollapsed = false;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.tabs)) {
      const candidateTabs: WorkbenchTab[] = [];
      for (const entry of record.tabs) {
        if (typeof entry === 'string') {
          const item = parseItemKey(entry);
          if (item) candidateTabs.push(item);
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const obj = entry as Record<string, unknown>;
          if (
            (obj.kind === 'homework' || obj.kind === 'note') &&
            typeof obj.id === 'string' &&
            obj.id
          ) {
            candidateTabs.push({ kind: obj.kind, id: obj.id });
          }
        }
      }
      tabs = dedupeTabs(candidateTabs);
    }

    const parsedSplit = parseItemKey(record.splitKey);
    if (parsedSplit) {
      splitKey = makeItemKey(parsedSplit.kind, parsedSplit.id);
    }

    if (typeof record.sidebarCollapsed === 'boolean') {
      sidebarCollapsed = record.sidebarCollapsed;
    }
  }

  const routeItem = routeToItem(initialRoute);
  if (routeItem) {
    tabs = dedupeTabs([...tabs, routeItem]);
  }

  return {
    tabs,
    activeKey: fallback.activeKey,
    splitKey,
    sidebarCollapsed,
  };
}

function writePersistedState(state: PersistedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

export interface StudyWorkbenchProps {
  route: StudentRoute;
}

export function StudyWorkbench({ route }: StudyWorkbenchProps) {
  const initialStateRef = useRef<PersistedState | null>(null);
  if (!initialStateRef.current) {
    initialStateRef.current = readPersistedState(route);
  }

  const [tabs, setTabs] = useState<WorkbenchTab[]>(() => initialStateRef.current!.tabs);
  const [splitKey, setSplitKey] = useState<ItemKey | null>(
    () => initialStateRef.current!.splitKey,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => initialStateRef.current!.sidebarCollapsed,
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [sidebarQuery, setSidebarQuery] = useState('');
  const [homeworksOpen, setHomeworksOpen] = useState(true);
  const [notesOpen, setNotesOpen] = useState(true);
  const [collapsedTopics, setCollapsedTopics] = useState<Set<string>>(() => new Set());

  const [hwReloadToken, setHwReloadToken] = useState(0);
  const [notesReloadToken, setNotesReloadToken] = useState(0);
  const [homeworksState, setHomeworksState] = useState<ResourceState<Homework>>({
    status: 'loading',
    items: [],
    error: '',
  });
  const [notesState, setNotesState] = useState<ResourceState<Note>>({
    status: 'loading',
    items: [],
    error: '',
  });
  const [draftVersion, setDraftVersion] = useState(0);

  const isMobileDrawerMode = useMediaQuery(MOBILE_DRAWER_QUERY);
  const isDesktopSplitAllowed = useMediaQuery(DESKTOP_SPLIT_QUERY);

  const recentKeysRef = useRef<ItemKey[]>([]);
  const primaryScrollRef = useRef<HTMLDivElement | null>(null);
  const secondaryScrollRef = useRef<HTMLDivElement | null>(null);
  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const openSidebarBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabItemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const activeKey = routeToActiveKey(route);
  const activeItem = routeToItem(route);

  // Fetch homeworks
  useEffect(() => {
    const controller = new AbortController();
    setHomeworksState({ status: 'loading', items: [], error: '' });

    fetchHomeworks(controller.signal)
      .then((response) => {
        setHomeworksState({ status: 'ready', items: response.homeworks, error: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setHomeworksState({
          status: 'error',
          items: [],
          error: error instanceof ApiError ? error.message : HOMEWORKS_ERROR,
        });
      });

    return () => controller.abort();
  }, [hwReloadToken]);

  // Fetch notes
  useEffect(() => {
    const controller = new AbortController();
    setNotesState({ status: 'loading', items: [], error: '' });

    fetchNotes(controller.signal)
      .then((response) => {
        setNotesState({ status: 'ready', items: response.notes, error: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setNotesState({
          status: 'error',
          items: [],
          error: error instanceof ApiError ? error.message : NOTES_ERROR,
        });
      });

    return () => controller.abort();
  }, [notesReloadToken]);

  // Track localStorage drafts live
  useEffect(() => {
    const bump = () => setDraftVersion((version) => version + 1);
    window.addEventListener(DRAFT_CHANGE_EVENT, bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener(DRAFT_CHANGE_EVENT, bump);
      window.removeEventListener('storage', bump);
    };
  }, []);

  const draftIds = useMemo(() => {
    void draftVersion;
    const set = new Set<string>();
    for (const homework of homeworksState.items) {
      if (hasHomeworkDraft(homework.id)) set.add(homework.id);
    }
    return set;
  }, [homeworksState.items, draftVersion]);

  const homeworkMap = useMemo(() => {
    const map = new Map<string, Homework>();
    for (const hw of homeworksState.items) map.set(hw.id, hw);
    return map;
  }, [homeworksState.items]);

  const noteMap = useMemo(() => {
    const map = new Map<string, Note>();
    for (const note of notesState.items) map.set(note.id, note);
    return map;
  }, [notesState.items]);

  const allNoteGroups = useMemo(
    () => groupNotesByTopic(notesState.items),
    [notesState.items],
  );

  // Sync route changes into open tabs and MRU order
  useEffect(() => {
    if (!activeItem) return;
    const key = makeItemKey(activeItem.kind, activeItem.id);
    recentKeysRef.current = [
      key,
      ...recentKeysRef.current.filter((entry) => entry !== key),
    ];
    setTabs((current) => {
      if (current.some((tab) => tab.kind === activeItem.kind && tab.id === activeItem.id)) {
        return current;
      }
      return [...current, activeItem];
    });
  }, [activeItem?.kind, activeItem?.id]);

  // Scroll active tab (including close button) into view in tab strip
  useEffect(() => {
    if (!activeItem) return;
    const key = makeItemKey(activeItem.kind, activeItem.id);
    const tabEl = tabItemRefs.current[key] ?? tabTriggerRefs.current[key];
    tabEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeItem?.kind, activeItem?.id, tabs.length]);

  // Reset pane scroll when navigating primary route
  useEffect(() => {
    primaryScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeKey]);

  // Reset secondary pane scroll when changing split target
  useEffect(() => {
    secondaryScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [splitKey]);

  // Reconcile stale homework IDs once homeworks finish loading
  useEffect(() => {
    if (homeworksState.status !== 'ready') return;
    setTabs((current) => {
      const next = current.filter(
        (tab) =>
          tab.kind !== 'homework' ||
          homeworkMap.has(tab.id) ||
          (route.view === 'homework' && route.id === tab.id),
      );
      return next.length === current.length ? current : next;
    });
    setSplitKey((current) => {
      if (!current) return current;
      const parsed = parseItemKey(current);
      if (parsed && parsed.kind === 'homework' && !homeworkMap.has(parsed.id)) {
        return null;
      }
      return current;
    });
  }, [homeworksState.status, homeworkMap, route.view, route.view === 'homework' ? route.id : '']);

  // Reconcile stale note IDs once notes finish loading
  useEffect(() => {
    if (notesState.status !== 'ready') return;
    setTabs((current) => {
      const next = current.filter(
        (tab) =>
          tab.kind !== 'note' ||
          noteMap.has(tab.id) ||
          (route.view === 'note' && route.id === tab.id),
      );
      return next.length === current.length ? current : next;
    });
    setSplitKey((current) => {
      if (!current) return current;
      const parsed = parseItemKey(current);
      if (parsed && parsed.kind === 'note' && !noteMap.has(parsed.id)) {
        return null;
      }
      return current;
    });
  }, [notesState.status, noteMap, route.view, route.view === 'note' ? route.id : '']);

  // Persist workbench state
  useEffect(() => {
    writePersistedState({
      tabs,
      activeKey,
      splitKey,
      sidebarCollapsed,
    });
  }, [tabs, activeKey, splitKey, sidebarCollapsed]);

  // Update document title
  useEffect(() => {
    if (route.view === 'homework') {
      const hw = homeworkMap.get(route.id);
      document.title = hw ? `${hw.title} — ${BASE_TITLE}` : `Домашняя работа — ${BASE_TITLE}`;
    } else if (route.view === 'note') {
      const note = noteMap.get(route.id);
      document.title = note ? `${note.title} — ${BASE_TITLE}` : `Конспект — ${BASE_TITLE}`;
    } else if (route.view === 'notes') {
      document.title = `Конспекты — ${BASE_TITLE}`;
    } else {
      document.title = BASE_TITLE;
    }
    return () => {
      document.title = BASE_TITLE;
    };
  }, [route, homeworkMap, noteMap]);

  // Close mobile drawer when switching back to desktop
  useEffect(() => {
    if (!isMobileDrawerMode && mobileDrawerOpen) {
      setMobileDrawerOpen(false);
    }
  }, [isMobileDrawerMode, mobileDrawerOpen]);

  // Handle Escape & focus for mobile drawer
  useEffect(() => {
    if (!mobileDrawerOpen) return;
    drawerCloseBtnRef.current?.focus();

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileDrawerOpen(false);
        requestAnimationFrame(() => openSidebarBtnRef.current?.focus());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);

  const navigateWorkbench = useCallback((to: string) => {
    navigate(to, { scrollTop: false });
    setMobileDrawerOpen(false);
  }, []);

  const openItem = useCallback(
    (kind: ItemKind, id: string) => {
      const item: WorkbenchTab = { kind, id };
      setTabs((current) =>
        current.some((tab) => tab.kind === kind && tab.id === id)
          ? current
          : [...current, item],
      );
      navigateWorkbench(itemPath(item));
    },
    [navigateWorkbench],
  );

  const closeTab = useCallback(
    (kind: ItemKind, id: string) => {
      const targetKey = makeItemKey(kind, id);
      const index = tabs.findIndex((tab) => tab.kind === kind && tab.id === id);
      if (index === -1) return;
      const nextTabs = tabs.filter((_, i) => i !== index);
      setTabs(nextTabs);

      if (activeKey === targetKey) {
        if (nextTabs.length > 0) {
          const fallbackTab = nextTabs[Math.min(index, nextTabs.length - 1)];
          navigate(itemPath(fallbackTab), { scrollTop: false });
        } else {
          navigate(kind === 'note' ? '/notes' : '/', { scrollTop: false });
        }
      }
    },
    [tabs, activeKey],
  );

  const pickSplitCompanion = useCallback((): ItemKey | null => {
    const notes = notesState.items;
    const homeworks = homeworksState.items;

    const findRecent = (kind: ItemKind, excludeId?: string): ItemKey | null => {
      for (const key of recentKeysRef.current) {
        const item = parseItemKey(key);
        if (!item || item.kind !== kind || item.id === excludeId) continue;
        if (kind === 'note' && noteMap.has(item.id)) return key;
        if (kind === 'homework' && homeworkMap.has(item.id)) return key;
      }
      for (let i = tabs.length - 1; i >= 0; i -= 1) {
        const tab = tabs[i];
        if (tab.kind !== kind || tab.id === excludeId) continue;
        if (kind === 'note' && noteMap.has(tab.id)) return makeItemKey('note', tab.id);
        if (kind === 'homework' && homeworkMap.has(tab.id)) {
          return makeItemKey('homework', tab.id);
        }
      }
      return null;
    };

    if (route.view === 'homework') {
      const hw = homeworkMap.get(route.id);
      if (hw && notes.length > 0) {
        const questionTopics = new Set(
          hw.questions
            .map((question) => question.topic?.trim().toLowerCase() ?? '')
            .filter(Boolean),
        );
        if (questionTopics.size > 0) {
          const matched = notes.find((note) =>
            questionTopics.has(note.topic.trim().toLowerCase()),
          );
          if (matched) return makeItemKey('note', matched.id);
        }
      }
      const recentNote = findRecent('note');
      if (recentNote) return recentNote;
      if (notes.length > 0) return makeItemKey('note', notes[0].id);
      const otherHw = homeworks.find((item) => item.id !== route.id);
      return otherHw ? makeItemKey('homework', otherHw.id) : null;
    }

    if (route.view === 'note') {
      const recentHw = findRecent('homework');
      if (recentHw) return recentHw;
      if (homeworks.length > 0) return makeItemKey('homework', homeworks[0].id);
      const currentNote = noteMap.get(route.id);
      if (currentNote) {
        const sameTopic = notes.find(
          (item) =>
            item.id !== route.id &&
            item.topic.trim().toLowerCase() === currentNote.topic.trim().toLowerCase(),
        );
        if (sameTopic) return makeItemKey('note', sameTopic.id);
      }
      const otherNote = notes.find((item) => item.id !== route.id);
      return otherNote ? makeItemKey('note', otherNote.id) : null;
    }

    if (route.view === 'notes') {
      const recentHw = findRecent('homework');
      if (recentHw) return recentHw;
      if (homeworks.length > 0) return makeItemKey('homework', homeworks[0].id);
      if (notes.length > 0) return makeItemKey('note', notes[0].id);
      return null;
    }

    // route.view === 'homeworks'
    const recentNote = findRecent('note');
    if (recentNote) return recentNote;
    if (notes.length > 0) return makeItemKey('note', notes[0].id);
    if (homeworks.length > 0) return makeItemKey('homework', homeworks[0].id);
    return null;
  }, [route, notesState.items, homeworksState.items, homeworkMap, noteMap, tabs]);

  const isSplitActive = isDesktopSplitAllowed && splitKey !== null;
  const splitItem = splitKey ? parseItemKey(splitKey) : null;
  const canSplit = homeworksState.items.length > 0 || notesState.items.length > 0;

  const handleToggleSplit = () => {
    if (splitKey !== null) {
      setSplitKey(null);
      return;
    }
    const picked = pickSplitCompanion();
    if (picked) setSplitKey(picked);
  };

  const handleOpenInSplit = (kind: ItemKind, id: string) => {
    setSplitKey(makeItemKey(kind, id));
  };

  const handleSwapPanes = () => {
    if (!splitItem || !activeItem) return;
    const prevLeftKey = makeItemKey(activeItem.kind, activeItem.id);
    setSplitKey(prevLeftKey);
    openItem(splitItem.kind, splitItem.id);
  };

  const handleSplitSelectChange = (value: string) => {
    const parsed = parseItemKey(value);
    if (!parsed) return;
    setSplitKey(makeItemKey(parsed.kind, parsed.id));
  };

  // Sidebar search filtering
  const normalizedSidebarQuery = sidebarQuery.trim().toLowerCase();

  const filteredHomeworks = useMemo(() => {
    if (!normalizedSidebarQuery) return homeworksState.items;
    return homeworksState.items.filter(
      (hw) =>
        hw.title.toLowerCase().includes(normalizedSidebarQuery) ||
        hw.description.toLowerCase().includes(normalizedSidebarQuery) ||
        hw.questions.some((question) =>
          (question.topic ?? '').toLowerCase().includes(normalizedSidebarQuery),
        ),
    );
  }, [homeworksState.items, normalizedSidebarQuery]);

  const filteredNoteGroups = useMemo(() => {
    if (!normalizedSidebarQuery) return allNoteGroups;
    return allNoteGroups
      .map((group) => {
        const topicMatches = group.topic.toLowerCase().includes(normalizedSidebarQuery);
        if (topicMatches) return group;
        const matchingNotes = group.notes.filter(
          (note) =>
            note.title.toLowerCase().includes(normalizedSidebarQuery) ||
            note.summary.toLowerCase().includes(normalizedSidebarQuery),
        );
        return { ...group, notes: matchingNotes };
      })
      .filter((group) => group.notes.length > 0);
  }, [allNoteGroups, normalizedSidebarQuery]);

  const filteredNoteCount = useMemo(
    () => filteredNoteGroups.reduce((sum, group) => sum + group.notes.length, 0),
    [filteredNoteGroups],
  );

  const toggleTopicFolder = (topic: string) => {
    setCollapsedTopics((current) => {
      const next = new Set(current);
      if (next.has(topic)) next.delete(topic);
      else next.add(topic);
      return next;
    });
  };

  const handleSidebarSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && sidebarQuery) {
      event.preventDefault();
      event.stopPropagation();
      setSidebarQuery('');
    }
  };

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length < 2) return;
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }

    const keys = tabs.map((tab) => makeItemKey(tab.kind, tab.id));
    const currentIndex = keys.findIndex(
      (key) => tabTriggerRefs.current[key] === document.activeElement,
    );
    if (currentIndex === -1) return;

    event.preventDefault();
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % keys.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + keys.length) % keys.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = keys.length - 1;

    const targetTab = tabs[nextIndex];
    const targetKey = keys[nextIndex];
    tabTriggerRefs.current[targetKey]?.focus();
    openItem(targetTab.kind, targetTab.id);
  };

  const handleNavLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigateWorkbench(to);
  };

  const handleItemLinkClick =
    (kind: ItemKind, id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      openItem(kind, id);
    };

  const tabTitle = (tab: WorkbenchTab): string => {
    if (tab.kind === 'homework') {
      return homeworkMap.get(tab.id)?.title ?? 'Домашняя работа';
    }
    return noteMap.get(tab.id)?.title ?? 'Конспект';
  };

  const isDesktopSidebarHidden = !isMobileDrawerMode && sidebarCollapsed;
  const showTopbarSidebarToggle = isMobileDrawerMode || sidebarCollapsed;
  const hasSidebarSearchEmpty =
    normalizedSidebarQuery !== '' &&
    filteredHomeworks.length === 0 &&
    filteredNoteCount === 0;

  const renderPrimaryPane = () => {
    if (route.view === 'homeworks') {
      return (
        <HomeworkCatalog
          status={homeworksState.status}
          homeworks={homeworksState.items}
          error={homeworksState.error}
          onRetry={() => setHwReloadToken((token) => token + 1)}
          onOpen={(homework) => openItem('homework', homework.id)}
          draftIds={draftIds}
          embedded
        />
      );
    }

    if (route.view === 'notes') {
      return (
        <NotesCatalog
          status={notesState.status}
          notes={notesState.items}
          error={notesState.error}
          onRetry={() => setNotesReloadToken((token) => token + 1)}
          onOpenNote={(id) => openItem('note', id)}
          embedded
        />
      );
    }

    if (route.view === 'note') {
      const note = noteMap.get(route.id) ?? null;
      return (
        <NoteReader
          status={notesState.status}
          error={notesState.error}
          note={note}
          notes={notesState.items}
          onRetry={() => setNotesReloadToken((token) => token + 1)}
          onOpenNote={(id) => openItem('note', id)}
          onBackToNotes={() => navigateWorkbench('/notes')}
          onBackToHomeworks={() => navigateWorkbench('/')}
          embedded
        />
      );
    }

    // route.view === 'homework'
    const homework = homeworkMap.get(route.id) ?? null;
    if (homeworksState.status === 'loading') {
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <p className="notice" role="status" aria-live="polite">
              Загружаем задание…
            </p>
          </div>
        </div>
      );
    }

    if (homeworksState.status === 'error') {
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <div className="notice notice--error student-error" role="alert">
              <span>{homeworksState.error}</span>
              <button
                type="button"
                className="btn btn--quiet student-error__action"
                onClick={() => setHwReloadToken((token) => token + 1)}
              >
                Повторить
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (!homework) {
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <div className="sheet student-empty">
              <p className="student-empty__title">Работа не найдена</p>
              <p className="meta">Возможно, её удалили или ссылка устарела.</p>
              <a
                href="/"
                className="btn btn--secondary wb-missing-back"
                onClick={handleNavLinkClick('/')}
              >
                К домашним работам
              </a>
            </div>
          </div>
        </div>
      );
    }

    return (
      <ExerciseSheet
        key={`primary-${homework.id}`}
        homework={homework}
        onBack={() => navigateWorkbench('/')}
        embedded
      />
    );
  };

  const renderSecondaryPane = () => {
    if (!splitItem) return null;

    if (splitItem.kind === 'note') {
      const note = noteMap.get(splitItem.id) ?? null;
      return (
        <NoteReader
          status={notesState.status}
          error={notesState.error}
          note={note}
          notes={notesState.items}
          onRetry={() => setNotesReloadToken((token) => token + 1)}
          onOpenNote={(id) => setSplitKey(makeItemKey('note', id))}
          onBackToNotes={() => navigateWorkbench('/notes')}
          onBackToHomeworks={() => navigateWorkbench('/')}
          embedded
          isSecondaryPane
        />
      );
    }

    const homework = homeworkMap.get(splitItem.id) ?? null;
    if (homeworksState.status === 'loading') {
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <p className="notice" role="status" aria-live="polite">
              Загружаем задание…
            </p>
          </div>
        </div>
      );
    }

    if (homeworksState.status === 'error') {
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <div className="notice notice--error student-error" role="alert">
              <span>{homeworksState.error}</span>
              <button
                type="button"
                className="btn btn--quiet student-error__action"
                onClick={() => setHwReloadToken((token) => token + 1)}
              >
                Повторить
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (!homework) {
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <div className="sheet student-empty">
              <p className="student-empty__title">Работа не найдена</p>
              <p className="meta">Выберите другой материал в списке сверху.</p>
            </div>
          </div>
        </div>
      );
    }

    return (
      <ExerciseSheet
        key={`secondary-${homework.id}`}
        homework={homework}
        onBack={() => setSplitKey(null)}
        embedded
        isSecondaryPane
      />
    );
  };

  const splitHasValidOption =
    splitKey !== null &&
    ((splitItem?.kind === 'note' && noteMap.has(splitItem.id)) ||
      (splitItem?.kind === 'homework' && homeworkMap.has(splitItem.id)));

  return (
    <div
      className="wb-shell"
      data-sidebar-collapsed={isDesktopSidebarHidden || undefined}
      data-drawer-open={mobileDrawerOpen || undefined}
    >
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>

      {/* Mobile drawer backdrop */}
      {isMobileDrawerMode ? (
        <div
          className="wb-backdrop"
          data-open={mobileDrawerOpen || undefined}
          aria-hidden="true"
          onClick={() => setMobileDrawerOpen(false)}
        />
      ) : null}

      {/* Left collapsible sidebar */}
      <aside
        id="wb-sidebar"
        className="wb-sidebar"
        aria-label="Навигация по урокам и конспектам"
        aria-hidden={
          (isMobileDrawerMode && !mobileDrawerOpen) || isDesktopSidebarHidden || undefined
        }
        inert={
          (isMobileDrawerMode && !mobileDrawerOpen) || isDesktopSidebarHidden
            ? true
            : undefined
        }
      >
        <div className="wb-sidebar__head">
          <a
            href="/"
            className="wordmark wb-sidebar__brand"
            onClick={handleNavLinkClick('/')}
          >
            <span className="wordmark__mark" aria-hidden="true" />
            <span>Математика</span>
          </a>
          <button
            ref={drawerCloseBtnRef}
            type="button"
            className="wb-icon-btn"
            aria-label={isMobileDrawerMode ? 'Закрыть меню' : 'Свернуть боковую панель'}
            title={isMobileDrawerMode ? 'Закрыть меню' : 'Свернуть панель'}
            onClick={() => {
              if (isMobileDrawerMode) {
                setMobileDrawerOpen(false);
                requestAnimationFrame(() => openSidebarBtnRef.current?.focus());
              } else {
                setSidebarCollapsed(true);
              }
            }}
          >
            {isMobileDrawerMode ? (
              <X size={18} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={18} aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="wb-sidebar__search-wrap">
          <div className="wb-sidebar__search">
            <Search className="wb-sidebar__search-icon" size={16} aria-hidden="true" />
            <input
              ref={sidebarSearchRef}
              type="search"
              name="sidebar-search"
              autoComplete="off"
              className="wb-sidebar__search-input"
              data-has-value={sidebarQuery ? 'true' : undefined}
              placeholder="Поиск по урокам и темам"
              aria-label="Поиск по урокам и темам"
              value={sidebarQuery}
              onChange={(event) => setSidebarQuery(event.target.value)}
              onKeyDown={handleSidebarSearchKeyDown}
            />
            {sidebarQuery ? (
              <button
                type="button"
                className="wb-sidebar__search-clear"
                aria-label="Очистить поиск"
                onClick={() => {
                  setSidebarQuery('');
                  sidebarSearchRef.current?.focus();
                }}
              >
                <span className="wb-hit-visual">
                  <X size={14} aria-hidden="true" />
                </span>
              </button>
            ) : null}
          </div>
        </div>

        <nav className="wb-sidebar__scroll" aria-label="Учебные материалы">
          {hasSidebarSearchEmpty ? (
            <div className="wb-sidebar__empty" role="status" aria-live="polite">
              <p className="meta">Ничего не нашлось</p>
              <button
                type="button"
                className="btn btn--quiet wb-sidebar__reset"
                onClick={() => {
                  setSidebarQuery('');
                  sidebarSearchRef.current?.focus();
                }}
              >
                Сбросить
              </button>
            </div>
          ) : (
            <>
              {/* Homeworks section */}
              <section className="wb-section" aria-label="Домашние работы">
                <div className="wb-section__head">
                  <button
                    type="button"
                    className="wb-section__toggle"
                    aria-expanded={homeworksOpen}
                    onClick={() => setHomeworksOpen((open) => !open)}
                  >
                    <ChevronDown
                      size={15}
                      className="wb-section__chevron"
                      data-collapsed={!homeworksOpen || undefined}
                      aria-hidden="true"
                    />
                    <span className="wb-section__title">Домашние работы</span>
                    <span className="wb-section__count num">{filteredHomeworks.length}</span>
                  </button>
                  <a
                    href="/"
                    className="wb-section__all"
                    aria-current={route.view === 'homeworks' ? 'page' : undefined}
                    onClick={handleNavLinkClick('/')}
                  >
                    Все работы
                  </a>
                </div>

                {homeworksOpen ? (
                  <div className="wb-section__body">
                    {homeworksState.status === 'loading' ? (
                      <p className="wb-sidebar__hint meta">Загружаем…</p>
                    ) : homeworksState.status === 'error' ? (
                      <div className="wb-sidebar__hint">
                        <span className="meta">Не загрузилось</span>
                        <button
                          type="button"
                          className="wb-inline-retry"
                          onClick={() => setHwReloadToken((token) => token + 1)}
                        >
                          Повторить
                        </button>
                      </div>
                    ) : filteredHomeworks.length === 0 ? (
                      <p className="wb-sidebar__hint meta">
                        {normalizedSidebarQuery ? 'Нет совпадений' : 'Пока нет работ'}
                      </p>
                    ) : (
                      <ul className="wb-nav-list">
                        {filteredHomeworks.map((hw) => {
                          const key = makeItemKey('homework', hw.id);
                          const isActive = activeKey === key;
                          const isInSplit = isSplitActive && splitKey === key;
                          const hasDraft = draftIds.has(hw.id);
                          return (
                            <li
                              key={hw.id}
                              className="wb-nav-item"
                              data-active={isActive || undefined}
                              data-in-split={isInSplit || undefined}
                            >
                              <a
                                href={`/homework/${encodeURIComponent(hw.id)}`}
                                className="wb-nav-link"
                                aria-current={isActive ? 'page' : undefined}
                                title={hw.title}
                                onClick={handleItemLinkClick('homework', hw.id)}
                              >
                                <ClipboardList
                                  size={16}
                                  className="wb-nav-icon"
                                  aria-hidden="true"
                                />
                                <span className="wb-nav-label">{hw.title}</span>
                                {hasDraft ? (
                                  <span
                                    className="wb-draft-dot"
                                    title="Есть сохранённый черновик"
                                    aria-label="Есть черновик"
                                  />
                                ) : null}
                              </a>
                              {isDesktopSplitAllowed ? (
                                <button
                                  type="button"
                                  className="wb-nav-split-btn"
                                  aria-label={`Открыть «${hw.title}» рядом`}
                                  title="Открыть рядом"
                                  onClick={() => handleOpenInSplit('homework', hw.id)}
                                >
                                  <span className="wb-hit-visual">
                                    <Columns2 size={15} aria-hidden="true" />
                                  </span>
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ) : null}
              </section>

              {/* Notes section with topic folders */}
              <section className="wb-section" aria-label="Конспекты">
                <div className="wb-section__head">
                  <button
                    type="button"
                    className="wb-section__toggle"
                    aria-expanded={notesOpen}
                    onClick={() => setNotesOpen((open) => !open)}
                  >
                    <ChevronDown
                      size={15}
                      className="wb-section__chevron"
                      data-collapsed={!notesOpen || undefined}
                      aria-hidden="true"
                    />
                    <span className="wb-section__title">Конспекты</span>
                    <span className="wb-section__count num">{filteredNoteCount}</span>
                  </button>
                  <a
                    href="/notes"
                    className="wb-section__all"
                    aria-current={route.view === 'notes' ? 'page' : undefined}
                    onClick={handleNavLinkClick('/notes')}
                  >
                    Все конспекты
                  </a>
                </div>

                {notesOpen ? (
                  <div className="wb-section__body">
                    {notesState.status === 'loading' ? (
                      <p className="wb-sidebar__hint meta">Загружаем…</p>
                    ) : notesState.status === 'error' ? (
                      <div className="wb-sidebar__hint">
                        <span className="meta">Не загрузилось</span>
                        <button
                          type="button"
                          className="wb-inline-retry"
                          onClick={() => setNotesReloadToken((token) => token + 1)}
                        >
                          Повторить
                        </button>
                      </div>
                    ) : filteredNoteGroups.length === 0 ? (
                      <p className="wb-sidebar__hint meta">
                        {normalizedSidebarQuery ? 'Нет совпадений' : 'Пока нет конспектов'}
                      </p>
                    ) : (
                      <div className="wb-topic-tree">
                        {filteredNoteGroups.map((group) => {
                          const isExpanded =
                            normalizedSidebarQuery !== '' || !collapsedTopics.has(group.topic);
                          return (
                            <div key={group.topic} className="wb-folder">
                              <button
                                type="button"
                                className="wb-folder__toggle"
                                aria-expanded={isExpanded}
                                onClick={() => toggleTopicFolder(group.topic)}
                              >
                                <ChevronRight
                                  size={14}
                                  className="wb-folder__chevron"
                                  data-expanded={isExpanded || undefined}
                                  aria-hidden="true"
                                />
                                <span className="wb-folder__name">{group.topic}</span>
                                <span className="wb-folder__count num">
                                  {group.notes.length}
                                </span>
                              </button>

                              {isExpanded ? (
                                <ul className="wb-nav-list wb-nav-list--nested">
                                  {group.notes.map((note) => {
                                    const key = makeItemKey('note', note.id);
                                    const isActive = activeKey === key;
                                    const isInSplit = isSplitActive && splitKey === key;
                                    return (
                                      <li
                                        key={note.id}
                                        className="wb-nav-item"
                                        data-active={isActive || undefined}
                                        data-in-split={isInSplit || undefined}
                                      >
                                        <a
                                          href={`/notes/${encodeURIComponent(note.id)}`}
                                          className="wb-nav-link wb-nav-link--nested"
                                          aria-current={isActive ? 'page' : undefined}
                                          title={note.title}
                                          onClick={handleItemLinkClick('note', note.id)}
                                        >
                                          <FileText
                                            size={15}
                                            className="wb-nav-icon"
                                            aria-hidden="true"
                                          />
                                          <span className="wb-nav-label">{note.title}</span>
                                        </a>
                                        {isDesktopSplitAllowed ? (
                                          <button
                                            type="button"
                                            className="wb-nav-split-btn"
                                            aria-label={`Открыть «${note.title}» рядом`}
                                            title="Открыть рядом"
                                            onClick={() => handleOpenInSplit('note', note.id)}
                                          >
                                            <span className="wb-hit-visual">
                                              <Columns2 size={15} aria-hidden="true" />
                                            </span>
                                          </button>
                                        ) : null}
                                      </li>
                                    );
                                  })}
                                </ul>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}
              </section>
            </>
          )}
        </nav>
      </aside>

      {/* Main workbench column */}
      <div className="wb-main">
        {/* Top bar & open tabs strip */}
        <header className="wb-topbar">
          {showTopbarSidebarToggle ? (
            <button
              ref={openSidebarBtnRef}
              type="button"
              className="wb-icon-btn wb-topbar__sidebar-btn"
              aria-label={isMobileDrawerMode ? 'Открыть меню' : 'Открыть боковую панель'}
              aria-expanded={isMobileDrawerMode ? mobileDrawerOpen : !sidebarCollapsed}
              aria-controls="wb-sidebar"
              title={isMobileDrawerMode ? 'Открыть меню' : 'Открыть панель'}
              onClick={() => {
                if (isMobileDrawerMode) {
                  setMobileDrawerOpen(true);
                } else {
                  setSidebarCollapsed(false);
                }
              }}
            >
              <PanelLeftOpen size={18} aria-hidden="true" />
            </button>
          ) : null}

          <nav className="wb-overview-nav" aria-label="Каталоги">
            <a
              href="/"
              className="wb-overview-link"
              aria-current={route.view === 'homeworks' ? 'page' : undefined}
              onClick={handleNavLinkClick('/')}
            >
              Задания
            </a>
            <a
              href="/notes"
              className="wb-overview-link"
              aria-current={route.view === 'notes' ? 'page' : undefined}
              onClick={handleNavLinkClick('/notes')}
            >
              Конспекты
            </a>
          </nav>

          {tabs.length > 0 ? <span className="wb-topbar__sep" aria-hidden="true" /> : null}

          <div className="wb-topbar__rail">
            {tabs.length > 0 ? (
              <div
                className="wb-tabs"
                role="tablist"
                aria-label="Открытые вкладки"
                onKeyDown={handleTabListKeyDown}
              >
                {tabs.map((tab) => {
                  const key = makeItemKey(tab.kind, tab.id);
                  const isActive = activeKey === key;
                  const label = tabTitle(tab);
                  const hasDraft = tab.kind === 'homework' && draftIds.has(tab.id);
                  return (
                    <div
                      key={key}
                      ref={(element) => {
                        tabItemRefs.current[key] = element;
                      }}
                      className="wb-tab"
                      data-active={isActive || undefined}
                    >
                      <button
                        ref={(element) => {
                          tabTriggerRefs.current[key] = element;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className="wb-tab__trigger"
                        title={label}
                        onClick={() => openItem(tab.kind, tab.id)}
                        onMouseDown={(event) => {
                          if (event.button === 1) event.preventDefault();
                        }}
                        onAuxClick={(event) => {
                          if (event.button === 1) {
                            event.preventDefault();
                            closeTab(tab.kind, tab.id);
                          }
                        }}
                      >
                        {tab.kind === 'homework' ? (
                          <ClipboardList
                            size={15}
                            className="wb-tab__icon"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText
                            size={15}
                            className="wb-tab__icon"
                            aria-hidden="true"
                          />
                        )}
                        <span className="wb-tab__title">{label}</span>
                        {hasDraft ? (
                          <span
                            className="wb-draft-dot"
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="wb-tab__close"
                        aria-label={`Закрыть вкладку «${label}»`}
                        onClick={() => closeTab(tab.kind, tab.id)}
                      >
                        <span className="wb-hit-visual">
                          <X size={14} aria-hidden="true" />
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>

          {isDesktopSplitAllowed ? (
            <div className="wb-topbar__actions">
              <button
                type="button"
                className="wb-split-toggle"
                aria-pressed={isSplitActive}
                disabled={!canSplit && !isSplitActive}
                onClick={handleToggleSplit}
              >
                <Columns2 size={16} aria-hidden="true" />
                <span>Рядом</span>
              </button>
            </div>
          ) : null}
        </header>

        {/* Workspace panes */}
        <div className={`wb-panes${isSplitActive ? ' wb-panes--split' : ''}`}>
          <main id="main-content" className="wb-pane wb-pane--primary">
            <div className="wb-pane__scroll" ref={primaryScrollRef}>
              {renderPrimaryPane()}
            </div>
          </main>

          {isSplitActive && splitKey && splitItem ? (
            <section
              className="wb-pane wb-pane--secondary"
              aria-label="Дополнительная панель"
            >
              <div className="wb-split-head">
                <div className="wb-split-picker-wrap">
                  {splitItem.kind === 'homework' ? (
                    <ClipboardList
                      size={15}
                      className="wb-split-picker-icon"
                      aria-hidden="true"
                    />
                  ) : (
                    <FileText
                      size={15}
                      className="wb-split-picker-icon"
                      aria-hidden="true"
                    />
                  )}
                  <label className="sr-only" htmlFor="wb-split-picker">
                    Открыть в правой панели
                  </label>
                  <select
                    id="wb-split-picker"
                    className="wb-split-select"
                    value={splitKey}
                    onChange={(event) => handleSplitSelectChange(event.target.value)}
                  >
                    {!splitHasValidOption ? (
                      <option value={splitKey}>Загрузка…</option>
                    ) : null}
                    {notesState.items.length > 0 ? (
                      <optgroup label="Конспекты">
                        {notesState.items.map((note) => (
                          <option key={note.id} value={makeItemKey('note', note.id)}>
                            {note.title}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {homeworksState.items.length > 0 ? (
                      <optgroup label="Домашние работы">
                        {homeworksState.items.map((hw) => (
                          <option key={hw.id} value={makeItemKey('homework', hw.id)}>
                            {hw.title}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                  <ChevronDown
                    size={15}
                    className="wb-split-picker-chevron"
                    aria-hidden="true"
                  />
                </div>

                <div className="wb-split-head__actions">
                  <button
                    type="button"
                    className="wb-icon-btn"
                    aria-label="Поменять панели местами"
                    title={
                      activeItem
                        ? 'Поменять панели местами'
                        : 'Откройте работу или конспект, чтобы поменять панели местами'
                    }
                    disabled={!activeItem}
                    onClick={handleSwapPanes}
                  >
                    <ArrowLeftRight size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wb-icon-btn"
                    aria-label="Закрыть вторую панель"
                    title="Закрыть вторую панель"
                    onClick={() => setSplitKey(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="wb-pane__scroll" ref={secondaryScrollRef}>
                {renderSecondaryPane()}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
