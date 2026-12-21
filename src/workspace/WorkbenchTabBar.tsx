import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent, RefObject } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarCheck2,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  ClipboardList,
  Columns2,
  FileText,
  GraduationCap,
  Menu,
  MessageSquare,
  PanelLeftOpen,
  PenTool,
  Pin,
  PinOff,
  Search,
  UserRound,
  X,
} from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import type { AppSelectOption } from '../components/AppSelect';
import { isPlainLeftClick } from '../navigation';
import type { StudentRoute } from '../navigation';
import { NotificationsPopover } from '../platform/NotificationsPopover';
import type { PlatformUser } from '../platform/studentTypes';
import { makeItemKey, parseItemKey } from './workbenchState';
import type { ActiveKey, ItemKey, ItemKind, WorkbenchTab } from './workbenchState';

export function renderTabIcon(kind: ItemKind, className: string) {
  if (kind === 'board') {
    return <PenTool size={15} className={className} aria-hidden="true" />;
  }
  if (kind === 'submission') {
    return <ClipboardCheck size={15} className={className} aria-hidden="true" />;
  }
  if (kind === 'homework' || kind === 'assignment') {
    return <ClipboardList size={15} className={className} aria-hidden="true" />;
  }
  return <FileText size={15} className={className} aria-hidden="true" />;
}

function renderSectionIcon(view: StudentRoute['view']) {
  switch (view) {
    case 'plan':
      return <CalendarCheck2 size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'courses':
      return <GraduationCap size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'mastery':
      return <BarChart3 size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'messages':
      return <MessageSquare size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'boards':
    case 'board':
      return <PenTool size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'notes':
    case 'note':
      return <BookOpen size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'profile':
      return <UserRound size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'submission':
      return <ClipboardCheck size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
    case 'homeworks':
    case 'homework':
    case 'assignment':
      return <ClipboardList size={15} className="wb-topbar__section-icon" aria-hidden="true" />;
  }
}

function sectionTitleForRoute(route: StudentRoute): string {
  switch (route.view) {
    case 'plan':
      return 'Мой план';
    case 'courses':
      return 'Курсы';
    case 'mastery':
      return 'Прогресс';
    case 'messages':
      return 'Сообщения';
    case 'boards':
    case 'board':
      return 'Доски';
    case 'notes':
    case 'note':
      return 'Уроки';
    case 'profile':
      return 'Профиль';
    case 'submission':
      return 'Проверка работы';
    case 'homeworks':
    case 'homework':
    case 'assignment':
      return 'Задания';
  }
}

function sectionPathForRoute(route: StudentRoute, hasUser: boolean): string {
  switch (route.view) {
    case 'plan':
      return hasUser ? '/plan' : '';
    case 'courses':
      return hasUser ? '/courses' : '';
    case 'mastery':
      return hasUser ? '/mastery' : '';
    case 'messages':
      return hasUser ? '/messages' : '';
    case 'boards':
      return hasUser ? '/boards' : '';
    case 'notes':
      return '/notes';
    case 'homeworks':
      return '/';
    case 'profile':
      return '/profile';
    default:
      return '';
  }
}

function parentSectionPathForRoute(route: StudentRoute, hasUser: boolean): string {
  const sectionPath = sectionPathForRoute(route, hasUser);
  if (sectionPath) return sectionPath;

  switch (route.view) {
    case 'homework':
      return '/';
    case 'assignment':
    case 'submission':
      return hasUser ? '/plan' : '/';
    case 'note':
      return '/notes';
    case 'board':
      return '/boards';
    default:
      return '';
  }
}

function sectionTitleForContext(route: StudentRoute, hasUser: boolean): string {
  switch (route.view) {
    case 'homework':
      return sectionTitleForRoute({ view: 'homeworks' });
    case 'assignment':
    case 'submission':
      return hasUser
        ? sectionTitleForRoute({ view: 'plan' })
        : sectionTitleForRoute({ view: 'homeworks' });
    case 'note':
      return sectionTitleForRoute({ view: 'notes' });
    case 'board':
      return sectionTitleForRoute({ view: 'boards' });
    default:
      return sectionTitleForRoute(route);
  }
}

interface TabContextMenuState {
  tab: WorkbenchTab;
  x: number;
  y: number;
}

interface DropIndicatorState {
  key: ItemKey;
  side: 'before' | 'after';
}

