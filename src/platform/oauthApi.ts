import { ApiError } from '../api';
import type { UserRole } from './studentTypes';

export const OAUTH_RETURN_STORAGE_KEY = 'anymath-oauth-return';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

export interface OAuthAuthorizeInfo {
  client: {
    clientId: string;
    clientName: string;
    redirectHost: string;
  };
  scope: string;
  resource: string;
  user: {
    id: string;
    fullName: string;
    email: string;
    role: UserRole;
  };
  permissions: string[];
}

export interface OAuthAuthorizeDecisionInput {
  decision: 'approve' | 'deny';
  client_id: string;
  redirect_uri: string;
  state?: string;
  code_challenge: string;
  code_challenge_method: string;
  scope?: string;
  resource?: string;
}

export interface OAuthConnection {
  id: string;
  clientId: string;
  clientName: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

function isSafeOAuthReturnPath(raw: string | null | undefined): raw is string {
  if (typeof raw !== 'string') return false;
  return (
    (raw === '/oauth/authorize' ||
      raw.startsWith('/oauth/authorize?') ||
      raw.startsWith('/oauth/authorize/?')) &&
    !raw.startsWith('//')
  );
}

export function saveOAuthReturnUrl(pathWithSearch: string): void {
  if (typeof window === 'undefined' || !isSafeOAuthReturnPath(pathWithSearch)) return;
  try {
    window.sessionStorage.setItem(OAUTH_RETURN_STORAGE_KEY, pathWithSearch);
  } catch {
    // Ignore storage failures in private or restricted browsing modes.
  }
}

export function peekOAuthReturnUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.sessionStorage.getItem(OAUTH_RETURN_STORAGE_KEY);
    return isSafeOAuthReturnPath(value) ? value : null;
  } catch {
    return null;
  }
}

export function consumeOAuthReturnUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.sessionStorage.getItem(OAUTH_RETURN_STORAGE_KEY);
    window.sessionStorage.removeItem(OAUTH_RETURN_STORAGE_KEY);
    return isSafeOAuthReturnPath(value) ? value : null;
  } catch {
    return null;
  }
}

export function clearOAuthReturnUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(OAUTH_RETURN_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function extractErrorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const obj = data as { error?: unknown; error_description?: unknown };
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.error_description === 'string' && obj.error_description.trim()) {
      return obj.error_description.trim();
    }
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 403) return 'Недостаточно прав для выполнения действия.';
  if (status === 404) return 'Подключение не найдено.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function oauthRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body,
      signal: options.signal,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(NETWORK_ERROR, 0);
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
    throw new ApiError(extractErrorMessage(data, response.status), response.status);
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as T;
}

export function fetchOAuthAuthorizeInfo(
  search: string,
  signal?: AbortSignal,
): Promise<OAuthAuthorizeInfo> {
  const query = search.startsWith('?') ? search : search ? `?${search}` : '';
  return oauthRequest<OAuthAuthorizeInfo>(`/api/oauth/authorize-info${query}`, { signal });
}

export function submitOAuthDecision(
  input: OAuthAuthorizeDecisionInput,
): Promise<{ redirectUrl: string }> {
  return oauthRequest<{ redirectUrl: string }>('/api/oauth/authorize', {
    method: 'POST',
    body: input,
  });
}

export async function fetchOAuthConnections(signal?: AbortSignal): Promise<OAuthConnection[]> {
  const data = await oauthRequest<{ connections?: unknown }>('/api/me/oauth-connections', {
    signal,
  });
  if (!Array.isArray(data.connections)) return [];
  return data.connections
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      clientId: typeof item.clientId === 'string' ? item.clientId : '',
      clientName: typeof item.clientName === 'string' ? item.clientName : 'Приложение MCP',
      scope: typeof item.scope === 'string' ? item.scope : 'mcp',
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : null,
      expiresAt: typeof item.expiresAt === 'string' ? item.expiresAt : '',
    }))
    .filter((item) => Boolean(item.id));
}

export function revokeOAuthConnection(id: string): Promise<{ ok: true }> {
  return oauthRequest<{ ok: true }>(`/api/me/oauth-connections/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
