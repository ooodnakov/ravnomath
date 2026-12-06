import { ApiError } from '../api';

export interface GroupMember {
  id: string;
  fullName: string;
  email: string;
  grade: string;
  addedAt: string | null;
}

export interface StudentGroup {
  id: string;
  teacherId: string;
  title: string;
  description: string;
  createdAt: string;
  members: GroupMember[];
}

export interface CreateGroupPayload {
  title: string;
  description?: string;
  studentIds?: string[];
}

export interface UpdateGroupPayload {
  title?: string;
  description?: string;
}

export interface BulkAssignGroupPayload {
  homeworkId: string;
  titleOverride?: string;
  dueAt?: string | null;
  maxAttempts?: number;
  showAnswersAfterReview?: boolean;
}

export interface BulkAssignGroupResponse {
  ok: true;
  assignedCount: number;
  assignmentIds: string[];
}

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function extractError(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const val = (data as { error?: unknown }).error;
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 403) return 'Недостаточно прав для этого действия.';
  if (status === 404) return 'Группа не найдена.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function groupsRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError('Нет соединения с сервером. Проверьте интернет.', 0);
  }

  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    throw new ApiError(
      data === null && response.status >= 500
        ? 'Сервер не ответил. Попробуйте ещё раз через минуту.'
        : extractError(data, response.status),
      response.status,
    );
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as T;
}

function normalizeMember(raw: unknown): GroupMember {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    id: typeof r.id === 'string' ? r.id : '',
    fullName: typeof r.fullName === 'string' ? r.fullName : '',
    email: typeof r.email === 'string' ? r.email : '',
    grade: typeof r.grade === 'string' ? r.grade : '',
    addedAt: typeof r.addedAt === 'string' ? r.addedAt : null,
  };
}

function normalizeGroup(raw: unknown): StudentGroup {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const membersRaw = Array.isArray(r.members) ? r.members : [];
  return {
    id: typeof r.id === 'string' ? r.id : '',
    teacherId: typeof r.teacherId === 'string' ? r.teacherId : '',
    title: typeof r.title === 'string' ? r.title : '',
    description: typeof r.description === 'string' ? r.description : '',
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
    members: membersRaw.map(normalizeMember).filter((m) => m.id),
  };
}

export async function fetchTeacherGroups(signal?: AbortSignal): Promise<StudentGroup[]> {
  const data = await groupsRequest<{ groups?: unknown[] }>('/api/teacher/groups', { signal });
  return Array.isArray(data.groups) ? data.groups.map(normalizeGroup) : [];
}

export async function createTeacherGroup(payload: CreateGroupPayload): Promise<StudentGroup> {
  const data = await groupsRequest<{ group: unknown }>('/api/teacher/groups', {
    method: 'POST',
    body: payload,
  });
  return normalizeGroup(data.group);
}

export async function updateTeacherGroup(
  groupId: string,
  payload: UpdateGroupPayload,
): Promise<StudentGroup> {
  const data = await groupsRequest<{ group: unknown }>(
    `/api/teacher/groups/${encodeURIComponent(groupId)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
  return normalizeGroup(data.group);
}

export async function deleteTeacherGroup(groupId: string): Promise<{ ok: true; id: string }> {
  return groupsRequest<{ ok: true; id: string }>(
    `/api/teacher/groups/${encodeURIComponent(groupId)}`,
    { method: 'DELETE' },
  );
}

export async function addGroupMembers(
  groupId: string,
  studentIds: string[],
): Promise<StudentGroup> {
  const data = await groupsRequest<{ ok: true; group: unknown }>(
    `/api/teacher/groups/${encodeURIComponent(groupId)}/members`,
    {
      method: 'POST',
      body: { studentIds },
    },
  );
  return normalizeGroup(data.group);
}

export async function removeGroupMember(
  groupId: string,
  studentId: string,
): Promise<StudentGroup> {
  const data = await groupsRequest<{ ok: true; group: unknown }>(
    `/api/teacher/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(studentId)}`,
    { method: 'DELETE' },
  );
  return normalizeGroup(data.group);
}

export async function bulkAssignGroupHomework(
  groupId: string,
  payload: BulkAssignGroupPayload,
): Promise<BulkAssignGroupResponse> {
  return groupsRequest<BulkAssignGroupResponse>(
    `/api/teacher/groups/${encodeURIComponent(groupId)}/assign`,
    {
      method: 'POST',
      body: payload,
    },
  );
}
