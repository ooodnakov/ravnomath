import { extname } from 'node:path';
import type { AppMiddleware } from '../types.ts';

export const DEFAULT_LANDING_HOST = '';
export const DEFAULT_APP_URL = '';
export const DEFAULT_LANDING_URL = '';
export const DEFAULT_LEGACY_LANDING_HOSTS = '';
export const DEFAULT_LEGACY_APP_HOSTS = '';

export interface HostRoutingConfig {
  landingHost?: string | string[];
  appUrl?: string;
  landingUrl?: string;
  legacyLandingHosts?: string | string[];
  legacyAppHosts?: string | string[];
}

export interface ResolveHostActionInput extends HostRoutingConfig {
  host?: string;
  pathname?: string;
  search?: string;
}

export type HostAction =
  | { kind: 'api' }
  | { kind: 'asset' }
  | { kind: 'html'; mode: 'landing' | 'app' }
  | { kind: 'redirect'; status: 301 | 302; location: string };

export interface RenderHtmlForModeOptions {
  mode?: 'landing' | 'app';
  appUrl?: string;
  landingUrl?: string;
  landingHost?: string;
  supportEmail?: string;
  telegramBotHandle?: string;
}

const STATIC_ASSET_EXTS = new Set([
  '.js', '.mjs', '.css', '.map', '.json', '.svg', '.png', '.jpg', '.jpeg',
  '.webp', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.eot', '.txt', '.xml',
  '.webmanifest', '.pdf',
]);

export function isStaticAssetPath(pathname: unknown): boolean {
  if (typeof pathname !== 'string') return false;
  if (pathname.startsWith('/assets/')) return true;
  const ext = extname(pathname).toLowerCase();
  return Boolean(ext && STATIC_ASSET_EXTS.has(ext));
}

export function normalizeHost(rawHost: unknown): string {
  if (typeof rawHost !== 'string') return '';
  return rawHost
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');
}

function parseHostList(raw: unknown): Set<string> {
  const entries = Array.isArray(raw) ? raw : String(raw || '').split(',');
  return new Set(entries.map((entry) => normalizeHost(String(entry))).filter(Boolean));
}

function trimTrailingSlash(url: unknown): string {
  if (typeof url !== 'string') return '';
  return url.trim().replace(/\/+$/, '');
}

function extractHostFromUrl(url: string): string {
  if (!url) return '';
  try {
    return normalizeHost(new URL(url).host);
  } catch {
    return '';
  }
}

export function isLocalHost(host: unknown): boolean {
  const clean = normalizeHost(host);
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '[::1]';
}

