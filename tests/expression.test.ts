import { describe, expect, test } from 'bun:test';
import { evaluateExpression, expressionsEquivalent, parseExpression } from '../shared/math/expression.ts';
import { grade, validateHomework, type HomeworkData } from '../lib.ts';

describe('expression declarations and reserved constants', () => {
  test('e stays Euler constant unless explicitly declared as a variable', () => {
    const constant = parseExpression('e + 1');
    expect(constant.ok).toBe(true);
    if (constant.ok) {
      expect(constant.variables).toEqual([]);
      expect(evaluateExpression(constant.ast)).toBeCloseTo(Math.E + 1, 12);
    }

    const declared = parseExpression('e + 1', { variables: ['e'] });
    expect(declared.ok).toBe(true);
    if (declared.ok) {
      expect(declared.variables).toEqual(['e']);
      expect(evaluateExpression(declared.ast, { e: 5 })).toBeCloseTo(6, 12);
      expect(Number.isNaN(evaluateExpression(declared.ast, {}))).toBe(true);
    }

    expect(expressionsEquivalent('e + 1', 'exp(1) + 1')).toBe(true);
    expect(expressionsEquivalent('e + 1', 'e + 1', { variables: ['e'] })).toBe(true);
    expect(expressionsEquivalent('e + 1', 'exp(1) + 1', { variables: ['e'] })).toBe(false);
    expect(expressionsEquivalent('e * e', 'e^2', { variables: ['e'] })).toBe(true);
    expect(expressionsEquivalent('e^2', 'exp(2)', { variables: ['e'] })).toBe(false);
  });

  test('declared variable names are threaded through validation and server-side grading', () => {
    const hw: HomeworkData = {
      title: 'Переменная e и константа e',
      questions: [
        {
          id: 'e-var',
          type: 'expression',
          prompt: 'Упрости выражение с переменной e',
          answer: 'e + 1',
          variables: ['e'],
        },
        {
          id: 'e-var-wrong',
          type: 'expression',
          prompt: 'Упрости выражение с переменной e',
          answer: 'e + 1',
          variables: ['e'],
        },
        {
          id: 'e-var-numeric',
          type: 'expression',
          prompt: 'Упрости выражение с переменной e',
          answer: 'e + 1',
          variables: ['e'],
        },
        {
          id: 'e-var-power',
          type: 'expression',
          prompt: 'Упрости выражение с переменной e',
          answer: 'e^2',
          variables: ['e'],
        },
        {
          id: 'e-var-power-wrong',
          type: 'expression',
          prompt: 'Упрости выражение с переменной e',
          answer: 'e^2',
          variables: ['e'],
        },
        {
          id: 'e-const',
          type: 'expression',
          prompt: 'Упрости выражение с числом e',
          answer: 'e + 1',
        },
        {
          id: 'e-const-power',
          type: 'expression',
          prompt: 'Упрости выражение с числом e',
          answer: 'e^x',
          variables: ['x'],
        },
      ],
    };

    expect(validateHomework(hw)).toBeNull();

    const graded = grade(hw, {
      'e-var': 'e + 1',
      'e-var-wrong': 'exp(1) + 1',
      'e-var-numeric': '2.718281828459045 + 1',
      'e-var-power': 'e * e',
      'e-var-power-wrong': 'exp(2)',
      'e-const': 'exp(1) + 1',
      'e-const-power': 'exp(x)',
    });

    expect(graded.error).toBeUndefined();
    expect(graded.results).toEqual({
      'e-var': true,
      'e-var-wrong': false,
      'e-var-numeric': false,
      'e-var-power': true,
      'e-var-power-wrong': false,
      'e-const': true,
      'e-const-power': true,
    });
  });

  test('invalid expressions and malformed declarations are rejected without throwing', () => {
    expect(
      validateHomework({
        title: 'Плохое выражение',
        questions: [
          {
            id: 'bad-expression',
            type: 'expression',
            prompt: 'Упрости',
            answer: 'e + * 1',
            variables: ['e'],
          },
        ],
      }),
    ).not.toBeNull();

    expect(
      validateHomework({
        title: 'Плохие переменные',
        questions: [
          {
            id: 'bad-variables',
            type: 'expression',
            prompt: 'Упрости',
            answer: 'e + 1',
            variables: ['e', ''],
          },
        ],
      }),
    ).not.toBeNull();

    const hw: HomeworkData = {
      title: 'Некорректные ответы',
      questions: [
        {
          id: 'narrow',
          type: 'expression',
          prompt: 'Упрости',
          answer: 'sqrt(1 - 25x^2)',
          variables: ['x'],
        },
      ],
    };
    expect(validateHomework(hw)).toBeNull();

    expect(grade(hw, { narrow: 'sqrt(1 - (5*x)^2)' }).results).toEqual({ narrow: true });
    expect(grade(hw, { narrow: 'sqrt(1 - 25x^2' }).results).toEqual({ narrow: false });
    expect(grade(hw, { narrow: 'sqrt(1 - 24x^2)' }).results).toEqual({ narrow: false });
    expect(grade(hw, { narrow: 'x + @' }).results).toEqual({ narrow: false });
  });
});
