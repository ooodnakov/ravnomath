export interface AccentPreset {
  id: string;
  label: string;
  accent: string;
  strong: string;
  soft: string;
  rgb: string;
  tint: string;
  light: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: 'cobalt', label: 'Кобальт', accent: '#1f4fd8', strong: '#173fae', soft: '#e7ecfb', rgb: '31, 79, 216', tint: '#f2f5fd', light: '#7ea1f0' },
  { id: 'teal', label: 'Бирюза', accent: '#0f7480', strong: '#0b5b65', soft: '#e0eff0', rgb: '15, 116, 128', tint: '#eef6f6', light: '#5fa6ae' },
  { id: 'forest', label: 'Изумруд', accent: '#1d6b46', strong: '#155237', soft: '#e3f0e9', rgb: '29, 107, 70', tint: '#edf5f0', light: '#5f9c7c' },
  { id: 'terracotta', label: 'Терракота', accent: '#a24a28', strong: '#82391e', soft: '#f6e7df', rgb: '162, 74, 40', tint: '#faf1ec', light: '#c58a6d' },
  { id: 'graphite', label: 'Графит', accent: '#45535b', strong: '#333f46', soft: '#eaedee', rgb: '69, 83, 91', tint: '#f1f3f4', light: '#8a99a1' },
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
  root.style.setProperty('--accent-strong', preset.strong);
  root.style.setProperty('--accent-soft', preset.soft);
  root.style.setProperty('--accent-rgb', preset.rgb);
  root.style.setProperty('--surface-tint', preset.tint);
  root.style.setProperty('--chart-secondary', preset.light);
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
