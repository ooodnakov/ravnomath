// Curve colors reach the SVG as fixed hex literals from the diagram parsers, so
// map them onto theme tokens at render time. Keys are the palette hex digits
// without the leading hash sign, so this table never becomes a palette of its own.
export const DIAGRAM_COLOR_TOKENS: Record<string, string> = {
  '151b20': 'var(--ink)',
  '46535c': 'var(--ink-2)',
  '5d6a73': 'var(--ink-3)',
  '1f4fd8': 'var(--accent-ink)',
  '2d6a4f': 'var(--success)',
  '8a5300': 'var(--warn)',
};

export function diagramColor(color: string): string {
  return DIAGRAM_COLOR_TOKENS[color.replace('#', '').toLowerCase()] ?? color;
}
