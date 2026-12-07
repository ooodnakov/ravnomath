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
  return readMeta('anymath-landing-host').toLowerCase();
}

export function getDisplayLandingHost(): string {
  const configured = getConfiguredLandingHost();
  if (configured) return configured;
  if (typeof window !== 'undefined' && window.location?.host) {
    return window.location.host;
  }
  return 'anymath';
}

export function getConfiguredAppOrigin(): string {
  return trimTrailingSlash(readMeta('anymath-app-url'));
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
  if (typeof window !== 'undefined' && window.location?.host) {
    return window.location.host;
  }
  return 'anymath';
}

export function getConfiguredLandingOrigin(): string {
  return trimTrailingSlash(readMeta('anymath-landing-url'));
}

export function getConfiguredSupportEmail(): string {
  return readMeta('anymath-support-email');
}

export function getConfiguredTelegramBotHandle(): string {
  return readMeta('anymath-telegram-bot');
}

export function getDefaultMcpEndpoint(): string {
  const appOrigin = getConfiguredAppOrigin();
  if (appOrigin) return `${appOrigin}/api/mcp`;
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(window.location?.origin || '')) {
    return `${window.location.origin}/api/mcp`;
  }
  return '/api/mcp';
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
 * Builds a URL pointing to the main application (cross-subdomain when
 * `anymath-app-url` differs from the landing host, or a relative path locally).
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
