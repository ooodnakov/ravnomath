import type { MouseEvent } from 'react';

export type StudentRoute =
  | { view: 'plan' }
  | { view: 'courses' }
  | { view: 'profile' }
  | { view: 'messages' }
  | { view: 'homeworks' }
  | { view: 'homework'; id: string }
  | { view: 'assignment'; id: string }
  | { view: 'submission'; id: string }
  | { view: 'mastery' }
  | { view: 'boards' }
  | { view: 'board'; id: string }
  | { view: 'notes' }
  | { view: 'note'; id: string };

export function decodeRouteSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseStudentRoute(pathname: string): StudentRoute {
  if (pathname === '/plan' || pathname === '/plan/') {
    return { view: 'plan' };
  }

  if (pathname === '/courses' || pathname === '/courses/') {
    return { view: 'courses' };
  }

  if (pathname === '/profile' || pathname === '/profile/') {
    return { view: 'profile' };
  }

  if (pathname === '/messages' || pathname === '/messages/') {
    return { view: 'messages' };
  }

  if (pathname === '/mastery' || pathname === '/mastery/') {
    return { view: 'mastery' };
  }

  const boardMatch = /^\/boards\/([^/]+)\/?$/.exec(pathname);
  if (boardMatch) {
    return { view: 'board', id: decodeRouteSegment(boardMatch[1]) };
  }

  if (pathname === '/boards' || pathname === '/boards/') {
    return { view: 'boards' };
  }

  const assignmentMatch = /^\/assignments?\/([^/]+)\/?$/.exec(pathname);
  if (assignmentMatch) {
    return { view: 'assignment', id: decodeRouteSegment(assignmentMatch[1]) };
  }

  const submissionMatch = /^\/submissions?\/([^/]+)\/?$/.exec(pathname);
  if (submissionMatch) {
    return { view: 'submission', id: decodeRouteSegment(submissionMatch[1]) };
  }

  const hwMatch = /^\/homework\/([^/]+)\/?$/.exec(pathname);
  if (hwMatch) {
    return { view: 'homework', id: decodeRouteSegment(hwMatch[1]) };
  }

  const noteMatch = /^\/notes\/([^/]+)\/?$/.exec(pathname);
  if (noteMatch) {
    return { view: 'note', id: decodeRouteSegment(noteMatch[1]) };
  }

  if (pathname === '/notes' || pathname === '/notes/') {
    return { view: 'notes' };
  }

  return { view: 'homeworks' };
}

export function studentRoutePath(route: StudentRoute): string {
  switch (route.view) {
    case 'plan':
      return '/plan';
    case 'courses':
      return '/courses';
    case 'profile':
      return '/profile';
    case 'messages':
      return '/messages';
    case 'mastery':
      return '/mastery';
    case 'boards':
      return '/boards';
    case 'board':
      return `/boards/${encodeURIComponent(route.id)}`;
    case 'homeworks':
      return '/';
    case 'homework':
      return `/homework/${encodeURIComponent(route.id)}`;
    case 'assignment':
      return `/assignment/${encodeURIComponent(route.id)}`;
    case 'submission':
      return `/submission/${encodeURIComponent(route.id)}`;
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
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === to) return;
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
