import type { GrammaticalGender } from '../types';

export const GUEST_GENDER_STORAGE_KEY = 'anymath-gender-pref';
export const GUEST_GENDER_CHANGE_EVENT = 'anymath:gender-pref-change';

export function normalizeGrammaticalGender(value: unknown): GrammaticalGender {
  if (value === 'female' || value === 'male' || value === 'neutral') {
    return value;
  }
  return 'neutral';
}

export function getGuestGender(): GrammaticalGender {
  if (typeof window === 'undefined') return 'neutral';
  try {
    return normalizeGrammaticalGender(window.localStorage.getItem(GUEST_GENDER_STORAGE_KEY));
  } catch {
    return 'neutral';
  }
}

export function setGuestGender(gender: GrammaticalGender): void {
  const normalized = normalizeGrammaticalGender(gender);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_GENDER_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage quota or private mode errors.
  }
  window.dispatchEvent(
    new CustomEvent<GrammaticalGender>(GUEST_GENDER_CHANGE_EVENT, { detail: normalized }),
  );
}
