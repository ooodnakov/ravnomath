import { ApiError, httpJson } from '../http';
import type { UserRole } from './sharedTypes';

export { ApiError };
export const OAUTH_RETURN_STORAGE_KEY = 'anymath-oauth-return';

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

const OAUTH_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  403: 'Недостаточно прав для выполнения действия.',
  404: 'Подключение не найдено.',
};

function oauthRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  return httpJson<T>(path, {
    ...options,
    statusMessages: OAUTH_STATUS_MESSAGES,
  });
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
