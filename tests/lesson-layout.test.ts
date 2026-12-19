import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LESSON_WIDTH,
  KEYBOARD_RESIZE_STEP,
  LESSON_HORIZONTAL_GUTTER,
  LESSON_WIDTH_STORAGE_KEY,
  MAX_LESSON_WIDTH,
  MIN_LESSON_WIDTH,
  TOC_RAIL_MIN_SIDE_SPACE,
  clampPreferredLessonWidth,
  clearSavedLessonWidth,
  computeDraggedLessonWidth,
  computeKeyboardLessonWidth,
  getLessonWidthBounds,
  readSavedLessonWidth,
  resolveEffectiveLessonWidth,
  resolveTocPlacement,
  writeSavedLessonWidth,
} from '../src/notes/lessonWidth.ts';
import type { StorageLike } from '../src/notes/lessonWidth.ts';

const ROOT = path.resolve(import.meta.dir, '..');

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

describe('lesson reader centered resizable layout math', () => {
  test('clamps preferred width cleanly to [MIN_LESSON_WIDTH, MAX_LESSON_WIDTH]', () => {
    expect(clampPreferredLessonWidth(DEFAULT_LESSON_WIDTH)).toBe(DEFAULT_LESSON_WIDTH);
    expect(clampPreferredLessonWidth(420)).toBe(MIN_LESSON_WIDTH);
    expect(clampPreferredLessonWidth(1800)).toBe(MAX_LESSON_WIDTH);
    expect(clampPreferredLessonWidth(812.6)).toBe(813);
    expect(clampPreferredLessonWidth(Number.NaN)).toBe(DEFAULT_LESSON_WIDTH);
    expect(clampPreferredLessonWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_LESSON_WIDTH);
  });

  test('computes resize bounds across desktop, split-view, and mobile widths', () => {
    // 1920x1080 workspace with 268px sidebar (~1645px pane)
    expect(getLessonWidthBounds(1645)).toEqual({
      min: MIN_LESSON_WIDTH,
      max: MAX_LESSON_WIDTH,
      canResize: true,
    });

    // 1440x900 workspace with 268px sidebar (~1165px pane)
    expect(getLessonWidthBounds(1165)).toEqual({
      min: MIN_LESSON_WIDTH,
      max: 1165 - LESSON_HORIZONTAL_GUTTER * 2,
      canResize: true,
    });

    // Split-view ~700px pane
    expect(getLessonWidthBounds(700)).toEqual({
      min: MIN_LESSON_WIDTH,
      max: 700 - LESSON_HORIZONTAL_GUTTER * 2,
      canResize: true,
    });

    // Narrow split-view 580px pane and mobile 390px: handles disabled
    expect(getLessonWidthBounds(580).canResize).toBe(false);
    expect(getLessonWidthBounds(390).canResize).toBe(false);
    expect(getLessonWidthBounds(null).canResize).toBe(false);
  });

  test('resolves effective width without losing preferred width on temporary shrink', () => {
    const chosen = 980;
    expect(resolveEffectiveLessonWidth(chosen, 1645)).toBe(980);
    expect(resolveEffectiveLessonWidth(chosen, 1165)).toBe(980);
    // Clamps cleanly in ~700px split-view pane
    expect(resolveEffectiveLessonWidth(chosen, 700)).toBe(700 - LESSON_HORIZONTAL_GUTTER * 2);
    // Narrow 580px split pane never overflows container
    expect(resolveEffectiveLessonWidth(chosen, 580)).toBe(580 - LESSON_HORIZONTAL_GUTTER * 2);
    // Restores full preferred width when returning to wide pane
    expect(resolveEffectiveLessonWidth(chosen, 1645)).toBe(980);
  });

  test('computes symmetric 2x drag deltas for both left and right edges', () => {
    // Dragging right edge outward by +60px widens by +120px (60px each side, keeping center fixed)
    expect(computeDraggedLessonWidth(720, 1000, 1060, 'right', 1645)).toBe(840);
    // Dragging right edge inward by -40px narrows by -80px
    expect(computeDraggedLessonWidth(720, 1000, 960, 'right', 1645)).toBe(640);

    // Dragging left edge outward (left) by -60px widens by +120px
    expect(computeDraggedLessonWidth(720, 400, 340, 'left', 1645)).toBe(840);
    // Dragging left edge inward (right) by +40px narrows by -80px
    expect(computeDraggedLessonWidth(720, 400, 440, 'left', 1645)).toBe(640);

    // Clamps at lower and upper bounds
    expect(computeDraggedLessonWidth(720, 1000, 500, 'right', 1645)).toBe(MIN_LESSON_WIDTH);
    expect(computeDraggedLessonWidth(720, 1000, 2000, 'right', 1645)).toBe(MAX_LESSON_WIDTH);
    expect(computeDraggedLessonWidth(720, 1000, 2000, 'right', 1165)).toBe(
      1165 - LESSON_HORIZONTAL_GUTTER * 2,
    );
  });

  test('supports keyboard resize (+/-24px), Home/0 reset, and End max', () => {
    // Right handle: ArrowRight widens, ArrowLeft narrows
    expect(computeKeyboardLessonWidth(720, 'ArrowRight', 'right', 1645)).toEqual({
      width: 720 + KEYBOARD_RESIZE_STEP,
      reset: false,
    });
    expect(computeKeyboardLessonWidth(720, 'ArrowLeft', 'right', 1645)).toEqual({
      width: 720 - KEYBOARD_RESIZE_STEP,
      reset: false,
    });

    // Left handle: ArrowLeft widens outward, ArrowRight narrows inward
    expect(computeKeyboardLessonWidth(720, 'ArrowLeft', 'left', 1645)).toEqual({
      width: 720 + KEYBOARD_RESIZE_STEP,
      reset: false,
    });
    expect(computeKeyboardLessonWidth(720, 'ArrowRight', 'left', 1645)).toEqual({
      width: 720 - KEYBOARD_RESIZE_STEP,
      reset: false,
    });

    // Home and '0' reset to default width
    expect(computeKeyboardLessonWidth(960, 'Home', 'right', 1645)).toEqual({
      width: DEFAULT_LESSON_WIDTH,
      reset: true,
    });
    expect(computeKeyboardLessonWidth(960, '0', 'left', 1645)).toEqual({
      width: DEFAULT_LESSON_WIDTH,
      reset: true,
    });

    // End jumps to max available width
    expect(computeKeyboardLessonWidth(720, 'End', 'right', 1165)).toEqual({
      width: 1165 - LESSON_HORIZONTAL_GUTTER * 2,
      reset: false,
    });

    // Unrelated keys are ignored
    expect(computeKeyboardLessonWidth(720, 'ArrowDown', 'right', 1645)).toBeNull();
    expect(computeKeyboardLessonWidth(720, 'Enter', 'left', 1645)).toBeNull();
  });

  test('switches TOC cleanly between sticky left rail and compact mode without overlap', () => {
    // 1440x900 with 268px sidebar (~1165px canvas) at default width -> left rail fits cleanly
    expect((1165 - DEFAULT_LESSON_WIDTH) / 2).toBeGreaterThanOrEqual(TOC_RAIL_MIN_SIDE_SPACE);
    expect(resolveTocPlacement(1165, DEFAULT_LESSON_WIDTH, false)).toBe('rail');

    // 1920x1080 with sidebar (~1645px canvas) -> left rail fits at default AND wide 1040px
    expect(resolveTocPlacement(1645, DEFAULT_LESSON_WIDTH, false)).toBe('rail');
    expect(resolveTocPlacement(1645, 1040, false)).toBe('rail');

    // 1440x900 when user widens article to 900px -> transitions to compact TOC (zero overlap)
    expect(resolveTocPlacement(1165, 900, false)).toBe('compact');

    // Split-view ~700px pane -> compact TOC
    expect(resolveTocPlacement(700, 652, false)).toBe('compact');

    // Mobile 390px or narrow viewport flag -> always compact TOC
    expect(resolveTocPlacement(390, 342, true)).toBe('compact');
    expect(resolveTocPlacement(1645, DEFAULT_LESSON_WIDTH, true)).toBe('compact');
  });

  test('persists width to localStorage and handles invalid/blocked storage safely', () => {
    const store = createMemoryStorage();
    expect(readSavedLessonWidth(store)).toBe(DEFAULT_LESSON_WIDTH);

    expect(writeSavedLessonWidth(912, store)).toBe(true);
    expect(store.data.get(LESSON_WIDTH_STORAGE_KEY)).toBe('912');
    expect(readSavedLessonWidth(store)).toBe(912);

    // Out-of-range stored values clamp safely on read
    store.data.set(LESSON_WIDTH_STORAGE_KEY, '9999');
    expect(readSavedLessonWidth(store)).toBe(MAX_LESSON_WIDTH);
    store.data.set(LESSON_WIDTH_STORAGE_KEY, '120');
    expect(readSavedLessonWidth(store)).toBe(MIN_LESSON_WIDTH);
    store.data.set(LESSON_WIDTH_STORAGE_KEY, 'not-a-number');
    expect(readSavedLessonWidth(store)).toBe(DEFAULT_LESSON_WIDTH);

    // Clear resets saved width
    expect(clearSavedLessonWidth(store)).toBe(true);
    expect(store.data.has(LESSON_WIDTH_STORAGE_KEY)).toBe(false);
    expect(readSavedLessonWidth(store)).toBe(DEFAULT_LESSON_WIDTH);

    // Storage throwing SecurityError / QuotaExceededError never throws
    const brokenStorage: StorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
    };
    expect(readSavedLessonWidth(brokenStorage)).toBe(DEFAULT_LESSON_WIDTH);
    expect(writeSavedLessonWidth(800, brokenStorage)).toBe(false);
    expect(clearSavedLessonWidth(brokenStorage)).toBe(false);
    expect(readSavedLessonWidth(null)).toBe(DEFAULT_LESSON_WIDTH);
    expect(writeSavedLessonWidth(800, null)).toBe(false);
  });
});

