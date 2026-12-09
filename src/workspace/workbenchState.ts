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

export const ROLE_LABELS: Record<PlatformUser['role'], string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

export type ItemKind = 'homework' | 'note' | 'assignment' | 'submission';
export type ItemKey = `${ItemKind}:${string}`;
export type ActiveKey =
  | 'overview:plan'
  | 'overview:courses'
  | 'overview:profile'
  | 'overview:messages'
  | 'overview:mastery'
  | 'overview:homeworks'
  | 'overview:notes'
  | ItemKey;

export interface WorkbenchTab {
  kind: ItemKind;
  id: string;
  pinned?: boolean;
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
    value === 'submission'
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
  }
}

export function dedupeTabs(items: WorkbenchTab[]): WorkbenchTab[] {
  const seen = new Set<ItemKey>();
  const result: WorkbenchTab[] = [];
  for (const item of items) {
    const key = makeItemKey(item.kind, item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item.pinned ? { kind: item.kind, id: item.id, pinned: true } : { kind: item.kind, id: item.id });
  }
  return result;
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

  const moving = tabs[fromIndex];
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
      Boolean(tab.pinned) === Boolean(tabs[i]?.pinned),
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
  const [moving] = next.splice(index, 1);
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
            candidateTabs.push(
              obj.pinned === true
                ? { kind: obj.kind, id: obj.id, pinned: true }
                : { kind: obj.kind, id: obj.id },
            );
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
  if (routeItem) {
    tabs = normalizeTabsOrder([...tabs, routeItem]);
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
