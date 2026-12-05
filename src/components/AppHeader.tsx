import type { ReactNode } from 'react';

interface AppHeaderProps {
  actions?: ReactNode;
  wide?: boolean;
}

export function AppHeader({ actions, wide = false }: AppHeaderProps) {
  return (
    <header className="app-header">
      <div className={`wrap${wide ? ' wrap--wide' : ''} app-header__inner`}>
        <a className="wordmark" href="/">
          <span className="wordmark__mark" aria-hidden="true" />
          <span>Математика</span>
        </a>
        {actions ? <nav className="app-header__nav">{actions}</nav> : null}
      </div>
    </header>
  );
}
