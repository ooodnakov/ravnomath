import { hc } from 'hono/client';
import type { ClientRequestOptions, ClientResponse } from 'hono/client';
import type { AssignmentsRpcApp } from '../shared/contracts/assignments.ts';
import type { AuthAdminRpcApp } from '../shared/contracts/auth-admin.ts';
import type { BankRpcApp } from '../shared/contracts/bank.ts';
import type { CoursesRpcApp } from '../shared/contracts/courses.ts';
import type { GroupsRpcApp } from '../shared/contracts/groups.ts';
import type { HomeworkRpcApp } from '../shared/contracts/homework.ts';
import type { LessonNotesRpcApp } from '../shared/contracts/lesson-notes.ts';
import type { NotesRpcApp } from '../shared/contracts/notes.ts';
import type { PlansRpcApp } from '../shared/contracts/plans.ts';
import type { ReviewRpcApp } from '../shared/contracts/review.ts';
import type { TextbooksRpcApp } from '../shared/contracts/textbooks.ts';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';
const SERVER_ERROR = 'Сервер не ответил. Попробуйте ещё раз через минуту.';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface RpcCallOptions {
  secret?: string;
  signal?: AbortSignal;
}

export interface UnwrapRpcOptions {
  authContext?: 'admin' | 'session';
}

const BASE_RPC_OPTIONS: ClientRequestOptions = {
  init: { credentials: 'same-origin' },
};

export const homeworkRpc = hc<HomeworkRpcApp>('/', BASE_RPC_OPTIONS);
export const notesRpc = hc<NotesRpcApp>('/', BASE_RPC_OPTIONS);
export const bankRpc = hc<BankRpcApp>('/', BASE_RPC_OPTIONS);
export const coursesRpc = hc<CoursesRpcApp>('/', BASE_RPC_OPTIONS);
export const groupsRpc = hc<GroupsRpcApp>('/', BASE_RPC_OPTIONS);
export const lessonNotesRpc = hc<LessonNotesRpcApp>('/', BASE_RPC_OPTIONS);
export const plansRpc = hc<PlansRpcApp>('/', BASE_RPC_OPTIONS);
export const assignmentsRpc = hc<AssignmentsRpcApp>('/', BASE_RPC_OPTIONS);
export const reviewRpc = hc<ReviewRpcApp>('/', BASE_RPC_OPTIONS);
export const authAdminRpc = hc<AuthAdminRpcApp>('/', BASE_RPC_OPTIONS);
export const textbooksRpc = hc<TextbooksRpcApp>('/', BASE_RPC_OPTIONS);

export function rpcOptions(options?: RpcCallOptions): ClientRequestOptions | undefined {
  if (!options) return undefined;
  const headers = options.secret ? { Authorization: `Bearer ${options.secret}` } : undefined;
  const init = options.signal ? { signal: options.signal } : undefined;
  if (!headers && !init) return undefined;
  return {
    ...(headers ? { headers } : {}),
    ...(init ? { init } : {}),
  };
}

type RpcSuccessStatus = 200 | 201 | 202 | 203 | 204 | 205 | 206 | 207 | 208 | 226;

interface RpcResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type ExtractRpcSuccess<R> = R extends ClientResponse<infer T, infer S, 'json'>
  ? S extends RpcSuccessStatus
    ? T
    : never
  : never;

function extractRpcError(
  data: unknown,
  status: number,
  authContext: 'admin' | 'session',
): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = (data as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim()) return value;
  }
  if (status === 401) {
    return authContext === 'session'
      ? 'Требуется вход в систему.'
      : 'Нет доступа. Проверьте ключ.';
  }
  if (status === 403) return 'Недостаточно прав для этого действия.';
  if (status === 404) {
    return authContext === 'session' ? 'Запись не найдена.' : 'Страница не найдена.';
  }
  if (status >= 500) return SERVER_ERROR;
  return GENERIC_ERROR;
}

export async function unwrapRpc<R extends RpcResponseLike>(
  responsePromise: Promise<R>,
  options?: UnwrapRpcOptions,
): Promise<ExtractRpcSuccess<R>> {
  let response: R;
  let raw: string;
  try {
    response = await responsePromise;
    raw = await response.text();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(NETWORK_ERROR, 0);
  }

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
        ? SERVER_ERROR
        : extractRpcError(data, response.status, options?.authContext ?? 'admin'),
      response.status,
    );
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as ExtractRpcSuccess<R>;
}
