import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatTarget } from './chatFormat';
import { parseChatWsEvent } from './chatWsProtocol';
import type { ChatWsEvent } from './chatWsProtocol';

export { parseChatWsEvent };
export type { ChatWsEvent };

const BACKOFF_MS = [1000, 2000, 5000, 15000] as const;
const MAX_SILENT_RETRIES = 5;
const TYPING_THROTTLE_MS = 3000;

export interface UseChatWsOptions {
  enabled: boolean;
  activeTarget: ChatTarget | null;
  isThreadVisible: boolean;
  onEvent: (event: ChatWsEvent) => void;
}

export function useChatWs({
  enabled,
  activeTarget,
  isThreadVisible,
  onEvent,
}: UseChatWsOptions) {
  const [connected, setConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const activeTargetRef = useRef(activeTarget);
  activeTargetRef.current = activeTarget;

  const isThreadVisibleRef = useRef(isThreadVisible);
  isThreadVisibleRef.current = isThreadVisible;

  const lastTypingSentRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const retriesRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);

  const sendRaw = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const syncFocusState = useCallback(() => {
    const target = activeTargetRef.current;
    const docVisible =
      typeof document === 'undefined' || document.visibilityState === 'visible';
    if (target && isThreadVisibleRef.current && docVisible) {
      sendRaw({ type: 'focus', scope: target.scope, id: target.id });
    } else {
      sendRaw({ type: 'blur' });
    }
  }, [sendRaw]);

  const sendTyping = useCallback(
    (target: ChatTarget) => {
      const key = `${target.scope}:${target.id}`;
      const now = Date.now();
      if (
        lastTypingSentRef.current.key === key &&
        now - lastTypingSentRef.current.at < TYPING_THROTTLE_MS
      ) {
        return;
      }
      if (sendRaw({ type: 'typing', scope: target.scope, id: target.id })) {
        lastTypingSentRef.current = { key, at: now };
      }
    },
    [sendRaw],
  );

  // Manage WebSocket lifecycle & reconnect with exponential backoff.
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      setConnected(false);
      return;
    }

    let disposed = false;
    retriesRef.current = 0;

    const clearTimer = () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const connect = () => {
      if (disposed) return;
      clearTimer();

      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${wsProto}//${window.location.host}/api/chat/ws`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        retriesRef.current = 0;
        setConnected(true);
        syncFocusState();
      };

      ws.onmessage = (msgEvent) => {
        if (disposed || wsRef.current !== ws) return;
        if (typeof msgEvent.data !== 'string') return;
        try {
          const parsed: unknown = JSON.parse(msgEvent.data);
          const event = parseChatWsEvent(parsed);
          if (event) {
            onEventRef.current(event);
          }
        } catch {
          // Ignore malformed frames.
        }
      };

      ws.onerror = () => {
        // Silent; onclose handles fallback/reconnect.
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (disposed) return;
        setConnected(false);
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      if (retriesRef.current >= MAX_SILENT_RETRIES) {
        return;
      }
      const delay = BACKOFF_MS[Math.min(retriesRef.current, BACKOFF_MS.length - 1)];
      retriesRef.current += 1;
      clearTimer();
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, delay);
    };

    const handleVisibility = () => {
      syncFocusState();
      if (
        document.visibilityState === 'visible' &&
        !wsRef.current &&
        retriesRef.current >= MAX_SILENT_RETRIES
      ) {
        retriesRef.current = 0;
        connect();
      }
    };

    const handleOnline = () => {
      if (!wsRef.current) {
        retriesRef.current = 0;
        connect();
      }
    };

    connect();
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'blur' }));
          }
          ws.close();
        } catch {
          // Ignore close errors.
        }
      }
      setConnected(false);
    };
  }, [enabled, syncFocusState]);

  // Update focus/blur whenever active conversation or visibility pane changes.
  useEffect(() => {
    if (!connected) return;
    syncFocusState();
  }, [connected, activeTarget?.scope, activeTarget?.id, isThreadVisible, syncFocusState]);

  return {
    connected,
    sendTyping,
    syncFocusState,
  };
}
