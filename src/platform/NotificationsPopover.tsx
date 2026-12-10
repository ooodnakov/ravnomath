import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { Popover } from '@base-ui/react/popover';
import { formatDateTime } from '../format';
import { MathText } from '../math/MathText';
import { fetchNotifications, markNotificationsRead } from './studentApi';
import type { NotificationItem } from './studentTypes';

export interface NotificationsPopoverProps {
  unreadCount: number;
  onUnreadChange: (count: number) => void;
  onNavigate: (to: string) => void;
}

function normalizeNotificationLink(link: string | null): string | null {
  if (!link || !link.startsWith('/')) return null;
  if (link.startsWith('/assignments/')) {
    return link.replace('/assignments/', '/assignment/');
  }
  if (link.startsWith('/submissions/')) {
    return link.replace('/submissions/', '/submission/');
  }
  return link;
}

export function NotificationsPopover({
  unreadCount,
  onUnreadChange,
  onNavigate,
}: NotificationsPopoverProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [markingAll, setMarkingAll] = useState(false);
  const loadAbortRef = useRef<AbortController | null>(null);

  const loadNotifications = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchNotifications(false, controller.signal);
      if (controller.signal.aborted) return;
      setItems(res.notifications);
      onUnreadChange(res.unreadCount);
    } catch (err: unknown) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      setError('Не получилось загрузить уведомления.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [onUnreadChange]);

  useEffect(() => {
    if (!open) {
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      return;
    }
    void loadNotifications();
    return () => {
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, [open, loadNotifications]);

  const handleMarkAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const res = await markNotificationsRead({ all: true });
      const nowIso = new Date().toISOString();
      setItems((prev) => prev.map((item) => ({ ...item, readAt: item.readAt ?? nowIso })));
      onUnreadChange(res.unreadCount);
    } catch {
      setError('Не получилось отметить уведомления.');
    } finally {
      setMarkingAll(false);
    }
  };

  const handleItemClick = async (item: NotificationItem) => {
    if (!item.readAt) {
      try {
        const res = await markNotificationsRead({ id: item.id });
        setItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id ? { ...entry, readAt: new Date().toISOString() } : entry,
          ),
        );
        onUnreadChange(res.unreadCount);
      } catch {
        // Proceed with navigation even if marking read transiently failed.
      }
    }
    const target = normalizeNotificationLink(item.link);
    setOpen(false);
    if (target) onNavigate(target);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        className="wb-icon-btn notif-trigger"
        aria-label={
          unreadCount > 0 ? `Уведомления, непрочитанных: ${unreadCount}` : 'Уведомления'
        }
        title="Уведомления"
      >
        <Bell size={18} aria-hidden="true" />
        {unreadCount > 0 ? (
          <span className="notif-badge num" aria-hidden="true">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        ) : null}
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={8} className="notif-positioner">
          <Popover.Popup className="notif-popup">
            <div className="notif-head">
              <Popover.Title className="notif-title">Уведомления</Popover.Title>
              {unreadCount > 0 ? (
                <button
                  type="button"
                  className="notif-mark-all"
                  disabled={markingAll}
                  onClick={() => void handleMarkAllRead()}
                >
                  <CheckCheck size={15} aria-hidden="true" />
                  <span>Прочитать все</span>
                </button>
              ) : null}
            </div>

            <div className="notif-body">
              {loading && items.length === 0 ? (
                <p className="notif-empty meta" role="status" aria-live="polite">
                  Загружаем…
                </p>
              ) : error ? (
                <div className="notif-empty">
                  <p className="field__error">{error}</p>
                  <button
                    type="button"
                    className="wb-inline-retry"
                    onClick={() => void loadNotifications()}
                  >
                    Повторить
                  </button>
                </div>
              ) : items.length === 0 ? (
                <p className="notif-empty meta">Новых уведомлений нет</p>
              ) : (
                <ul className="notif-list">
                  {items.map((item) => {
                    const unread = !item.readAt;
                    return (
                      <li key={item.id} className="notif-item" data-unread={unread || undefined}>
                        <button
                          type="button"
                          className="notif-row"
                          onClick={() => void handleItemClick(item)}
                        >
                          <span className="notif-row__dot-slot" aria-hidden="true">
                            {unread ? <span className="notif-row__dot" /> : null}
                          </span>
                          <span className="notif-row__content">
                            <MathText text={item.title} className="notif-row__title" />
                            {item.body ? (
                              <MathText text={item.body} className="notif-row__body" />
                            ) : null}
                            <span className="notif-row__time meta num">
                              {formatDateTime(item.createdAt)}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
