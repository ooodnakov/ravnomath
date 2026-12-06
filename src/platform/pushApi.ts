import { ApiError } from '../api';

export interface NotificationPrefs {
  review: boolean;
  assignments: boolean;
  reminders: boolean;
  submissions: boolean;
  students: boolean;
}

export type NotificationPrefKey = keyof NotificationPrefs;

export const DEFAULT_NOTIFICATION_PREFS: Readonly<NotificationPrefs> = {
  review: true,
  assignments: true,
  reminders: true,
  submissions: true,
  students: true,
};

export interface PushSubscriptionSummary {
  id: string;
  endpointHost: string;
  userAgent: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PushSubscriptionsResponse {
  subscriptions: PushSubscriptionSummary[];
  count: number;
  notificationPrefs: NotificationPrefs;
}

export interface VapidPublicKeyResponse {
  enabled: boolean;
  publicKey: string;
}

export interface SubscribePushResponse {
  ok: true;
  subscription: PushSubscriptionSummary;
  count: number;
}

export interface PushTestResponse {
  ok: boolean;
  sent: number;
  failed: number;
  pruned: number;
  total: number;
}

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = (data as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 403) return 'Нет доступа к этому разделу.';
  if (status === 429) return 'Слишком много запросов. Подождите немного и попробуйте снова.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function pushRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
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
    throw new ApiError(
      data === null && response.status >= 500
        ? 'Сервер не ответил. Попробуйте ещё раз через минуту.'
        : errorMessage(data, response.status),
      response.status,
    );
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as T;
}

function normalizePrefs(raw: unknown): NotificationPrefs {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    review: typeof rec.review === 'boolean' ? rec.review : DEFAULT_NOTIFICATION_PREFS.review,
    assignments:
      typeof rec.assignments === 'boolean'
        ? rec.assignments
        : DEFAULT_NOTIFICATION_PREFS.assignments,
    reminders:
      typeof rec.reminders === 'boolean' ? rec.reminders : DEFAULT_NOTIFICATION_PREFS.reminders,
    submissions:
      typeof rec.submissions === 'boolean'
        ? rec.submissions
        : DEFAULT_NOTIFICATION_PREFS.submissions,
    students: typeof rec.students === 'boolean' ? rec.students : DEFAULT_NOTIFICATION_PREFS.students,
  };
}

/**
 * Converts a URL-safe Base64 VAPID public key string into a Uint8Array
 * suitable for `PushManager.subscribe({ applicationServerKey })`.
 */
export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(new ArrayBuffer(rawData.length));
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function fetchVapidPublicKey(signal?: AbortSignal): Promise<VapidPublicKeyResponse> {
  const data = await pushRequest<Record<string, unknown>>('/api/push/vapid-public-key', { signal });
  return {
    enabled: Boolean(data.enabled),
    publicKey: typeof data.publicKey === 'string' ? data.publicKey : '',
  };
}

export async function fetchMyPushSubscriptions(
  signal?: AbortSignal,
): Promise<PushSubscriptionsResponse> {
  const data = await pushRequest<Record<string, unknown>>('/api/me/push-subscriptions', { signal });
  const rawSubs = Array.isArray(data.subscriptions) ? data.subscriptions : [];
  const subscriptions: PushSubscriptionSummary[] = rawSubs.map((item) => {
    const r = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return {
      id: typeof r.id === 'string' ? r.id : '',
      endpointHost: typeof r.endpointHost === 'string' ? r.endpointHost : '',
      userAgent: typeof r.userAgent === 'string' ? r.userAgent : '',
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
      lastUsedAt: typeof r.lastUsedAt === 'string' ? r.lastUsedAt : null,
    };
  });
  return {
    subscriptions,
    count: typeof data.count === 'number' ? data.count : subscriptions.length,
    notificationPrefs: normalizePrefs(data.notificationPrefs),
  };
}

export async function subscribeMyPush(
  subscription: PushSubscriptionJSON,
): Promise<SubscribePushResponse> {
  return pushRequest<SubscribePushResponse>('/api/me/push-subscriptions', {
    method: 'POST',
    body: {
      endpoint: subscription.endpoint,
      keys: subscription.keys,
    },
  });
}

export async function deleteMyPushSubscription(id: string): Promise<{ ok: true; id: string }> {
  return pushRequest<{ ok: true; id: string }>(
    `/api/me/push-subscriptions/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

export async function unsubscribeMyPushByEndpoint(
  endpoint: string,
): Promise<{ ok: true; removed: number }> {
  return pushRequest<{ ok: true; removed: number }>('/api/me/push-subscriptions/unsubscribe', {
    method: 'POST',
    body: { endpoint },
  });
}

export async function updateMyNotificationPrefs(
  patch: Partial<NotificationPrefs>,
): Promise<{ ok: true; notificationPrefs: NotificationPrefs }> {
  const data = await pushRequest<Record<string, unknown>>('/api/me/notification-prefs', {
    method: 'PATCH',
    body: patch,
  });
  return {
    ok: true,
    notificationPrefs: normalizePrefs(data.notificationPrefs),
  };
}

export async function sendMyTestPush(): Promise<PushTestResponse> {
  const data = await pushRequest<Record<string, unknown>>('/api/me/push/test', {
    method: 'POST',
  });
  return {
    ok: Boolean(data.ok),
    sent: Number(data.sent || 0),
    failed: Number(data.failed || 0),
    pruned: Number(data.pruned || 0),
    total: Number(data.total || 0),
  };
}
