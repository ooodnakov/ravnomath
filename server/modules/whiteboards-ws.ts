import { randomUUID } from 'node:crypto';
import type { AppLogger, AuthRole, SqlClient } from '../types.ts';

export interface WhiteboardSceneElement {
  id: string;
  version?: number;
  versionNonce?: number;
  updated?: number;
  isDeleted?: boolean;
  [key: string]: unknown;
}

export interface WhiteboardBinaryFile {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
  lastRetrieved?: number;
  version?: number;
  [key: string]: unknown;
}

export interface WhiteboardSceneData {
  elements: WhiteboardSceneElement[];
  appState: Record<string, unknown>;
  files: Record<string, WhiteboardBinaryFile>;
}

export interface WhiteboardSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface CollaboratorColor {
  background: string;
  stroke: string;
}

export interface WhiteboardPointer {
  x: number;
  y: number;
  tool: 'pointer' | 'laser';
}

export interface WhiteboardPeerUser {
  id: string;
  fullName: string;
  role: AuthRole;
}

export interface WhiteboardPeerInfo {
  clientId: string;
  userId: string;
  username: string;
  role: AuthRole;
  color: CollaboratorColor;
  pointer: WhiteboardPointer | null;
  button: 'up' | 'down';
  selectedElementIds: Record<string, true>;
}

export interface WhiteboardConnectionMeta {
  boardId: string;
  clientId: string;
  user: WhiteboardPeerUser;
}

interface RoomPeer {
  socket: WhiteboardSocket;
  info: WhiteboardPeerInfo;
}

interface ActiveRoom {
  boardId: string;
  scene: WhiteboardSceneData;
  version: number;
  dirty: boolean;
  lastUpdatedBy: string | null;
  peers: Map<string, RoomPeer>;
  saveTimer: ReturnType<typeof setTimeout> | null;
  saving: Promise<void> | null;
}

export interface WhiteboardHub {
  join(
    boardId: string,
    socket: WhiteboardSocket,
    user: WhiteboardPeerUser,
    initial: { scene: WhiteboardSceneData; version: number },
  ): WhiteboardConnectionMeta;
  handleMessage(meta: WhiteboardConnectionMeta, raw: string | Uint8Array): void;
  leave(meta: WhiteboardConnectionMeta): void;
  getActiveUsers(boardId: string): WhiteboardPeerInfo[];
  getActiveCount(boardId: string): number;
  notifyTitleChanged(boardId: string, title: string): void;
  notifyBoardDeleted(boardId: string): void;
  syncSceneFromRest(
    boardId: string,
    scene: WhiteboardSceneData,
    version: number,
    updatedBy: string | null,
  ): void;
  flushAll(): Promise<void>;
  closeAll(): Promise<void>;
}

export const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_SCENE_ELEMENTS = 4000;
export const MAX_SCENE_FILES = 120;
export const MAX_FILE_DATA_URL_CHARS = 2 * 1024 * 1024;

const COLLABORATOR_PALETTE: readonly CollaboratorColor[] = [
  { background: '#dbeafe', stroke: '#1f4fd8' },
  { background: '#dcfce7', stroke: '#15803d' },
  { background: '#fef3c7', stroke: '#b45309' },
  { background: '#fce7f3', stroke: '#be185d' },
  { background: '#e0f2fe', stroke: '#0369a1' },
  { background: '#f3e8ff', stroke: '#7e22ce' },
];

const ALLOWED_APP_STATE_KEYS = new Set([
  'viewBackgroundColor',
  'gridSize',
  'gridStep',
  'gridModeEnabled',
]);

