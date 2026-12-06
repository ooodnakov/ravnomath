export interface MathPart {
  type: 'text' | 'math';
  value: string;
  display: boolean;
}

/**
 * Splits authored text into literal segments and `$…$` / `$$…$$` math segments.
 * Backslash escapes a dollar sign. Unclosed delimiters stay literal text.
 */
export function splitMath(input: string): MathPart[] {
  const parts: MathPart[] = [];
  let buffer = '';
  let index = 0;

  const flushText = (): void => {
    if (buffer) {
      parts.push({ type: 'text', value: buffer, display: false });
      buffer = '';
    }
  };

  while (index < input.length) {
    const char = input[index];
    if (char === '\\' && input[index + 1] === '$') {
      buffer += '$';
      index += 2;
      continue;
    }
    if (char !== '$') {
      buffer += char;
      index += 1;
      continue;
    }

    const display = input[index + 1] === '$';
    const delimiter = display ? '$$' : '$';
    const start = index + delimiter.length;
    const end = input.indexOf(delimiter, start);

    if (end === -1 || end === start) {
      buffer += delimiter;
      index = start;
      continue;
    }

    flushText();
    parts.push({ type: 'math', value: input.slice(start, end), display });
    index = end + delimiter.length;
  }

  flushText();
  return parts.length ? parts : [{ type: 'text', value: '', display: false }];
}

export function hasMath(input: string): boolean {
  return splitMath(input).some((part) => part.type === 'math');
}