export interface WorkbenchTabBarProps {
  route: StudentRoute;
  activeKey: ActiveKey;
  activeItem: WorkbenchTab | null;
  tabs: WorkbenchTab[];
  draftIds: ReadonlySet<string>;
  user: PlatformUser | null;
  authChecked: boolean;
  unreadNotifications: number;
  unreadMessages: number;
  showTopbarSidebarToggle: boolean;
  isMobileDrawerMode: boolean;
  isMobileBottomNav: boolean;
  mobileDrawerOpen: boolean;
  sidebarCollapsed: boolean;
  isDesktopSplitAllowed: boolean;
  isSplitActive: boolean;
  canSplit: boolean;
  openSidebarBtnRef: RefObject<HTMLButtonElement | null>;
  splitToggleBtnRef?: RefObject<HTMLButtonElement | null>;
  tabTitle: (tab: WorkbenchTab) => string;
  onOpenSidebar: () => void;
  onNavigate: (to: string) => void;
  onOpenItem: (kind: ItemKind, id: string) => void;
  onCloseTab: (kind: ItemKind, id: string) => void;
  onCloseAllTabs: () => void;
  onKeepTab: (kind: ItemKind, id: string) => void;
  onTogglePinTab: (kind: ItemKind, id: string) => void;
  onReorderTab: (fromKey: ItemKey, toKey: ItemKey, side: 'before' | 'after') => void;
  onMoveTab: (key: ItemKey, delta: -1 | 1) => void;
  onCloseOtherTabs: (kind: ItemKind, id: string) => void;
  onOpenInSplit: (kind: ItemKind, id: string) => void;
  onUnreadChange: (count: number) => void;
  onToggleSplit: () => void;
  onOpenQuickSwitcher: () => void;
  onOpenGuide: () => void;
}

