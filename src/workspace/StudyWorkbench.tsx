import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowLeftRight, X } from 'lucide-react';
import { ApiError, fetchHomeworks, fetchNoteById, fetchNotes } from '../api';
import { showToast } from '../components/AppToaster';
import { shouldAutoOpenOnboarding } from '../components/onboardingStorage';
import type { OnboardingScope } from '../components/onboardingStorage';
import { isPlainLeftClick, navigate } from '../navigation';
import type { StudentRoute } from '../navigation';
import { flattenQuestions } from '../questions';
import { NotesCatalog, groupNotesByTopic } from '../notes/LessonsCatalog';
import { StudyPlanView } from '../platform/StudyPlanView';
import { fetchChatUnread } from '../platform/chatApi';
import { parseChatSearchParams } from '../platform/chat/chatFormat';
import {
  GUEST_GENDER_CHANGE_EVENT,
  GUEST_GENDER_STORAGE_KEY,
  getGuestGender,
} from '../platform/genderPref';
import {
  fetchAssignmentDetail,
  fetchAuthMe,
  fetchMyAssignments,
  fetchMyPlan,
  logoutUser,
} from '../platform/studentApi';
import type {
  AssignmentDetail,
  PlatformUser,
  RevisionDraftContext,
  StudentAssignment,
} from '../platform/studentTypes';
import { HomeworkCatalog } from '../student/HomeworkCatalog';
import { DRAFT_CHANGE_EVENT, hasHomeworkDraft } from '../student/draftStorage';
import type { GrammaticalGender, Homework, Note } from '../types';
import { fetchWhiteboards, openWhiteboardForChat } from '../whiteboard/whiteboardApi';
import type { WhiteboardSummary } from '../whiteboard/whiteboardApi';
import { MobileBottomNav, MOBILE_BOTTOM_NAV_QUERY } from './MobileBottomNav';
import { QuickSwitcherDialog } from './QuickSwitcherDialog';
import { SplitPanePicker } from './SplitPanePicker';
import { WorkbenchSidebar } from './WorkbenchSidebar';
import { WorkbenchTabBar } from './WorkbenchTabBar';

const LazyOnboardingGuide = lazy(() =>
  import('../components/OnboardingGuide').then((m) => ({ default: m.OnboardingGuide })),
);
import {
  ASSIGNMENTS_ERROR,
  BASE_TITLE,
  DESKTOP_SPLIT_QUERY,
  HOMEWORKS_ERROR,
  MOBILE_DRAWER_QUERY,
  NOTES_ERROR,
  itemPath,
  keepPreviewTab,
  makeItemKey,
  moveTabByOffset,
  openTabInList,
  parseItemKey,
  promoteTabsByKeys,
  readPersistedSidebarWidth,
  readPersistedState,
  reorderTabs,
  routeToActiveKey,
  routeToItem,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  clampSidebarWidth,
  togglePinTab,
  useMediaQuery,
  writePersistedSidebarWidth,
  writePersistedState,
} from './workbenchState';
import type {
  ItemKey,
  ItemKind,
  PersistedState,
  ResourceState,
  WorkbenchTab,
} from './workbenchState';
import '../notes/notes.css';
import '../student/student.css';
import '../platform/platform.css';
import './workbench.css';

const DirectChatView = lazy(() =>
  import('../platform/DirectChatView').then((m) => ({ default: m.DirectChatView })),
);
const MasteryView = lazy(() =>
  import('../platform/MasteryView').then((m) => ({ default: m.MasteryView })),
);
const ProfileView = lazy(() =>
  import('../platform/ProfileView').then((m) => ({ default: m.ProfileView })),
);
const StudentCoursesView = lazy(() =>
  import('../platform/StudentCoursesView').then((m) => ({ default: m.StudentCoursesView })),
);
const SubmissionReviewView = lazy(() =>
  import('../platform/SubmissionReviewView').then((m) => ({ default: m.SubmissionReviewView })),
);
const NoteReader = lazy(() =>
  import('../notes/NotesApp').then((m) => ({ default: m.NoteReader })),
);
const ExerciseSheet = lazy(() =>
  import('../student/StudentApp').then((m) => ({ default: m.ExerciseSheet })),
);
const WhiteboardsCatalog = lazy(() =>
  import('../whiteboard/WhiteboardsCatalog').then((m) => ({ default: m.WhiteboardsCatalog })),
);
const WhiteboardCanvas = lazy(() =>
  import('../whiteboard/WhiteboardCanvas').then((m) => ({ default: m.WhiteboardCanvas })),
);

const PANE_FALLBACK = (
  <div className="page page-enter student-catalog--embedded">
    <div className="wrap">
      <p className="notice" role="status" aria-live="polite">
        Загружаем раздел…
      </p>
    </div>
  </div>
);

interface AssignmentPaneProps {
  assignmentId: string;
  userId: string | null;
  grammaticalGender: GrammaticalGender;
  revisionContext: RevisionDraftContext | null;
  onBack: () => void;
  onOpenSubmission: (submissionId: string) => void;
  onSubmitted: (
    assignmentId: string,
    submissionId: string,
    meta?: { autoGraded?: boolean; isSecondaryPane?: boolean },
  ) => void;
  isSecondaryPane?: boolean;
}

