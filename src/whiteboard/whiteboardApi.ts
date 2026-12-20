import { httpJson } from '../http';
import type { UserRole } from '../platform/sharedTypes';

export interface WhiteboardCollaboratorColor {
  background: string;
  stroke: string;
}

export interface WhiteboardPeer {
  clientId: string;
  userId: string;
  username: string;
  role: UserRole;
  color: WhiteboardCollaboratorColor;
  pointer: { x: number; y: number; tool: 'pointer' | 'laser' } | null;
  button: 'up' | 'down';
  selectedElementIds: Record<string, true>;
}

export interface WhiteboardScenePayload {
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, Record<string, unknown>>;
}

export interface WhiteboardSummary {
  id: string;
  title: string;
  ownerId: string;
  ownerName: string;
  teacherId: string | null;
  teacherName: string | null;
  studentId: string | null;
  studentName: string | null;
  groupId: string | null;
  groupName: string | null;
  isShared: boolean;
  version: number;
  elementCount: number;
  activeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WhiteboardDetail extends WhiteboardSummary {
  sceneData: WhiteboardScenePayload;
  activeUsers?: WhiteboardPeer[];
}

export interface LinkedTeacherOption {
  id: string;
  fullName: string;
}

export interface WhiteboardListResponse {
  boards: WhiteboardSummary[];
  linkedTeachers: LinkedTeacherOption[];
}

export function buildWhiteboardWsUrl(boardId: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/whiteboards/${encodeURIComponent(boardId)}/ws`;
}

export async function fetchWhiteboards(
  options: { studentId?: string; signal?: AbortSignal } = {},
): Promise<WhiteboardListResponse> {
  const qs = options.studentId
    ? `?studentId=${encodeURIComponent(options.studentId)}`
    : '';
  return httpJson<WhiteboardListResponse>(`/api/whiteboards${qs}`, {
    signal: options.signal,
    defaultError: 'Не получилось загрузить список досок.',
  });
}

export async function fetchWhiteboard(
  boardId: string,
  signal?: AbortSignal,
): Promise<WhiteboardDetail> {
  const data = await httpJson<{ board: WhiteboardDetail }>(
    `/api/whiteboards/${encodeURIComponent(boardId)}`,
    {
      signal,
      defaultError: 'Не получилось открыть доску.',
    },
  );
  return data.board;
}

export async function createWhiteboard(input: {
  title?: string;
  studentId?: string | null;
  teacherId?: string | null;
  shareWithTeacher?: boolean;
}): Promise<WhiteboardDetail> {
  const data = await httpJson<{ board: WhiteboardDetail }>('/api/whiteboards', {
    method: 'POST',
    body: input,
    defaultError: 'Не получилось создать доску.',
  });
  return data.board;
}

export async function renameWhiteboard(
  boardId: string,
  title: string,
): Promise<WhiteboardSummary> {
  const data = await httpJson<{ board: WhiteboardSummary }>(
    `/api/whiteboards/${encodeURIComponent(boardId)}`,
    {
      method: 'PATCH',
      body: { title },
      defaultError: 'Не получилось переименовать доску.',
    },
  );
  return data.board;
}

export async function saveWhiteboardScene(
  boardId: string,
  sceneData: WhiteboardScenePayload,
): Promise<{ ok: boolean; version: number; updatedAt: string }> {
  return httpJson<{ ok: boolean; version: number; updatedAt: string }>(
    `/api/whiteboards/${encodeURIComponent(boardId)}/scene`,
    {
      method: 'PUT',
      body: { sceneData },
      defaultError: 'Не получилось сохранить доску.',
    },
  );
}

export async function deleteWhiteboard(boardId: string): Promise<void> {
  await httpJson<{ ok: boolean }>(`/api/whiteboards/${encodeURIComponent(boardId)}`, {
    method: 'DELETE',
    defaultError: 'Не получилось удалить доску.',
  });
}

export async function openWhiteboardForChat(input: {
  peerId?: string;
  groupId?: string;
  title?: string;
}): Promise<{ board: WhiteboardDetail | null; created: boolean }> {
  const data = await httpJson<{ board: WhiteboardDetail | null; created?: boolean }>(
    '/api/whiteboards/for-chat',
    {
      method: 'POST',
      body: input,
      defaultError: 'Не получилось открыть доску для диалога.',
    },
  );
  return {
    board: data.board ?? null,
    created: Boolean(data.created),
  };
}
