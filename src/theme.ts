export interface AccentPreset {
  id: string;
  label: string;
  accent: string;
  rgb: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: 'cobalt', label: 'Кобальт', accent: '#1f4fd8', rgb: '31, 79, 216' },
  { id: 'teal', label: 'Бирюза', accent: '#0f7480', rgb: '15, 116, 128' },
  { id: 'forest', label: 'Изумруд', accent: '#1d6b46', rgb: '29, 107, 70' },
  { id: 'terracotta', label: 'Терракота', accent: '#a24a28', rgb: '162, 74, 40' },
  { id: 'graphite', label: 'Графит', accent: '#45535b', rgb: '69, 83, 91' },
];

export const DEFAULT_ACCENT_ID = ACCENT_PRESETS[0].id;

const ACCENT_STORAGE_KEY = 'anymath:accent';

export function isAccentId(value: string): boolean {
  return ACCENT_PRESETS.some((preset) => preset.id === value);
}

export function readAccentId(): string {
  try {
    const stored = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (stored && isAccentId(stored)) return stored;
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return DEFAULT_ACCENT_ID;
}

export function applyAccent(id: string): string {
  const preset = ACCENT_PRESETS.find((item) => item.id === id) ?? ACCENT_PRESETS[0];
  const root = document.documentElement;
  root.style.setProperty('--accent', preset.accent);
  root.style.setProperty('--accent-rgb', preset.rgb);
  root.dataset.accent = preset.id;
  try {
    window.localStorage.setItem(ACCENT_STORAGE_KEY, preset.id);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return preset.id;
}

export function initAccent(): void {
  applyAccent(readAccentId());
}

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'anymath:theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function isThemeMode(value: string): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function readThemeMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored && isThemeMode(stored)) return stored;
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return 'system';
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'system') {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(DARK_QUERY).matches
      ? 'dark'
      : 'light';
  }
  return mode;
}

export function applyThemeMode(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', resolved === 'dark' ? '#0f1418' : '#eef1f3');
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return resolved;
}

export function initTheme(): void {
  applyThemeMode(readThemeMode());
  watchSystemTheme(() => {
    if (readThemeMode() === 'system') applyThemeMode('system');
  });
}

export function watchSystemTheme(onChange: (resolved: ResolvedTheme) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const query = window.matchMedia(DARK_QUERY);
  const listener = () => onChange(query.matches ? 'dark' : 'light');
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
