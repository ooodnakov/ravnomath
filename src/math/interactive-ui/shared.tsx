import { useMemo } from 'react';
import type { InteractiveKind } from '../interactive/types.ts';
import { parseInline } from '../markdown';
import { renderInlineNodes } from '../renderInlineNodes';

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
  const nodes = useMemo(() => parseInline(text), [text]);
  return <span className={className}>{renderInlineNodes(nodes)}</span>;
}
