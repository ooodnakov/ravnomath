import type { MouseEvent } from 'react';
import {
  BookOpen,
  CalendarCheck2,
  ClipboardList,
  LogIn,
  MessageSquare,
} from 'lucide-react';
import { isPlainLeftClick } from '../navigation';
import type { StudentRoute } from '../navigation';
import type { PlatformUser } from '../platform/studentTypes';

export const MOBILE_BOTTOM_NAV_QUERY = '(max-width: 768px)';

export interface MobileBottomNavProps {
  route: StudentRoute;
  user: PlatformUser | null;
  chatUnread: number;
  onNavigate: (to: string) => void;
}

interface NavDestination {
  key: string;
  href: string;
  label: string;
  active: boolean;
  badge?: number;
  icon: typeof CalendarCheck2;
}

export function MobileBottomNav({
  route,
  user,
  chatUnread,
  onNavigate,
}: MobileBottomNavProps) {
  const isHomeworksActive =
    route.view === 'homeworks' ||
    route.view === 'homework' ||
    route.view === 'assignment' ||
    route.view === 'submission';
  const isNotesActive = route.view === 'notes' || route.view === 'note';

  const items: NavDestination[] = user
    ? [
        {
          key: 'plan',
          href: '/plan',
          label: 'План',
          active: route.view === 'plan',
          icon: CalendarCheck2,
        },
        {
          key: 'homeworks',
          href: '/homeworks',
          label: 'Задания',
          active: isHomeworksActive,
          icon: ClipboardList,
        },
        {
          key: 'notes',
          href: '/notes',
          label: 'Уроки',
          active: isNotesActive,
          icon: BookOpen,
        },
        {
          key: 'messages',
          href: '/messages',
          label: 'Чат',
          active: route.view === 'messages',
          badge: chatUnread > 0 ? chatUnread : undefined,
          icon: MessageSquare,
        },
      ]
    : [
        {
          key: 'homeworks',
          href: '/homeworks',
          label: 'Задания',
          active: isHomeworksActive,
          icon: ClipboardList,
        },
        {
          key: 'notes',
          href: '/notes',
          label: 'Уроки',
          active: isNotesActive,
          icon: BookOpen,
        },
        {
          key: 'login',
          href: '/login',
          label: 'Войти',
          active: false,
          icon: LogIn,
        },
      ];

  const handleLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  return (
    <nav className="wb-bottom-nav" aria-label="Разделы">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <a
            key={item.key}
            href={item.href}
            className="wb-bottom-nav__item"
            aria-current={item.active ? 'page' : undefined}
            onClick={handleLinkClick(item.href)}
          >
            <span className="wb-bottom-nav__icon-wrap">
              <Icon size={20} strokeWidth={1.9} aria-hidden="true" />
              {item.badge !== undefined ? (
                <span
                  className="wb-bottom-nav__badge num"
                  aria-label={`Непрочитанных: ${item.badge}`}
                >
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              ) : null}
            </span>
            <span className="wb-bottom-nav__label">{item.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
