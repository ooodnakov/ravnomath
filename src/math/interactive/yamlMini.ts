import type { InteractiveKind } from './types.ts';

// ---------------------------------------------------------------------------
// Hashing & deterministic shuffle utilities
// ---------------------------------------------------------------------------

/**
 * Computes a deterministic 32-bit FNV-1a hex hash string (8 lowercase hex chars).
 */
export function hashStringFnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function fnv1aUint32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically shuffles `[0, 1, ..., length - 1]` using `seed`.
 * Guaranteed never to return the sorted identity sequence for `length >= 2`.
 */
export function computeDeterministicShuffle(length: number, seed: string): number[] {
  const n = Math.max(0, Math.trunc(length));
  if (n <= 1) return n === 1 ? [0] : [];

  const baseSeed = fnv1aUint32(seed || 'anymath-interactive');
  const rng = mulberry32(baseSeed || 1);
  const perm = Array.from({ length: n }, (_, i) => i);

  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }

  const isIdentity = perm.every((val, idx) => val === idx);
  if (isIdentity) {
    const shift = 1 + (baseSeed % (n - 1));
    return perm.map((_, idx) => (idx + shift) % n);
  }
  return perm;
}

/**
 * Generates a stable identifier for an interactive block inside a lesson.
 */
export function computeInteractiveBlockId(
  kind: InteractiveKind,
  source: string,
  index: number,
): string {
  return `${kind}-${index}-${hashStringFnv1a(source)}`;
}

// ---------------------------------------------------------------------------
// Minimal safe YAML / key-value fallback parser (when block is not JSON)
// ---------------------------------------------------------------------------

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null' || trimmed === '~') return null;

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    if (trimmed[0] === '"') {
      try {
        return JSON.parse(trimmed);
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1).trim();
        if (!inner) return [];
        return inner.split(',').map((part) => parseYamlScalar(part));
      }
    }
  }

  if (/^[+-]?(?:\d+(?:\.\d+)?)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }

  return trimmed;
}

interface YamlLine {
  indent: number;
  text: string;
}

function splitKeyValueLine(text: string): { key: string; rest: string } | null {
  const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s+(.*)|\s*)$/.exec(text);
  if (!match) return null;
  return { key: match[1], rest: match[2] ?? '' };
}

function parseYamlBlock(lines: YamlLine[], start: number, minIndent: number): { value: unknown; next: number } {
  if (start >= lines.length || lines[start].indent < minIndent) {
    return { value: {}, next: start };
  }
  const baseIndent = lines[start].indent;
  if (lines[start].text.startsWith('- ') || lines[start].text === '-') {
    return parseYamlArray(lines, start, baseIndent);
  }
  return parseYamlObject(lines, start, baseIndent);
}

function parseYamlArray(lines: YamlLine[], start: number, indent: number): { value: unknown[]; next: number } {
  const out: unknown[] = [];
  let i = start;

  while (i < lines.length && lines[i].indent === indent) {
    const line = lines[i];
    if (!(line.text.startsWith('- ') || line.text === '-')) break;

    const afterDash = line.text === '-' ? '' : line.text.slice(2).trim();
    i += 1;

    if (!afterDash) {
      if (i < lines.length && lines[i].indent > indent) {
        const child = parseYamlBlock(lines, i, lines[i].indent);
        out.push(child.value);
        i = child.next;
      } else {
        out.push('');
      }
      continue;
    }

    const kv = splitKeyValueLine(afterDash);
    if (kv) {
      const obj: Record<string, unknown> = {};
      if (kv.rest !== '') {
        obj[kv.key] = parseYamlScalar(kv.rest);
      } else if (i < lines.length && lines[i].indent > indent + 2) {
        const child = parseYamlBlock(lines, i, lines[i].indent);
        obj[kv.key] = child.value;
        i = child.next;
      } else {
        obj[kv.key] = '';
      }

      if (i < lines.length && lines[i].indent > indent) {
        const objIndent = lines[i].indent;
        const restObj = parseYamlObject(lines, i, objIndent);
        Object.assign(obj, restObj.value);
        i = restObj.next;
      }
      out.push(obj);
      continue;
    }

    out.push(parseYamlScalar(afterDash));
  }

  return { value: out, next: i };
}

