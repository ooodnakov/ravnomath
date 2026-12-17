import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlatformUser } from '../studentTypes';

export const ROLE_LABELS: Record<PlatformUser['role'], string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

export interface ProfileNotice {
  tone: 'ok' | 'error';
  text: string;
}

export type CopyToClipboardFn = (
  key: string,
  value: string,
  onError?: (message: string) => void,
) => Promise<void>;

export function useCopyFeedback() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const copyToClipboard: CopyToClipboardFn = useCallback(async (key, value, onError) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 2200);
    } catch {
      const message = 'Не получилось скопировать в буфер обмена. Выделите текст вручную.';
      onError?.(message);
    }
  }, []);

  return { copiedKey, copyToClipboard };
}