function pickCollaboratorColor(userId: string, role: AuthRole): CollaboratorColor {
  if (role === 'teacher' || role === 'admin') {
    return COLLABORATOR_PALETTE[0];
  }
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  const rest = COLLABORATOR_PALETTE.slice(1);
  return rest[hash % rest.length];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizeSceneData(raw: unknown): WhiteboardSceneData {
  const input = isPlainRecord(raw) ? raw : {};
  const rawElements = Array.isArray(input.elements) ? input.elements : [];
  const elements: WhiteboardSceneElement[] = [];
  const seenIds = new Set<string>();

  for (const item of rawElements) {
    if (elements.length >= MAX_SCENE_ELEMENTS) break;
    if (!isPlainRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || id.length > 128 || seenIds.has(id)) continue;
    seenIds.add(id);
    elements.push(item as WhiteboardSceneElement);
  }

  const appState: Record<string, unknown> = {};
  if (isPlainRecord(input.appState)) {
    for (const key of ALLOWED_APP_STATE_KEYS) {
      if (key in input.appState) {
        appState[key] = input.appState[key];
      }
    }
  }

  const files: Record<string, WhiteboardBinaryFile> = {};
  if (isPlainRecord(input.files)) {
    let count = 0;
    for (const [fileId, entry] of Object.entries(input.files)) {
      if (count >= MAX_SCENE_FILES) break;
      if (!fileId || fileId.length > 128 || !isPlainRecord(entry)) continue;
      if (
        typeof entry.mimeType !== 'string' ||
        typeof entry.dataURL !== 'string' ||
        entry.dataURL.length > MAX_FILE_DATA_URL_CHARS
      ) {
        continue;
      }
      files[fileId] = {
        ...entry,
        id: typeof entry.id === 'string' && entry.id ? entry.id : fileId,
        mimeType: entry.mimeType,
        dataURL: entry.dataURL,
        created: typeof entry.created === 'number' && Number.isFinite(entry.created) ? entry.created : Date.now(),
      };
      count += 1;
    }
  }

  return { elements, appState, files };
}

/**
 * Deterministic element merge matching Excalidraw's reconcileElements precedence:
 * higher `version` wins; on tie, lower `versionNonce` wins (tie-breaker: higher `updated`).
 */
export function mergeExcalidrawElements(
  current: readonly WhiteboardSceneElement[],
  incoming: readonly WhiteboardSceneElement[],
): { merged: WhiteboardSceneElement[]; changed: WhiteboardSceneElement[] } {
  if (incoming.length === 0) {
    return { merged: [...current], changed: [] };
  }

  const byId = new Map<string, { index: number; element: WhiteboardSceneElement }>();
  const result: WhiteboardSceneElement[] = current.map((el, index) => {
    byId.set(el.id, { index, element: el });
    return el;
  });
  const changed: WhiteboardSceneElement[] = [];

  for (const next of incoming) {
    if (!next || typeof next.id !== 'string' || !next.id || next.id.length > 128) continue;
    const existing = byId.get(next.id);
    if (!existing) {
      if (result.length >= MAX_SCENE_ELEMENTS) continue;
      const idx = result.length;
      result.push(next);
      byId.set(next.id, { index: idx, element: next });
      changed.push(next);
      continue;
    }

    const curEl = existing.element;
    const curVersion = typeof curEl.version === 'number' ? curEl.version : 0;
    const nextVersion = typeof next.version === 'number' ? next.version : 0;

    let shouldReplace = false;
    if (nextVersion > curVersion) {
      shouldReplace = true;
    } else if (nextVersion === curVersion) {
      const curNonce = typeof curEl.versionNonce === 'number' ? curEl.versionNonce : 0;
      const nextNonce = typeof next.versionNonce === 'number' ? next.versionNonce : 0;
      if (nextNonce !== curNonce) {
        shouldReplace = nextNonce < curNonce;
      } else {
        const curUpdated = typeof curEl.updated === 'number' ? curEl.updated : 0;
        const nextUpdated = typeof next.updated === 'number' ? next.updated : 0;
        shouldReplace = nextUpdated > curUpdated;
      }
    }

    if (shouldReplace) {
      result[existing.index] = next;
      existing.element = next;
      changed.push(next);
    }
  }

  return { merged: result, changed };
}

function pruneUnusedFiles(
  elements: readonly WhiteboardSceneElement[],
  files: Record<string, WhiteboardBinaryFile>,
): Record<string, WhiteboardBinaryFile> {
  const referenced = new Set<string>();
  for (const el of elements) {
    if (el.isDeleted) continue;
    if (typeof el.fileId === 'string' && el.fileId) {
      referenced.add(el.fileId);
    }
  }
  const next: Record<string, WhiteboardBinaryFile> = {};
  for (const [id, file] of Object.entries(files)) {
    if (referenced.has(id)) {
      next[id] = file;
    }
  }
  return next;
}

function safeSend(socket: WhiteboardSocket, payload: Record<string, unknown>): void {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    // Socket may already be closing; leave() will clean up.
  }
}

