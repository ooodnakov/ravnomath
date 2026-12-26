import { createContext, useContext, useMemo } from 'react';
import type { InteractiveKind } from '../../../shared/math/interactive/types.ts';
import { parseInline, resolveInlineEqRefs } from '../../../shared/math/markdown';
import { renderInlineNodes } from '../renderInlineNodes';

export const EquationContext = createContext<{
  equations: ReadonlyMap<string, number>;
  headingIdPrefix?: string;
} | undefined>(undefined);

export const KIND_LABELS: Record<InteractiveKind, string> = {
  check: 'Проверь себя',
  steps: 'Пошаговый разбор',
  explore: 'Исследуй модель',
  reactive: 'Модель',
  order: 'Собери по порядку',
  match: 'Сопоставь пары',
  'geometry-interactive': 'Интерактивное построение',
};

/**
 * Safe rich inline text renderer (KaTeX exclusively via MathFormula / MathText).
 */
export function RichMathText({ text, className }: { text: string; className?: string }) {
  const context = useContext(EquationContext);
  const nodes = useMemo(() => {
    const parsed = parseInline(text);
    if (context?.equations.size) resolveInlineEqRefs(parsed, context.equations);
    return parsed;
  }, [text, context]);
  return <span className={className}>{renderInlineNodes(nodes, context)}</span>;
}
