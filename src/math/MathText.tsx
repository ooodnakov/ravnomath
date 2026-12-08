import { useMemo } from 'react';
import katex from 'katex';
import { splitMath } from './parse';

const KATEX_OPTIONS = {
  throwOnError: false,
  strict: false as const,
  trust: false,
  output: 'htmlAndMathml' as const,
};

interface MathFormulaProps {
  value: string;
  display?: boolean;
  displayStyle?: boolean;
}

/**
 * Renders a single KaTeX formula with `trust: false`. All HTML injection on the
 * site stays confined to this component.
 */
export function MathFormula({
  value,
  display = false,
  displayStyle = false,
}: MathFormulaProps) {
  const html = useMemo(
    () =>
      katex.renderToString(displayStyle && !display ? `\\displaystyle ${value}` : value, {
        ...KATEX_OPTIONS,
        displayMode: display,
      }),
    [value, display, displayStyle],
  );

  return (
    <span
      className={display ? 'math-block' : 'math-inline'}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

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
    return <span className={className}>{parts[0].value}</span>;
  }

  return (
    <span className={className}>
      {parts.map((part, index) =>
        part.type === 'text' ? (
          <span key={index}>{part.value}</span>
        ) : (
          <MathFormula
            key={index}
            value={part.value}
            display={part.display}
            displayStyle={onlyMath}
          />
        ),
      )}
    </span>
  );
}
