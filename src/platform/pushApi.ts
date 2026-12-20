import { ApiError, asArray, asBoolean, asRecord, asString, httpJson } from '../http';

export { ApiError };

export interface NotificationPrefs {
  review: boolean;
  assignments: boolean;
  reminders: boolean;
  messages: boolean;
  submissions: boolean;
  students: boolean;
}

export type NotificationPrefKey = keyof NotificationPrefs;
export type NotificationCategory = NotificationPrefKey;

export const DEFAULT_NOTIFICATION_PREFS: Readonly<NotificationPrefs> = {
  review: true,
  assignments: true,
  reminders: true,
  messages: true,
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

const PUSH_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  403: 'Нет доступа к этому разделу.',
};

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function pushRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return httpJson<T>(path, {
    ...options,
    statusMessages: PUSH_STATUS_MESSAGES,
  });
}

function normalizePrefs(raw: unknown): NotificationPrefs {
  const rec = asRecord(raw);
  return {
    review: asBoolean(rec.review, DEFAULT_NOTIFICATION_PREFS.review),
    assignments: asBoolean(rec.assignments, DEFAULT_NOTIFICATION_PREFS.assignments),
    reminders: asBoolean(rec.reminders, DEFAULT_NOTIFICATION_PREFS.reminders),
    messages: asBoolean(rec.messages, DEFAULT_NOTIFICATION_PREFS.messages),
    submissions: asBoolean(rec.submissions, DEFAULT_NOTIFICATION_PREFS.submissions),
    students: asBoolean(rec.students, DEFAULT_NOTIFICATION_PREFS.students),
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
  const rawSubs = asArray(data.subscriptions);
  const subscriptions: PushSubscriptionSummary[] = rawSubs.map((item) => {
    const r = asRecord(item);
    return {
      id: asString(r.id),
      endpointHost: asString(r.endpointHost),
      userAgent: asString(r.userAgent),
      createdAt: asString(r.createdAt),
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
