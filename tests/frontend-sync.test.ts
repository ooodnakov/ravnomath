import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlatformHomework } from '../src/platform/studentTypes.ts';

class MemoryStorage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }

  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }

  removeItem(k: string): void {
    this.map.delete(k);
  }

  clear(): void {
    this.map.clear();
  }
}

describe('Frontend draft isolation, clear-timestamp sync, review versioning, and upload guard', () => {
  const g = globalThis as Record<string, unknown>;
  const prevLocalStorage = g.localStorage;
  const prevWindow = g.window;
  const prevCustomEvent = g.CustomEvent;
  let storage: MemoryStorage;
  let dispatchedEvents: Array<{ type: string; detail: unknown }>;

  beforeEach(() => {
    storage = new MemoryStorage();
    dispatchedEvents = [];
    g.localStorage = storage;
    g.CustomEvent = class MockCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
    g.window = {
      localStorage: storage,
      dispatchEvent: (evt: { type: string; detail?: unknown }) => {
        dispatchedEvents.push({ type: evt.type, detail: evt.detail });
        return true;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  });

  afterEach(() => {
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevCustomEvent === undefined) delete g.CustomEvent;
    else g.CustomEvent = prevCustomEvent;
  });

  test('scopes public homework draft keys by userId and isolates guest mode', async () => {
    const ds = await import('../src/student/draftStorage.ts');

    expect(ds.draftKey('hw-1')).toBe('hw-guest:hw-1');
    expect(ds.draftKey('hw-1', null)).toBe('hw-guest:hw-1');
    expect(ds.draftKey('hw-1', '')).toBe('hw-guest:hw-1');
    expect(ds.draftKey('hw-1', 'user-a')).toBe('hw-u:user-a:hw-1');
    expect(ds.draftKey('hw-1', 'user-b')).toBe('hw-u:user-b:hw-1');
    expect(ds.draftKey('hw-1', 'guest')).toBe('hw-u:guest:hw-1');

    // Legacy unscoped draft from before the fix must never leak into user or guest scopes.
    storage.setItem(
      'hw-hw-1',
      JSON.stringify({ answers: { q1: 'leaked' }, updatedAt: '2026-12-10T01:00:00.000Z' }),
    );
    expect(ds.hasHomeworkDraft('hw-1')).toBe(false);
    expect(ds.hasHomeworkDraft('hw-1', 'user-a')).toBe(false);

    // User A saves a draft -> only User A sees it; User B and guest stay isolated.
    ds.saveDraft(
      'hw-1',
      { answers: { q1: '42' }, selfChecks: { q1: 'alone' }, hintsOpened: [], skipped: [] },
      'user-a',
    );
    expect(ds.hasHomeworkDraft('hw-1', 'user-a')).toBe(true);
    expect(ds.hasHomeworkDraft('hw-1', 'user-b')).toBe(false);
    expect(ds.hasHomeworkDraft('hw-1', null)).toBe(false);
    expect(ds.readDraft('hw-1', 'user-a').answers.q1).toBe('42');
    expect(ds.readDraft('hw-1', 'user-b').answers).toEqual({});
    expect(ds.readDraft('hw-1', null).answers).toEqual({});

    // Guest saves a different answer -> only guest sees it.
    ds.saveDraft(
      'hw-1',
      { answers: { q1: 'guest-ans' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      null,
    );
    expect(ds.hasHomeworkDraft('hw-1', null)).toBe(true);
    expect(ds.readDraft('hw-1', null).answers.q1).toBe('guest-ans');
    expect(ds.readDraft('hw-1', 'user-a').answers.q1).toBe('42');
    expect(ds.readDraft('hw-1', 'user-b').answers).toEqual({});
  });

  test('ExerciseSheet scope resolver and SSR render isolate user and guest drafts', async () => {
    const ds = await import('../src/student/draftStorage.ts');
    const { ExerciseSheet, resolveExerciseDraftScope } = await import('../src/student/StudentApp.tsx');

    // Authenticated public homework without resolved userId must wait instead of touching guest storage.
    expect(
      resolveExerciseDraftScope({ isAuthenticated: true, userId: undefined }),
    ).toEqual({ scope: null, ready: false });
    expect(
      resolveExerciseDraftScope({ isAuthenticated: false, userId: undefined }),
    ).toEqual({ scope: null, ready: true });
    expect(
      resolveExerciseDraftScope({ isAuthenticated: true, userId: 'user-a' }),
    ).toEqual({ scope: 'user-a', ready: true });

    ds.saveDraft(
      'hw-public',
      { answers: { q1: 'alpha-only' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      'user-a',
    );
    ds.saveDraft(
      'hw-public',
      { answers: { q1: 'guest-only' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      null,
    );

    const homework: PlatformHomework = {
      id: 'hw-public',
      title: 'Пробная работа',
      description: 'Описание',
      createdAt: '2026-12-10T00:00:00.000Z',
      questions: [
        {
          id: 'q1',
          type: 'open',
          prompt: 'Сколько будет 2 + 2',
        },
      ],
    };

    const htmlUserA = renderToStaticMarkup(
      React.createElement(ExerciseSheet, {
        homework,
        onBack: () => {},
        embedded: true,
        isAuthenticated: true,
        userId: 'user-a',
      }),
    );
    const htmlUserB = renderToStaticMarkup(
      React.createElement(ExerciseSheet, {
        homework,
        onBack: () => {},
        embedded: true,
        isAuthenticated: true,
        userId: 'user-b',
      }),
    );
    const htmlGuest = renderToStaticMarkup(
      React.createElement(ExerciseSheet, {
        homework,
        onBack: () => {},
        embedded: true,
        isAuthenticated: false,
        userId: null,
      }),
    );

    expect(htmlUserA).toContain('alpha-only');
    expect(htmlUserB).not.toContain('alpha-only');
    expect(htmlUserB).not.toContain('guest-only');
    expect(htmlGuest).toContain('guest-only');
    expect(htmlGuest).not.toContain('alpha-only');
  });

  test('assignment draft sync respects clearedAt tombstone against older server or local drafts', async () => {
    const ds = await import('../src/student/draftStorage.ts');
    const sid = 'asgn-42';
    const uid = 'student-1';

    // 1. Local clear at T2 prevents older non-empty server draft from T1 resurrecting.
    ds.saveDraft(
      sid,
      { answers: { q1: 'old' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      uid,
    );
    ds.clearDraft(sid, uid, '2026-12-10T10:05:00.000Z');
    const metaAfterClear = ds.readDraftWithMeta(sid, uid);
    expect(ds.isDraftEmpty(metaAfterClear.draft)).toBe(true);
    expect(metaAfterClear.clearedAt).toBe('2026-12-10T10:05:00.000Z');
    expect(ds.hasHomeworkDraft(sid, uid)).toBe(false);

    const fromOlderServer = ds.resolveInitialDraft(
      sid,
      { answers: { q1: 'stale-server' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      null,
      '2026-12-10T10:00:00.000Z',
      uid,
    );
    expect(ds.isDraftEmpty(fromOlderServer.draft)).toBe(true);

    // 2. A strictly newer server draft (T3 > T2) wins over the earlier local clear.
    const fromNewerServer = ds.resolveInitialDraft(
      sid,
      { answers: { q1: 'fresh-server' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      null,
      '2026-12-10T10:10:00.000Z',
      uid,
    );
    expect(fromNewerServer.draft.answers.q1).toBe('fresh-server');

    // 3. Explicit empty server draft saved after an older local draft clears local without resurrecting.
    storage.setItem(
      ds.draftKey(sid, uid),
      JSON.stringify({
        answers: { q1: 'stale-local' },
        selfChecks: {},
        hintsOpened: [],
        skipped: [],
        updatedAt: '2026-12-10T11:00:00.000Z',
      }),
    );
    const clearedOnServer = ds.resolveInitialDraft(
      sid,
      { answers: {}, selfChecks: {}, hintsOpened: [], skipped: [] },
      null,
      '2026-12-10T11:05:00.000Z',
      uid,
    );
    expect(ds.isDraftEmpty(clearedOnServer.draft)).toBe(true);
    expect(clearedOnServer.shouldClearLocal).toBe(true);

    // 4. Local edit strictly newer than server empty clear survives.
    storage.setItem(
      ds.draftKey(sid, uid),
      JSON.stringify({
        answers: { q1: 'newer-local' },
        selfChecks: {},
        hintsOpened: [],
        skipped: [],
        updatedAt: '2026-12-10T11:10:00.000Z',
      }),
    );
    const localNewerThanServerClear = ds.resolveInitialDraft(
      sid,
      { answers: {}, selfChecks: {}, hintsOpened: [], skipped: [] },
      null,
      '2026-12-10T11:05:00.000Z',
      uid,
    );
    expect(localNewerThanServerClear.draft.answers.q1).toBe('newer-local');
    expect(localNewerThanServerClear.shouldClearLocal).toBe(false);

    // 5. Saving an empty draft via saveDraft records a tombstone, and saving non-empty clears it.
    ds.saveDraft(sid, ds.emptyDraft(), uid);
    expect(ds.readDraftWithMeta(sid, uid).clearedAt).not.toBeNull();
    ds.saveDraft(
      sid,
      { answers: { q1: 'restored-by-user' }, selfChecks: {}, hintsOpened: [], skipped: [] },
      uid,
    );
    expect(ds.readDraftWithMeta(sid, uid).clearedAt).toBeNull();
    expect(ds.hasHomeworkDraft(sid, uid)).toBe(true);
    expect(dispatchedEvents.some((e) => e.type === ds.DRAFT_CHANGE_EVENT)).toBe(true);
  });

  test('SplitReviewWorkbench save guard rejects cross-submission and stale revision responses', async () => {
    const { evaluateReviewSaveResponse } = await import('../src/teacher/SplitReviewWorkbench.tsx');

    // Matching submission, epoch, and latest draft revision -> applies to both detail and draft.
    expect(
      evaluateReviewSaveResponse(
        { submissionId: 'sub-1', epoch: 1, questionId: 'q1', revision: 2 },
        { submissionId: 'sub-1', epoch: 1, draftRevision: 2, appliedDetailRevision: 1 },
      ),
    ).toEqual({
      matchesSubmission: true,
      applyToDetail: true,
      applyToDraft: true,
    });

    // Newer local edit (draftRevision = 3) occurred while revision 2 save was in flight:
    // server review can update detail, but local dirty draft must NOT be clobbered.
    expect(
      evaluateReviewSaveResponse(
        { submissionId: 'sub-1', epoch: 1, questionId: 'q1', revision: 2 },
        { submissionId: 'sub-1', epoch: 1, draftRevision: 3, appliedDetailRevision: 1 },
      ),
    ).toEqual({
      matchesSubmission: true,
      applyToDetail: true,
      applyToDraft: false,
    });

    // Out-of-order response: revision 3 already applied to detail -> late revision 2 updates nothing.
    expect(
      evaluateReviewSaveResponse(
        { submissionId: 'sub-1', epoch: 1, questionId: 'q1', revision: 2 },
        { submissionId: 'sub-1', epoch: 1, draftRevision: 3, appliedDetailRevision: 3 },
      ),
    ).toEqual({
      matchesSubmission: true,
      applyToDetail: false,
      applyToDraft: false,
    });

    // Teacher switched to sub-2 -> sub-1 response is completely rejected.
    expect(
      evaluateReviewSaveResponse(
        { submissionId: 'sub-1', epoch: 1, questionId: 'q1', revision: 2 },
        { submissionId: 'sub-2', epoch: 2, draftRevision: 0, appliedDetailRevision: -1 },
      ),
    ).toEqual({
      matchesSubmission: false,
      applyToDetail: false,
      applyToDraft: false,
    });

    // Teacher switched sub-1 -> sub-2 -> sub-1 (epoch bumped to 3) -> old epoch 1 response is rejected.
    expect(
      evaluateReviewSaveResponse(
        { submissionId: 'sub-1', epoch: 1, questionId: 'q1', revision: 2 },
        { submissionId: 'sub-1', epoch: 3, draftRevision: 0, appliedDetailRevision: -1 },
      ),
    ).toEqual({
      matchesSubmission: false,
      applyToDetail: false,
      applyToDraft: false,
    });
  });

  test('StudentApp blocks submission while attachment uploads are in flight', async () => {
    const { isHomeworkSubmitBlocked } = await import('../src/student/StudentApp.tsx');

    expect(
      isHomeworkSubmitBlocked({
        sending: false,
        attemptsExhausted: false,
        uploadingAttachments: true,
      }),
    ).toBe(true);
    expect(
      isHomeworkSubmitBlocked({
        sending: true,
        attemptsExhausted: false,
        uploadingAttachments: false,
      }),
    ).toBe(true);
    expect(
      isHomeworkSubmitBlocked({
        sending: false,
        attemptsExhausted: true,
        uploadingAttachments: false,
      }),
    ).toBe(true);
    expect(
      isHomeworkSubmitBlocked({
        sending: false,
        attemptsExhausted: false,
        uploadingAttachments: false,
      }),
    ).toBe(false);
  });
});
