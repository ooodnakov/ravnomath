import { extname } from 'node:path';

const STATIC_ASSET_EXTS = new Set([
  '.js', '.mjs', '.css', '.map', '.json', '.svg', '.png', '.jpg', '.jpeg',
  '.webp', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.eot', '.txt', '.xml',
  '.webmanifest', '.pdf',
]);

export function isStaticAssetPath(pathname) {
  if (typeof pathname !== 'string') return false;
  if (pathname.startsWith('/assets/')) return true;
  const ext = extname(pathname).toLowerCase();
  return Boolean(ext && STATIC_ASSET_EXTS.has(ext));
}

export function normalizeHost(rawHost) {
  if (typeof rawHost !== 'string') return '';
  return rawHost
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');
}

function trimTrailingSlash(url) {
  if (typeof url !== 'string') return '';
  return url.trim().replace(/\/+$/, '');
}

export function isLocalHost(host) {
  const clean = normalizeHost(host);
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '[::1]';
}

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Decides how the production server handles an incoming request across
 * `example.com` (landing) and `app.example.com` (main app).
 * `landingHost` may contain a comma-separated list of landing hostnames
 * (e.g. `example.com,legacy.example.com`) for smooth domain migrations.
 */
export function resolveHostAction({
  host = '',
  pathname = '/',
  search = '',
  landingHost = '',
  appUrl = '',
  landingUrl = '',
} = {}) {
  const cleanHost = normalizeHost(host);
  const landingHosts = new Set(
    String(landingHost || '')
      .split(',')
      .map((entry) => normalizeHost(entry))
      .filter(Boolean),
  );
  const cleanLandingHost = landingHosts.values().next().value || '';
  const cleanAppUrl = trimTrailingSlash(appUrl);
  const cleanLandingUrl = trimTrailingSlash(landingUrl);

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return { kind: 'api' };
  }

  if (isStaticAssetPath(pathname)) {
    return { kind: 'asset' };
  }

  const isLandingPath = pathname === '/landing' || pathname === '/landing/';
  const onLandingHost = Boolean(cleanHost) && landingHosts.has(cleanHost);

  if (onLandingHost) {
    if (pathname === '/' || isLandingPath) {
      return { kind: 'html', mode: 'landing' };
    }
    if (cleanAppUrl) {
      return {
        kind: 'redirect',
        status: 302,
        location: `${cleanAppUrl}${pathname}${search || ''}`,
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

const LANDING_TITLE = 'Математика — учебный план, тетрадь с формулами и проверка решений';
const LANDING_DESCRIPTION =
  'Платформа для занятий математикой с преподавателем: задания с автопроверкой, загрузка фото тетради по QR-коду, пометки на снимках, уроки в KaTeX и повторение тем по FSRS.';

export function renderHtmlForMode(
  indexHtml,
  { mode = 'app', appUrl = '', landingUrl = '', landingHost = '' } = {},
) {
  const cleanAppUrl = trimTrailingSlash(appUrl);
  const cleanLandingUrl = trimTrailingSlash(landingUrl);
  const cleanLandingHost = normalizeHost(String(landingHost || '').split(',')[0] || '');

  let html = String(indexHtml);

  const injected = [`<meta name="anymath-mode" content="${mode === 'landing' ? 'landing' : 'app'}" />`];
  if (cleanAppUrl) {
    injected.push(`<meta name="anymath-app-url" content="${escapeHtmlAttr(cleanAppUrl)}" />`);
  }
  if (cleanLandingUrl) {
    injected.push(`<meta name="anymath-landing-url" content="${escapeHtmlAttr(cleanLandingUrl)}" />`);
  }
  if (cleanLandingHost) {
    injected.push(`<meta name="anymath-landing-host" content="${escapeHtmlAttr(cleanLandingHost)}" />`);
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