export interface CreateWhiteboardHubOptions {
  sql: SqlClient;
  logger?: AppLogger;
  persistDelayMs?: number;
}

export function createWhiteboardHub({
  sql,
  logger,
  persistDelayMs = 1200,
}: CreateWhiteboardHubOptions): WhiteboardHub {
  const rooms = new Map<string, ActiveRoom>();

  function broadcast(room: ActiveRoom, payload: Record<string, unknown>, excludeClientId?: string): void {
    const encoded = JSON.stringify(payload);
    for (const [peerId, peer] of room.peers) {
      if (excludeClientId && peerId === excludeClientId) continue;
      try {
        peer.socket.send(encoded);
      } catch {
        // Ignore broken sockets; close event cleans them up.
      }
    }
  }

  async function persistRoom(room: ActiveRoom): Promise<void> {
    if (!room.dirty) return;
    if (room.saving) {
      await room.saving;
      if (!room.dirty) return;
    }

    const run = (async () => {
      while (room.dirty) {
        room.dirty = false;
        const snapshot: WhiteboardSceneData = {
          elements: room.scene.elements,
          appState: room.scene.appState,
          files: pruneUnusedFiles(room.scene.elements, room.scene.files),
        };
        const nextVersion = room.version;
        const updatedBy = room.lastUpdatedBy;
        try {
          await sql`
            UPDATE whiteboards
            SET scene_data = ${JSON.stringify(snapshot)}::jsonb,
                version = GREATEST(version, ${nextVersion}),
                updated_by = ${updatedBy},
                updated_at = now()
            WHERE id = ${room.boardId}
          `;
        } catch (error) {
          room.dirty = true;
          logger?.error('whiteboard_persist_failed', {
            boardId: room.boardId,
            error: error instanceof Error ? error.message : String(error),
          });
          break;
        }
      }
    })();

    room.saving = run;
    try {
      await run;
    } finally {
      if (room.saving === run) {
        room.saving = null;
      }
    }
  }

  function schedulePersist(room: ActiveRoom): void {
    if (room.saveTimer) return;
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null;
      void persistRoom(room);
    }, persistDelayMs);
    if (typeof room.saveTimer.unref === 'function') {
      room.saveTimer.unref();
    }
  }

  function join(
    boardId: string,
    socket: WhiteboardSocket,
    user: WhiteboardPeerUser,
    initial: { scene: WhiteboardSceneData; version: number },
  ): WhiteboardConnectionMeta {
    let room = rooms.get(boardId);
    if (!room) {
      room = {
        boardId,
        scene: sanitizeSceneData(initial.scene),
        version: Math.max(1, Number(initial.version) || 1),
        dirty: false,
        lastUpdatedBy: null,
        peers: new Map(),
        saveTimer: null,
        saving: null,
      };
      rooms.set(boardId, room);
    }

    const clientId = randomUUID();
    const info: WhiteboardPeerInfo = {
      clientId,
      userId: user.id,
      username: user.fullName || 'Участник',
      role: user.role,
      color: pickCollaboratorColor(user.id, user.role),
      pointer: null,
      button: 'up',
      selectedElementIds: {},
    };

    room.peers.set(clientId, { socket, info });

    const existingPeers: WhiteboardPeerInfo[] = [];
    for (const [peerId, peer] of room.peers) {
      if (peerId !== clientId) {
        existingPeers.push(peer.info);
      }
    }

    safeSend(socket, {
      type: 'init',
      clientId,
      user: info,
      peers: existingPeers,
      scene: room.scene,
      version: room.version,
    });

    broadcast(room, { type: 'peer_joined', peer: info }, clientId);

    return { boardId, clientId, user };
  }

  function handleMessage(meta: WhiteboardConnectionMeta, raw: string | Uint8Array): void {
    const room = rooms.get(meta.boardId);
    if (!room) return;
    const peer = room.peers.get(meta.clientId);
    if (!peer) return;

    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
    if (Buffer.byteLength(text, 'utf8') > MAX_WS_PAYLOAD_BYTES) {
      safeSend(peer.socket, { type: 'error', message: 'Слишком большой пакет обновления доски.' });
      return;
    }

    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isPlainRecord(msg) || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      safeSend(peer.socket, { type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'pointer_update') {
      const rawPointer = msg.pointer;
      let pointer: WhiteboardPointer | null = null;
      if (
        isPlainRecord(rawPointer) &&
        typeof rawPointer.x === 'number' &&
        Number.isFinite(rawPointer.x) &&
        typeof rawPointer.y === 'number' &&
        Number.isFinite(rawPointer.y)
      ) {
        pointer = {
          x: rawPointer.x,
          y: rawPointer.y,
          tool: rawPointer.tool === 'laser' ? 'laser' : 'pointer',
        };
      }
      const button = msg.button === 'down' ? 'down' : 'up';
      const selectedElementIds: Record<string, true> = {};
      if (isPlainRecord(msg.selectedElementIds)) {
        let count = 0;
        for (const [elId, val] of Object.entries(msg.selectedElementIds)) {
          if (count >= 200) break;
          if (val === true && elId.length <= 128) {
            selectedElementIds[elId] = true;
            count += 1;
          }
        }
      }

      peer.info = {
        ...peer.info,
        pointer,
        button,
        selectedElementIds,
      };

      broadcast(
        room,
        {
          type: 'pointer_update',
          peer: peer.info,
        },
        meta.clientId,
      );
      return;
    }

    if (msg.type === 'scene_update') {
      const incomingElements = Array.isArray(msg.elements)
        ? (msg.elements.filter(
            (el): el is WhiteboardSceneElement =>
              isPlainRecord(el) && typeof el.id === 'string' && el.id.length > 0 && el.id.length <= 128,
          ) as WhiteboardSceneElement[])
        : [];

      const { merged, changed } = mergeExcalidrawElements(room.scene.elements, incomingElements);
      let filesChanged = false;
      const addedFiles: Record<string, WhiteboardBinaryFile> = {};

      if (isPlainRecord(msg.files)) {
        const currentCount = Object.keys(room.scene.files).length;
        let addedCount = 0;
        for (const [fileId, entry] of Object.entries(msg.files)) {
          if (currentCount + addedCount >= MAX_SCENE_FILES) break;
          if (!fileId || fileId.length > 128 || !isPlainRecord(entry)) continue;
          if (
            typeof entry.mimeType !== 'string' ||
            typeof entry.dataURL !== 'string' ||
            entry.dataURL.length > MAX_FILE_DATA_URL_CHARS
          ) {
            continue;
          }
          if (!room.scene.files[fileId]) {
            const normalized: WhiteboardBinaryFile = {
              ...entry,
              id: typeof entry.id === 'string' && entry.id ? entry.id : fileId,
              mimeType: entry.mimeType,
              dataURL: entry.dataURL,
              created:
                typeof entry.created === 'number' && Number.isFinite(entry.created)
                  ? entry.created
                  : Date.now(),
            };
            room.scene.files[fileId] = normalized;
            addedFiles[fileId] = normalized;
            filesChanged = true;
            addedCount += 1;
          }
        }
      }

      let appStateChanged = false;
      const nextAppState: Record<string, unknown> = { ...room.scene.appState };
      if (isPlainRecord(msg.appState)) {
        for (const key of ALLOWED_APP_STATE_KEYS) {
          if (key in msg.appState && msg.appState[key] !== nextAppState[key]) {
            nextAppState[key] = msg.appState[key];
            appStateChanged = true;
          }
        }
      }

      if (changed.length === 0 && !filesChanged && !appStateChanged) {
        return;
      }

      room.scene = {
        elements: merged,
        appState: nextAppState,
        files: room.scene.files,
      };
      room.version += 1;
      room.dirty = true;
      room.lastUpdatedBy = meta.user.id;

      broadcast(
        room,
        {
          type: 'scene_update',
          fromClientId: meta.clientId,
          elements: changed,
          ...(filesChanged ? { files: addedFiles } : {}),
          ...(appStateChanged ? { appState: nextAppState } : {}),
          version: room.version,
        },
        meta.clientId,
      );

      schedulePersist(room);
    }
  }

  function leave(meta: WhiteboardConnectionMeta): void {
    const room = rooms.get(meta.boardId);
    if (!room) return;
    if (!room.peers.delete(meta.clientId)) return;

    broadcast(room, { type: 'peer_left', clientId: meta.clientId });

    if (room.peers.size === 0) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      void persistRoom(room).finally(() => {
        const latest = rooms.get(meta.boardId);
        if (latest && latest.peers.size === 0 && !latest.dirty) {
          rooms.delete(meta.boardId);
        }
      });
    }
  }

  function getActiveUsers(boardId: string): WhiteboardPeerInfo[] {
    const room = rooms.get(boardId);
    if (!room) return [];
    return Array.from(room.peers.values(), (p) => p.info);
  }

  function getActiveCount(boardId: string): number {
    return rooms.get(boardId)?.peers.size ?? 0;
  }

  function notifyTitleChanged(boardId: string, title: string): void {
    const room = rooms.get(boardId);
    if (!room) return;
    broadcast(room, { type: 'title_updated', title });
  }

  function notifyBoardDeleted(boardId: string): void {
    const room = rooms.get(boardId);
    if (!room) return;
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    room.dirty = false;
    broadcast(room, { type: 'board_deleted', boardId });
    for (const peer of room.peers.values()) {
      try {
        peer.socket.close(1000, 'board_deleted');
      } catch {
        // Ignore close errors.
      }
    }
    room.peers.clear();
    rooms.delete(boardId);
  }

  function syncSceneFromRest(
    boardId: string,
    scene: WhiteboardSceneData,
    version: number,
    updatedBy: string | null,
  ): void {
    const room = rooms.get(boardId);
    if (!room) return;
    const clean = sanitizeSceneData(scene);
    const { merged, changed } = mergeExcalidrawElements(room.scene.elements, clean.elements);
    room.scene = {
      elements: merged,
      appState: { ...room.scene.appState, ...clean.appState },
      files: { ...room.scene.files, ...clean.files },
    };
    room.version = Math.max(room.version, version);
    room.dirty = false;
    room.lastUpdatedBy = updatedBy;
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    if (changed.length > 0 || Object.keys(clean.files).length > 0) {
      broadcast(room, {
        type: 'scene_update',
        fromClientId: 'rest',
        elements: changed,
        files: clean.files,
        appState: room.scene.appState,
        version: room.version,
      });
    }
  }

  async function flushAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const room of rooms.values()) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      if (room.dirty || room.saving) {
        tasks.push(persistRoom(room));
      }
    }
    await Promise.all(tasks);
  }

  async function closeAll(): Promise<void> {
    await flushAll();
    for (const room of rooms.values()) {
      for (const peer of room.peers.values()) {
        try {
          peer.socket.close(1001, 'server_shutdown');
        } catch {
          // Ignore close errors.
        }
      }
      room.peers.clear();
    }
    rooms.clear();
  }

  return {
    join,
    handleMessage,
    leave,
    getActiveUsers,
    getActiveCount,
    notifyTitleChanged,
    notifyBoardDeleted,
    syncSceneFromRest,
    flushAll,
    closeAll,
  };
}
