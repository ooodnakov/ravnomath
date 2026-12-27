import { describe, expect, test } from 'bun:test';
import { expressionsEquivalent } from '../shared/math/expression.ts';

describe('expression equivalence: narrow domains near zero', () => {
  test('accepts equivalent expressions sampled inside a narrow near-zero domain', () => {
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-25x^2)')).toBe(true);
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-(5*x)^2)')).toBe(true);
    expect(expressionsEquivalent('sqrt(1-25x^2)', '(1-25*x^2)^(1/2)')).toBe(true);
    expect(expressionsEquivalent('sqrt(1-100x^2)', 'sqrt(1-(10*x)^2)')).toBe(true);
    expect(expressionsEquivalent('sqrt(1-1e6*x^2)', 'sqrt(1-(1e3*x)^2)')).toBe(true);
  });

  test('supports narrow near-zero domains over multiple variables', () => {
    expect(expressionsEquivalent('sqrt(1-25x^2-25y^2)', 'sqrt(1-25*(x^2+y^2))')).toBe(true);
    expect(expressionsEquivalent('sqrt(1-25x^2-25y^2)', 'sqrt(1-25x^2-24y^2)')).toBe(false);
  });

  test('rejects inequivalent expressions sharing or shrinking a narrow domain', () => {
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-24x^2)')).toBe(false);
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-100x^2)')).toBe(false);
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1+25x^2)')).toBe(false);
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-(5*x)^2) + 0.01')).toBe(false);
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-25*(x+0.001)^2)')).toBe(false);
  });

  test('rejects expressions whose domain is empty or malformed', () => {
    expect(expressionsEquivalent('sqrt(-1-25x^2)', 'sqrt(-1-(5*x)^2)')).toBe(false);
    expect(expressionsEquivalent('sqrt(-1-25x^2)', 'sqrt(-1-25x^2)')).toBe(false);
    expect(expressionsEquivalent('sqrt(1-25x^2)', 'sqrt(1-25x^2')).toBe(false);
    expect(expressionsEquivalent('sqrt(1-25x^2', 'sqrt(1-25x^2)')).toBe(false);
  });
});