function AssignmentPane({
  assignmentId,
  userId,
  grammaticalGender,
  revisionContext,
  onBack,
  onOpenSubmission,
  onSubmitted,
  isSecondaryPane = false,
}: AssignmentPaneProps) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [detail, setDetail] = useState<AssignmentDetail | null>(null);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setError('');

    fetchAssignmentDetail(assignmentId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDetail(res);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить задание. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [assignmentId, reloadToken]);

  if (status === 'loading') {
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

  if (status === 'error' || !detail) {
    return (
      <div className="page page-enter student-catalog--embedded">
        <div className="wrap">
          <div className="notice notice--error student-error" role="alert">
            <span>{error || 'Задание не найдено.'}</span>
            <button
              type="button"
              className="btn btn--quiet student-error__action"
              onClick={() => setReloadToken((t) => t + 1)}
            >
              Повторить
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ExerciseSheet
      key={`asgn-${assignmentId}-${userId ?? 'guest'}-${revisionContext?.submissionId ?? 'base'}`}
      homework={detail.homework}
      grammaticalGender={grammaticalGender}
      isAuthenticated
      userId={userId}
      assignmentId={detail.assignment.id}
      assignment={detail.assignment}
      initialDraft={detail.draft.payload}
      initialDraftUpdatedAt={detail.draft.updatedAt}
      initialAttachments={detail.attachments}
      submissions={detail.submissions}
      revisionContext={revisionContext}
      onBack={onBack}
      onOpenSubmission={onOpenSubmission}
      onSubmittedSubmission={(subId, meta) =>
        onSubmitted(detail.assignment.id, subId, {
          autoGraded: meta?.autoGraded,
          isSecondaryPane,
        })
      }
      embedded
      isSecondaryPane={isSecondaryPane}
    />
  );
}

export interface StudyWorkbenchProps {
  route: StudentRoute;
  search?: string;
}

export function StudyWorkbench({ route, search = '' }: StudyWorkbenchProps) {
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
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readPersistedSidebarWidth());
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileDrawerAnimated, setMobileDrawerAnimated] = useState(false);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideAutoCheckedRef = useRef<string | null>(null);
  const [recentKeysSnapshot, setRecentKeysSnapshot] = useState<ItemKey[]>([]);

  // Platform auth, gender preference & student state
  const [user, setUser] = useState<PlatformUser | null>(null);
  const [guestGender, setGuestGenderState] = useState<GrammaticalGender>(() => getGuestGender());
  const [authChecked, setAuthChecked] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);
  const [completedLessonIds, setCompletedLessonIds] = useState<Set<string>>(() => new Set());
  const [revisionByAssignment, setRevisionByAssignment] = useState<
    Record<string, RevisionDraftContext>
  >({});

  const [hwReloadToken, setHwReloadToken] = useState(0);
  const [notesReloadToken, setNotesReloadToken] = useState(0);
  const [assignmentsReloadToken, setAssignmentsReloadToken] = useState(0);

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
  const [fullNotesById, setFullNotesById] = useState<Record<string, Note>>({});
  const [noteDetailErrors, setNoteDetailErrors] = useState<
    Record<string, { notFound?: boolean; error?: string }>
  >({});
  const [assignmentsState, setAssignmentsState] = useState<ResourceState<StudentAssignment>>({
    status: 'ready',
    items: [],
    error: '',
  });
  const [boardsState, setBoardsState] = useState<ResourceState<WhiteboardSummary>>({
    status: 'ready',
    items: [],
    error: '',
  });
  const [draftVersion, setDraftVersion] = useState(0);

  const isMobileDrawerMode = useMediaQuery(MOBILE_DRAWER_QUERY);
  const isMobileBottomNav = useMediaQuery(MOBILE_BOTTOM_NAV_QUERY);
  const isDesktopSplitAllowed = useMediaQuery(DESKTOP_SPLIT_QUERY);

  const recentKeysRef = useRef<ItemKey[]>([]);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const sidebarResizeActiveRef = useRef(false);
  const sidebarResizeLatestXRef = useRef(0);
  const sidebarResizeFrameRef = useRef(0);
  const sidebarResizeWidthRef = useRef(sidebarWidth);
  const primaryScrollRef = useRef<HTMLDivElement | null>(null);
  const secondaryScrollRef = useRef<HTMLDivElement | null>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const openSidebarBtnRef = useRef<HTMLButtonElement | null>(null);
  const splitToggleBtnRef = useRef<HTMLButtonElement | null>(null);

  const activeKey = routeToActiveKey(route);
  const activeItem = routeToItem(route);
  const effectiveGender: GrammaticalGender = user?.grammaticalGender ?? guestGender;

  const notesTopicFromSearch = useMemo(() => {
    if (!search) return '';
    try {
      return new URLSearchParams(search).get('topic') ?? '';
    } catch {
      return '';
    }
  }, [search]);

  const chatParamsFromSearch = useMemo(
    () => parseChatSearchParams(search),
    [search],
  );

  // Listen to guest gender preference updates (same-tab event & cross-tab storage)
  useEffect(() => {
    const syncGender = () => setGuestGenderState(getGuestGender());
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === GUEST_GENDER_STORAGE_KEY) {
        syncGender();
      }
    };
    window.addEventListener(GUEST_GENDER_CHANGE_EVENT, syncGender);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(GUEST_GENDER_CHANGE_EVENT, syncGender);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Fetch session state
  useEffect(() => {
    const controller = new AbortController();
    fetchAuthMe(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setUser(res.user);
        setUnreadNotifications(res.unreadNotifications);
        setAuthChecked(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUser(null);
          setAuthChecked(true);
        }
      });
    return () => controller.abort();
  }, []);

  const isChatPaneActive = route.view === 'messages';

  // Poll unread chat messages every 20s while document is visible and DirectChatView is not active
  useEffect(() => {
    if (!user) {
      setUnreadMessages(0);
      return;
    }
    if (isChatPaneActive) {
      return;
    }

    let disposed = false;
    let pollController: AbortController | null = null;
    const refreshUnread = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      pollController?.abort();
      const nextController = new AbortController();
      pollController = nextController;
      void fetchChatUnread(nextController.signal)
        .then((res) => {
          if (!disposed && !nextController.signal.aborted) {
            setUnreadMessages(res.unreadTotal);
          }
        })
        .catch(() => {
          // Ignore transient chat unread polling failures.
        })
        .finally(() => {
          if (pollController === nextController) {
            pollController = null;
          }
        });
    };

    const controller = new AbortController();
    void fetchChatUnread(controller.signal)
      .then((res) => {
        if (!disposed && !controller.signal.aborted) {
          setUnreadMessages(res.unreadTotal);
        }
      })
      .catch(() => {
        // Ignore transient initial unread fetch failure.
      });

    const intervalId = window.setInterval(refreshUnread, 20000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshUnread();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      controller.abort();
      pollController?.abort();
      pollController = null;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user?.id, isChatPaneActive]);

  // Fetch student assignments & completed lessons when signed in
  useEffect(() => {
    if (!user) {
      setAssignmentsState({ status: 'ready', items: [], error: '' });
      setCompletedLessonIds(new Set());
      return;
    }

    const controller = new AbortController();
    setAssignmentsState((prev) => ({
      status: prev.items.length > 0 ? 'ready' : 'loading',
      items: prev.items,
      error: '',
    }));

    fetchMyAssignments(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setAssignmentsState({ status: 'ready', items: res.assignments, error: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setAssignmentsState({
          status: 'error',
          items: [],
          error: error instanceof ApiError ? error.message : ASSIGNMENTS_ERROR,
        });
      });

    fetchMyPlan(controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !res.plan) return;
        const doneLessons = res.plan.items
          .filter((item) => item.kind === 'lesson' && item.status === 'done' && item.lessonId)
          .map((item) => item.lessonId as string);
        if (doneLessons.length > 0) {
          setCompletedLessonIds((prev) => {
            const next = new Set(prev);
            for (const id of doneLessons) next.add(id);
            return next;
          });
        }
      })
      .catch(() => {
        // Non-blocking plan sync for sidebar completed marks.
      });

    return () => controller.abort();
  }, [user?.id, assignmentsReloadToken]);

  // Fetch user whiteboards (for tabs, split-pane picker, and quick switcher)
  useEffect(() => {
    if (!user?.id) {
      setBoardsState({ status: 'ready', items: [], error: '' });
      return;
    }
    const controller = new AbortController();
    setBoardsState((prev) => ({ ...prev, status: 'loading', error: '' }));
    fetchWhiteboards({ signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setBoardsState({ status: 'ready', items: res.boards, error: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setBoardsState({
          status: 'error',
          items: [],
          error: error instanceof ApiError ? error.message : 'Не получилось загрузить доски.',
        });
      });
    return () => controller.abort();
  }, [user?.id]);

  // Fetch public homeworks
  useEffect(() => {
    const controller = new AbortController();
    setHomeworksState({ status: 'loading', items: [], error: '' });

    fetchHomeworks(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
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

  // Fetch lessons catalog (slim payload without full Markdown bodies)
  useEffect(() => {
    const controller = new AbortController();
    setNotesState({ status: 'loading', items: [], error: '' });

    fetchNotes({ signal: controller.signal, slim: true })
      .then((response) => {
        if (controller.signal.aborted) return;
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

  const activePrimaryNoteId = route.view === 'note' ? route.id : null;
  const activeSplitNoteId =
    isDesktopSplitAllowed && splitKey && parseItemKey(splitKey)?.kind === 'note'
      ? parseItemKey(splitKey)!.id
      : null;

  const fullNotesByIdRef = useRef(fullNotesById);
  fullNotesByIdRef.current = fullNotesById;
  const noteDetailErrorsRef = useRef(noteDetailErrors);
  noteDetailErrorsRef.current = noteDetailErrors;
  const noteControllersRef = useRef<Map<string, AbortController>>(new Map());
  const lastNotesReloadTokenRef = useRef(notesReloadToken);

  // Abort any in-flight per-lesson requests on unmount
  useEffect(() => {
    const controllers = noteControllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  // Fetch full lesson content on demand via GET /api/notes/:id without cascading aborts in split mode
  useEffect(() => {
    const controllers = noteControllersRef.current;
    if (lastNotesReloadTokenRef.current !== notesReloadToken) {
      lastNotesReloadTokenRef.current = notesReloadToken;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    }

    const activeIds = Array.from(
      new Set([activePrimaryNoteId, activeSplitNoteId].filter((id): id is string => Boolean(id))),
    );
    const activeSet = new Set(activeIds);

    for (const [id, controller] of controllers.entries()) {
      if (!activeSet.has(id)) {
        controller.abort();
        controllers.delete(id);
      }
    }

    for (const id of activeIds) {
      if (fullNotesByIdRef.current[id] || noteDetailErrorsRef.current[id]) continue;
      if (controllers.has(id)) continue;

      const controller = new AbortController();
      controllers.set(id, controller);

      fetchNoteById(id, controller.signal)
        .then((response) => {
          if (controllers.get(id) === controller) {
            controllers.delete(id);
          }
          if (controller.signal.aborted) return;
          setFullNotesById((prev) => ({ ...prev, [id]: response.note }));
        })
        .catch((error: unknown) => {
          if (controllers.get(id) === controller) {
            controllers.delete(id);
          }
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.status === 404) {
            setNoteDetailErrors((prev) => ({ ...prev, [id]: { notFound: true } }));
            return;
          }
          setNoteDetailErrors((prev) => ({
            ...prev,
            [id]: { error: error instanceof ApiError ? error.message : NOTES_ERROR },
          }));
        });
    }
  }, [activePrimaryNoteId, activeSplitNoteId, notesReloadToken]);

  const handleRetryNotes = useCallback(() => {
    for (const controller of noteControllersRef.current.values()) {
      controller.abort();
    }
    noteControllersRef.current.clear();
    fullNotesByIdRef.current = {};
    noteDetailErrorsRef.current = {};
    setFullNotesById({});
    setNoteDetailErrors({});
    setNotesReloadToken((token) => token + 1);
  }, []);

  const resolveNoteForReader = (id: string): { status: 'loading' | 'error' | 'ready'; note: Note | null; error: string } => {
    const cached = fullNotesById[id];
    if (cached) return { status: 'ready', note: cached, error: '' };
    const err = noteDetailErrors[id];
    if (err?.notFound) return { status: 'ready', note: null, error: '' };
    if (err?.error) return { status: 'error', note: null, error: err.error };
    return { status: 'loading', note: null, error: '' };
  };

  const openGuide = useCallback(() => {
    setQuickSwitcherOpen(false);
    setMobileDrawerOpen(false);
    setGuideOpen(true);
  }, []);

  const onboardingScope: OnboardingScope = user ? 'student' : 'guest';

  useEffect(() => {
    if (!authChecked) return;
    const identityKey = `${onboardingScope}:${user?.id ?? 'guest'}`;
    if (guideAutoCheckedRef.current === identityKey) return;
    if (!shouldAutoOpenOnboarding(onboardingScope, user?.id ?? null)) {
      guideAutoCheckedRef.current = identityKey;
      return;
    }

    const timer = window.setTimeout(() => {
      guideAutoCheckedRef.current = identityKey;
      setGuideOpen(true);
    }, 420);
    return () => window.clearTimeout(timer);
  }, [authChecked, onboardingScope, user?.id]);

  const draftUserId = user?.id ?? null;
  const draftUserIdRef = useRef<string | null>(draftUserId);
  draftUserIdRef.current = draftUserId;

  // Track localStorage drafts live and promote preview tabs with unsaved work
  useEffect(() => {
    const onDraftChange = (event: Event) => {
      setDraftVersion((version) => version + 1);
      if (event instanceof CustomEvent && typeof event.detail === 'string') {
        const storageId = event.detail;
        if (!hasHomeworkDraft(storageId, draftUserIdRef.current)) return;
        if (storageId.startsWith('asgn-')) {
          const assignmentId = storageId.slice('asgn-'.length);
          if (assignmentId) {
            setTabs((current) => keepPreviewTab(current, 'assignment', assignmentId));
          }
        } else if (storageId) {
          setTabs((current) => keepPreviewTab(current, 'homework', storageId));
        }
      }
    };
    const onStorage = () => setDraftVersion((version) => version + 1);
    window.addEventListener(DRAFT_CHANGE_EVENT, onDraftChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(DRAFT_CHANGE_EVENT, onDraftChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const draftIds = useMemo(() => {
    void draftVersion;
    const set = new Set<string>();
    for (const homework of homeworksState.items) {
      if (hasHomeworkDraft(homework.id, draftUserId)) set.add(homework.id);
    }
    return set;
  }, [homeworksState.items, draftVersion, draftUserId]);

  const draftItemKeys = useMemo(() => {
    void draftVersion;
    const keys = new Set<ItemKey>();
    for (const id of draftIds) {
      keys.add(makeItemKey('homework', id));
    }
    for (const assignment of assignmentsState.items) {
      if (hasHomeworkDraft(`asgn-${assignment.id}`, draftUserId)) {
        keys.add(makeItemKey('assignment', assignment.id));
      }
    }
    return keys;
  }, [draftIds, assignmentsState.items, draftVersion, draftUserId]);

  const draftItemKeysRef = useRef<ReadonlySet<ItemKey>>(draftItemKeys);
  draftItemKeysRef.current = draftItemKeys;

  useEffect(() => {
    if (draftItemKeys.size === 0) return;
    setTabs((current) => promoteTabsByKeys(current, draftItemKeys));
  }, [draftItemKeys]);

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

  const assignmentMap = useMemo(() => {
    const map = new Map<string, StudentAssignment>();
    for (const a of assignmentsState.items) map.set(a.id, a);
    return map;
  }, [assignmentsState.items]);

  const assignmentBySubmissionId = useMemo(() => {
    const map = new Map<string, StudentAssignment>();
    for (const a of assignmentsState.items) {
      if (a.lastSubmissionId) map.set(a.lastSubmissionId, a);
    }
    return map;
  }, [assignmentsState.items]);

  const boardMap = useMemo(() => {
    const map = new Map<string, WhiteboardSummary>();
    for (const b of boardsState.items) map.set(b.id, b);
    return map;
  }, [boardsState.items]);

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
    setTabs((current) =>
      openTabInList(current, activeItem, { protectedKeys: draftItemKeysRef.current }),
    );
  }, [activeItem?.kind, activeItem?.id]);

  useEffect(() => {
    primaryScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeKey]);

  useEffect(() => {
    secondaryScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [splitKey]);

  // Reconcile stale homework IDs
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

  // Reconcile stale lesson IDs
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

  // Sidebar width: applied as a CSS variable so dragging stays off the render path
  useLayoutEffect(() => {
    shellRef.current?.style.setProperty('--wb-sidebar-width', `${sidebarWidth}px`);
  }, [sidebarWidth]);

  useEffect(() => {
    writePersistedSidebarWidth(sidebarWidth);
  }, [sidebarWidth]);

  useEffect(
    () => () => {
      if (sidebarResizeFrameRef.current) {
        window.cancelAnimationFrame(sidebarResizeFrameRef.current);
        sidebarResizeFrameRef.current = 0;
      }
    },
    [],
  );

  // Update document title
  useEffect(() => {
    if (route.view === 'plan') {
      document.title = `Мой план — ${BASE_TITLE}`;
    } else if (route.view === 'courses') {
      document.title = `Курсы — ${BASE_TITLE}`;
    } else if (route.view === 'profile') {
      document.title = `Профиль — ${BASE_TITLE}`;
    } else if (route.view === 'messages') {
      document.title = `Сообщения — ${BASE_TITLE}`;
    } else if (route.view === 'mastery') {
      document.title = `Прогресс по темам — ${BASE_TITLE}`;
    } else if (route.view === 'boards') {
      document.title = `Интерактивные доски — ${BASE_TITLE}`;
    } else if (route.view === 'board') {
      const b = boardMap.get(route.id);
      document.title = b ? `${b.title} — ${BASE_TITLE}` : `Доска — ${BASE_TITLE}`;
    } else if (route.view === 'assignment') {
      const a = assignmentMap.get(route.id);
      document.title = a ? `${a.title} — ${BASE_TITLE}` : `Задание — ${BASE_TITLE}`;
    } else if (route.view === 'submission') {
      const a = assignmentBySubmissionId.get(route.id);
      document.title = a ? `${a.title} — ${BASE_TITLE}` : `Проверка работы — ${BASE_TITLE}`;
    } else if (route.view === 'homework') {
      const hw = homeworkMap.get(route.id);
      document.title = hw ? `${hw.title} — ${BASE_TITLE}` : `Домашняя работа — ${BASE_TITLE}`;
    } else if (route.view === 'note') {
      const note = noteMap.get(route.id) ?? fullNotesById[route.id];
      document.title = note ? `${note.title} — ${BASE_TITLE}` : `Урок — ${BASE_TITLE}`;
    } else if (route.view === 'notes') {
      document.title = `Уроки — ${BASE_TITLE}`;
    } else {
      document.title = BASE_TITLE;
    }
    return () => {
      document.title = BASE_TITLE;
    };
  }, [route, homeworkMap, noteMap, fullNotesById, assignmentMap, assignmentBySubmissionId, boardMap]);

  const effectiveMobileDrawerOpen = isMobileDrawerMode && mobileDrawerOpen;

  useLayoutEffect(() => {
    setMobileDrawerOpen(false);
    setMobileDrawerAnimated(false);
  }, [isMobileDrawerMode]);

  useEffect(() => {
    if (!effectiveMobileDrawerOpen) return;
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
  }, [effectiveMobileDrawerOpen]);

  // Global Quick Switcher shortcut (Ctrl+K / Cmd+K, works on both EN and RU layouts)
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.code !== 'KeyK' && event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      setMobileDrawerOpen(false);
      setRecentKeysSnapshot([...recentKeysRef.current]);
      setQuickSwitcherOpen((prev) => !prev);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openQuickSwitcher = useCallback(() => {
    setMobileDrawerOpen(false);
    setRecentKeysSnapshot([...recentKeysRef.current]);
    setQuickSwitcherOpen(true);
  }, []);

  const navigateWorkbench = useCallback((to: string) => {
    navigate(to, { scrollTop: false });
    setMobileDrawerOpen(false);
  }, []);

  const openItem = useCallback(
    (kind: ItemKind, id: string, options?: { keep?: boolean }) => {
      const item: WorkbenchTab = { kind, id };
      setTabs((current) =>
        openTabInList(current, item, {
          keep: options?.keep,
          protectedKeys: draftItemKeysRef.current,
        }),
      );
      navigateWorkbench(itemPath(item));
    },
    [navigateWorkbench],
  );

  const handleOpenWhiteboardFromChat = useCallback(
    async (target: { peerId?: string; groupId?: string; title?: string }) => {
      try {
        const { board } = await openWhiteboardForChat(target);
        if (board) {
          setBoardsState((prev) => {
            const exists = prev.items.some((item) => item.id === board.id);
            return exists
              ? prev
              : { ...prev, status: 'ready', items: [board, ...prev.items] };
          });
          openItem('board', board.id, { keep: true });
          return;
        }
        navigateWorkbench('/boards');
      } catch (err) {
        showToast({
          title: err instanceof ApiError ? err.message : 'Не получилось открыть доску.',
          type: 'error',
        });
      }
    },
    [navigateWorkbench, openItem],
  );

  const openAssignmentSmart = useCallback(
    (assignment: StudentAssignment, options?: { keep?: boolean }) => {
      if (
        assignment.lastSubmissionId &&
        (assignment.status === 'submitted' ||
          assignment.status === 'in_review' ||
          assignment.status === 'reviewed' ||
          assignment.status === 'needs_revision' ||
          assignment.status === 'revision')
      ) {
        openItem('submission', assignment.lastSubmissionId, options);
        return;
      }
      openItem('assignment', assignment.id, options);
    },
    [openItem],
  );

  const handleReviseSubmission = useCallback(
    (context: RevisionDraftContext) => {
      setRevisionByAssignment((prev) => ({
        ...prev,
        [context.assignmentId]: context,
      }));
      openItem('assignment', context.assignmentId);
    },
    [openItem],
  );

  const handleAssignmentSubmitted = useCallback(
    (
      assignmentId: string,
      submissionId: string,
      meta?: { autoGraded?: boolean; isSecondaryPane?: boolean },
    ) => {
      // Keep the revision context for manual/photo submissions so ExerciseSheet
      // can commit and display its success state without a keyed remount. The
      // success action still opens the returned submission through onOpenSubmission.
      setRevisionByAssignment((prev) => {
        if (!meta?.autoGraded || !(assignmentId in prev)) return prev;
        const next = { ...prev };
        delete next[assignmentId];
        return next;
      });
      setAssignmentsReloadToken((t) => t + 1);
      if (meta?.autoGraded) {
        if (meta.isSecondaryPane) {
          setSplitKey(makeItemKey('submission', submissionId));
        } else {
          openItem('submission', submissionId);
        }
      }
    },
    [openItem],
  );

  const handleLessonStatusChange = useCallback(
    (lessonId: string, status: 'reading' | 'completed') => {
      setCompletedLessonIds((prev) => {
        const has = prev.has(lessonId);
        if (status === 'completed' && has) return prev;
        if (status !== 'completed' && !has) return prev;
        const next = new Set(prev);
        if (status === 'completed') next.add(lessonId);
        else next.delete(lessonId);
        return next;
      });
    },
    [],
  );

  const handleHydrateCompletedLessons = useCallback((lessonIds: string[]) => {
    setCompletedLessonIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of lessonIds) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutUser();
      setUser(null);
      setUnreadNotifications(0);
      setUnreadMessages(0);
      setTabs((prev) =>
        prev.filter((t) => t.kind !== 'assignment' && t.kind !== 'submission' && t.kind !== 'board'),
      );
      setSplitKey((prev) => {
        const parsed = parseItemKey(prev);
        if (
          parsed &&
          (parsed.kind === 'assignment' || parsed.kind === 'submission' || parsed.kind === 'board')
        ) {
          return null;
        }
        return prev;
      });
      navigateWorkbench('/');
    } finally {
      setLoggingOut(false);
    }
  };

  const closeTab = useCallback(
    (kind: ItemKind, id: string) => {
      const targetKey = makeItemKey(kind, id);
      const index = tabs.findIndex((tab) => tab.kind === kind && tab.id === id);
      if (index === -1) return;
      if (tabs[index].pinned) return;
      const nextTabs = tabs.filter((_, i) => i !== index);
      setTabs(nextTabs);

      if (activeKey === targetKey) {
        if (nextTabs.length > 0) {
          const fallbackTab = nextTabs[Math.min(index, nextTabs.length - 1)];
          navigate(itemPath(fallbackTab), { scrollTop: false });
        } else {
          const fallbackRoute =
            kind === 'note'
              ? '/notes'
              : kind === 'assignment' || kind === 'submission'
                ? '/plan'
                : '/';
          navigate(fallbackRoute, { scrollTop: false });
        }
      }
    },
    [tabs, activeKey],
  );

  const handleTogglePinTab = useCallback((kind: ItemKind, id: string) => {
    setTabs((current) => togglePinTab(current, kind, id));
  }, []);

  const handleKeepTab = useCallback((kind: ItemKind, id: string) => {
    setTabs((current) => keepPreviewTab(current, kind, id));
  }, []);

  const handleCloseAllTabs = useCallback(() => {
    const nextTabs = tabs.filter((tab) => tab.pinned);
    if (nextTabs.length === tabs.length) return;
    setTabs(nextTabs);

    if (
      activeItem &&
      !nextTabs.some((tab) => tab.kind === activeItem.kind && tab.id === activeItem.id)
    ) {
      if (nextTabs.length > 0) {
        navigate(itemPath(nextTabs[nextTabs.length - 1]), { scrollTop: false });
      } else {
        const fallbackRoute =
          activeItem.kind === 'note'
            ? '/notes'
            : activeItem.kind === 'assignment' || activeItem.kind === 'submission'
              ? '/plan'
              : user
                ? '/plan'
                : '/';
        navigate(fallbackRoute, { scrollTop: false });
      }
    }
  }, [tabs, activeItem, user]);

  const handleReorderTab = useCallback(
    (fromKey: ItemKey, toKey: ItemKey, side: 'before' | 'after') => {
      setTabs((current) => reorderTabs(current, fromKey, toKey, side));
    },
    [],
  );

  const handleMoveTab = useCallback((key: ItemKey, delta: -1 | 1) => {
    setTabs((current) => moveTabByOffset(current, key, delta));
  }, []);

  const handleCloseOtherTabs = useCallback(
    (keepKind: ItemKind, keepId: string) => {
      const keepKey = makeItemKey(keepKind, keepId);
      setTabs((current) => {
        const next = current.filter(
          (tab) => tab.pinned || (tab.kind === keepKind && tab.id === keepId),
        );
        return next.length === current.length ? current : next;
      });
      if (
        activeItem &&
        makeItemKey(activeItem.kind, activeItem.id) !== keepKey &&
        !tabs.some(
          (tab) => tab.pinned && tab.kind === activeItem.kind && tab.id === activeItem.id,
        )
      ) {
        navigate(itemPath({ kind: keepKind, id: keepId }), { scrollTop: false });
      }
    },
    [activeItem, tabs],
  );

  const pickSplitCompanion = useCallback((): ItemKey | null => {
    const notes = notesState.items;
    const homeworks = homeworksState.items;
    const assignments = assignmentsState.items;

    const findRecent = (kind: ItemKind, excludeId?: string): ItemKey | null => {
      for (const key of recentKeysRef.current) {
        const item = parseItemKey(key);
        if (!item || item.kind !== kind || item.id === excludeId) continue;
        if (kind === 'note' && noteMap.has(item.id)) return key;
        if (kind === 'homework' && homeworkMap.has(item.id)) return key;
        if (kind === 'assignment' && assignmentMap.has(item.id)) return key;
      }
      for (let i = tabs.length - 1; i >= 0; i -= 1) {
        const tab = tabs[i];
        if (tab.kind !== kind || tab.id === excludeId) continue;
        if (kind === 'note' && noteMap.has(tab.id)) return makeItemKey('note', tab.id);
        if (kind === 'homework' && homeworkMap.has(tab.id)) return makeItemKey('homework', tab.id);
        if (kind === 'assignment' && assignmentMap.has(tab.id)) {
          return makeItemKey('assignment', tab.id);
        }
      }
      return null;
    };

    if (route.view === 'homework' || route.view === 'assignment' || route.view === 'submission') {
      if (route.view === 'homework') {
        const hw = homeworkMap.get(route.id);
        if (hw && notes.length > 0) {
          const questionTopics = new Set(
            flattenQuestions(hw.questions)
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
      }
      const recentNote = findRecent('note');
      if (recentNote) return recentNote;
      if (notes.length > 0) return makeItemKey('note', notes[0].id);
      const otherHw = homeworks.find((item) => item.id !== route.id);
      return otherHw ? makeItemKey('homework', otherHw.id) : null;
    }

    if (route.view === 'note' || route.view === 'notes') {
      const recentAsgn = findRecent('assignment');
      if (recentAsgn) return recentAsgn;
      if (assignments.length > 0) return makeItemKey('assignment', assignments[0].id);
      const recentHw = findRecent('homework');
      if (recentHw) return recentHw;
      if (homeworks.length > 0) return makeItemKey('homework', homeworks[0].id);
      if (notes.length > 0) return makeItemKey('note', notes[0].id);
      return null;
    }

    const recentNote = findRecent('note');
    if (recentNote) return recentNote;
    if (notes.length > 0) return makeItemKey('note', notes[0].id);
    if (assignments.length > 0) return makeItemKey('assignment', assignments[0].id);
    if (homeworks.length > 0) return makeItemKey('homework', homeworks[0].id);
    return null;
  }, [
    route,
    notesState.items,
    homeworksState.items,
    assignmentsState.items,
    homeworkMap,
    noteMap,
    assignmentMap,
    tabs,
  ]);

  const isSplitActive = isDesktopSplitAllowed && splitKey !== null;
  const splitItem = splitKey ? parseItemKey(splitKey) : null;
  const canSplit =
    homeworksState.items.length > 0 ||
    notesState.items.length > 0 ||
    assignmentsState.items.length > 0 ||
    boardsState.items.length > 0;

  const handleCloseSplit = useCallback(() => {
    setSplitKey(null);
    requestAnimationFrame(() => splitToggleBtnRef.current?.focus());
  }, []);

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

  const handleNavLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigateWorkbench(to);
  };

  const tabTitle = (tab: WorkbenchTab): string => {
    if (tab.kind === 'board') {
      return boardMap.get(tab.id)?.title ?? 'Доска';
    }
    if (tab.kind === 'assignment') {
      return assignmentMap.get(tab.id)?.title ?? 'Задание';
    }
    if (tab.kind === 'submission') {
      return assignmentBySubmissionId.get(tab.id)?.title ?? 'Проверка работы';
    }
    if (tab.kind === 'homework') {
      return homeworkMap.get(tab.id)?.title ?? 'Домашняя работа';
    }
    return noteMap.get(tab.id)?.title ?? 'Урок';
  };

  const isDesktopSidebarHidden = !isMobileDrawerMode && sidebarCollapsed;
  const showTopbarSidebarToggle = isMobileDrawerMode || sidebarCollapsed;

  const handleSidebarResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sidebarResizeActiveRef.current = true;
    sidebarResizeLatestXRef.current = event.clientX;
    sidebarResizeWidthRef.current = sidebarWidth;
    setSidebarResizing(true);
  };

  const handleSidebarResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!sidebarResizeActiveRef.current) return;
    sidebarResizeLatestXRef.current = event.clientX;
    if (sidebarResizeFrameRef.current) return;
    sidebarResizeFrameRef.current = window.requestAnimationFrame(() => {
      sidebarResizeFrameRef.current = 0;
      const shell = shellRef.current;
      if (!sidebarResizeActiveRef.current || !shell) return;
      const next = clampSidebarWidth(
        sidebarResizeLatestXRef.current - shell.getBoundingClientRect().left,
      );
      sidebarResizeWidthRef.current = next;
      shell.style.setProperty('--wb-sidebar-width', `${next}px`);
    });
  };

  const finishSidebarResize = () => {
    if (!sidebarResizeActiveRef.current) return;
    sidebarResizeActiveRef.current = false;
    if (sidebarResizeFrameRef.current) {
      window.cancelAnimationFrame(sidebarResizeFrameRef.current);
      sidebarResizeFrameRef.current = 0;
    }
    setSidebarResizing(false);
    setSidebarWidth(sidebarResizeWidthRef.current);
  };

  const handleSidebarResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 16 : -16;
    setSidebarWidth((width) => clampSidebarWidth(width + delta));
  };

  const renderPrimaryPane = () => {
    if (route.view === 'plan') {
      return (
        <StudyPlanView
          user={user}
          assignments={assignmentsState.items}
          completedLessonIds={completedLessonIds}
          onOpenNote={(id) => openItem('note', id)}
          onOpenAssignment={(id) => openItem('assignment', id)}
          onOpenSubmission={(id) => openItem('submission', id)}
          onNavigate={navigateWorkbench}
          onHydrateCompletedLessons={handleHydrateCompletedLessons}
        />
      );
    }

    if (route.view === 'courses') {
      return (
        <StudentCoursesView
          user={user}
          completedLessonIds={completedLessonIds}
          onOpenNote={(id) => openItem('note', id)}
          onNavigate={navigateWorkbench}
          onEnrollmentChanged={() => setNotesReloadToken((token) => token + 1)}
          onHydrateCompletedLessons={handleHydrateCompletedLessons}
        />
      );
    }

    if (route.view === 'profile') {
      return (
        <ProfileView
          user={user}
          guestGender={guestGender}
          notes={notesState.items}
          onUserUpdated={(updated) => setUser(updated)}
          onGuestGenderChange={(next) => setGuestGenderState(next)}
          onLogout={handleLogout}
          onOpenNote={(id) => openItem('note', id)}
          onNavigate={navigateWorkbench}
        />
      );
    }

    if (route.view === 'messages') {
      return (
        <DirectChatView
          currentUser={user}
          initialPeerId={chatParamsFromSearch.peerId}
          initialGroupId={chatParamsFromSearch.groupId}
          initialContextRef={chatParamsFromSearch.contextRef}
          mode="student"
          onUnreadChange={setUnreadMessages}
          onNavigate={navigateWorkbench}
          onOpenWhiteboard={handleOpenWhiteboardFromChat}
        />
      );
    }

    if (route.view === 'mastery') {
      return (
        <MasteryView
          user={user}
          notes={notesState.items}
          onOpenNote={(id) => openItem('note', id)}
          onOpenAssignment={(id) => {
            setAssignmentsReloadToken((t) => t + 1);
            openItem('assignment', id);
          }}
          onNavigate={navigateWorkbench}
        />
      );
    }

    if (route.view === 'boards') {
      if (!user) {
        return (
          <div className="page page-enter student-catalog--embedded">
            <div className="wrap">
              <div className="sheet student-empty">
                <p className="student-empty__title">Войдите, чтобы пользоваться досками</p>
                <p className="meta">
                  Интерактивные доски сохраняются в вашем аккаунте и работают в реальном времени с преподавателем.
                </p>
                <a
                  href="/login"
                  className="btn btn--primary wb-missing-back"
                  onClick={handleNavLinkClick('/login')}
                >
                  Войти
                </a>
              </div>
            </div>
          </div>
        );
      }
      return (
        <div className="page page-enter student-catalog--embedded">
          <div className="wrap">
            <WhiteboardsCatalog
              mode="student"
              canSplit={isDesktopSplitAllowed}
              onOpenBoard={(board) => openItem('board', board.id, { keep: true })}
              onOpenBoardInSplit={(board) => handleOpenInSplit('board', board.id)}
              onBoardsChanged={(nextBoards) =>
                setBoardsState({ status: 'ready', items: nextBoards, error: '' })
              }
            />
          </div>
        </div>
      );
    }

    if (route.view === 'board') {
      return (
        <WhiteboardCanvas
          key={`primary-board-${route.id}`}
          boardId={route.id}
          currentUser={user}
          mode="student"
          onBack={() => navigateWorkbench('/boards')}
          onNavigate={navigateWorkbench}
          onUnreadChange={setUnreadMessages}
          onTitleChange={(id, nextTitle) => {
            setBoardsState((prev) => ({
              ...prev,
              items: prev.items.map((item) =>
                item.id === id ? { ...item, title: nextTitle } : item,
              ),
            }));
          }}
          onDeleted={(deletedId) => {
            setBoardsState((prev) => ({
              ...prev,
              items: prev.items.filter((item) => item.id !== deletedId),
            }));
            closeTab('board', deletedId);
            if (splitKey === makeItemKey('board', deletedId)) {
              setSplitKey(null);
            }
            navigateWorkbench('/boards');
          }}
        />
      );
    }

    if (route.view === 'assignment') {
      return (
        <AssignmentPane
          assignmentId={route.id}
          userId={draftUserId}
          grammaticalGender={effectiveGender}
          revisionContext={revisionByAssignment[route.id] ?? null}
          onBack={() => navigateWorkbench(user ? '/plan' : '/')}
          onOpenSubmission={(subId) => openItem('submission', subId)}
          onSubmitted={handleAssignmentSubmitted}
        />
      );
    }

    if (route.view === 'submission') {
      return (
        <SubmissionReviewView
          submissionId={route.id}
          onBack={() => navigateWorkbench(user ? '/plan' : '/')}
          onRevise={handleReviseSubmission}
          embedded
        />
      );
    }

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
          onRetry={handleRetryNotes}
          onOpenNote={(id) => openItem('note', id)}
          completedLessonIds={user ? completedLessonIds : undefined}
          studentGrade={user?.grade ?? null}
          initialTopic={notesTopicFromSearch}
          embedded
        />
      );
    }

    if (route.view === 'note') {
      const resolved = resolveNoteForReader(route.id);
      return (
        <NoteReader
          status={resolved.status}
          error={resolved.error}
          note={resolved.note}
          notes={notesState.items}
          onRetry={handleRetryNotes}
          onOpenNote={(id) => openItem('note', id)}
          onBackToNotes={() => navigateWorkbench('/notes')}
          onBackToHomeworks={() => navigateWorkbench(user ? '/plan' : '/')}
          isAuthenticated={Boolean(user)}
          lessonCompleted={resolved.note ? completedLessonIds.has(resolved.note.id) : false}
          onLessonStatusChange={handleLessonStatusChange}
          onOpenAssignment={(assignmentId) => {
            setAssignmentsReloadToken((t) => t + 1);
            openItem('assignment', assignmentId);
          }}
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
        key={`primary-${homework.id}-${draftUserId ?? 'guest'}`}
        homework={homework}
        grammaticalGender={effectiveGender}
        isAuthenticated={Boolean(user)}
        userId={draftUserId}
        onNavigate={navigateWorkbench}
        onBack={() => navigateWorkbench('/')}
        embedded
      />
    );
  };

  const renderSecondaryPane = () => {
    if (!splitItem) return null;

    if (splitItem.kind === 'note') {
      const resolved = resolveNoteForReader(splitItem.id);
      return (
        <NoteReader
          status={resolved.status}
          error={resolved.error}
          note={resolved.note}
          notes={notesState.items}
          onRetry={handleRetryNotes}
          onOpenNote={(id) => setSplitKey(makeItemKey('note', id))}
          onBackToNotes={() => navigateWorkbench('/notes')}
          onBackToHomeworks={() => navigateWorkbench(user ? '/plan' : '/')}
          isAuthenticated={Boolean(user)}
          lessonCompleted={resolved.note ? completedLessonIds.has(resolved.note.id) : false}
          onLessonStatusChange={handleLessonStatusChange}
          onOpenAssignment={(assignmentId) => {
            setAssignmentsReloadToken((t) => t + 1);
            openItem('assignment', assignmentId);
          }}
          embedded
          isSecondaryPane
        />
      );
    }

    if (splitItem.kind === 'assignment') {
      return (
        <AssignmentPane
          assignmentId={splitItem.id}
          userId={draftUserId}
          grammaticalGender={effectiveGender}
          revisionContext={revisionByAssignment[splitItem.id] ?? null}
          onBack={() => setSplitKey(null)}
          onOpenSubmission={(subId) => setSplitKey(makeItemKey('submission', subId))}
          onSubmitted={handleAssignmentSubmitted}
          isSecondaryPane
        />
      );
    }

    if (splitItem.kind === 'submission') {
      return (
        <SubmissionReviewView
          submissionId={splitItem.id}
          onBack={() => setSplitKey(null)}
          onRevise={handleReviseSubmission}
          embedded
          isSecondaryPane
        />
      );
    }

    if (splitItem.kind === 'board') {
      return (
        <WhiteboardCanvas
          key={`secondary-board-${splitItem.id}`}
          boardId={splitItem.id}
          currentUser={user}
          mode="student"
          onNavigate={navigateWorkbench}
          onUnreadChange={setUnreadMessages}
          onTitleChange={(id, nextTitle) => {
            setBoardsState((prev) => ({
              ...prev,
              items: prev.items.map((item) =>
                item.id === id ? { ...item, title: nextTitle } : item,
              ),
            }));
          }}
          onDeleted={(deletedId) => {
            setBoardsState((prev) => ({
              ...prev,
              items: prev.items.filter((item) => item.id !== deletedId),
            }));
            if (splitKey === makeItemKey('board', deletedId)) {
              setSplitKey(null);
            }
          }}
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
        key={`secondary-${homework.id}-${draftUserId ?? 'guest'}`}
        homework={homework}
        grammaticalGender={effectiveGender}
        isAuthenticated={Boolean(user)}
        userId={draftUserId}
        onNavigate={navigateWorkbench}
        onBack={() => setSplitKey(null)}
        embedded
        isSecondaryPane
      />
    );
  };

  const splitHasValidOption =
    splitKey !== null &&
    ((splitItem?.kind === 'note' && noteMap.has(splitItem.id)) ||
      (splitItem?.kind === 'homework' && homeworkMap.has(splitItem.id)) ||
      (splitItem?.kind === 'assignment' && assignmentMap.has(splitItem.id)) ||
      (splitItem?.kind === 'submission' && assignmentBySubmissionId.has(splitItem.id)) ||
      (splitItem?.kind === 'board' && boardMap.has(splitItem.id)));

  const splitPickerTitle = splitItem
    ? splitHasValidOption
      ? tabTitle(splitItem)
      : 'Загрузка…'
    : '';

  return (
    <div
      ref={shellRef}
      className="wb-shell"
      data-sidebar-collapsed={isDesktopSidebarHidden || undefined}
      data-drawer-open={effectiveMobileDrawerOpen || undefined}
      data-drawer-animated={(isMobileDrawerMode && mobileDrawerAnimated) || undefined}
      data-sidebar-resizing={sidebarResizing || undefined}
      data-bottom-nav={isMobileBottomNav || undefined}
    >
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>

      {!isMobileDrawerMode ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Ширина боковой панели"
          aria-valuemin={SIDEBAR_WIDTH_MIN}
          aria-valuemax={SIDEBAR_WIDTH_MAX}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          className="wb-sidebar-resize"
          title="Потяните, чтобы изменить ширину. Двойной клик — сбросить"
          onPointerDown={handleSidebarResizeStart}
          onPointerMove={handleSidebarResizeMove}
          onPointerUp={finishSidebarResize}
          onPointerCancel={finishSidebarResize}
          onKeyDown={handleSidebarResizeKeyDown}
          onDoubleClick={() => setSidebarWidth(SIDEBAR_WIDTH_DEFAULT)}
        />
      ) : null}

      {/* Mobile drawer backdrop */}
      {isMobileDrawerMode ? (
        <div
          className="wb-backdrop"
          data-open={effectiveMobileDrawerOpen || undefined}
          aria-hidden="true"
          onClick={() => setMobileDrawerOpen(false)}
        />
      ) : null}

      <WorkbenchSidebar
        route={route}
        activeKey={activeKey}
        splitKey={splitKey}
        isSplitActive={isSplitActive}
        isDesktopSplitAllowed={isDesktopSplitAllowed}
        isMobileDrawerMode={isMobileDrawerMode}
        mobileDrawerOpen={effectiveMobileDrawerOpen}
        isDesktopSidebarHidden={isDesktopSidebarHidden}
        drawerCloseBtnRef={drawerCloseBtnRef}
        openSidebarBtnRef={openSidebarBtnRef}
        user={user}
        authChecked={authChecked}
        unreadNotifications={unreadNotifications}
        unreadMessages={unreadMessages}
        loggingOut={loggingOut}
        completedLessonIds={completedLessonIds}
        draftIds={draftIds}
        homeworksState={homeworksState}
        notesState={notesState}
        assignmentsState={assignmentsState}
        allNoteGroups={allNoteGroups}
        onCloseMobileDrawer={() => setMobileDrawerOpen(false)}
        onCollapseSidebar={() => setSidebarCollapsed(true)}
        onUnreadChange={setUnreadNotifications}
        onLogout={handleLogout}
        onNavigate={navigateWorkbench}
        onOpenItem={openItem}
        onOpenAssignmentSmart={openAssignmentSmart}
        onOpenInSplit={handleOpenInSplit}
        onRetryHomeworks={() => setHwReloadToken((token) => token + 1)}
        onRetryNotes={handleRetryNotes}
        onRetryAssignments={() => setAssignmentsReloadToken((token) => token + 1)}
        onOpenGuide={openGuide}
      />

      {/* Main workbench column */}
      <div className="wb-main">
        <WorkbenchTabBar
          route={route}
          activeKey={activeKey}
          activeItem={activeItem}
          tabs={tabs}
          draftIds={draftIds}
          user={user}
          authChecked={authChecked}
          unreadNotifications={unreadNotifications}
          unreadMessages={unreadMessages}
          showTopbarSidebarToggle={showTopbarSidebarToggle}
          isMobileDrawerMode={isMobileDrawerMode}
          isMobileBottomNav={isMobileBottomNav}
          mobileDrawerOpen={effectiveMobileDrawerOpen}
          sidebarCollapsed={sidebarCollapsed}
          isDesktopSplitAllowed={isDesktopSplitAllowed}
          isSplitActive={isSplitActive}
          canSplit={canSplit}
          openSidebarBtnRef={openSidebarBtnRef}
          splitToggleBtnRef={splitToggleBtnRef}
          tabTitle={tabTitle}
          onOpenSidebar={() => {
            if (isMobileDrawerMode) {
              setMobileDrawerAnimated(true);
              setMobileDrawerOpen(true);
            } else {
              setSidebarCollapsed(false);
            }
          }}
          onNavigate={navigateWorkbench}
          onOpenItem={openItem}
          onCloseTab={closeTab}
          onCloseAllTabs={handleCloseAllTabs}
          onKeepTab={handleKeepTab}
          onTogglePinTab={handleTogglePinTab}
          onReorderTab={handleReorderTab}
          onMoveTab={handleMoveTab}
          onCloseOtherTabs={handleCloseOtherTabs}
          onOpenInSplit={handleOpenInSplit}
          onUnreadChange={setUnreadNotifications}
          onToggleSplit={handleToggleSplit}
          onOpenQuickSwitcher={openQuickSwitcher}
          onOpenGuide={openGuide}
        />

        {/* Workspace panes */}
        <div className={`wb-panes${isSplitActive ? ' wb-panes--split' : ''}`}>
          <main id="main-content" className="wb-pane wb-pane--primary">
            <div
              className={`wb-pane__scroll${route.view === 'board' ? ' wb-pane__scroll--board' : ''}`}
              ref={primaryScrollRef}
              data-chat-active={(route.view === 'messages' && Boolean(user)) || undefined}
            >
              <Suspense fallback={PANE_FALLBACK}>{renderPrimaryPane()}</Suspense>
            </div>
          </main>

          {isSplitActive && splitKey && splitItem ? (
            <section
              className="wb-pane wb-pane--secondary"
              aria-label="Дополнительная панель"
            >
              <div className="wb-split-head">
                <div className="wb-split-picker-wrap">
                  <SplitPanePicker
                    value={splitKey}
                    selectedItem={splitItem}
                    selectedTitle={splitPickerTitle}
                    notes={notesState.items}
                    assignments={assignmentsState.items}
                    homeworks={homeworksState.items}
                    boards={boardsState.items}
                    showAssignments={Boolean(user)}
                    completedLessonIds={user ? completedLessonIds : undefined}
                    onSelect={handleSplitSelectChange}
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
                        : 'Откройте работу или урок, чтобы поменять панели местами'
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
                    onClick={handleCloseSplit}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div
                className={`wb-pane__scroll${splitItem.kind === 'board' ? ' wb-pane__scroll--board' : ''}`}
                ref={secondaryScrollRef}
              >
                <Suspense fallback={PANE_FALLBACK}>{renderSecondaryPane()}</Suspense>
              </div>
            </section>
          ) : null}
        </div>

        {isMobileBottomNav ? (
          <MobileBottomNav
            route={route}
            user={user}
            chatUnread={unreadMessages}
            onNavigate={navigateWorkbench}
          />
        ) : null}
      </div>

      <QuickSwitcherDialog
        open={quickSwitcherOpen}
        onOpenChange={setQuickSwitcherOpen}
        user={user}
        activeKey={activeKey}
        tabs={tabs}
        recentKeys={recentKeysSnapshot}
        assignments={assignmentsState.items}
        homeworks={homeworksState.items}
        notes={notesState.items}
        boards={boardsState.items}
        unreadMessages={unreadMessages}
        completedLessonIds={completedLessonIds}
        draftIds={draftIds}
        isDesktopSplitAllowed={isDesktopSplitAllowed}
        onNavigate={navigateWorkbench}
        onOpenItem={openItem}
        onOpenAssignmentSmart={openAssignmentSmart}
        onOpenInSplit={handleOpenInSplit}
      />

      {guideOpen ? (
        <Suspense fallback={null}>
          <LazyOnboardingGuide
            open={guideOpen}
            scope={onboardingScope}
            accountId={user?.id ?? null}
            onOpenChange={setGuideOpen}
            onNavigate={navigateWorkbench}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
