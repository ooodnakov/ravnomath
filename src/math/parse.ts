export interface MathPart {
  type: 'text' | 'math';
  value: string;
  display: boolean;
}

function isEscaped(input: string, pos: number, minIndex: number): boolean {
  let backslashes = 0;
  for (let i = pos - 1; i >= minIndex && input[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findClosingDelimiter(input: string, start: number, delimiter: '$' | '$$'): number {
  let pos = start;
  while (pos < input.length) {
    const idx = input.indexOf(delimiter, pos);
    if (idx === -1) return -1;
    if (!isEscaped(input, idx, start)) {
      return idx;
    }
    pos = idx + 1;
  }
  return -1;
}

/**
 * Splits authored text into literal segments and `$…$` / `$$…$$` math segments.
 * Backslash escapes a dollar sign both outside and inside math. Unclosed delimiters stay literal text.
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
    const delimiter: '$' | '$$' = display ? '$$' : '$';
    const start = index + delimiter.length;
    const end = findClosingDelimiter(input, start, delimiter);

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
