import { useEffect, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent, RefObject } from 'react';
import {
  Check,
  ClipboardCheck,
  ClipboardList,
  Columns2,
  FileText,
  PanelLeftOpen,
  Pin,
  PinOff,
  X,
} from 'lucide-react';
import { isPlainLeftClick } from '../navigation';
import type { StudentRoute } from '../navigation';
import { NotificationsPopover } from '../platform/NotificationsPopover';
import type { PlatformUser } from '../platform/studentTypes';
import { makeItemKey, parseItemKey } from './workbenchState';
import type { ActiveKey, ItemKey, ItemKind, WorkbenchTab } from './workbenchState';

export function renderTabIcon(kind: ItemKind, className: string) {
  if (kind === 'submission') {
    return <ClipboardCheck size={15} className={className} aria-hidden="true" />;
  }
  if (kind === 'homework' || kind === 'assignment') {
    return <ClipboardList size={15} className={className} aria-hidden="true" />;
  }
  return <FileText size={15} className={className} aria-hidden="true" />;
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
  mobileDrawerOpen: boolean;
  sidebarCollapsed: boolean;
  isDesktopSplitAllowed: boolean;
  isSplitActive: boolean;
  canSplit: boolean;
  openSidebarBtnRef: RefObject<HTMLButtonElement | null>;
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
  mobileDrawerOpen,
  sidebarCollapsed,
  isDesktopSplitAllowed,
  isSplitActive,
  canSplit,
  openSidebarBtnRef,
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
}: WorkbenchTabBarProps) {
  const tabTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabItemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const overviewNavRef = useRef<HTMLElement | null>(null);
  const draggedKeyRef = useRef<ItemKey | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [draggingKey, setDraggingKey] = useState<ItemKey | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState | null>(null);
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);

  const showDocumentTabs = !isMobileDrawerMode && tabs.length > 0;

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
    if (!contextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setContextMenu(null);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setContextMenu(null);
      }
    };
    const onDismiss = () => setContextMenu(null);

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [contextMenu]);

  const handleNavLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (tabs.length < 2) return;
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }

    const keys = tabs.map((tab) => makeItemKey(tab.kind, tab.id));
    const currentIndex = keys.findIndex(
      (key) => tabTriggerRefs.current[key] === document.activeElement,
    );
    if (currentIndex === -1) return;

    event.preventDefault();

    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const currentKey = keys[currentIndex];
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
    const menuWidth = 236;
    const menuHeight = 256;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8));
    const anchorY = rect.bottom + 4;
    const y = Math.max(8, Math.min(anchorY, window.innerHeight - menuHeight - 8));
    setContextMenu({ tab, x, y });
  };

  const hasClosableTabs = tabs.some((tab) => !tab.pinned);

  const hasOtherClosableTabs = contextMenu
    ? tabs.some(
        (tab) =>
          !tab.pinned &&
          !(tab.kind === contextMenu.tab.kind && tab.id === contextMenu.tab.id),
      )
    : false;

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
          <PanelLeftOpen size={18} aria-hidden="true" />
        </button>
      ) : null}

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

      {showDocumentTabs ? <span className="wb-topbar__sep" aria-hidden="true" /> : null}

      <div
        className="wb-topbar__rail"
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
            {tabs.map((tab) => {
              const key = makeItemKey(tab.kind, tab.id);
              const isActive = activeKey === key;
              const isPinned = Boolean(tab.pinned);
              const isPreview = Boolean(tab.preview) && !isPinned;
              const label = tabTitle(tab);
              const hasDraft = tab.kind === 'homework' && draftIds.has(tab.id);
              const isDragging = draggingKey === key;
              const dropSide = dropIndicator?.key === key ? dropIndicator.side : undefined;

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
                    aria-selected={isActive}
                    className="wb-tab__trigger"
                    title={
                      isPinned
                        ? `${label} (закреплена)`
                        : isPreview
                          ? `${label} (предпросмотр — двойной клик, чтобы оставить открытой)`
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
                    {hasDraft ? <span className="wb-draft-dot" aria-hidden="true" /> : null}
                  </button>

                  <button
                    type="button"
                    draggable={false}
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

                  {!isPinned ? (
                    <button
                      type="button"
                      draggable={false}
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

      {showDocumentTabs && hasClosableTabs ? (
        <button
          type="button"
          className="wb-icon-btn wb-topbar__close-all"
          aria-label="Закрыть все открытые вкладки"
          title="Закрыть все открытые вкладки"
          onClick={onCloseAllTabs}
        >
          <span className="wb-hit-visual">
            <X size={15} aria-hidden="true" />
          </span>
        </button>
      ) : null}

      {contextMenu ? (
        <div
          ref={menuRef}
          className="sheet wb-tab-menu"
          role="menu"
          aria-label="Действия со вкладкой"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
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
              <span>Оставить открытой</span>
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
              <span>Закрыть все вкладки</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="wb-topbar__right">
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
              type="button"
              className="wb-split-toggle"
              aria-pressed={isSplitActive}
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