function escapeHtmlAttr(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Decides how the production server handles an incoming request across
 * configured landing (`LANDING_HOST`) and app (`APP_URL`) hosts, while
 * issuing `301` permanent redirects for optional legacy hosts on non-`/api/*` requests.
 */
export function resolveHostAction({
  host = '',
  pathname = '/',
  search = '',
  landingHost = undefined,
  appUrl = undefined,
  landingUrl = undefined,
  legacyLandingHosts = undefined,
  legacyAppHosts = undefined,
}: ResolveHostActionInput = {}): HostAction {
  const cleanHost = normalizeHost(host);
  const cleanPath =
    typeof pathname === 'string' && pathname
      ? pathname.startsWith('/')
        ? pathname
        : `/${pathname}`
      : '/';
  const cleanSearch = typeof search === 'string' ? search : '';

  const effectiveLandingHost = landingHost || process.env.LANDING_HOST || DEFAULT_LANDING_HOST;
  const effectiveAppUrl = appUrl || process.env.APP_URL || DEFAULT_APP_URL;
  const effectiveLandingUrl = landingUrl || process.env.LANDING_URL || DEFAULT_LANDING_URL;
  const effectiveLegacyLanding =
    legacyLandingHosts !== undefined
      ? legacyLandingHosts
      : (process.env.LEGACY_LANDING_HOSTS ?? DEFAULT_LEGACY_LANDING_HOSTS);
  const effectiveLegacyApp =
    legacyAppHosts !== undefined
      ? legacyAppHosts
      : (process.env.LEGACY_APP_HOSTS ?? DEFAULT_LEGACY_APP_HOSTS);

  const landingHosts = parseHostList(effectiveLandingHost);
  const cleanLandingHost = landingHosts.values().next().value || '';
  const cleanAppUrl = trimTrailingSlash(effectiveAppUrl);
  const cleanLandingUrl = trimTrailingSlash(effectiveLandingUrl);
  const legacyLandingSet = parseHostList(effectiveLegacyLanding);
  const legacyAppSet = parseHostList(effectiveLegacyApp);

  if (
    cleanPath === '/api' ||
    cleanPath.startsWith('/api/') ||
    cleanPath.startsWith('/.well-known/oauth-') ||
    cleanPath === '/.well-known/openid-configuration'
  ) {
    return { kind: 'api' };
  }

  // Permanent 301 redirects from configured legacy domains to canonical landing/app URLs
  if (cleanHost && !isLocalHost(cleanHost)) {
    if (legacyAppSet.has(cleanHost) && cleanAppUrl && extractHostFromUrl(cleanAppUrl) !== cleanHost) {
      return {
        kind: 'redirect',
        status: 301,
        location: `${cleanAppUrl}${cleanPath}${cleanSearch}`,
      };
    }
    if (
      legacyLandingSet.has(cleanHost) &&
      cleanLandingUrl &&
      extractHostFromUrl(cleanLandingUrl) !== cleanHost
    ) {
      return {
        kind: 'redirect',
        status: 301,
        location: `${cleanLandingUrl}${cleanPath}${cleanSearch}`,
      };
    }
  }

  if (isStaticAssetPath(cleanPath)) {
    return { kind: 'asset' };
  }

  const isLandingPath = cleanPath === '/landing' || cleanPath === '/landing/';
  const isPublicLandingSubpage =
    cleanPath === '/try' ||
    cleanPath === '/try/' ||
    cleanPath === '/privacy' ||
    cleanPath === '/privacy/' ||
    cleanPath === '/terms' ||
    cleanPath === '/terms/';
  const onLandingHost = Boolean(cleanHost) && landingHosts.has(cleanHost);

  if (onLandingHost) {
    if (cleanPath === '/' || isLandingPath || isPublicLandingSubpage) {
      return { kind: 'html', mode: 'landing' };
    }
    if (cleanAppUrl) {
      return {
        kind: 'redirect',
        status: 302,
        location: `${cleanAppUrl}${cleanPath}${cleanSearch}`,
      };
    }
    return { kind: 'html', mode: 'app' };
  }

  if (isLandingPath) {
    if (cleanLandingUrl && cleanLandingHost && !isLocalHost(cleanHost)) {
      return {
        kind: 'redirect',
        status: 302,
        location: `${cleanLandingUrl}/`,
      };
    }
    return { kind: 'html', mode: 'landing' };
  }

  return { kind: 'html', mode: 'app' };
}

/**
 * Hono middleware enforcing canonical host redirects (`301` for legacy hosts,
 * `302` for cross-subdomain app/landing routes) on browser GET/HEAD requests
 * while keeping `/api/*` endpoints reachable across hosts during transition.
 */
export function createHostRoutingMiddleware({
  landingHost = undefined,
  appUrl = undefined,
  landingUrl = undefined,
  legacyLandingHosts = undefined,
  legacyAppHosts = undefined,
}: HostRoutingConfig = {}): AppMiddleware {
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      return next();
    }
    const url = new URL(c.req.url);
    const requestHost = c.req.header('x-forwarded-host') || c.req.header('host') || url.host;
    const action = resolveHostAction({
      host: requestHost,
      pathname: url.pathname,
      search: url.search,
      landingHost,
      appUrl,
      landingUrl,
      legacyLandingHosts,
      legacyAppHosts,
    });
    if (action.kind === 'redirect') {
      return c.redirect(action.location, action.status);
    }
    return next();
  };
}

