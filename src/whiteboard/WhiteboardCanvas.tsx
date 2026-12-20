import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  exportToBlob,
  reconcileElements,
} from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from '@excalidraw/excalidraw/types';
import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
  OrderedExcalidrawElement,
} from '@excalidraw/excalidraw/element/types';
import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile';
import { ArrowLeft, Camera, Check, Crosshair, MessageSquare, Pencil, Sigma, Users, X } from 'lucide-react';
import { showToast } from '../components/AppToaster';
import { ApiError, isAbortError } from '../http';
import type { ChatCurrentUser } from '../platform/DirectChatView';
import { fetchChatUnread } from '../platform/chatApi';
import { FormulaInsertDialog } from './FormulaInsertDialog';
import type { FormulaInsertResult } from './FormulaInsertDialog';
import { WhiteboardSnapshotDialog } from './WhiteboardSnapshotDialog';
import {
  FORMULA_COLORS,
  createCartesianAxesElements,
  createFormulaImageElement,
} from './katexToSvg';
import type { FormulaSizePreset } from './katexToSvg';
import {
  buildWhiteboardWsUrl,
  fetchWhiteboard,
  renameWhiteboard,
  saveWhiteboardScene,
} from './whiteboardApi';
import type { WhiteboardDetail, WhiteboardPeer, WhiteboardScenePayload } from './whiteboardApi';
import './whiteboard.css';

const DirectChatView = lazy(() =>
  import('../platform/DirectChatView').then((m) => ({ default: m.DirectChatView })),
);

export interface WhiteboardCanvasProps {
  boardId: string;
  standalone?: boolean;
  currentUser?: ChatCurrentUser | null;
  mode?: 'student' | 'teacher';
  onBack?: () => void;
  onNavigate?: (to: string) => void;
  onTitleChange?: (boardId: string, title: string) => void;
  onDeleted?: (boardId: string) => void;
  onUnreadChange?: (total: number) => void;
}

type ConnectionState = 'connecting' | 'live' | 'offline';
type SaveState = 'saved' | 'saving' | 'error';

interface FormulaCustomData {
  kind?: string;
  latex?: string;
  color?: string;
  sizePreset?: FormulaSizePreset;
}

function readDomTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function buildCollaboratorsMap(peers: Map<string, WhiteboardPeer>): Map<SocketId, Collaborator> {
  const map = new Map<SocketId, Collaborator>();
  for (const [clientId, peer] of peers) {
    map.set(clientId as SocketId, {
      id: peer.userId,
      socketId: clientId as SocketId,
      username: peer.username,
      color: peer.color,
      pointer: peer.pointer ?? undefined,
      button: peer.button,
      selectedElementIds: peer.selectedElementIds,
    });
  }
  return map;
}

function extractSharedAppState(appState: Partial<AppState>): Record<string, unknown> {
  return {
    ...(typeof appState.viewBackgroundColor === 'string'
      ? { viewBackgroundColor: appState.viewBackgroundColor }
      : {}),
    ...(typeof appState.gridSize === 'number' || appState.gridSize === null
      ? { gridSize: appState.gridSize }
      : {}),
    ...(typeof appState.gridStep === 'number' ? { gridStep: appState.gridStep } : {}),
    ...(typeof appState.gridModeEnabled === 'boolean'
      ? { gridModeEnabled: appState.gridModeEnabled }
      : {}),
  };
}

function toBinaryFilesMap(
  raw: Record<string, Record<string, unknown>> | undefined,
): BinaryFiles {
  if (!raw) return {};
  const result: BinaryFiles = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (entry && typeof entry.dataURL === 'string' && typeof entry.mimeType === 'string') {
      result[id] = entry as unknown as BinaryFileData;
    }
  }
  return result;
}

