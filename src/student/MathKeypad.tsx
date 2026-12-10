import type { KeyboardEvent, RefObject } from 'react';
import { X } from 'lucide-react';

export type MathKeypadMode = 'expression' | 'open';

interface KeypadButtonSpec {
  id: string;
  label: string;
  ariaLabel: string;
  title: string;
  /** Text inserted before selection (or full text when suffix is empty) */
  prefix: string;
  /** Optional text inserted after selection (for wrapping delimiters/functions) */
  suffix?: string;
  /** Whether to auto-wrap inside `$...$` when used outside math in `open` mode */
  wrapInMath?: boolean;
  /** Special toggle for the `$$` formula wrapper button in `open` mode */
  isMathToggle?: boolean;
}

const EXPRESSION_KEYS: KeypadButtonSpec[] = [
  { id: 'var-x', label: 'x', ariaLabel: 'Переменная x', title: 'Переменная x', prefix: 'x' },
  { id: 'var-y', label: 'y', ariaLabel: 'Переменная y', title: 'Переменная y', prefix: 'y' },
  { id: 'pow-2', label: '^2', ariaLabel: 'Возвести в квадрат', title: 'Квадрат (^2)', prefix: '^2' },
  {
    id: 'pow-n',
    label: '^()',
    ariaLabel: 'Возвести в степень',
    title: 'Степень ^()',
    prefix: '^(',
    suffix: ')',
  },
  {
    id: 'parens',
    label: '()',
    ariaLabel: 'Скобки',
    title: 'Скобки ()',
    prefix: '(',
    suffix: ')',
  },
  { id: 'div', label: '/', ariaLabel: 'Деление', title: 'Дробь / деление', prefix: '/' },
  {
    id: 'sqrt',
    label: '√()',
    ariaLabel: 'Квадратный корень',
    title: 'Квадратный корень sqrt()',
    prefix: 'sqrt(',
    suffix: ')',
  },
  {
    id: 'abs',
    label: '|x|',
    ariaLabel: 'Модуль числа или выражения',
    title: 'Модуль abs()',
    prefix: 'abs(',
    suffix: ')',
  },
  { id: 'pi', label: 'π', ariaLabel: 'Число пи', title: 'Константа pi', prefix: 'pi' },
];

const OPEN_KEYS: KeypadButtonSpec[] = [
  {
    id: 'latex-frac',
    label: 'a/b',
    ariaLabel: 'Вставить дробь',
    title: 'Дробь \\frac{}{}',
    prefix: '\\frac{',
    suffix: '}{}',
    wrapInMath: true,
  },
  {
    id: 'latex-sqrt',
    label: '√',
    ariaLabel: 'Вставить квадратный корень',
    title: 'Корень \\sqrt{}',
    prefix: '\\sqrt{',
    suffix: '}',
    wrapInMath: true,
  },
  {
    id: 'latex-pow2',
    label: '^2',
    ariaLabel: 'Вставить квадрат',
    title: 'Квадрат ^2',
    prefix: '^2',
    wrapInMath: true,
  },
  {
    id: 'latex-le',
    label: '≤',
    ariaLabel: 'Меньше или равно',
    title: 'Меньше или равно \\le',
    prefix: '\\le ',
    wrapInMath: true,
  },
  {
    id: 'latex-ge',
    label: '≥',
    ariaLabel: 'Больше или равно',
    title: 'Больше или равно \\ge',
    prefix: '\\ge ',
    wrapInMath: true,
  },
  {
    id: 'latex-ne',
    label: '≠',
    ariaLabel: 'Не равно',
    title: 'Не равно \\ne',
    prefix: '\\ne ',
    wrapInMath: true,
  },
  {
    id: 'latex-pm',
    label: '±',
    ariaLabel: 'Плюс-минус',
    title: 'Плюс-минус \\pm',
    prefix: '\\pm ',
    wrapInMath: true,
  },
  {
    id: 'latex-cdot',
    label: '·',
    ariaLabel: 'Умножение',
    title: 'Умножение \\cdot',
    prefix: '\\cdot ',
    wrapInMath: true,
  },
  {
    id: 'latex-pi',
    label: 'π',
    ariaLabel: 'Число пи',
    title: 'Число пи \\pi',
    prefix: '\\pi',
    wrapInMath: true,
  },
  {
    id: 'latex-math',
    label: '$$',
    ariaLabel: 'Блок формулы',
    title: 'Вставить или обернуть формулу $...$',
    prefix: '$',
    suffix: '$',
    isMathToggle: true,
  },
];

/**
 * Checks whether the cursor position is currently inside an unescaped `$...$` or `$$...$$` span.
 */