const LANDING_TITLE = 'Математика — учебный план, тетрадь с формулами и проверка решений';
const LANDING_DESCRIPTION =
  'Платформа для занятий математикой с преподавателем: задания с автопроверкой, загрузка фото тетради по QR-коду, пометки на снимках, уроки в KaTeX и повторение тем по FSRS.';

export function renderHtmlForMode(
  indexHtml: string,
  {
    mode = 'app',
    appUrl = '',
    landingUrl = '',
    landingHost = '',
    supportEmail = '',
    telegramBotHandle = '',
  }: RenderHtmlForModeOptions = {},
): string {
  const cleanAppUrl = trimTrailingSlash(appUrl || process.env.APP_URL || DEFAULT_APP_URL);
  const cleanLandingUrl = trimTrailingSlash(
    landingUrl || process.env.LANDING_URL || DEFAULT_LANDING_URL,
  );
  const cleanLandingHost = normalizeHost(
    String(landingHost || process.env.LANDING_HOST || DEFAULT_LANDING_HOST).split(',')[0] || '',
  );
  const cleanSupportEmail = String(
    supportEmail || process.env.SUPPORT_EMAIL || process.env.SMTP_USER || '',
  ).trim();
  const rawBotHandle = String(telegramBotHandle || process.env.TELEGRAM_BOT_HANDLE || '').trim();
  const cleanBotHandle = rawBotHandle
    ? rawBotHandle.startsWith('@')
      ? rawBotHandle
      : `@${rawBotHandle}`
    : '';

  let html = String(indexHtml);

  const injected = [
    `<meta name="anymath-mode" content="${mode === 'landing' ? 'landing' : 'app'}" />`,
  ];
  if (cleanAppUrl) {
    injected.push(`<meta name="anymath-app-url" content="${escapeHtmlAttr(cleanAppUrl)}" />`);
  }
  if (cleanLandingUrl) {
    injected.push(
      `<meta name="anymath-landing-url" content="${escapeHtmlAttr(cleanLandingUrl)}" />`,
    );
  }
  if (cleanLandingHost) {
    injected.push(
      `<meta name="anymath-landing-host" content="${escapeHtmlAttr(cleanLandingHost)}" />`,
    );
  }
  if (cleanSupportEmail) {
    injected.push(
      `<meta name="anymath-support-email" content="${escapeHtmlAttr(cleanSupportEmail)}" />`,
    );
  }
  if (cleanBotHandle) {
    injected.push(
      `<meta name="anymath-telegram-bot" content="${escapeHtmlAttr(cleanBotHandle)}" />`,
    );
  }

  if (mode === 'landing') {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${LANDING_TITLE}</title>`);
    html = html.replace(
      /<meta\s+name="description"[\s\S]*?\/>/i,
      `<meta name="description" content="${escapeHtmlAttr(LANDING_DESCRIPTION)}" />`,
    );
    injected.push(
      '<meta property="og:type" content="website" />',
      '<meta property="og:locale" content="ru_RU" />',
      `<meta property="og:title" content="${escapeHtmlAttr(LANDING_TITLE)}" />`,
      `<meta property="og:description" content="${escapeHtmlAttr(LANDING_DESCRIPTION)}" />`,
    );
    if (cleanLandingUrl) {
      injected.push(
        `<meta property="og:url" content="${escapeHtmlAttr(`${cleanLandingUrl}/`)}" />`,
        `<link rel="canonical" href="${escapeHtmlAttr(`${cleanLandingUrl}/`)}" />`,
      );
    }
  }

  return html.replace('</head>', `    ${injected.join('\n    ')}\n  </head>`);
}
