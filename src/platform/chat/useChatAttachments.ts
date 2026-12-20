import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_BYTES,
  MAX_PENDING_FILES,
  MAX_TOTAL_FILE_BYTES,
} from './chatFormat';
import type { PendingFileItem } from './chatFormat';

interface UseChatAttachmentsOptions {
  activeTargetKey: string | null;
  isEditing: boolean;
  onError: (message: string) => void;
}

export function useChatAttachments({
  activeTargetKey,
  isEditing,
  onError,
}: UseChatAttachmentsOptions) {
  const [pendingFiles, setPendingFiles] = useState<PendingFileItem[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const pendingFilesRef = useRef<PendingFileItem[]>([]);
  pendingFilesRef.current = pendingFiles;

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const clearPendingFiles = useCallback(() => {
    const current = pendingFilesRef.current;
    if (current.length === 0) return;
    pendingFilesRef.current = [];
    for (const item of current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setPendingFiles([]);
  }, []);

  useEffect(() => {
    return () => {
      for (const item of pendingFilesRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const addFilesToPending = useCallback((incoming: File[]) => {
    if (incoming.length === 0) return;
    const prev = pendingFilesRef.current;
    const added: PendingFileItem[] = [];
    let totalBytes = prev.reduce((sum, item) => sum + item.file.size, 0);
    let errorMsg = '';

    for (const file of incoming) {
      if (prev.length + added.length >= MAX_PENDING_FILES) {
        errorMsg = `К одному сообщению можно прикрепить не более ${MAX_PENDING_FILES} файлов.`;
        break;
      }
      if (file.size > MAX_FILE_BYTES) {
        errorMsg = `Файл «${file.name}» больше 15 МБ.`;
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_FILE_BYTES) {
        errorMsg = 'Общий размер файлов в одном сообщении не должен превышать 20 МБ.';
        continue;
      }
      const mime = file.type.toLowerCase();
      if (mime && !ALLOWED_MIME_TYPES.has(mime)) {
        errorMsg = 'Допускаются только изображения JPEG, PNG, WebP или PDF.';
        continue;
      }
      const previewUrl = mime.startsWith('image/') ? URL.createObjectURL(file) : null;
      totalBytes += file.size;
      added.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl,
      });
    }

    onErrorRef.current(errorMsg);
    if (added.length > 0) {
      const next = [...prev, ...added];
      pendingFilesRef.current = next;
      setPendingFiles(next);
    }
  }, []);

  const removePendingFile = useCallback((id: string) => {
    const prev = pendingFilesRef.current;
    const target = prev.find((item) => item.id === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    const next = prev.filter((item) => item.id !== id);
    pendingFilesRef.current = next;
    setPendingFiles(next);
  }, []);

  const handleStageDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (isEditing || !activeTargetKey) return;
    if (Array.from(event.dataTransfer.types).includes('Files')) {
      event.preventDefault();
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const handleStageDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDraggingFiles(false);
    }
  };

  const handleStageDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFiles(false);
    if (isEditing || !activeTargetKey) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      addFilesToPending(files);
    }
  };

  return {
    pendingFiles,
    isDraggingFiles,
    addFilesToPending,
    removePendingFile,
    clearPendingFiles,
    handleStageDragOver,
    handleStageDragLeave,
    handleStageDrop,
  };
}