export function WhiteboardCanvas({
  boardId,
  standalone = false,
  currentUser = null,
  mode,
  onBack,
  onNavigate,
  onTitleChange,
  onDeleted,
  onUnreadChange,
}: WhiteboardCanvasProps) {
  const [board, setBoard] = useState<WhiteboardDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(readDomTheme);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [peers, setPeers] = useState<WhiteboardPeer[]>([]);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);

  const [formulaDialogOpen, setFormulaDialogOpen] = useState(false);
  const [editingFormulaEl, setEditingFormulaEl] = useState<ExcalidrawImageElement | null>(null);

  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  const [exportingSnapshot, setExportingSnapshot] = useState(false);
  const [snapshotBlob, setSnapshotBlob] = useState<Blob | null>(null);
  const [snapshotDialogOpen, setSnapshotDialogOpen] = useState(false);

  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const peersMapRef = useRef<Map<string, WhiteboardPeer>>(new Map());
  const sentVersionsRef = useRef<Map<string, number>>(new Map());
  const sentFileIdsRef = useRef<Set<string>>(new Set());
  const isApplyingRemoteRef = useRef(false);
  const pendingDeltaRef = useRef<Map<string, ExcalidrawElement>>(new Map());
  const pendingFilesRef = useRef<Record<string, BinaryFileData>>({});
  const pendingAppStateRef = useRef<Record<string, unknown> | null>(null);
  const flushWsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointerSentRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onTitleChangeRef = useRef(onTitleChange);
  const onDeletedRef = useRef(onDeleted);
  const onUnreadChangeRef = useRef(onUnreadChange);

  onTitleChangeRef.current = onTitleChange;
  onDeletedRef.current = onDeleted;
  onUnreadChangeRef.current = onUnreadChange;

  const effectiveMode: 'student' | 'teacher' =
    mode ?? (currentUser?.role === 'teacher' || currentUser?.role === 'admin' ? 'teacher' : 'student');

  const handleChatUnreadChange = useCallback((total: number) => {
    setChatUnread(total);
    onUnreadChangeRef.current?.(total);
  }, []);

  // Poll unread chat count while drawer is closed and document is visible
  useEffect(() => {
    if (!currentUser || chatOpen) return;

    let cancelled = false;
    const poll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchChatUnread()
        .then((res) => {
          if (cancelled) return;
          setChatUnread(res.unreadTotal);
          onUnreadChangeRef.current?.(res.unreadTotal);
        })
        .catch(() => {
          // Ignore transient network errors while polling unread badge.
        });
    };

    poll();
    const interval = window.setInterval(poll, 25_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') poll();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [currentUser, chatOpen]);

  // Close chat drawer on Escape when no modal dialog is open above it
  useEffect(() => {
    if (!chatOpen || formulaDialogOpen || snapshotDialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setChatOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [chatOpen, formulaDialogOpen, snapshotDialogOpen]);

  // Watch AnyMath theme attribute on <html>
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const observer = new MutationObserver(() => {
      setTheme(readDomTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Load initial board from REST API
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setBoard(null);
    setPeers([]);
    setSnapshotDialogOpen(false);
    setSnapshotBlob(null);
    peersMapRef.current.clear();
    sentVersionsRef.current.clear();
    sentFileIdsRef.current.clear();
    pendingDeltaRef.current.clear();
    pendingFilesRef.current = {};
    pendingAppStateRef.current = null;

    fetchWhiteboard(boardId, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        const elements = (loaded.sceneData?.elements ?? []) as unknown as OrderedExcalidrawElement[];
        for (const el of elements) {
          if (el && typeof el.id === 'string') {
            sentVersionsRef.current.set(el.id, typeof el.version === 'number' ? el.version : 0);
          }
        }
        const files = loaded.sceneData?.files ?? {};
        for (const fileId of Object.keys(files)) {
          sentFileIdsRef.current.add(fileId);
        }
        setBoard(loaded);
        setTitleDraft(loaded.title);
        setLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Не получилось загрузить доску.');
        setLoading(false);
      });

    return () => controller.abort();
  }, [boardId]);

  const applyRemoteScene = useCallback(
    (
      remoteElementsRaw: unknown[],
      remoteFilesRaw?: Record<string, Record<string, unknown>>,
      remoteAppState?: Record<string, unknown>,
    ) => {
      const api = apiRef.current;
      if (!api) return;

      const filesToAdd: BinaryFileData[] = [];
      if (remoteFilesRaw) {
        const existingFiles = api.getFiles();
        for (const [id, entry] of Object.entries(remoteFilesRaw)) {
          if (
            !existingFiles[id] &&
            entry &&
            typeof entry.dataURL === 'string' &&
            typeof entry.mimeType === 'string'
          ) {
            filesToAdd.push(entry as unknown as BinaryFileData);
            sentFileIdsRef.current.add(id);
          }
        }
      }
      if (filesToAdd.length > 0) {
        api.addFiles(filesToAdd);
      }

      const remoteElements = remoteElementsRaw as unknown as RemoteExcalidrawElement[];
      const localElements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();

      const reconciled = reconcileElements(localElements, remoteElements, appState);
      for (const el of reconciled) {
        const known = sentVersionsRef.current.get(el.id) ?? -1;
        if (el.version > known) {
          sentVersionsRef.current.set(el.id, el.version);
        }
      }

      isApplyingRemoteRef.current = true;
      try {
        const nextAppState = remoteAppState
          ? ({
              ...api.getAppState(),
              ...extractSharedAppState(remoteAppState as Partial<AppState>),
            } as AppState)
          : undefined;
        api.updateScene({
          elements: reconciled,
          ...(nextAppState ? { appState: nextAppState } : {}),
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      } finally {
        requestAnimationFrame(() => {
          isApplyingRemoteRef.current = false;
        });
      }
    },
    [],
  );

  const syncCollaboratorsToCanvas = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    api.updateScene({
      collaborators: buildCollaboratorsMap(peersMapRef.current),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  // Live WebSocket room connection with auto-reconnect
  useEffect(() => {
    if (!board || loading) return;

    let closedByEffect = false;
    let attempt = 0;

    const cleanupTimers = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (heartbeatTimerRef.current) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
    };

    const connect = () => {
      if (closedByEffect) return;
      setConnectionState('connecting');

      let ws: WebSocket;
      try {
        ws = new WebSocket(buildWhiteboardWsUrl(boardId));
      } catch {
        setConnectionState('offline');
        return;
      }
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        if (closedByEffect) {
          ws.close();
          return;
        }
        attempt = 0;
        setConnectionState('live');
        heartbeatTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      });

      ws.addEventListener('message', (event) => {
        if (closedByEffect || typeof event.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = msg.type;
        if (type === 'init') {
          const nextPeers = new Map<string, WhiteboardPeer>();
          if (Array.isArray(msg.peers)) {
            for (const p of msg.peers as WhiteboardPeer[]) {
              if (p && p.clientId) nextPeers.set(p.clientId, p);
            }
          }
          peersMapRef.current = nextPeers;
          setPeers(Array.from(nextPeers.values()));
          syncCollaboratorsToCanvas();

          const scene = msg.scene as WhiteboardScenePayload | undefined;
          if (scene && Array.isArray(scene.elements)) {
            applyRemoteScene(scene.elements, scene.files, scene.appState);
          }
          return;
        }

        if (type === 'scene_update') {
          const elements = Array.isArray(msg.elements) ? msg.elements : [];
          const files =
            msg.files && typeof msg.files === 'object'
              ? (msg.files as Record<string, Record<string, unknown>>)
              : undefined;
          const appState =
            msg.appState && typeof msg.appState === 'object'
              ? (msg.appState as Record<string, unknown>)
              : undefined;
          applyRemoteScene(elements, files, appState);
          return;
        }

        if (type === 'peer_joined' || type === 'pointer_update') {
          const peer = msg.peer as WhiteboardPeer | undefined;
          if (peer && peer.clientId) {
            peersMapRef.current.set(peer.clientId, peer);
            if (type === 'peer_joined') {
              setPeers(Array.from(peersMapRef.current.values()));
            }
            syncCollaboratorsToCanvas();
          }
          return;
        }

        if (type === 'peer_left') {
          const clientId = typeof msg.clientId === 'string' ? msg.clientId : '';
          if (clientId && peersMapRef.current.delete(clientId)) {
            setPeers(Array.from(peersMapRef.current.values()));
            syncCollaboratorsToCanvas();
          }
          return;
        }

        if (type === 'title_updated' && typeof msg.title === 'string') {
          const nextTitle = msg.title;
          setBoard((prev) => (prev ? { ...prev, title: nextTitle } : prev));
          setTitleDraft(nextTitle);
          onTitleChangeRef.current?.(boardId, nextTitle);
          return;
        }

        if (type === 'board_deleted') {
          showToast({ title: 'Доска была удалена.', type: 'info' });
          onDeletedRef.current?.(boardId);
        }
      });

      ws.addEventListener('close', () => {
        cleanupTimers();
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (closedByEffect) return;
        setConnectionState('offline');
        peersMapRef.current.clear();
        setPeers([]);
        syncCollaboratorsToCanvas();

        attempt += 1;
        const delay = Math.min(10_000, 1000 * Math.pow(1.6, Math.min(attempt, 5)));
        reconnectTimerRef.current = setTimeout(() => {
          connect();
        }, delay);
      });

      ws.addEventListener('error', () => {
        // Close handler manages reconnect cleanly.
      });
    };

    connect();

    return () => {
      closedByEffect = true;
      cleanupTimers();
      if (flushWsTimerRef.current) {
        clearTimeout(flushWsTimerRef.current);
        flushWsTimerRef.current = null;
      }
      if (restSaveTimerRef.current) {
        clearTimeout(restSaveTimerRef.current);
        restSaveTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [board?.id, loading, boardId, applyRemoteScene, syncCollaboratorsToCanvas]);

  const flushPendingWsUpdate = useCallback(() => {
    flushWsTimerRef.current = null;
    const ws = wsRef.current;
    const elements = Array.from(pendingDeltaRef.current.values());
    const files = pendingFilesRef.current;
    const appState = pendingAppStateRef.current;

    if (elements.length === 0 && Object.keys(files).length === 0 && !appState) {
      return;
    }

    pendingDeltaRef.current.clear();
    pendingFilesRef.current = {};
    pendingAppStateRef.current = null;

    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(
          JSON.stringify({
            type: 'scene_update',
            elements,
            ...(Object.keys(files).length > 0 ? { files } : {}),
            ...(appState ? { appState } : {}),
          }),
        );
        setSaveState('saved');
        return;
      } catch {
        // Fall through to REST save.
      }
    }

    // Fallback: persist full scene via REST if WS is temporarily offline
    const api = apiRef.current;
    if (!api) return;
    if (restSaveTimerRef.current) clearTimeout(restSaveTimerRef.current);
    restSaveTimerRef.current = setTimeout(() => {
      restSaveTimerRef.current = null;
      const latestApi = apiRef.current;
      if (!latestApi) return;
      const payload: WhiteboardScenePayload = {
        elements: latestApi.getSceneElementsIncludingDeleted() as unknown as Record<string, unknown>[],
        appState: extractSharedAppState(latestApi.getAppState()),
        files: latestApi.getFiles() as unknown as Record<string, Record<string, unknown>>,
      };
      saveWhiteboardScene(boardId, payload)
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('error'));
    }, 1200);
  }, [boardId]);

  const handleSceneChange = useCallback(
    (
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      if (isApplyingRemoteRef.current) return;

      let hasDelta = false;
      for (const el of elements) {
        const lastVersion = sentVersionsRef.current.get(el.id) ?? -1;
        if (el.version > lastVersion) {
          sentVersionsRef.current.set(el.id, el.version);
          pendingDeltaRef.current.set(el.id, el);
          hasDelta = true;
        }
      }

      for (const [fileId, fileData] of Object.entries(files)) {
        if (!sentFileIdsRef.current.has(fileId) && fileData) {
          sentFileIdsRef.current.add(fileId);
          pendingFilesRef.current[fileId] = fileData;
          hasDelta = true;
        }
      }

      if (!hasDelta) return;

      pendingAppStateRef.current = extractSharedAppState(appState);
      setSaveState('saving');

      if (!flushWsTimerRef.current) {
        flushWsTimerRef.current = setTimeout(flushPendingWsUpdate, 80);
      }
    },
    [flushPendingWsUpdate],
  );

  const handlePointerUpdate = useCallback(
    (payload: {
      pointer: { x: number; y: number; tool: 'pointer' | 'laser' };
      button: 'down' | 'up';
    }) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const now = performance.now();
      if (now - lastPointerSentRef.current < 45 && payload.button === 'up') return;
      lastPointerSentRef.current = now;

      const selectedElementIds = apiRef.current?.getAppState().selectedElementIds ?? {};
      try {
        ws.send(
          JSON.stringify({
            type: 'pointer_update',
            pointer: payload.pointer,
            button: payload.button,
            selectedElementIds,
          }),
        );
      } catch {
        // Ignore transient send errors.
      }
    },
    [],
  );

  const getViewportCenter = useCallback((): { x: number; y: number } => {
    const api = apiRef.current;
    if (!api) return { x: 240, y: 180 };
    const state = api.getAppState();
    const zoom = state.zoom?.value || 1;
    return {
      x: -state.scrollX + state.width / (2 * zoom),
      y: -state.scrollY + state.height / (2 * zoom),
    };
  }, []);

  const handleOpenFormulaDialog = useCallback(() => {
    const api = apiRef.current;
    if (api) {
      const selectedIds = Object.keys(api.getAppState().selectedElementIds ?? {}).filter(
        (id) => api.getAppState().selectedElementIds[id],
      );
      if (selectedIds.length === 1) {
        const match = api.getSceneElements().find((el) => el.id === selectedIds[0]);
        if (
          match &&
          match.type === 'image' &&
          (match.customData as FormulaCustomData | undefined)?.kind === 'anymath-formula'
        ) {
          setEditingFormulaEl(match as ExcalidrawImageElement);
          setFormulaDialogOpen(true);
          return;
        }
      }
    }
    setEditingFormulaEl(null);
    setFormulaDialogOpen(true);
  }, []);

  const handleInsertFormula = useCallback(
    (result: FormulaInsertResult) => {
      const api = apiRef.current;
      if (!api) return;

      const center = getViewportCenter();
      const { element, file } = createFormulaImageElement({
        latex: result.latex,
        color: result.color,
        sizePreset: result.sizePreset,
        centerX: center.x,
        centerY: center.y,
        existingElement: editingFormulaEl,
      });

      api.addFiles([file]);
      const existing = api.getSceneElementsIncludingDeleted();
      const nextElements = editingFormulaEl
        ? existing.map((el) => (el.id === element.id ? element : el))
        : [...existing, element];

      api.updateScene({
        elements: nextElements,
        appState: {
          selectedElementIds: { [element.id]: true },
        },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      setEditingFormulaEl(null);
    },
    [editingFormulaEl, getViewportCenter],
  );

  const handleInsertAxes = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const center = getViewportCenter();
    const axesElements = createCartesianAxesElements(center.x, center.y);
    const existing = api.getSceneElementsIncludingDeleted();
    const selectedElementIds: Record<string, true> = {};
    for (const el of axesElements) {
      selectedElementIds[el.id] = true;
    }
    api.updateScene({
      elements: [...existing, ...axesElements],
      appState: { selectedElementIds },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }, [getViewportCenter]);

  const handleSaveTitle = async (event: FormEvent) => {
    event.preventDefault();
    if (!board) return;
    const clean = titleDraft.trim();
    if (!clean || clean === board.title) {
      setEditingTitle(false);
      setTitleDraft(board.title);
      return;
    }
    setSavingTitle(true);
    try {
      const updated = await renameWhiteboard(board.id, clean);
      setBoard((prev) => (prev ? { ...prev, title: updated.title } : prev));
      setTitleDraft(updated.title);
      setEditingTitle(false);
      onTitleChange?.(board.id, updated.title);
    } catch (err) {
      showToast({
        title: err instanceof ApiError ? err.message : 'Не получилось сохранить название.',
        type: 'error',
      });
    } finally {
      setSavingTitle(false);
    }
  };

  const initialData = useMemo(() => {
    if (!board) return null;
    const scene = board.sceneData ?? { elements: [], appState: {}, files: {} };
    return {
      elements: (scene.elements ?? []) as unknown as OrderedExcalidrawElement[],
      appState: {
        ...extractSharedAppState((scene.appState ?? {}) as Partial<AppState>),
        viewBackgroundColor:
          typeof scene.appState?.viewBackgroundColor === 'string'
            ? scene.appState.viewBackgroundColor
            : '#ffffff',
      },
      files: toBinaryFilesMap(scene.files),
    };
  }, [board?.id]);

  const handleOpenSnapshot = useCallback(async () => {
    const api = apiRef.current;
    if (!api || !board || exportingSnapshot) return;

    const elements = api.getSceneElements().filter((el) => !el.isDeleted);
    if (elements.length === 0) {
      showToast({ title: 'На доске пока нет элементов для снимка.', type: 'info' });
      return;
    }

    setExportingSnapshot(true);
    try {
      const appState = api.getAppState();
      const files = api.getFiles();
      const blob = await exportToBlob({
        elements,
        appState: {
          ...appState,
          exportBackground: true,
          exportWithDarkMode: theme === 'dark',
        },
        files,
        mimeType: 'image/png',
        exportPadding: 20,
        maxWidthOrHeight: 2400,
      });
      setSnapshotBlob(blob);
      setSnapshotDialogOpen(true);
    } catch {
      showToast({ title: 'Не получилось подготовить снимок доски.', type: 'error' });
    } finally {
      setExportingSnapshot(false);
    }
  }, [board, exportingSnapshot, theme]);

  const sharedLabel = useMemo(() => {
    if (!board) return '';
    if (board.groupId) {
      return board.groupName ? `Группа «${board.groupName}»` : 'Доска группы';
    }
    if (board.isShared) {
      if (board.studentName && board.teacherName) {
        return `${board.teacherName} и ${board.studentName}`;
      }
      return 'Общая доска';
    }
    return 'Личная доска';
  }, [board]);

  const inferredChatTarget = useMemo(() => {
    if (!board) {
      return { peerId: null as string | null, groupId: null as string | null, label: '' };
    }
    if (board.groupId) {
      return {
        peerId: null,
        groupId: board.groupId,
        label: board.groupName ? `Группа «${board.groupName}»` : 'Чат группы',
      };
    }
    if (effectiveMode === 'teacher') {
      if (board.studentId) {
        return {
          peerId: board.studentId,
          groupId: null,
          label: board.studentName || 'Ученик',
        };
      }
    } else {
      const teacherId =
        board.teacherId || (board.ownerId !== currentUser?.id ? board.ownerId : null);
      if (teacherId && teacherId !== currentUser?.id) {
        return {
          peerId: teacherId,
          groupId: null,
          label: board.teacherName || board.ownerName || 'Преподаватель',
        };
      }
    }
    return { peerId: null, groupId: null, label: '' };
  }, [board, currentUser?.id, effectiveMode]);

  const boardUrl = useMemo(() => {
    if (!board) return '/boards';
    return effectiveMode === 'teacher'
      ? `/teacher/boards/${encodeURIComponent(board.id)}`
      : `/boards/${encodeURIComponent(board.id)}`;
  }, [board, effectiveMode]);

  const editingFormulaData = editingFormulaEl?.customData as FormulaCustomData | undefined;

  if (loading) {
    return (
      <div className={`whiteboard-shell${standalone ? ' whiteboard-shell--standalone' : ''}`}>
        <div className="whiteboard-loading" role="status" aria-live="polite">
          Загружаем интерактивную доску…
        </div>
      </div>
    );
  }

  if (error || !board || !initialData) {
    return (
      <div className={`whiteboard-shell${standalone ? ' whiteboard-shell--standalone' : ''}`}>
        <div className="whiteboard-error-box">
          <p className="notice notice--error" role="alert">
            {error || 'Доска не найдена.'}
          </p>
          {onBack ? (
            <button type="button" className="btn btn--secondary" onClick={onBack}>
              <ArrowLeft size={16} aria-hidden="true" />
              <span>К списку досок</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const connectionLabel =
    connectionState === 'live'
      ? saveState === 'saving'
        ? 'Синхронизация…'
        : 'В сети'
      : connectionState === 'connecting'
        ? 'Подключение…'
        : saveState === 'error'
          ? 'Ошибка сохранения'
          : 'Офлайн';

  return (
    <div className={`whiteboard-shell${standalone ? ' whiteboard-shell--standalone' : ''}`}>
      <div className="whiteboard-bar">
        <div className="whiteboard-bar__left">
          {onBack ? (
            <button
              type="button"
              className="btn btn--quiet whiteboard-bar__back"
              onClick={onBack}
              aria-label="К списку досок"
              title="К списку досок"
            >
              <ArrowLeft size={17} aria-hidden="true" />
            </button>
          ) : null}

          {editingTitle ? (
            <form className="whiteboard-bar__title-form" onSubmit={handleSaveTitle}>
              <input
                type="text"
                className="whiteboard-bar__title-input"
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => {
                  if (!savingTitle) {
                    setEditingTitle(false);
                    setTitleDraft(board.title);
                  }
                }}
                maxLength={140}
                autoFocus
                aria-label="Название доски"
              />
              <button
                type="submit"
                className="btn"
                disabled={savingTitle}
                onMouseDown={(event) => event.preventDefault()}
                aria-label="Сохранить название"
              >
                <Check size={16} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="whiteboard-bar__title-btn"
              onClick={() => {
                setTitleDraft(board.title);
                setEditingTitle(true);
              }}
              title="Нажмите, чтобы переименовать доску"
            >
              <span className="whiteboard-bar__title-text">{board.title}</span>
              <Pencil size={14} className="whiteboard-bar__title-edit-icon" aria-hidden="true" />
            </button>
          )}

          <span className="whiteboard-bar__meta" title={sharedLabel}>
            <Users size={13} aria-hidden="true" />
            <span>{sharedLabel}</span>
          </span>
        </div>

        <div className="whiteboard-bar__right">
          {peers.length > 0 ? (
            <div className="whiteboard-peers" aria-label="Сейчас на доске">
              {peers.slice(0, 4).map((peer) => (
                <span
                  key={peer.clientId}
                  className="whiteboard-peer-chip"
                  style={
                    {
                      '--peer-bg': peer.color.background,
                      '--peer-stroke': peer.color.stroke,
                    } as React.CSSProperties
                  }
                  title={peer.username}
                >
                  {peer.username}
                </span>
              ))}
              {peers.length > 4 ? (
                <span className="whiteboard-bar__meta num">+{peers.length - 4}</span>
              ) : null}
            </div>
          ) : null}

          <span
            className="whiteboard-bar__status"
            role="status"
            aria-live="polite"
            title={
              connectionState === 'live'
                ? 'Совместная работа активна'
                : 'Повторное подключение к комнате'
            }
          >
            <span
              className={`whiteboard-bar__dot whiteboard-bar__dot--${connectionState}`}
              aria-hidden="true"
            />
            <span>{connectionLabel}</span>
          </span>

          <button
            type="button"
            className="btn btn--secondary whiteboard-bar__action"
            onClick={handleInsertAxes}
            title="Добавить координатные оси XY"
          >
            <Crosshair size={16} aria-hidden="true" />
            <span className="whiteboard-bar__action-label">Оси XY</span>
          </button>

          <button
            type="button"
            className="btn whiteboard-bar__action"
            onClick={handleOpenFormulaDialog}
            title="Вставить или изменить формулу LaTeX"
          >
            <Sigma size={16} aria-hidden="true" />
            <span className="whiteboard-bar__action-label">Формула</span>
          </button>

          {currentUser ? (
            <>
              <button
                type="button"
                className="btn btn--secondary whiteboard-bar__action"
                onClick={() => void handleOpenSnapshot()}
                disabled={exportingSnapshot}
                title="Отправить снимок доски в чат"
                aria-label="Снимок в чат"
              >
                <Camera size={16} aria-hidden="true" />
                <span className="whiteboard-bar__action-label">
                  {exportingSnapshot ? 'Снимок…' : 'Снимок в чат'}
                </span>
              </button>

              <button
                type="button"
                className={`btn btn--secondary whiteboard-bar__action whiteboard-bar__chat-btn${
                  chatOpen ? ' is-active' : ''
                }`}
                onClick={() => setChatOpen((prev) => !prev)}
                aria-expanded={chatOpen}
                aria-controls="whiteboard-chat-drawer"
                title={chatOpen ? 'Скрыть чат' : 'Открыть чат'}
              >
                <MessageSquare size={16} aria-hidden="true" />
                <span className="whiteboard-bar__action-label">Чат</span>
                {chatUnread > 0 ? (
                  <span
                    className="whiteboard-bar__unread-badge num"
                    aria-label={`Непрочитанных сообщений: ${chatUnread}`}
                  >
                    {chatUnread > 99 ? '99+' : chatUnread}
                  </span>
                ) : null}
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="whiteboard-stage-wrap">
        <div className="whiteboard-canvas-stage">
          <Excalidraw
            key={board.id}
            excalidrawAPI={(api) => {
              apiRef.current = api;
              if (peersMapRef.current.size > 0) {
                api.updateScene({
                  collaborators: buildCollaboratorsMap(peersMapRef.current),
                  captureUpdate: CaptureUpdateAction.NEVER,
                });
              }
            }}
            initialData={initialData}
            theme={theme}
            langCode="ru-RU"
            isCollaborating={connectionState === 'live'}
            onChange={handleSceneChange}
            onPointerUpdate={handlePointerUpdate}
            UIOptions={{
              canvasActions: {
                loadScene: true,
                saveToActiveFile: false,
                export: { saveFileToDisk: true },
                saveAsImage: true,
                clearCanvas: true,
                changeViewBackgroundColor: true,
                toggleTheme: false,
              },
            }}
          >
            <MainMenu>
              <MainMenu.DefaultItems.LoadScene />
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.Export />
              <MainMenu.Separator />
              <MainMenu.Item onSelect={handleOpenFormulaDialog}>
                Вставить формулу LaTeX
              </MainMenu.Item>
              <MainMenu.Item onSelect={handleInsertAxes}>
                Добавить оси координат XY
              </MainMenu.Item>
              {currentUser ? (
                <MainMenu.Item onSelect={() => void handleOpenSnapshot()}>
                  Отправить снимок в чат
                </MainMenu.Item>
              ) : null}
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ToggleTheme />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.DefaultItems.Help />
            </MainMenu>
          </Excalidraw>
        </div>

        {currentUser && chatOpen ? (
          <aside
            id="whiteboard-chat-drawer"
            className="whiteboard-chat-drawer"
            aria-label="Чат доски"
          >
            <div className="whiteboard-chat-drawer__head">
              <div className="whiteboard-chat-drawer__title-row">
                <MessageSquare size={16} aria-hidden="true" />
                <span className="whiteboard-chat-drawer__title">
                  {inferredChatTarget.label ? `Чат · ${inferredChatTarget.label}` : 'Чат'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn--quiet whiteboard-chat-drawer__close"
                onClick={() => setChatOpen(false)}
                aria-label="Закрыть чат"
                title="Закрыть чат"
              >
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="whiteboard-chat-drawer__body">
              <Suspense
                fallback={
                  <div className="whiteboard-chat-drawer__loading" role="status" aria-live="polite">
                    Загружаем чат…
                  </div>
                }
              >
                <DirectChatView
                  embedded
                  currentUser={currentUser}
                  mode={effectiveMode}
                  initialPeerId={inferredChatTarget.peerId}
                  initialGroupId={inferredChatTarget.groupId}
                  onUnreadChange={handleChatUnreadChange}
                  onNavigate={
                    onNavigate
                      ? (to) => {
                          setChatOpen(false);
                          onNavigate(to);
                        }
                      : undefined
                  }
                />
              </Suspense>
            </div>
          </aside>
        ) : null}
      </div>

      <FormulaInsertDialog
        open={formulaDialogOpen}
        onOpenChange={(open) => {
          setFormulaDialogOpen(open);
          if (!open) setEditingFormulaEl(null);
        }}
        initialLatex={editingFormulaData?.latex ?? ''}
        initialColor={editingFormulaData?.color ?? FORMULA_COLORS[0].color}
        initialSizePreset={editingFormulaData?.sizePreset ?? 'large'}
        isEditing={Boolean(editingFormulaEl)}
        onSubmit={handleInsertFormula}
      />

      {currentUser ? (
        <WhiteboardSnapshotDialog
          open={snapshotDialogOpen}
          onOpenChange={(open) => {
            setSnapshotDialogOpen(open);
            if (!open) setSnapshotBlob(null);
          }}
          boardId={board.id}
          boardTitle={board.title}
          boardUrl={boardUrl}
          blob={snapshotBlob}
          defaultTarget={inferredChatTarget}
        />
      ) : null}
    </div>
  );
}
