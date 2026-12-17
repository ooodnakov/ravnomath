import { useEffect, useState } from 'react';
import { formatDate } from '../format';
import { studentRoutePath } from '../navigation';
import type { StudentRoute } from '../navigation';
import type { PlatformUser } from '../platform/studentTypes';

export const BASE_TITLE = 'Математика';
export const STORAGE_KEY = 'study-workbench-v1';
export const HOMEWORKS_ERROR = 'Не получилось загрузить домашние работы. Попробуйте ещё раз.';
export const NOTES_ERROR = 'Не получилось загрузить уроки. Попробуйте ещё раз.';
export const ASSIGNMENTS_ERROR = 'Не получилось загрузить назначенные задания. Попробуйте ещё раз.';
export const MOBILE_DRAWER_QUERY = '(max-width: 960px)';
export const DESKTOP_SPLIT_QUERY = '(min-width: 1100px)';

const SIDEBAR_WIDTH_KEY = 'anymath:sidebar-width';
export const SIDEBAR_WIDTH_DEFAULT = 268;
export const SIDEBAR_WIDTH_MIN = 256;
export const SIDEBAR_WIDTH_MAX = 420;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(width)));
}

export function readPersistedSidebarWidth(): number {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null) return SIDEBAR_WIDTH_DEFAULT;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : SIDEBAR_WIDTH_DEFAULT;
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

export function writePersistedSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(width)));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export const ROLE_LABELS: Record<PlatformUser['role'], string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

export type ItemKind = 'homework' | 'note' | 'assignment' | 'submission' | 'board';
export type ItemKey = `${ItemKind}:${string}`;
export type ActiveKey =
  | 'overview:plan'
  | 'overview:courses'
  | 'overview:profile'
  | 'overview:messages'
  | 'overview:mastery'
  | 'overview:boards'
  | 'overview:homeworks'
  | 'overview:notes'
  | ItemKey;

export interface WorkbenchTab {
  kind: ItemKind;
  id: string;
  pinned?: boolean;
  preview?: boolean;
}

export interface PersistedState {
  tabs: WorkbenchTab[];
  activeKey: ActiveKey;
  splitKey: ItemKey | null;
  sidebarCollapsed: boolean;
}

export interface ResourceState<T> {
  status: 'loading' | 'error' | 'ready';
  items: T[];
  error: string;
}

export function isItemKind(value: unknown): value is ItemKind {
  return (
    value === 'homework' ||
    value === 'note' ||
    value === 'assignment' ||
    value === 'submission' ||
    value === 'board'
  );
}

export function makeItemKey(kind: ItemKind, id: string): ItemKey {
  return `${kind}:${id}`;
}

export function parseItemKey(raw: unknown): WorkbenchTab | null {
  if (typeof raw !== 'string') return null;
  const colon = raw.indexOf(':');
  if (colon <= 0) return null;
  const kind = raw.slice(0, colon);
  const id = raw.slice(colon + 1);
  if (!isItemKind(kind) || !id) return null;
  return { kind, id };
}

export function routeToActiveKey(route: StudentRoute): ActiveKey {
  switch (route.view) {
    case 'plan':
      return 'overview:plan';
    case 'courses':
      return 'overview:courses';
    case 'profile':
      return 'overview:profile';
    case 'messages':
      return 'overview:messages';
    case 'mastery':
      return 'overview:mastery';
    case 'boards':
      return 'overview:boards';
    case 'board':
      return makeItemKey('board', route.id);
    case 'homeworks':
      return 'overview:homeworks';
    case 'notes':
      return 'overview:notes';
    case 'homework':
      return makeItemKey('homework', route.id);
    case 'note':
      return makeItemKey('note', route.id);
    case 'assignment':
      return makeItemKey('assignment', route.id);
    case 'submission':
      return makeItemKey('submission', route.id);
  }
}

export function routeToItem(route: StudentRoute): WorkbenchTab | null {
  if (route.view === 'homework') return { kind: 'homework', id: route.id };
  if (route.view === 'note') return { kind: 'note', id: route.id };
  if (route.view === 'assignment') return { kind: 'assignment', id: route.id };
  if (route.view === 'submission') return { kind: 'submission', id: route.id };
  if (route.view === 'board') return { kind: 'board', id: route.id };
  return null;
}

export function itemPath(item: WorkbenchTab): string {
  switch (item.kind) {
    case 'homework':
      return studentRoutePath({ view: 'homework', id: item.id });
    case 'note':
      return studentRoutePath({ view: 'note', id: item.id });
    case 'assignment':
      return studentRoutePath({ view: 'assignment', id: item.id });
    case 'submission':
      return studentRoutePath({ view: 'submission', id: item.id });
    case 'board':
      return studentRoutePath({ view: 'board', id: item.id });
  }
}

