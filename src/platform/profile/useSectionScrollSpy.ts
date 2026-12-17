import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  KeyRound,
  Mail,
  NotebookPen,
  Shield,
  UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type ProfileSectionKey = 'personal' | 'email' | 'mcp' | 'security' | 'notes' | 'nav';

export type ProfileNavGroupId = 'account' | 'tools' | 'study';

export interface ProfileNavItem {
  key: ProfileSectionKey;
  label: string;
  group: ProfileNavGroupId;
  icon: LucideIcon;
}

export const PROFILE_NAV_GROUPS: ReadonlyArray<{ id: ProfileNavGroupId; label: string }> = [
  { id: 'account', label: 'Аккаунт' },
  { id: 'tools', label: 'Инструменты' },
  { id: 'study', label: 'Учёба' },
];

export const PROFILE_NAV_ITEMS: ReadonlyArray<ProfileNavItem> = [
  { key: 'personal', label: 'Личные данные', group: 'account', icon: UserRound },
  { key: 'email', label: 'Почта и уведомления', group: 'account', icon: Mail },
  { key: 'security', label: 'Безопасность', group: 'account', icon: Shield },
  { key: 'mcp', label: 'Ключи доступа MCP', group: 'tools', icon: KeyRound },
  { key: 'notes', label: 'Заметки по урокам', group: 'study', icon: NotebookPen },
  { key: 'nav', label: 'Быстрые переходы', group: 'study', icon: ArrowUpRight },
];

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (!element) return null;
  let node: HTMLElement | null = element.parentElement;
  while (node) {
    const { overflowY } = window.getComputedStyle(node);
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

export function useSectionScrollSpy(navItems: ReadonlyArray<ProfileNavItem>) {
  const [activeSection, setActiveSection] = useState<ProfileSectionKey>('personal');
  const navLockRef = useRef(0);

  const handleSectionSelect = useCallback((key: ProfileSectionKey) => {
    setActiveSection(key);
    navLockRef.current = Date.now() + 700;
    if (typeof window === 'undefined') return;
    const target = document.getElementById(`profile-section-${key}`);
    if (!target) return;
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    window.requestAnimationFrame(() => target.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    if (navItems.length === 0) return;

    type SectionEntry = { key: ProfileSectionKey; element: HTMLElement };
    const collect = (): SectionEntry[] => {
      const result: SectionEntry[] = [];
      for (const item of navItems) {
        const element = document.getElementById(`profile-section-${item.key}`);
        if (element) result.push({ key: item.key, element });
      }
      return result;
    };

    let entries = collect();
    if (entries.length === 0) return;
    let scroller = findScrollContainer(entries[0].element);
    let rafId: number | null = null;

    const update = () => {
      if (Date.now() < navLockRef.current) return;
      if (entries.length === 0 || !entries[0].element.isConnected) {
        entries = collect();
        if (entries.length === 0) return;
        scroller = findScrollContainer(entries[0].element);
      } else if (scroller && !scroller.isConnected) {
        scroller = findScrollContainer(entries[0].element);
      }

      const threshold = (scroller ? scroller.getBoundingClientRect().top : 0) + 80;

      let next = entries[0].key;
      let bestTop = Number.NEGATIVE_INFINITY;
      for (const { key, element } of entries) {
        const top = element.getBoundingClientRect().top;
        if (top - threshold <= 0 && top > bestTop) {
          bestTop = top;
          next = key;
        }
      }

      const atBottom = scroller
        ? scroller.scrollHeight > scroller.clientHeight + 8 &&
          scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
        : document.documentElement.scrollHeight > window.innerHeight + 8 &&
          window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
      if (atBottom) next = entries[entries.length - 1].key;

      setActiveSection((current) => (current === next ? current : next));
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        update();
      });
    };

    update();
    document.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true });
    window.addEventListener('resize', scheduleUpdate);
    return () => {
      document.removeEventListener('scroll', scheduleUpdate, true);
      window.removeEventListener('resize', scheduleUpdate);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
  }, [navItems]);

  return { activeSection, handleSectionSelect };
}
