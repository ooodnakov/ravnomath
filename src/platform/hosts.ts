function readMeta(name: string): string {
  if (typeof document === 'undefined') return '';
  const el = document.querySelector(`meta[name="${name}"]`);
  return el?.getAttribute('content')?.trim() ?? '';
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function isLocalHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '::1';
}

export function getConfiguredLandingHost(): string {
  const meta = readMeta('anymath-landing-host').toLowerCase();
  if (meta) return meta;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'legacy.example.com' || host === 'app.legacy.example.com') {
      return 'legacy.example.com';
    }
  }
  return 'example.com';
}

export function getConfiguredAppOrigin(): string {
  const meta = trimTrailingSlash(readMeta('anymath-app-url'));
  if (meta) return meta;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'example.com') return 'https://app.example.com';
    if (host === 'legacy.example.com') return 'https://app.legacy.example.com';
  }
  return '';
}

export function getConfiguredAppHost(): string {
  const origin = getConfiguredAppOrigin();
  if (origin) {
    try {
      return new URL(origin).hostname;
    } catch {
      // fall through
    }
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'legacy.example.com' || host === 'app.legacy.example.com') {
      return 'app.legacy.example.com';
    }
  }
  return 'app.example.com';
}

export function getConfiguredLandingOrigin(): string {
  const meta = trimTrailingSlash(readMeta('anymath-landing-url'));
  if (meta) return meta;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'app.example.com') return 'https://example.com';
    if (host === 'app.legacy.example.com') return 'https://legacy.example.com';
  }
  return '';
}

export function isLandingRoute(pathname: string, search: string): boolean {
  if (pathname === '/landing' || pathname === '/landing/') {
    return true;
  }

  try {
    if (new URLSearchParams(search).get('landing') === '1') {
      return true;
    }
  } catch {
    // Ignore malformed query strings.
  }

  if (typeof window === 'undefined') return false;

  const mode = readMeta('anymath-mode');
  if (mode === 'landing' && pathname === '/') {
    return true;
  }

  const landingHost = getConfiguredLandingHost();
  if (landingHost && window.location.hostname.toLowerCase() === landingHost && pathname === '/') {
    return true;
  }

  return false;
}

/**
 * Builds a URL pointing to the main application (`app.example.com` when
 * viewed from the landing host, or a relative path during local development).
 */
export function buildAppHref(path = '/'): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (typeof window === 'undefined') return normalized;
  if (isLocalHostname(window.location.hostname)) return normalized;

  const appOrigin = getConfiguredAppOrigin();
  if (!appOrigin) return normalized;

  try {
    const targetOrigin = new URL(appOrigin).origin;
    if (targetOrigin !== window.location.origin) {
      return `${targetOrigin}${normalized}`;
    }
  } catch {
    return normalized;
  }

  return normalized;
}

export function isExternalAppNavigation(): boolean {
  if (typeof window === 'undefined') return false;
  if (isLocalHostname(window.location.hostname)) return false;
  const appOrigin = getConfiguredAppOrigin();
  if (!appOrigin) return false;
  try {
    return new URL(appOrigin).origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function buildLandingHref(): string {
  if (typeof window === 'undefined') return '/landing';
  if (isLocalHostname(window.location.hostname)) return '/landing';
  const origin = getConfiguredLandingOrigin();
  return origin ? `${origin}/` : '/';
}
