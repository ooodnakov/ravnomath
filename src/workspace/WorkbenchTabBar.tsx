import { useEffect, useRef } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import {
  ClipboardCheck,
  ClipboardList,
  Columns2,
  FileText,
  PanelLeftOpen,
  X,
} from 'lucide-react';
import { isPlainLeftClick } from '../navigation';
import type { StudentRoute } from '../navigation';
import { NotificationsPopover } from '../platform/NotificationsPopover';
import type { PlatformUser } from '../platform/studentTypes';
import { makeItemKey } from './workbenchState';
import type { ActiveKey, ItemKind, WorkbenchTab } from './workbenchState';

export function renderTabIcon(kind: ItemKind, className: string) {
  if (kind === 'submission') {
    return <ClipboardCheck size={15} className={className} aria-hidden="true" />;
  }
  if (kind === 'homework' || kind === 'assignment') {
    return <ClipboardList size={15} className={className} aria-hidden="true" />;
  }
  return <FileText size={15} className={className} aria-hidden="true" />;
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
  onUnreadChange,
  onToggleSplit,
}: WorkbenchTabBarProps) {
  const tabTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabItemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const showDocumentTabs = !isMobileDrawerMode && tabs.length > 0;

  useEffect(() => {
    if (!showDocumentTabs || !activeItem) return;
    const key = makeItemKey(activeItem.kind, activeItem.id);
    const tabEl = tabItemRefs.current[key] ?? tabTriggerRefs.current[key];
    tabEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [showDocumentTabs, activeItem?.kind, activeItem?.id, tabs.length]);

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

      <nav className="wb-overview-nav" aria-label="Разделы">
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
              href="/mastery"
              className="wb-overview-link"
              aria-current={route.view === 'mastery' ? 'page' : undefined}
              onClick={handleNavLinkClick('/mastery')}
            >
              Прогресс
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

      <div className="wb-topbar__rail">
        {showDocumentTabs ? (
          <div
            className="wb-tabs"
            role="tablist"
            aria-label="Открытые вкладки"
            onKeyDown={handleTabListKeyDown}
          >
            {tabs.map((tab) => {
              const key = makeItemKey(tab.kind, tab.id);
              const isActive = activeKey === key;
              const label = tabTitle(tab);
              const hasDraft = tab.kind === 'homework' && draftIds.has(tab.id);
              return (
                <div
                  key={key}
                  ref={(element) => {
                    tabItemRefs.current[key] = element;
                  }}
                  className="wb-tab"
                  data-active={isActive || undefined}
                >
                  <button
                    ref={(element) => {
                      tabTriggerRefs.current[key] = element;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className="wb-tab__trigger"
                    title={label}
                    onClick={() => onOpenItem(tab.kind, tab.id)}
                    onMouseDown={(event) => {
                      if (event.button === 1) event.preventDefault();
                    }}
                    onAuxClick={(event) => {
                      if (event.button === 1) {
                        event.preventDefault();
                        onCloseTab(tab.kind, tab.id);
                      }
                    }}
                  >
                    {renderTabIcon(tab.kind, 'wb-tab__icon')}
                    <span className="wb-tab__title">{label}</span>
                    {hasDraft ? <span className="wb-draft-dot" aria-hidden="true" /> : null}
                  </button>
                  <button
                    type="button"
                    className="wb-tab__close"
                    aria-label={`Закрыть вкладку «${label}»`}
                    onClick={() => onCloseTab(tab.kind, tab.id)}
                  >
                    <span className="wb-hit-visual">
                      <X size={14} aria-hidden="true" />
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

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
