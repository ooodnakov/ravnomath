import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { splitMath } from '../../shared/math/parse';

const KATEX_OPTIONS = {
  throwOnError: false,
  strict: false as const,
  trust: false,
  output: 'htmlAndMathml' as const,
};

const OVERFLOW_THRESHOLD_PX = 2;

interface DisplayMathBlockProps {
  html: string;
}

function DisplayMathBlock({ html }: DisplayMathBlockProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= OVERFLOW_THRESHOLD_PX) {
      setOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = el.scrollLeft > OVERFLOW_THRESHOLD_PX;
    const right = el.scrollLeft < maxScroll - OVERFLOW_THRESHOLD_PX;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    updateOverflow();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateOverflow);
      ro.observe(el);
      if (el.firstElementChild) {
        ro.observe(el.firstElementChild);
      }
    }

    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) updateOverflow();
      });
    }

    return () => {
      cancelled = true;
      ro?.disconnect();
    };
  }, [html, updateOverflow]);

  const hasOverflow = overflow.left || overflow.right;

  return (
    <span
      ref={ref}
      className="math-block"
      data-overflow-left={overflow.left ? 'true' : undefined}
      data-overflow-right={overflow.right ? 'true' : undefined}
      tabIndex={hasOverflow ? 0 : undefined}
      role={hasOverflow ? 'region' : undefined}
      aria-label={hasOverflow ? 'Формула с горизонтальной прокруткой' : undefined}
      onScroll={updateOverflow}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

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

  if (display) {
    return <DisplayMathBlock html={html} />;
  }

  return <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}

interface MathTextProps {
  text: string;
  className?: string;
}

/**
 * Renders authored text with `$…$` and `$$…$$` math. Only KaTeX output is
 * injected as HTML, with `trust: false`, so no author HTML reaches the page.
 */
export const MathText = memo(function MathText({ text, className }: MathTextProps) {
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
});