function normalizeTabEntry(item: WorkbenchTab): WorkbenchTab {
  if (item.pinned) {
    return { kind: item.kind, id: item.id, pinned: true };
  }
  if (item.preview) {
    return { kind: item.kind, id: item.id, preview: true };
  }
  return { kind: item.kind, id: item.id };
}

export function dedupeTabs(items: WorkbenchTab[]): WorkbenchTab[] {
  const seen = new Set<ItemKey>();
  const result: WorkbenchTab[] = [];
  for (const item of items) {
    const key = makeItemKey(item.kind, item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalizeTabEntry(item));
  }
  return result;
}

export interface OpenTabOptions {
  keep?: boolean;
  protectedKeys?: ReadonlySet<ItemKey>;
}

export function promoteTabsByKeys(
  tabs: WorkbenchTab[],
  keys: ReadonlySet<ItemKey>,
): WorkbenchTab[] {
  if (keys.size === 0) return tabs;
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.preview && !tab.pinned && keys.has(makeItemKey(tab.kind, tab.id))) {
      changed = true;
      return { kind: tab.kind, id: tab.id };
    }
    return tab;
  });
  return changed ? next : tabs;
}

export function openTabInList(
  tabs: WorkbenchTab[],
  item: { kind: ItemKind; id: string },
  options?: OpenTabOptions,
): WorkbenchTab[] {
  const keep = Boolean(options?.keep);
  const protectedKeys = options?.protectedKeys;
  const itemKey = makeItemKey(item.kind, item.id);
  const keepItem = keep || Boolean(protectedKeys?.has(itemKey));

  const safeTabs =
    protectedKeys && protectedKeys.size > 0 ? promoteTabsByKeys(tabs, protectedKeys) : tabs;

  const existingIndex = safeTabs.findIndex((tab) => tab.kind === item.kind && tab.id === item.id);
  if (existingIndex !== -1) {
    const existing = safeTabs[existingIndex];
    if (keepItem && existing.preview && !existing.pinned) {
      const next = [...safeTabs];
      next[existingIndex] = { kind: existing.kind, id: existing.id };
      return next;
    }
    return safeTabs;
  }

  if (keepItem) {
    return [...safeTabs, { kind: item.kind, id: item.id }];
  }

  const previewIndex = safeTabs.findIndex((tab) => tab.preview && !tab.pinned);
  const nextTab: WorkbenchTab = { kind: item.kind, id: item.id, preview: true };
  if (previewIndex !== -1) {
    const next = [...safeTabs];
    next[previewIndex] = nextTab;
    return next;
  }
  return [...safeTabs, nextTab];
}

export function keepPreviewTab(
  tabs: WorkbenchTab[],
  kind: ItemKind,
  id: string,
): WorkbenchTab[] {
  const index = tabs.findIndex((tab) => tab.kind === kind && tab.id === id);
  if (index === -1) return tabs;
  const target = tabs[index];
  if (!target.preview || target.pinned) return tabs;
  const next = [...tabs];
  next[index] = { kind: target.kind, id: target.id };
  return next;
}

export function normalizeTabsOrder(items: WorkbenchTab[]): WorkbenchTab[] {
  const unique = dedupeTabs(items);
  const pinned: WorkbenchTab[] = [];
  const unpinned: WorkbenchTab[] = [];
  for (const tab of unique) {
    if (tab.pinned) pinned.push(tab);
    else unpinned.push(tab);
  }
  return [...pinned, ...unpinned];
}

export function togglePinTab(
  tabs: WorkbenchTab[],
  kind: ItemKind,
  id: string,
): WorkbenchTab[] {
  const index = tabs.findIndex((tab) => tab.kind === kind && tab.id === id);
  if (index === -1) return tabs;

  const target = tabs[index];
  const rest = tabs.filter((_, i) => i !== index);
  const pinned = rest.filter((tab) => tab.pinned);
  const unpinned = rest.filter((tab) => !tab.pinned);

  if (target.pinned) {
    return [...pinned, { kind: target.kind, id: target.id }, ...unpinned];
  }
  return [...pinned, { kind: target.kind, id: target.id, pinned: true }, ...unpinned];
}

