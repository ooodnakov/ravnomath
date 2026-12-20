import { useMemo } from 'react';
import type { CSSProperties, SVGProps } from 'react';
import { parseSvgMathRuns } from './svgMathFormat.ts';

export interface SvgMathLabelProps {
  text: string;
  x: number | string;
  y: number | string;
  fontSize?: number;
  fontWeight?: number | string;
  fontStyle?: string;
  fill?: string;
  textAnchor?: 'start' | 'middle' | 'end';
  className?: string;
  style?: CSSProperties;
  transform?: string;
  /** Protective theme-aware stroke halo width in SVG user units (default 3.5; pass 0 to disable). */
  haloWidth?: number;
  haloColor?: string;
  dominantBaseline?: SVGProps<SVGTextElement>['dominantBaseline'];
}

/**
 * Pure-React SVG math label renderer (no raw HTML injection, no foreign SVG wrappers).
 * Converts `$...$` LaTeX and unambiguous math tokens (`x_0`, `x^3`, `\vec{\tau}`, Greek, operators)
 * into properly baseline-aligned `<tspan>` runs with a theme-aware text halo.
 */
export function SvgMathLabel({
  text,
  x,
  y,
  fontSize = 12,
  fontWeight,
  fontStyle,
  fill = 'var(--ink)',
  textAnchor,
  className = 'md-diagram__label',
  style,
  transform,
  haloWidth = 3.5,
  haloColor = 'var(--surface)',
  dominantBaseline,
}: SvgMathLabelProps) {
  const runs = useMemo(() => parseSvgMathRuns(text), [text]);

  if (runs.length === 0) return null;

  const resolvedClass = className ? className : undefined;

  const haloProps =
    haloWidth > 0
      ? {
          stroke: haloColor,
          strokeWidth: haloWidth,
          paintOrder: 'stroke' as const,
          strokeLinejoin: 'round' as const,
        }
      : {};

const COMBINING_MATH_RE = /[\u20D7\u0304\u0302]/;
const MATH_COMBINING_FONT_FAMILY = "'Cambria Math', 'STIX Two Math', 'DejaVu Sans', 'Segoe UI Symbol', serif";

  // Single plain run: render directly inside <text> without extra <tspan> wrapper
  if (
    runs.length === 1 &&
    !runs[0].script &&
    !runs[0].italic &&
    !runs[0].bold &&
    !runs[0].overline
  ) {
    const needsMathFont = COMBINING_MATH_RE.test(runs[0].text);
    return (
      <text
        x={x}
        y={y}
        textAnchor={textAnchor}
        fontSize={fontSize}
        fontWeight={fontWeight}
        fontStyle={fontStyle}
        fontFamily={needsMathFont ? MATH_COMBINING_FONT_FAMILY : undefined}
        fill={fill}
        className={resolvedClass}
        style={style}
        transform={transform}
        dominantBaseline={dominantBaseline}
        {...haloProps}
      >
        {runs[0].text}
      </text>
    );
  }

  const subOffset = fontSize * 0.26;
  const supOffset = -fontSize * 0.36;
  const scriptFontSize = Number((fontSize * 0.72).toFixed(3));
  let currentOffset = 0;

  return (
    <text
      x={x}
      y={y}
      textAnchor={textAnchor}
      fontSize={fontSize}
      fontWeight={fontWeight}
      fontStyle={fontStyle}
      fill={fill}
      className={resolvedClass}
      style={style}
      transform={transform}
      dominantBaseline={dominantBaseline}
      {...haloProps}
    >
      {runs.map((run, idx) => {
        const targetOffset =
          run.script === 'sub' ? subOffset : run.script === 'sup' ? supOffset : 0;
        const dy = targetOffset - currentOffset;
        currentOffset = targetOffset;
        const hasDy = Math.abs(dy) > 1e-6;

        const needsMathFont = COMBINING_MATH_RE.test(run.text);
        return (
          <tspan
            key={idx}
            dy={hasDy ? Number(dy.toFixed(3)) : undefined}
            fontSize={run.script ? scriptFontSize : undefined}
            fontStyle={run.italic ? 'italic' : undefined}
            fontWeight={run.bold ? 700 : undefined}
            fontFamily={needsMathFont ? MATH_COMBINING_FONT_FAMILY : undefined}
            textDecoration={run.overline ? 'overline' : undefined}
          >
            {run.text}
          </tspan>
        );
      })}
    </text>
  );
}
