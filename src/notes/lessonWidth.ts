export const LESSON_WIDTH_STORAGE_KEY = 'anymath.lesson.articleWidth';

export const MIN_LESSON_WIDTH = 600;
export const DEFAULT_LESSON_WIDTH = 720;
export const MAX_LESSON_WIDTH = 1280;

/** Minimum horizontal canvas margin preserved on each side of the article on desktop. */
export const LESSON_HORIZONTAL_GUTTER = 24;

/** Minimum adjustable range (px) required before exposing edge drag handles. */
export const LESSON_RESIZE_MIN_RANGE = 40;

/**
 * Minimum symmetric side margin (px) required on each side of the centered article
 * so the sticky left TOC rail fits cleanly without overlapping the reading column.
 */
export const TOC_RAIL_MIN_SIDE_SPACE = 208;

export const KEYBOARD_RESIZE_STEP = 24;

export type ResizeSide = 'left' | 'right';
export type TocPlacement = 'rail' | 'compact';

export interface LessonWidthBounds {
  min: number;
  max: number;
  canResize: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface KeyboardResizeResult {
  width: number;
  reset: boolean;
}

export function clampPreferredLessonWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_LESSON_WIDTH;
  return Math.round(Math.min(MAX_LESSON_WIDTH, Math.max(MIN_LESSON_WIDTH, width)));
}

export function getLessonWidthBounds(containerWidth: number | null): LessonWidthBounds {
  if (containerWidth === null || !Number.isFinite(containerWidth) || containerWidth <= 0) {
    return {
      min: MIN_LESSON_WIDTH,
      max: MAX_LESSON_WIDTH,
      canResize: false,
    };
  }

  const availableMax = Math.floor(
    Math.min(MAX_LESSON_WIDTH, containerWidth - LESSON_HORIZONTAL_GUTTER * 2),
  );

  if (availableMax < MIN_LESSON_WIDTH + LESSON_RESIZE_MIN_RANGE) {
    return {
      min: MIN_LESSON_WIDTH,
      max: Math.max(0, availableMax),
      canResize: false,
    };
  }

  return {
    min: MIN_LESSON_WIDTH,
    max: availableMax,
    canResize: true,
  };
}

export function resolveEffectiveLessonWidth(
  preferredWidth: number,
  containerWidth: number | null,
): number {
  const clampedPref = clampPreferredLessonWidth(preferredWidth);
  if (containerWidth === null || !Number.isFinite(containerWidth) || containerWidth <= 0) {
    return clampedPref;
  }

  const maxFit = Math.floor(
    Math.min(MAX_LESSON_WIDTH, Math.max(0, containerWidth - LESSON_HORIZONTAL_GUTTER * 2)),
  );

  if (maxFit <= 0) return clampedPref;
  if (maxFit < MIN_LESSON_WIDTH) return maxFit;
  return Math.min(maxFit, Math.max(MIN_LESSON_WIDTH, clampedPref));
}

export function computeDraggedLessonWidth(
  startWidth: number,
  startX: number,
  clientX: number,
  side: ResizeSide,
  containerWidth: number | null,
): number {
  const direction = side === 'right' ? 1 : -1;
  const delta = direction * 2 * (clientX - startX);
  const rawNext = Math.round(startWidth + delta);
  const bounds = getLessonWidthBounds(containerWidth);
  const upper = bounds.max >= bounds.min ? bounds.max : MAX_LESSON_WIDTH;
  return Math.min(upper, Math.max(bounds.min, rawNext));
}

export function computeKeyboardLessonWidth(
  currentWidth: number,
  key: string,
  side: ResizeSide,
  containerWidth: number | null,
): KeyboardResizeResult | null {
  const bounds = getLessonWidthBounds(containerWidth);
  const upper = bounds.max >= bounds.min ? bounds.max : MAX_LESSON_WIDTH;

  if (key === 'Home' || key === '0') {
    return {
      width: Math.min(upper, Math.max(bounds.min, DEFAULT_LESSON_WIDTH)),
      reset: true,
    };
  }

  if (key === 'End') {
    return {
      width: upper,
      reset: false,
    };
  }

  if (key === 'ArrowRight' || key === 'ArrowLeft') {
    const sideSign = side === 'right' ? 1 : -1;
    const keySign = key === 'ArrowRight' ? 1 : -1;
    const next = Math.round(currentWidth + sideSign * keySign * KEYBOARD_RESIZE_STEP);
    return {
      width: Math.min(upper, Math.max(bounds.min, next)),
      reset: false,
    };
  }

  return null;
}

export function resolveTocPlacement(
  containerWidth: number | null,
  effectiveWidth: number,
  isNarrowViewport: boolean,
): TocPlacement {
  if (isNarrowViewport) return 'compact';
  if (containerWidth === null || !Number.isFinite(containerWidth) || containerWidth <= 0) {
    return 'compact';
  }
  const sideSpace = (containerWidth - effectiveWidth) / 2;
  return sideSpace >= TOC_RAIL_MIN_SIDE_SPACE ? 'rail' : 'compact';
}

function getDefaultStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

export function readSavedLessonWidth(storage?: StorageLike | null): number {
  try {
    const target = storage === undefined ? getDefaultStorage() : storage;
    if (!target) return DEFAULT_LESSON_WIDTH;
    const raw = target.getItem(LESSON_WIDTH_STORAGE_KEY);
    if (raw === null || raw.trim() === '') return DEFAULT_LESSON_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_LESSON_WIDTH;
    return clampPreferredLessonWidth(parsed);
  } catch {
    return DEFAULT_LESSON_WIDTH;
  }
}

export function writeSavedLessonWidth(width: number, storage?: StorageLike | null): boolean {
  try {
    const target = storage === undefined ? getDefaultStorage() : storage;
    if (!target) return false;
    target.setItem(LESSON_WIDTH_STORAGE_KEY, String(clampPreferredLessonWidth(width)));
    return true;
  } catch {
    return false;
  }
}

export function clearSavedLessonWidth(storage?: StorageLike | null): boolean {
  try {
    const target = storage === undefined ? getDefaultStorage() : storage;
    if (!target) return false;
    if (typeof target.removeItem === 'function') {
      target.removeItem(LESSON_WIDTH_STORAGE_KEY);
    } else {
      target.setItem(LESSON_WIDTH_STORAGE_KEY, String(DEFAULT_LESSON_WIDTH));
    }
    return true;
  } catch {
    return false;
  }
}