export function reorderTabs(
  tabs: WorkbenchTab[],
  fromKey: ItemKey,
  toKey: ItemKey,
  side: 'before' | 'after',
): WorkbenchTab[] {
  if (fromKey === toKey) return tabs;
  const fromIndex = tabs.findIndex((tab) => makeItemKey(tab.kind, tab.id) === fromKey);
  if (fromIndex === -1) return tabs;

  const rawMoving = tabs[fromIndex];
  const moving: WorkbenchTab = rawMoving.preview
    ? { kind: rawMoving.kind, id: rawMoving.id }
    : rawMoving;
  const rest = tabs.filter((_, i) => i !== fromIndex);
  const targetIndex = rest.findIndex((tab) => makeItemKey(tab.kind, tab.id) === toKey);
  if (targetIndex === -1) return tabs;

  const pinnedCount = rest.filter((tab) => tab.pinned).length;
  const rawInsert = side === 'after' ? targetIndex + 1 : targetIndex;
  const insertIndex = moving.pinned
    ? Math.max(0, Math.min(rawInsert, pinnedCount))
    : Math.max(pinnedCount, Math.min(rawInsert, rest.length));

  const next = [...rest];
  next.splice(insertIndex, 0, moving);

  const unchanged = next.every(
    (tab, i) =>
      tab.kind === tabs[i]?.kind &&
      tab.id === tabs[i]?.id &&
      Boolean(tab.pinned) === Boolean(tabs[i]?.pinned) &&
      Boolean(tab.preview) === Boolean(tabs[i]?.preview),
  );
  return unchanged ? tabs : next;
}

export function moveTabByOffset(
  tabs: WorkbenchTab[],
  key: ItemKey,
  delta: -1 | 1,
): WorkbenchTab[] {
  const index = tabs.findIndex((tab) => makeItemKey(tab.kind, tab.id) === key);
  if (index === -1) return tabs;
  const targetIndex = index + delta;
  if (targetIndex < 0 || targetIndex >= tabs.length) return tabs;
  if (Boolean(tabs[index].pinned) !== Boolean(tabs[targetIndex].pinned)) return tabs;

  const next = [...tabs];
  const [rawMoving] = next.splice(index, 1);
  const moving: WorkbenchTab = rawMoving.preview
    ? { kind: rawMoving.kind, id: rawMoving.id }
    : rawMoving;
  next.splice(targetIndex, 0, moving);
  return next;
}

export function readPersistedState(initialRoute: StudentRoute): PersistedState {
  const fallback: PersistedState = {
    tabs: [],
    activeKey: routeToActiveKey(initialRoute),
    splitKey: null,
    sidebarCollapsed: false,
  };

  let parsed: unknown = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }

  let tabs: WorkbenchTab[] = [];
  let splitKey: ItemKey | null = null;
  let sidebarCollapsed = false;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.tabs)) {
      const candidateTabs: WorkbenchTab[] = [];
      for (const entry of record.tabs) {
        if (typeof entry === 'string') {
          const item = parseItemKey(entry);
          if (item) candidateTabs.push(item);
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const obj = entry as Record<string, unknown>;
          if (isItemKind(obj.kind) && typeof obj.id === 'string' && obj.id) {
            if (obj.pinned === true) {
              candidateTabs.push({ kind: obj.kind, id: obj.id, pinned: true });
            } else if (obj.preview === true) {
              candidateTabs.push({ kind: obj.kind, id: obj.id, preview: true });
            } else {
              candidateTabs.push({ kind: obj.kind, id: obj.id });
            }
          }
        }
      }
      tabs = normalizeTabsOrder(candidateTabs);
    }

    const parsedSplit = parseItemKey(record.splitKey);
    if (parsedSplit) {
      splitKey = makeItemKey(parsedSplit.kind, parsedSplit.id);
    }

    if (typeof record.sidebarCollapsed === 'boolean') {
      sidebarCollapsed = record.sidebarCollapsed;
    }
  }

  const routeItem = routeToItem(initialRoute);
  // Drop stale preview tabs from previous sessions unless matching the current route.
  tabs = tabs.filter(
    (tab) =>
      !tab.preview ||
      (routeItem !== null && tab.kind === routeItem.kind && tab.id === routeItem.id),
  );
  if (routeItem) {
    tabs = normalizeTabsOrder(openTabInList(tabs, routeItem));
  }

  return {
    tabs,
    activeKey: fallback.activeKey,
    splitKey,
    sidebarCollapsed,
  };
}

export function writePersistedState(state: PersistedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

export function formatShortDue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const full = formatDate(iso);
  const parts = full.split(' ');
  return parts.length >= 2 ? `${parts[0]} ${parts[1].slice(0, 3)}` : full;
}
