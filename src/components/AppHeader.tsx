import type { MouseEvent, ReactNode } from 'react';
import { isPlainLeftClick, navigate } from '../navigation';

interface AppHeaderProps {
  actions?: ReactNode;
  wide?: boolean;
  activeSection?: 'homeworks' | 'notes';
  onBrandClick?: () => void;
}

export function AppHeader({
  actions,
  wide = false,
  activeSection,
  onBrandClick,
}: AppHeaderProps) {
  const handleLink = (to: string, callback?: () => void) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    if (callback) {
      callback();
    } else {
      navigate(to);
    }
  };

  return (
    <header className="app-header">
      <div className={`wrap${wide ? ' wrap--wide' : ''} app-header__inner`}>
        <a
          className="wordmark"
          href="/"
          onClick={handleLink('/', onBrandClick)}
        >
          <span className="wordmark__mark" aria-hidden="true" />
          <span>Математика</span>
        </a>
        {actions ? (
          <nav className="app-header__nav" aria-label="Действия">
            {actions}
          </nav>
        ) : activeSection ? (
          <nav className="app-header__nav app-header__sections" aria-label="Разделы">
            <a
              className={`header-link${activeSection === 'homeworks' ? ' header-link--active' : ''}`}
              href="/"
              aria-current={activeSection === 'homeworks' ? 'page' : undefined}
              onClick={handleLink('/', activeSection === 'homeworks' ? onBrandClick : undefined)}
            >
              Задания
            </a>
            <a
              className={`header-link${activeSection === 'notes' ? ' header-link--active' : ''}`}
              href="/notes"
              aria-current={activeSection === 'notes' ? 'page' : undefined}
              onClick={handleLink('/notes')}
            >
              Конспекты
            </a>
          </nav>
        ) : null}
      </div>
    </header>
  );
}
