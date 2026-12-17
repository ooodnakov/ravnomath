import { hc } from 'hono/client';
import type { ClientRequestOptions, ClientResponse } from 'hono/client';
import {
  ApiError,
  NETWORK_ERROR,
  UNEXPECTED_RESPONSE_ERROR,
  isAbortError,
  parseRetryAfter,
  resolveErrorMessage,
} from './http';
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

export { ApiError };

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
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export type ExtractRpcSuccess<R> = R extends ClientResponse<infer T, infer S, 'json'>
  ? S extends RpcSuccessStatus
    ? T
    : never
  : never;

const ADMIN_RPC_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'Нет доступа. Проверьте ключ.',
  404: 'Страница не найдена.',
};

const SESSION_RPC_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'Требуется вход в систему.',
  404: 'Запись не найдена.',
};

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
    if (isAbortError(err)) {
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
    const authContext = options?.authContext ?? 'admin';
    const statusMessages =
      authContext === 'session' ? SESSION_RPC_STATUS_MESSAGES : ADMIN_RPC_STATUS_MESSAGES;
    const retryAfter =
      response.status === 429
        ? parseRetryAfter(response.headers?.get?.('retry-after'))
        : undefined;
    throw new ApiError(
      resolveErrorMessage(data, response.status, statusMessages),
      response.status,
      retryAfter !== undefined || data !== null
        ? {
            ...(retryAfter !== undefined ? { retryAfter } : {}),
            ...(data !== null ? { payload: data } : {}),
          }
        : undefined,
    );
  }

  if (data === null) {
    throw new ApiError(UNEXPECTED_RESPONSE_ERROR, response.status);
  }

  return data as ExtractRpcSuccess<R>;
}