function parseYamlObject(
  lines: YamlLine[],
  start: number,
  indent: number,
): { value: Record<string, unknown>; next: number } {
  const obj: Record<string, unknown> = {};
  let i = start;

  while (i < lines.length && lines[i].indent === indent) {
    const kv = splitKeyValueLine(lines[i].text);
    if (!kv) {
      throw new Error(`Не удалось разобрать строку: «${lines[i].text.slice(0, 60)}»`);
    }
    i += 1;
    if (kv.rest !== '') {
      obj[kv.key] = parseYamlScalar(kv.rest);
    } else if (i < lines.length && lines[i].indent > indent) {
      const child = parseYamlBlock(lines, i, lines[i].indent);
      obj[kv.key] = child.value;
      i = child.next;
    } else {
      obj[kv.key] = '';
    }
  }

  return { value: obj, next: i };
}

export function parseSourceToObject(
  source: string,
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = typeof source === 'string' ? source.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'Пустой интерактивный блок' };
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Ожидается JSON-объект вида { ... }' };
      }
      return { ok: true, data: parsed as Record<string, unknown> };
    } catch {
      return {
        ok: false,
        error: 'Некорректный JSON в интерактивном блоке (проверьте кавычки, запятые и экранирование \\\\ в LaTeX)',
      };
    }
  }

  // Fallback minimal YAML / key-value parser
  const rawLines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  const yamlLines: YamlLine[] = [];
  for (const rawLine of rawLines) {
    const stripped = rawLine.trim();
    if (!stripped || stripped.startsWith('#')) continue;
    const indentMatch = /^( *)/.exec(rawLine.replace(/\t/g, '  '));
    yamlLines.push({
      indent: indentMatch ? indentMatch[1].length : 0,
      text: stripped,
    });
  }

  if (yamlLines.length === 0) {
    return { ok: false, error: 'Пустой интерактивный блок' };
  }

  try {
    const res = parseYamlObject(yamlLines, 0, yamlLines[0].indent);
    if (res.next < yamlLines.length) {
      return { ok: false, error: 'Проверьте отступы и структуру блока' };
    }
    return { ok: true, data: res.value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Некорректный синтаксис интерактивного блока',
    };
  }
}

// ---------------------------------------------------------------------------
// Strict schema validation helpers
// ---------------------------------------------------------------------------

// Control chars that commonly indicate unescaped JSON LaTeX commands (\frac -> \f, \beta -> \b)
// eslint-disable-next-line no-control-regex
export const FORBIDDEN_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function readRequiredText(
  obj: Record<string, unknown>,
  field: string,
  maxLen: number,
  label: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const val = obj[field];
  if (typeof val !== 'string') {
    return { ok: false, error: `Поле «${label}» обязательно и должно быть строкой` };
  }
  if (FORBIDDEN_CONTROL_RE.test(val)) {
    return {
      ok: false,
      error: `В поле «${label}» найден управляющий символ (экранируйте \\\\ в формулах LaTeX внутри JSON)`,
    };
  }
  const trimmed = val.trim();
  if (!trimmed) {
    return { ok: false, error: `Поле «${label}» не должно быть пустым` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `Поле «${label}» превышает допустимую длину (${maxLen})` };
  }
  return { ok: true, value: trimmed };
}

export function readOptionalText(
  obj: Record<string, unknown>,
  field: string,
  maxLen: number,
  label: string,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  const val = obj[field];
  if (val === undefined || val === null) return { ok: true, value: undefined };
  if (typeof val !== 'string') {
    return { ok: false, error: `Поле «${label}» должно быть строкой` };
  }
  if (FORBIDDEN_CONTROL_RE.test(val)) {
    return {
      ok: false,
      error: `В поле «${label}» найден управляющий символ (экранируйте \\\\ в формулах LaTeX внутри JSON)`,
    };
  }
  const trimmed = val.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (trimmed.length > maxLen) {
    return { ok: false, error: `Поле «${label}» превышает допустимую длину (${maxLen})` };
  }
  return { ok: true, value: trimmed };
}