function isInsideMathSpan(text: string, cursor: number): boolean {
  let activeDelimiter: '$' | '$$' | null = null;
  let i = 0;
  const limit = Math.min(cursor, text.length);

  while (i < limit) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '$') {
      const isDouble = i + 1 < text.length && text[i + 1] === '$';
      const token: '$' | '$$' = isDouble ? '$$' : '$';
      if (!activeDelimiter) {
        activeDelimiter = token;
      } else if (activeDelimiter === token) {
        activeDelimiter = null;
      }
      i += token.length;
      continue;
    }
    i += 1;
  }

  return activeDelimiter !== null;
}

export interface MathKeypadProps {
  mode: MathKeypadMode;
  targetRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  extraVariables?: string[];
  className?: string;
  onClose?: () => void;
  containerRef?: RefObject<HTMLDivElement | null>;
}

export function MathKeypad({
  mode,
  targetRef,
  value,
  onChange,
  disabled = false,
  extraVariables,
  className,
  onClose,
  containerRef,
}: MathKeypadProps) {
  const keys: KeypadButtonSpec[] =
    mode === 'expression'
      ? [
          ...(extraVariables ?? [])
            .filter((v) => /^[A-Za-z]$/.test(v) && v !== 'x' && v !== 'y')
            .slice(0, 4)
            .map((v) => ({
              id: `var-custom-${v}`,
              label: v,
              ariaLabel: `Переменная ${v}`,
              title: `Переменная ${v}`,
              prefix: v,
            })),
          ...EXPRESSION_KEYS,
        ]
      : OPEN_KEYS;

  const handleInsert = (key: KeypadButtonSpec) => {
    if (disabled) return;
    const el = targetRef.current;
    const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const before = value.slice(0, start);
    const selected = value.slice(start, end);
    const after = value.slice(end);

    let inserted = '';
    let caretOffset = 0;

    if (mode === 'open' && key.isMathToggle) {
      if (!selected && before.endsWith('$') && after.startsWith('$') && !before.endsWith('$$')) {
        // Pressing $$ inside empty `$|$` upgrades to display block `$$\n|\n$$`
        const nextVal = `${before.slice(0, -1)}$$\n\n$$${after.slice(1)}`;
        const nextCaret = before.length + 2;
        onChange(nextVal);
        if (el) {
          el.focus();
          requestAnimationFrame(() => {
            el.setSelectionRange(nextCaret, nextCaret);
          });
        }
        return;
      }
      inserted = `$${selected}$`;
      caretOffset = selected ? inserted.length : 1;
    } else if (mode === 'open' && key.wrapInMath) {
      const insideMath = isInsideMathSpan(value, start);
      const suffix = key.suffix ?? '';
      const body = `${key.prefix}${selected}${suffix}`;
      const selectedOffset =
        selected && suffix === '}{}'
          ? key.prefix.length + selected.length + 2
          : selected
            ? body.length
            : key.prefix.length;
      if (insideMath) {
        inserted = body;
        caretOffset = selectedOffset;
      } else {
        inserted = `$${body}$`;
        caretOffset = selected && suffix !== '}{}' ? inserted.length : 1 + selectedOffset;
      }
    } else {
      const suffix = key.suffix ?? '';
      inserted = `${key.prefix}${selected}${suffix}`;
      caretOffset = selected ? inserted.length : key.prefix.length;
    }

    const nextValue = `${before}${inserted}${after}`;
    const nextCaret = start + caretOffset;
    onChange(nextValue);

    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(nextCaret, nextCaret);
      });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && onClose) {
      event.preventDefault();
      onClose();
      targetRef.current?.focus({ preventScroll: true });
    }
  };

  return (
    <div
      ref={containerRef}
      className={className ? `math-keypad ${className}` : 'math-keypad'}
      role="toolbar"
      aria-label={mode === 'expression' ? 'Математические символы' : 'Панель формул'}
      onKeyDown={handleKeyDown}
    >
      <div className="math-keypad__head">
        <div className="math-keypad__title-group">
          <span className="math-keypad__title">
            {mode === 'expression' ? 'Математические символы' : 'Панель формул'}
          </span>
          {mode === 'open' ? (
            <span className="math-keypad__hint meta">Вставляет в позицию курсора</span>
          ) : null}
        </div>
        {onClose ? (
          <button
            type="button"
            className="math-keypad__close"
            aria-label={
              mode === 'expression' ? 'Скрыть математические символы' : 'Скрыть панель формул'
            }
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className="math-keypad__keys">
        {keys.map((key) => (
          <button
            key={key.id}
            type="button"
            className="math-keypad__btn"
            title={key.title}
            aria-label={key.ariaLabel}
            disabled={disabled}
            onMouseDown={(event) => {
              // Keep focus & selection inside the target input while tapping keypad buttons
              event.preventDefault();
            }}
            onClick={() => handleInsert(key)}
          >
            {key.label}
          </button>
        ))}
      </div>
    </div>
  );
}
