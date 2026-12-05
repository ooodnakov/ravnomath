import { useMemo } from 'react';
import katex from 'katex';
import { splitMath } from './parse.js';

const KATEX_OPTIONS = {
  throwOnError: false,
  strict: false as const,
  trust: false,
  output: 'htmlAndMathml' as const,
};

interface MathTextProps {
  text: string;
  className?: string;
}

/**
 * Renders authored text with `$…$` and `$$…$$` math. Only KaTeX output is
 * injected as HTML, with `trust: false`, so no author HTML reaches the page.
 */
export function MathText({ text, className }: MathTextProps) {
  const parts = useMemo(() => splitMath(text), [text]);
  const mathParts = parts.filter((part) => part.type === 'math');
  const onlyMath =
    mathParts.length === 1 &&
    parts.every((part) => part.type === 'math' || part.value.trim() === '');

  if (parts.length === 1 && parts[0].type === 'text') {
    return <span className={className}>{text}</span>;
  }

  return (
    <span className={className}>
      {parts.map((part, index) =>
        part.type === 'text' ? (
          <span key={index}>{part.value}</span>
        ) : (
          <span
            key={index}
            className={part.display ? 'math-block' : 'math-inline'}
            dangerouslySetInnerHTML={{
              __html: katex.renderToString(onlyMath ? `\\displaystyle ${part.value}` : part.value, {
                ...KATEX_OPTIONS,
                displayMode: part.display,
              }),
            }}
          />
        ),
      )}
    </span>
  );
}