export function WorkbenchTabBar({
  route,
  activeKey,
  activeItem,
  tabs,
  draftIds,
  user,
  authChecked,
  unreadNotifications,
  unreadMessages,
  showTopbarSidebarToggle,
  isMobileDrawerMode,
  isMobileBottomNav,
  mobileDrawerOpen,
  sidebarCollapsed,
  isDesktopSplitAllowed,
  isSplitActive,
  canSplit,
  openSidebarBtnRef,
  splitToggleBtnRef,
  tabTitle,
  onOpenSidebar,
  onNavigate,
  onOpenItem,
  onCloseTab,
  onCloseAllTabs,
  onKeepTab,
  onTogglePinTab,
  onReorderTab,
  onMoveTab,
  onCloseOtherTabs,
  onOpenInSplit,
  onUnreadChange,
  onToggleSplit,
  onOpenQuickSwitcher,
  onOpenGuide,
}: WorkbenchTabBarProps) {
  const tabTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabItemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const overviewNavRef = useRef<HTMLElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const draggedKeyRef = useRef<ItemKey | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerKeyRef = useRef<ItemKey | null>(null);

  const [draggingKey, setDraggingKey] = useState<ItemKey | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState | null>(null);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const [railOverflow, setRailOverflow] = useState({ left: false, right: false });
  const isApplePlatform =
    typeof navigator !== 'undefined' &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

  const showDocumentTabs = !isMobileDrawerMode && tabs.length > 0;
  const showCollapsedOverviewLinks = !isMobileDrawerMode && sidebarCollapsed && !showDocumentTabs;
  const showCollapsedSectionSwitcher = !isMobileDrawerMode && sidebarCollapsed && showDocumentTabs;
  const showDesktopSectionHeading = !isMobileDrawerMode && !sidebarCollapsed && !showDocumentTabs;

  const sectionOptions = useMemo<AppSelectOption[]>(() => {
    if (!user) {
      return [
        { value: '/', label: 'Задания' },
        { value: '/notes', label: 'Уроки' },
        { value: '/profile', label: 'Профиль' },
      ];
    }
    return [
      { value: '/plan', label: 'План' },
      { value: '/courses', label: 'Курсы' },
      { value: '/mastery', label: 'Прогресс' },
      {
        value: '/messages',
        label: 'Сообщения',
        node:
          unreadMessages > 0 ? (
            <span className="wb-select-opt">
              <span>Сообщения</span>
              <span className="wb-nav-badge num" aria-label={`Непрочитанных: ${unreadMessages}`}>
                {unreadMessages > 99 ? '99+' : unreadMessages}
              </span>
            </span>
          ) : undefined,
      },
      { value: '/notes', label: 'Уроки' },
      { value: '/', label: 'Задания' },
      { value: '/profile', label: 'Профиль' },
    ];
  }, [user, unreadMessages]);

  const currentSectionPath = sectionPathForRoute(route, Boolean(user));
  const switcherPlaceholder = activeItem ? tabTitle(activeItem) : sectionTitleForRoute(route);
  const mobileContextParentPath = activeItem
    ? parentSectionPathForRoute(route, Boolean(user))
    : '';
  const mobileContextSectionTitle = sectionTitleForContext(route, Boolean(user));
  const scrollRail = useCallback((direction: -1 | 1) => {
    const rail = railRef.current;
    if (!rail) return;
    const tabEls = Array.from(rail.querySelectorAll<HTMLElement>('.wb-tab'));
    if (tabEls.length === 0) return;

    const currentLeft = rail.scrollLeft;
    const viewWidth = rail.clientWidth;

    if (direction === 1) {
      const nextRightTab = tabEls.find(
        (tab) => tab.offsetLeft + tab.offsetWidth > currentLeft + viewWidth + 2,
      );
      if (nextRightTab) {
        const minLeft = Math.max(
          0,
          nextRightTab.offsetLeft + nextRightTab.offsetWidth - viewWidth,
        );
        const snapTab = tabEls.find((tab) => tab.offsetLeft >= minLeft - 1) ?? nextRightTab;
        rail.scrollTo({ left: snapTab.offsetLeft, behavior: 'smooth' });
        return;
      }
      rail.scrollTo({ left: rail.scrollWidth - viewWidth, behavior: 'smooth' });
      return;
    }

    let targetTab: HTMLElement | null = null;
    for (let i = tabEls.length - 1; i >= 0; i -= 1) {
      if (tabEls[i].offsetLeft < currentLeft - 2) {
        targetTab = tabEls[i];
        break;
      }
    }
    rail.scrollTo({ left: targetTab ? targetTab.offsetLeft : 0, behavior: 'smooth' });
  }, []);

  const updateRailOverflow = useCallback(() => {
    const el = railRef.current;
    if (!el || !showDocumentTabs) {
      setRailOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setRailOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, [showDocumentTabs]);

  useEffect(() => {
    const activeOverview = overviewNavRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    activeOverview?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [route.view, isMobileDrawerMode, user?.id, authChecked]);

  useEffect(() => {
    if (!showDocumentTabs || !activeItem) return;
    const key = makeItemKey(activeItem.kind, activeItem.id);
    const tabEl = tabItemRefs.current[key] ?? tabTriggerRefs.current[key];
    tabEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [showDocumentTabs, activeItem?.kind, activeItem?.id, tabs.length]);

  useEffect(() => {
    const el = railRef.current;
    if (!el || !showDocumentTabs) {
      setRailOverflow({ left: false, right: false });
      return;
    }
    updateRailOverflow();
    const rafId = window.requestAnimationFrame(updateRailOverflow);
    el.addEventListener('scroll', updateRailOverflow, { passive: true });
    window.addEventListener('resize', updateRailOverflow);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateRailOverflow);
      observer.observe(el);
      if (el.firstElementChild) observer.observe(el.firstElementChild);
    }
    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', updateRailOverflow);
      window.removeEventListener('resize', updateRailOverflow);
      observer?.disconnect();
    };
  }, [showDocumentTabs, tabs.length, updateRailOverflow]);

  useEffect(() => {
    if (!contextMenu) return;
    const focusRaf = window.requestAnimationFrame(() => {
      const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      firstItem?.focus();
    });

    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setContextMenu(null);
        const returnKey = menuTriggerKeyRef.current;
        if (returnKey) {
          window.requestAnimationFrame(() => tabTriggerRefs.current[returnKey]?.focus());
        }
      }
    };
    const onDismiss = () => setContextMenu(null);

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      window.cancelAnimationFrame(focusRaf);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [contextMenu]);

  const openContextMenuForTab = (tab: WorkbenchTab, anchor: HTMLElement, clientX?: number) => {
    const menuWidth = 248;
    const menuHeight = 384;
    const rect = anchor.getBoundingClientRect();
    const rawX = clientX ?? rect.left;
    const x = Math.max(8, Math.min(rawX, window.innerWidth - menuWidth - 8));
    const anchorY = rect.bottom + 4;
    const y = Math.max(8, Math.min(anchorY, window.innerHeight - menuHeight - 8));
    menuTriggerKeyRef.current = makeItemKey(tab.kind, tab.id);
    setContextMenu({ tab, x, y });
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const items = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    if (items.length === 0) return;
    const currentIndex = items.findIndex((el) => el === document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const handleNavLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length === 0) return;
    const keys = tabs.map((tab) => makeItemKey(tab.kind, tab.id));
    const currentIndex = keys.findIndex(
      (key) => tabTriggerRefs.current[key] === document.activeElement,
    );
    if (currentIndex === -1) return;

    const currentTab = tabs[currentIndex];
    const currentKey = keys[currentIndex];

    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const anchor = tabItemRefs.current[currentKey] ?? tabTriggerRefs.current[currentKey];
      if (anchor) openContextMenuForTab(currentTab, anchor);
      return;
    }

    if (
      (event.key === 'Enter' || event.key === ' ') &&
      activeKey === currentKey &&
      Boolean(currentTab.preview) &&
      !currentTab.pinned
    ) {
      event.preventDefault();
      onKeepTab(currentTab.kind, currentTab.id);
      return;
    }

    if (tabs.length < 2) return;
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }

    event.preventDefault();

    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      onMoveTab(currentKey, event.key === 'ArrowLeft' ? -1 : 1);
      requestAnimationFrame(() => {
        tabTriggerRefs.current[currentKey]?.focus();
      });
      return;
    }

    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % keys.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + keys.length) % keys.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = keys.length - 1;

    const targetTab = tabs[nextIndex];
    const targetKey = keys[nextIndex];
    tabTriggerRefs.current[targetKey]?.focus();
    onOpenItem(targetTab.kind, targetTab.id);
  };

  const resolveDraggedKey = (event: DragEvent): ItemKey | null => {
    if (draggedKeyRef.current) return draggedKeyRef.current;
    const raw = event.dataTransfer.getData('text/plain');
    const parsed = parseItemKey(raw);
    return parsed ? makeItemKey(parsed.kind, parsed.id) : null;
  };

  const clearDragState = () => {
    draggedKeyRef.current = null;
    setDraggingKey(null);
    setDropIndicator(null);
  };

  const handleTabDragStart = (key: ItemKey) => (event: DragEvent<HTMLDivElement>) => {
    setContextMenu(null);
    draggedKeyRef.current = key;
    setDraggingKey(key);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
  };

  const handleTabDragOver = (targetKey: ItemKey) => (event: DragEvent<HTMLDivElement>) => {
    const fromKey = resolveDraggedKey(event);
    if (!fromKey || fromKey === targetKey) {
      if (dropIndicator?.key === targetKey) setDropIndicator(null);
      return;
    }

    const fromTab = tabs.find((tab) => makeItemKey(tab.kind, tab.id) === fromKey);
    const targetTab = tabs.find((tab) => makeItemKey(tab.kind, tab.id) === targetKey);
    if (!fromTab || !targetTab) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';

    // Snap across pin boundary to the nearest valid boundary side.
    let side: 'before' | 'after';
    if (Boolean(fromTab.pinned) !== Boolean(targetTab.pinned)) {
      side = fromTab.pinned ? 'before' : 'after';
    } else {
      const rect = event.currentTarget.getBoundingClientRect();
      side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    }

    if (dropIndicator?.key !== targetKey || dropIndicator.side !== side) {
      setDropIndicator({ key: targetKey, side });
    }
  };

  const handleTabDrop = (targetKey: ItemKey) => (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const fromKey = resolveDraggedKey(event);
    if (!fromKey || fromKey === targetKey) {
      clearDragState();
      return;
    }

    const fromTab = tabs.find((tab) => makeItemKey(tab.kind, tab.id) === fromKey);
    const targetTab = tabs.find((tab) => makeItemKey(tab.kind, tab.id) === targetKey);
    if (fromTab && targetTab) {
      let side: 'before' | 'after';
      if (Boolean(fromTab.pinned) !== Boolean(targetTab.pinned)) {
        side = fromTab.pinned ? 'before' : 'after';
      } else {
        const rect = event.currentTarget.getBoundingClientRect();
        side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      }
      onReorderTab(fromKey, targetKey, side);
    }

    clearDragState();
  };

  const handleTabsRailDragOver = (event: DragEvent<HTMLDivElement>) => {
    const fromKey = resolveDraggedKey(event);
    if (!fromKey) return;
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  };

  const handleTabsRailDrop = (event: DragEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    const fromKey = resolveDraggedKey(event);
    const lastTab = tabs[tabs.length - 1];
    if (fromKey && lastTab) {
      const lastKey = makeItemKey(lastTab.kind, lastTab.id);
      if (fromKey !== lastKey) {
        onReorderTab(fromKey, lastKey, 'after');
      }
    }
    clearDragState();
  };

  const handleTabContextMenu = (tab: WorkbenchTab) => (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    openContextMenuForTab(tab, event.currentTarget, event.clientX);
  };

  const closableTabsCount = tabs.filter((tab) => !tab.pinned).length;
  const hasClosableTabs = closableTabsCount > 0;
  const hasPinnedTabs = tabs.some((tab) => tab.pinned);
  const activeTabIndex = tabs.findIndex(
    (tab) => makeItemKey(tab.kind, tab.id) === activeKey,
  );
  const rovingTabIndex = activeTabIndex !== -1 ? activeTabIndex : 0;

  const hasOtherClosableTabs = contextMenu
    ? tabs.some(
        (tab) =>
          !tab.pinned &&
          !(tab.kind === contextMenu.tab.kind && tab.id === contextMenu.tab.id),
      )
    : false;
  const contextMenuTabIndex = contextMenu
    ? tabs.findIndex(
        (tab) => tab.kind === contextMenu.tab.kind && tab.id === contextMenu.tab.id,
      )
    : -1;
  const contextMenuCanMoveLeft =
    contextMenuTabIndex > 0 &&
    Boolean(tabs[contextMenuTabIndex]?.pinned) ===
      Boolean(tabs[contextMenuTabIndex - 1]?.pinned);
  const contextMenuCanMoveRight =
    contextMenuTabIndex !== -1 &&
    contextMenuTabIndex < tabs.length - 1 &&
    Boolean(tabs[contextMenuTabIndex]?.pinned) ===
      Boolean(tabs[contextMenuTabIndex + 1]?.pinned);

  const moveContextMenuTab = (delta: -1 | 1) => {
    if (!contextMenu) return;
    const key = makeItemKey(contextMenu.tab.kind, contextMenu.tab.id);
    onMoveTab(key, delta);
    setContextMenu(null);
    window.requestAnimationFrame(() => tabTriggerRefs.current[key]?.focus());
  };

  return (
    <header className="wb-topbar">
      {showTopbarSidebarToggle ? (
        <button
          ref={openSidebarBtnRef}
          type="button"
          className="wb-icon-btn wb-topbar__sidebar-btn"
          aria-label={isMobileDrawerMode ? 'Открыть меню' : 'Открыть боковую панель'}
          aria-expanded={isMobileDrawerMode ? mobileDrawerOpen : !sidebarCollapsed}
          aria-controls="wb-sidebar"
          title={isMobileDrawerMode ? 'Открыть меню' : 'Открыть панель'}
          onClick={onOpenSidebar}
        >
          {isMobileDrawerMode ? (
            <Menu size={18} aria-hidden="true" />
          ) : (
            <PanelLeftOpen size={18} aria-hidden="true" />
          )}
        </button>
      ) : null}

      {isMobileDrawerMode ? (
        isMobileBottomNav ? (
          <div className="wb-mobile-context" role="group" aria-label="Текущее расположение">
            {mobileContextParentPath ? (
              <a
                href={mobileContextParentPath}
                className="wb-mobile-context__back"
                aria-label={`Вернуться в раздел «${mobileContextSectionTitle}»`}
                title={`Вернуться в раздел «${mobileContextSectionTitle}»`}
                onClick={handleNavLinkClick(mobileContextParentPath)}
              >
                <ChevronLeft size={19} aria-hidden="true" />
              </a>
            ) : null}
            <div className="wb-mobile-context__label">
              {renderSectionIcon(route.view)}
              <span className="wb-mobile-context__section">{mobileContextSectionTitle}</span>
              {activeItem ? (
                <>
                  <span className="wb-mobile-context__divider" aria-hidden="true" />
                  <span className="wb-mobile-context__item">{tabTitle(activeItem)}</span>
                </>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="wb-mobile-switcher">
            <AppSelect
              value={currentSectionPath}
              onValueChange={(nextPath) => {
                if (nextPath) onNavigate(nextPath);
              }}
              options={sectionOptions}
              placeholder={switcherPlaceholder}
              ariaLabel="Перейти в раздел"
              className="wb-section-select"
            />
          </div>
        )
      ) : null}

      {showCollapsedSectionSwitcher ? (
        <>
          <div className="wb-topbar__switcher">
            <AppSelect
              value={currentSectionPath}
              onValueChange={(nextPath) => {
                if (nextPath) onNavigate(nextPath);
              }}
              options={sectionOptions}
              placeholder="Разделы"
              ariaLabel="Перейти в раздел"
              className="wb-section-select"
            />
          </div>
          <span className="wb-topbar__sep" aria-hidden="true" />
        </>
      ) : null}

      {showCollapsedOverviewLinks ? (
        <nav ref={overviewNavRef} className="wb-overview-nav" aria-label="Разделы">
          {user ? (
            <>
              <a
                href="/plan"
                className="wb-overview-link"
                aria-current={route.view === 'plan' ? 'page' : undefined}
                onClick={handleNavLinkClick('/plan')}
              >
                План
              </a>
              <a
                href="/courses"
                className="wb-overview-link"
                aria-current={route.view === 'courses' ? 'page' : undefined}
                onClick={handleNavLinkClick('/courses')}
              >
                Курсы
              </a>
              <a
                href="/"
                className="wb-overview-link"
                aria-current={route.view === 'homeworks' ? 'page' : undefined}
                onClick={handleNavLinkClick('/')}
              >
                Задания
              </a>
              <a
                href="/mastery"
                className="wb-overview-link"
                aria-current={route.view === 'mastery' ? 'page' : undefined}
                onClick={handleNavLinkClick('/mastery')}
              >
                Прогресс
              </a>
              <a
                href="/messages"
                className="wb-overview-link"
                aria-current={route.view === 'messages' ? 'page' : undefined}
                onClick={handleNavLinkClick('/messages')}
              >
                <span>Сообщения</span>
                {unreadMessages > 0 ? (
                  <span
                    className="wb-nav-badge num"
                    aria-label={`Непрочитанных: ${unreadMessages}`}
                  >
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </span>
                ) : null}
              </a>
            </>
          ) : (
            <a
              href="/"
              className="wb-overview-link"
              aria-current={route.view === 'homeworks' ? 'page' : undefined}
              onClick={handleNavLinkClick('/')}
            >
              Задания
            </a>
          )}
          <a
            href="/notes"
            className="wb-overview-link"
            aria-current={route.view === 'notes' ? 'page' : undefined}
            onClick={handleNavLinkClick('/notes')}
          >
            Уроки
          </a>
        </nav>
      ) : null}

      {showDesktopSectionHeading ? (
        <div className="wb-topbar__section">
          {renderSectionIcon(route.view)}
          <span className="wb-topbar__section-title">{sectionTitleForRoute(route)}</span>
        </div>
      ) : null}

      {showDocumentTabs && railOverflow.left ? (
        <button
          type="button"
          className="wb-icon-btn wb-topbar__scroll-btn"
          aria-label="Прокрутить вкладки влево"
          title="Прокрутить вкладки влево"
          onClick={() => scrollRail(-1)}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
      ) : null}

      {!isMobileDrawerMode ? (
        <div
          ref={railRef}
          className={`wb-topbar__rail${!showDocumentTabs ? ' wb-topbar__rail--empty' : ''}`}
          data-overflow-left={railOverflow.left || undefined}
          data-overflow-right={railOverflow.right || undefined}
          onDragOver={handleTabsRailDragOver}
          onDrop={handleTabsRailDrop}
        >
          {showDocumentTabs ? (
            <div
              className="wb-tabs"
              role="tablist"
              aria-label="Открытые вкладки"
              onKeyDown={handleTabListKeyDown}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDropIndicator(null);
                }
              }}
            >
              {tabs.map((tab, idx) => {
                const key = makeItemKey(tab.kind, tab.id);
                const isActive = activeKey === key;
                const isPinned = Boolean(tab.pinned);
                const isPreview = Boolean(tab.preview) && !isPinned;
                const label = tabTitle(tab);
                const hasDraft = tab.kind === 'homework' && draftIds.has(tab.id);
                const isDragging = draggingKey === key;
                const dropSide = dropIndicator?.key === key ? dropIndicator.side : undefined;
                const showPinButton = isPinned || isActive;

                return (
                  <div
                    key={key}
                    ref={(element) => {
                      tabItemRefs.current[key] = element;
                    }}
                    className="wb-tab"
                    draggable
                    data-active={isActive || undefined}
                    data-pinned={isPinned || undefined}
                    data-preview={isPreview || undefined}
                    data-dragging={isDragging || undefined}
                    onDragStart={handleTabDragStart(key)}
                    onDragOver={handleTabDragOver(key)}
                    onDrop={handleTabDrop(key)}
                    onDragEnd={clearDragState}
                    onContextMenu={handleTabContextMenu(tab)}
                  >
                    {dropSide ? (
                      <span
                        className={`wb-tab__drop-line wb-tab__drop-line--${dropSide}`}
                        aria-hidden="true"
                      />
                    ) : null}
                    <button
                      ref={(element) => {
                        tabTriggerRefs.current[key] = element;
                      }}
                      type="button"
                      role="tab"
                      tabIndex={idx === rovingTabIndex ? 0 : -1}
                      aria-selected={isActive}
                      className="wb-tab__trigger"
                      title={
                        isPinned
                          ? `${label} (закреплена)`
                          : isPreview
                            ? `${label} — предпросмотр (двойной клик или Enter, чтобы оставить открытой)`
                            : label
                      }
                      onClick={() => onOpenItem(tab.kind, tab.id)}
                      onDoubleClick={() => {
                        if (isPreview) onKeepTab(tab.kind, tab.id);
                      }}
                      onMouseDown={(event) => {
                        if (event.button === 1) event.preventDefault();
                      }}
                      onAuxClick={(event) => {
                        if (event.button === 1) {
                          event.preventDefault();
                          if (!isPinned) onCloseTab(tab.kind, tab.id);
                        }
                      }}
                    >
                      {renderTabIcon(tab.kind, 'wb-tab__icon')}
                      <span className="wb-tab__title">{label}</span>
                      {isPreview ? (
                        <span className="sr-only">
                          {' '}
                          (предпросмотр, нажмите Enter чтобы оставить открытой)
                        </span>
                      ) : null}
                      {hasDraft ? <span className="wb-draft-dot" aria-hidden="true" /> : null}
                    </button>

                    {showPinButton ? (
                      <button
                        type="button"
                        draggable={false}
                        tabIndex={isActive ? 0 : -1}
                        className="wb-tab__pin"
                        aria-pressed={isPinned}
                        aria-label={
                          isPinned
                            ? `Открепить вкладку «${label}»`
                            : `Закрепить вкладку «${label}»`
                        }
                        title={isPinned ? 'Открепить вкладку' : 'Закрепить вкладку'}
                        onDragStart={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                        }}
                        onClick={() => onTogglePinTab(tab.kind, tab.id)}
                      >
                        <span className="wb-hit-visual">
                          <Pin size={13} aria-hidden="true" />
                        </span>
                      </button>
                    ) : null}

                    {!isPinned ? (
                      <button
                        type="button"
                        draggable={false}
                        tabIndex={isActive ? 0 : -1}
                        className="wb-tab__close"
                        aria-label={`Закрыть вкладку «${label}»`}
                        onDragStart={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                        }}
                        onClick={() => onCloseTab(tab.kind, tab.id)}
                      >
                        <span className="wb-hit-visual">
                          <X size={14} aria-hidden="true" />
                        </span>
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {showDocumentTabs && railOverflow.right ? (
        <button
          type="button"
          className="wb-icon-btn wb-topbar__scroll-btn"
          aria-label="Прокрутить вкладки вправо"
          title="Прокрутить вкладки вправо"
          onClick={() => scrollRail(1)}
        >
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      ) : null}

      {showDocumentTabs && closableTabsCount >= 2 ? (
        <button
          type="button"
          className="wb-topbar__close-all"
          aria-label={
            hasPinnedTabs
              ? 'Закрыть все незакреплённые вкладки'
              : 'Закрыть все открытые вкладки'
          }
          title={
            hasPinnedTabs
              ? 'Закрыть все незакреплённые вкладки'
              : 'Закрыть все открытые вкладки'
          }
          onClick={onCloseAllTabs}
        >
          <X size={14} aria-hidden="true" />
          <span>Закрыть все</span>
        </button>
      ) : null}

      {contextMenu ? (
        <div
          ref={menuRef}
          className="sheet wb-tab-menu"
          role="menu"
          aria-label="Действия со вкладкой"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onKeyDown={handleMenuKeyDown}
        >
          {contextMenu.tab.preview && !contextMenu.tab.pinned ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              onClick={() => {
                onKeepTab(contextMenu.tab.kind, contextMenu.tab.id);
                setContextMenu(null);
              }}
            >
              <Check size={15} aria-hidden="true" />
              <span className="wb-tab-menu__label">Оставить открытой</span>
              <span className="wb-tab-menu__hint">Enter</span>
            </button>
          ) : null}

          <button
            type="button"
            role="menuitem"
            className="wb-tab-menu__item"
            onClick={() => {
              onTogglePinTab(contextMenu.tab.kind, contextMenu.tab.id);
              setContextMenu(null);
            }}
          >
            {contextMenu.tab.pinned ? (
              <>
                <PinOff size={15} aria-hidden="true" />
                <span>Открепить вкладку</span>
              </>
            ) : (
              <>
                <Pin size={15} aria-hidden="true" />
                <span>Закрепить вкладку</span>
              </>
            )}
          </button>

          {contextMenuCanMoveLeft ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              aria-label={`Переместить вкладку «${tabTitle(contextMenu.tab)}» влево`}
              onClick={() => moveContextMenuTab(-1)}
            >
              <ChevronLeft size={15} aria-hidden="true" />
              <span>Переместить влево</span>
              <span className="wb-tab-menu__hint">Alt ←</span>
            </button>
          ) : null}

          {contextMenuCanMoveRight ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              aria-label={`Переместить вкладку «${tabTitle(contextMenu.tab)}» вправо`}
              onClick={() => moveContextMenuTab(1)}
            >
              <ChevronRight size={15} aria-hidden="true" />
              <span>Переместить вправо</span>
              <span className="wb-tab-menu__hint">Alt →</span>
            </button>
          ) : null}

          {isDesktopSplitAllowed ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              onClick={() => {
                onOpenInSplit(contextMenu.tab.kind, contextMenu.tab.id);
                setContextMenu(null);
              }}
            >
              <Columns2 size={15} aria-hidden="true" />
              <span>Открыть справа</span>
            </button>
          ) : null}

          {!contextMenu.tab.pinned ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              onClick={() => {
                onCloseTab(contextMenu.tab.kind, contextMenu.tab.id);
                setContextMenu(null);
              }}
            >
              <X size={15} aria-hidden="true" />
              <span>Закрыть вкладку</span>
            </button>
          ) : null}

          {hasOtherClosableTabs ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              onClick={() => {
                onCloseOtherTabs(contextMenu.tab.kind, contextMenu.tab.id);
                setContextMenu(null);
              }}
            >
              <X size={15} aria-hidden="true" />
              <span>Закрыть остальные</span>
            </button>
          ) : null}

          {hasClosableTabs ? (
            <button
              type="button"
              role="menuitem"
              className="wb-tab-menu__item"
              onClick={() => {
                onCloseAllTabs();
                setContextMenu(null);
              }}
            >
              <X size={15} aria-hidden="true" />
              <span>{hasPinnedTabs ? 'Закрыть незакреплённые' : 'Закрыть все вкладки'}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="wb-topbar__right">
        <button
          type="button"
          className="wb-search-trigger"
          aria-label={`Открыть быстрый поиск по разделам, урокам и заданиям (${isApplePlatform ? '⌘K' : 'Ctrl+K'})`}
          title={`Найти раздел, урок или задание (${isApplePlatform ? '⌘K' : 'Ctrl+K'})`}
          onClick={onOpenQuickSwitcher}
        >
          <Search size={16} aria-hidden="true" />
          <span className="wb-search-trigger__label">Поиск</span>
          <kbd className="wb-search-trigger__kbd" aria-hidden="true">
            {isApplePlatform ? '⌘K' : 'Ctrl K'}
          </kbd>
        </button>

        <button
          type="button"
          className="wb-icon-btn wb-guide-trigger"
          aria-label="Открыть подсказки и гид по интерфейсу"
          title="Открыть подсказки и гид по интерфейсу"
          onClick={onOpenGuide}
        >
          <CircleHelp size={18} aria-hidden="true" />
        </button>

        {authChecked && showTopbarSidebarToggle ? (
          user ? (
            <NotificationsPopover
              unreadCount={unreadNotifications}
              onUnreadChange={onUnreadChange}
              onNavigate={onNavigate}
            />
          ) : (
            <a
              href="/login"
              className="wb-overview-link wb-topbar__login"
              onClick={handleNavLinkClick('/login')}
            >
              Войти
            </a>
          )
        ) : null}

        {isDesktopSplitAllowed ? (
          <div className="wb-topbar__actions">
            <button
              ref={splitToggleBtnRef}
              type="button"
              className="wb-split-toggle"
              aria-pressed={isSplitActive}
              aria-label={isSplitActive ? 'Закрыть вторую панель' : 'Открыть второй документ справа'}
              title={isSplitActive ? 'Закрыть вторую панель' : 'Открыть второй документ рядом'}
              disabled={!canSplit && !isSplitActive}
              onClick={onToggleSplit}
            >
              <Columns2 size={16} aria-hidden="true" />
              <span>Рядом</span>
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
