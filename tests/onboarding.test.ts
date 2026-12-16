import { describe, expect, test } from 'bun:test';
import {
  ONBOARDING_SCOPE_LABELS,
  ONBOARDING_STEPS,
  hasSeenOnboarding,
  isOnboardingSuppressedByUrl,
  markOnboardingSeen,
  onboardingStorageKey,
  resetOnboardingSeen,
  shouldAutoOpenOnboarding,
} from '../src/components/onboardingStorage.ts';
import type { OnboardingScope } from '../src/components/onboardingStorage.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

describe('onboarding storage and step definitions', () => {
  test('namespaces completion state per scope and account id', () => {
    const storage = createMemoryStorage();
    expect(hasSeenOnboarding('student', 'user-1', storage)).toBe(false);
    expect(hasSeenOnboarding('student', 'user-2', storage)).toBe(false);
    expect(hasSeenOnboarding('teacher', 'user-1', storage)).toBe(false);

    markOnboardingSeen('student', 'user-1', storage);

    expect(hasSeenOnboarding('student', 'user-1', storage)).toBe(true);
    expect(hasSeenOnboarding('student', 'user-2', storage)).toBe(false);
    expect(hasSeenOnboarding('teacher', 'user-1', storage)).toBe(false);
    expect(hasSeenOnboarding('guest', null, storage)).toBe(false);

    resetOnboardingSeen('student', 'user-1', storage);
    expect(hasSeenOnboarding('student', 'user-1', storage)).toBe(false);
  });

  test('normalizes missing or blank account ids to guest', () => {
    expect(onboardingStorageKey('guest', null)).toBe('anymath:onboarding:v1:guest:guest');
    expect(onboardingStorageKey('guest', '   ')).toBe('anymath:onboarding:v1:guest:guest');
    expect(onboardingStorageKey('teacher', 't-42')).toBe('anymath:onboarding:v1:teacher:t-42');
  });

  test('respects URL suppression parameters for automated runs and deep links', () => {
    const storage = createMemoryStorage();
    expect(isOnboardingSuppressedByUrl('')).toBe(false);
    expect(isOnboardingSuppressedByUrl('?noguide=1')).toBe(true);
    expect(isOnboardingSuppressedByUrl('?guide=0')).toBe(true);
    expect(shouldAutoOpenOnboarding('student', 'u1', '', storage)).toBe(true);
    expect(shouldAutoOpenOnboarding('student', 'u1', '?noguide=1', storage)).toBe(false);

    markOnboardingSeen('student', 'u1', storage);
    expect(shouldAutoOpenOnboarding('student', 'u1', '', storage)).toBe(false);
  });

  test('all scopes define concise, clean Russian steps with no exclamation marks or emoji', () => {
    const scopes: OnboardingScope[] = ['student', 'guest', 'teacher'];
    const emojiRe = /\p{Extended_Pictographic}/u;

    for (const scope of scopes) {
      expect(ONBOARDING_SCOPE_LABELS[scope].length).toBeGreaterThan(5);
      const steps = ONBOARDING_STEPS[scope];
      expect(steps.length).toBeGreaterThanOrEqual(4);
      expect(steps.length).toBeLessThanOrEqual(6);

      const seenIds = new Set<string>();
      for (const step of steps) {
        expect(seenIds.has(step.id)).toBe(false);
        seenIds.add(step.id);

        const texts = [
          step.title,
          step.description,
          step.action?.label ?? '',
          ...(step.highlights?.map((h) => h.label) ?? []),
        ];
        for (const text of texts) {
          expect(text.includes('!')).toBe(false);
          expect(emojiRe.test(text)).toBe(false);
        }
        if (step.action) {
          expect(step.action.href.startsWith('/')).toBe(true);
        }
      }
    }
  });
});
