import type { MouseEvent } from 'react';

export type StudentRoute =
  | { view: 'homeworks' }
  | { view: 'homework'; id: string }
  | { view: 'notes' }
  | { view: 'note'; id: string };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseStudentRoute(pathname: string): StudentRoute {
  const hwMatch = /^\/homework\/([^/]+)\/?$/.exec(pathname);
  if (hwMatch) {
    return { view: 'homework', id: decodeSegment(hwMatch[1]) };
  }

  const noteMatch = /^\/notes\/([^/]+)\/?$/.exec(pathname);
  if (noteMatch) {
    return { view: 'note', id: decodeSegment(noteMatch[1]) };
  }

  if (pathname === '/notes' || pathname === '/notes/') {
    return { view: 'notes' };
  }

  return { view: 'homeworks' };
}

export function studentRoutePath(route: StudentRoute): string {
  switch (route.view) {
    case 'homeworks':
      return '/';
    case 'homework':
      return `/homework/${encodeURIComponent(route.id)}`;
    case 'notes':
      return '/notes';
    case 'note':
      return `/notes/${encodeURIComponent(route.id)}`;
  }
}

export function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey
  );
}

export interface NavigateOptions {
  replace?: boolean;
  scrollTop?: boolean;
}

export function navigate(to: string, options: NavigateOptions = {}): void {
  if (window.location.pathname === to) return;
  if (options.replace) {
    window.history.replaceState(null, '', to);
  } else {
    window.history.pushState(null, '', to);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
  if (options.scrollTop !== false) {
    window.scrollTo({ top: 0 });
  }
}