describe('lesson reader CSS and JSX layout invariants', () => {
  test('NotesApp renders symmetric centered grid, sticky left TOC rail, and accessible resize separators', () => {
    const tsx = fs.readFileSync(path.join(ROOT, 'src/notes/NotesApp.tsx'), 'utf8');

    expect(tsx).toContain('className={`note-reader-grid');
    expect(tsx).toContain('className="note-toc-rail"');
    expect(tsx).toContain('className="note-sheet-frame"');
    expect(tsx).toContain('role="separator"');
    expect(tsx).toContain('aria-orientation="vertical"');
    expect(tsx).toContain('aria-label="Изменить ширину текста урока"');
    expect(tsx).toContain('data-resize-side="left"');
    expect(tsx).toContain('data-resize-side="right"');
    expect(tsx).not.toContain('note-sheet--with-toc');
  });

  test('notes.css centers article in symmetric 3-column grid, aligns breadcrumbs, and hides resize handles on touch/mobile', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/notes/notes.css'), 'utf8');

    expect(css).toContain('.note-reader-grid');
    expect(css).toContain('minmax(16px, 1fr)');
    expect(css).toContain('--note-article-width');
    expect(css).toContain('.note-reader-grid > .note-breadcrumbs');
    expect(css).toContain('.note-reader-grid > .note-toc-rail');
    expect(css).toContain('position: sticky;');
    expect(css).toContain('.note-resize-handle--left');
    expect(css).toContain('.note-resize-handle--right');
    expect(css).toContain('cursor: col-resize;');
    expect(css).toContain('@media (max-width: 768px), (pointer: coarse)');
    expect(css).not.toContain('.note-sheet--with-toc');
  });
});
