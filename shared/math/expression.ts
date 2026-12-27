/**
 * Zero-dependency recursive-descent algebraic expression parser, evaluator,
 * equivalence checker, and LaTeX formatter.
 * NEVER uses `eval` or `new Function`.
 */

export type ExpressionBinaryOp = '+' | '-' | '*' | '/' | '^';
export type ExpressionFunctionName =
  | 'sqrt'
  | 'cbrt'
  | 'abs'
  | 'sin'
  | 'cos'
  | 'tan'
  | 'tg'
  | 'cot'
  | 'ctg'
  | 'arcsin'
  | 'asin'
  | 'arccos'
  | 'acos'
  | 'arctan'
  | 'atan'
  | 'arctg'
  | 'arccot'
  | 'acot'
  | 'arcctg'
  | 'ln'
  | 'log'
  | 'lg'
  | 'exp';

export type ExpressionConstName = 'pi' | 'e';

export interface ParseExpressionOptions {
  /**
   * Explicit variable names that must be treated as free variables rather than
   * built-in constants (for example `['e']` to treat `e` as a variable instead
   * of Euler's number).
   */
  variables?: readonly string[];
}

export type ExpressionAst =
  | { type: 'number'; value: number; raw: string }
  | { type: 'const'; name: ExpressionConstName; value: number }
  | { type: 'var'; name: string }
  | { type: 'unary'; op: '-'; operand: ExpressionAst }
  | { type: 'deg'; operand: ExpressionAst }
  | {
      type: 'binary';
      op: ExpressionBinaryOp;
      left: ExpressionAst;
      right: ExpressionAst;
      implicit?: boolean;
    }
  | {
      type: 'call';
      name: ExpressionFunctionName;
      arg: ExpressionAst;
      base?: ExpressionAst;
    };

export type ParseExpressionResult =
  | { ok: true; ast: ExpressionAst; variables: string[]; error: null }
  | { ok: false; ast: null; variables: string[]; error: string };

type NormalizeResult = { ok: true; value: string; error: null } | { ok: false; value: string; error: string };

type Token =
  | { type: 'number'; value: number; raw: string }
  | { type: 'const'; name: ExpressionConstName; value: number }
  | { type: 'var'; name: string }
  | { type: 'func'; name: ExpressionFunctionName }
  | { type: 'op'; value: ExpressionBinaryOp }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'pipe' }
  | { type: 'underscore' }
  | { type: 'deg' };

type TokenizeResult = { ok: true; tokens: Token[]; error: null } | { ok: false; tokens: Token[]; error: string };

const MAX_INPUT_LENGTH = 500;
const MAX_AST_NODES = 256;
const MAX_RECURSION_DEPTH = 64;
const EQUIVALENCE_TOLERANCE = 1e-7;
const MIN_VALID_SAMPLES = 6;

const FUNCTIONS: ReadonlySet<string> = new Set<ExpressionFunctionName>([
  'sqrt',
  'cbrt',
  'abs',
  'sin',
  'cos',
  'tan',
  'tg',
  'cot',
  'ctg',
  'arcsin',
  'asin',
  'arccos',
  'acos',
  'arctan',
  'atan',
  'arctg',
  'arccot',
  'acot',
  'arcctg',
  'ln',
  'log',
  'lg',
  'exp',
]);
const FUNC_NAMES_DESC: readonly ExpressionFunctionName[] = [
  'arcsin',
  'arccos',
  'arctan',
  'arccot',
  'arcctg',
  'arctg',
  'sqrt',
  'cbrt',
  'asin',
  'acos',
  'atan',
  'acot',
  'abs',
  'sin',
  'cos',
  'tan',
  'cot',
  'ctg',
  'log',
  'exp',
  'tg',
  'ln',
  'lg',
];

function isFunctionName(name: string): name is ExpressionFunctionName {
  return FUNCTIONS.has(name);
}

const CYRILLIC_LOOKALIKES: Record<string, string> = {
  а: 'a',
  А: 'A',
  е: 'e',
  Е: 'E',
  к: 'k',
  К: 'K',
  о: 'o',
  О: 'O',
  р: 'p',
  Р: 'P',
  с: 'c',
  С: 'C',
  т: 't',
  Т: 'T',
  у: 'y',
  У: 'Y',
  х: 'x',
  Х: 'X',
};

const SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
};

// 12 deterministic irrational sample values (6 negative, 6 positive)
const BASE_SAMPLES_12: readonly number[] = [
  -4.3172849123, -2.7182818285, -1.6180339887, -0.9142135624, -0.4320508076, -0.1732050808, 0.2360679775, 0.5772156649,
  1.1415926536, 1.8320508076, 2.9182818285, 4.6180339887,
];

// Dense irrational samples inside (-1, 1) for bounded-domain functions like arcsin/arccos
const UNIT_INTERVAL_SAMPLES_12: readonly number[] = [
  -0.9412783419, -0.7836194207, -0.6291407358, -0.3718294061, -0.2149083726, -0.0684192735, 0.0917384625, 0.2184930716,
  0.3917284063, 0.5294182736, 0.7318492065, 0.8937162849,
];

// Extended shifted samples for domain-restricted expressions like sqrt(x - 5) or ln(x - 10)
const EXTENDED_SAMPLES_12: readonly number[] = [
  -37.7320508076, -25.4142135624, -18.2360679775, -12.6180339887, -8.7182818285, -6.1415926536, 6.1415926536,
  8.7182818285, 12.6180339887, 18.2360679775, 25.4142135624, 37.7320508076,
];

// Wide irrational bands for larger domain shifts like sqrt(x - 40) or ln(x - 100)
const WIDE_SAMPLES_12: readonly number[] = [
  -314.159265359, -217.828182846, -141.421356237, -89.618033989, -58.732050808, -42.236067978, 42.236067978,
  58.732050808, 89.618033989, 141.421356237, 217.828182846, 314.159265359,
];

const VERY_WIDE_SAMPLES_12: readonly number[] = [
  -3141.59265359, -2178.28182846, -1414.21356237, -896.18033989, -587.32050808, -422.36067978, 422.36067978,
  587.32050808, 896.18033989, 1414.21356237, 2178.28182846, 3141.59265359,
];

// Bounded deterministic shrinking bands around zero for narrow domains like
// sqrt(1 - 25x^2) or sqrt(1 - (5x)^2), where the only valid samples lie near zero.
const NEAR_ZERO_SCALES: readonly number[] = [1e-1, 1e-2, 1e-3, 1e-4, 1e-5, 1e-6, 1e-7, 1e-8, 1e-9, 1e-10, 1e-11, 1e-12];

// Irrational steps per variable index so multi-variable points stay linearly independent
const VAR_STEPS: readonly number[] = [
  0.6180339887498949, 0.4142135623730951, 0.7320508075688772, 0.2360679774997897, 0.6457513110645907,
  0.3166247903553998, 0.6055512754639891, 0.1231056256176605,
];

function readLatexArg(str: string, startIndex: number): { content: string; nextIndex: number } | null {
  let i = startIndex;
  while (i < str.length && /\s/.test(str[i])) i += 1;
  if (i >= str.length) return null;

  if (str[i] === '{') {
    let depth = 1;
    let j = i + 1;
    while (j < str.length && depth > 0) {
      if (str[j] === '\\' && j + 1 < str.length) {
        j += 2;
        continue;
      }
      if (str[j] === '{') depth += 1;
      else if (str[j] === '}') depth -= 1;
      j += 1;
    }
    if (depth !== 0) return null;
    return { content: str.slice(i + 1, j - 1), nextIndex: j };
  }

  // Single command like \pi
  if (str[i] === '\\') {
    let j = i + 1;
    while (j < str.length && /[A-Za-z]/.test(str[j])) j += 1;
    if (j > i + 1) return { content: str.slice(i, j), nextIndex: j };
    return null;
  }

  // Single char shorthand like \frac12 or \sqrt2
  return { content: str[i], nextIndex: i + 1 };
}

function expandLatex(input: string, depth = 0): NormalizeResult {
  if (depth > 16) return { ok: false, value: '', error: 'Слишком глубокая вложенность формулы' };

  let out = '';
  let i = 0;

  while (i < input.length) {
    if (input[i] !== '\\') {
      out += input[i];
      i += 1;
      continue;
    }

    // Backslash escape / spacing commands
    const nextCh = input[i + 1];
    if (!nextCh) {
      return { ok: false, value: '', error: 'Незавершённая команда LaTeX' };
    }
    if (nextCh === ',' || nextCh === ';' || nextCh === ':' || nextCh === '!' || nextCh === ' ') {
      out += ' ';
      i += 2;
      continue;
    }
    if (nextCh === '{' || nextCh === '}') {
      return { ok: false, value: '', error: 'Неподдерживаемый символ в выражении' };
    }

    let j = i + 1;
    while (j < input.length && /[A-Za-z]/.test(input[j])) j += 1;
    const cmd = input.slice(i + 1, j);
    if (!cmd) {
      return { ok: false, value: '', error: 'Неподдерживаемая команда LaTeX' };
    }

    if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
      const num = readLatexArg(input, j);
      if (!num) return { ok: false, value: '', error: 'Ожидается числитель в \\frac' };
      const den = readLatexArg(input, num.nextIndex);
      if (!den) return { ok: false, value: '', error: 'Ожидается знаменатель в \\frac' };
      const expNum = expandLatex(num.content, depth + 1);
      if (!expNum.ok) return expNum;
      const expDen = expandLatex(den.content, depth + 1);
      if (!expDen.ok) return expDen;
      out += `((${expNum.value})/(${expDen.value}))`;
      i = den.nextIndex;
      continue;
    }

    if (cmd === 'sqrt') {
      let cursor = j;
      while (cursor < input.length && /\s/.test(input[cursor])) cursor += 1;
      let rootDegree: string | null = null;
      if (input[cursor] === '[') {
        const closeBracket = input.indexOf(']', cursor + 1);
        if (closeBracket === -1) {
          return { ok: false, value: '', error: 'Не закрыта степень корня в \\sqrt' };
        }
        const expDeg = expandLatex(input.slice(cursor + 1, closeBracket), depth + 1);
        if (!expDeg.ok) return expDeg;
        rootDegree = expDeg.value;
        cursor = closeBracket + 1;
      }
      const arg = readLatexArg(input, cursor);
      if (!arg) return { ok: false, value: '', error: 'Ожидается аргумент в \\sqrt' };
      const expArg = expandLatex(arg.content, depth + 1);
      if (!expArg.ok) return expArg;
      if (rootDegree !== null) {
        const cleanDegree = rootDegree.trim();
        if (cleanDegree === '3') {
          out += `cbrt(${expArg.value})`;
        } else if (cleanDegree === '2') {
          out += `sqrt(${expArg.value})`;
        } else {
          out += `sqrt_(${rootDegree})(${expArg.value})`;
        }
      } else {
        out += `sqrt(${expArg.value})`;
      }
      i = arg.nextIndex;
      continue;
    }

    if (cmd === 'left' || cmd === 'right') {
      let cursor = j;
      while (cursor < input.length && /\s/.test(input[cursor])) cursor += 1;
      const delim = input[cursor];
      if (delim === '(' || delim === ')' || delim === '|') {
        out += delim;
        i = cursor + 1;
        continue;
      }
      if (delim === '[') {
        out += '(';
        i = cursor + 1;
        continue;
      }
      if (delim === ']') {
        out += ')';
        i = cursor + 1;
        continue;
      }
      if (delim === '.') {
        i = cursor + 1;
        continue;
      }
      return { ok: false, value: '', error: `Неподдерживаемая скобка после \\${cmd}` };
    }

    if (cmd === 'cdot' || cmd === 'times' || cmd === 'ast') {
      out += '*';
      i = j;
      continue;
    }

    if (cmd === 'div') {
      out += '/';
      i = j;
      continue;
    }

    if (cmd === 'pi') {
      out += ' pi ';
      i = j;
      continue;
    }

    if (cmd === 'circ') {
      out += '°';
      i = j;
      continue;
    }

    if (cmd === 'quad' || cmd === 'qquad' || cmd === 'displaystyle') {
      out += ' ';
      i = j;
      continue;
    }

    if (cmd === 'operatorname') {
      const arg = readLatexArg(input, j);
      if (!arg) return { ok: false, value: '', error: 'Ожидается имя оператора в \\operatorname' };
      const opName = arg.content.trim().toLowerCase();
      if (!isFunctionName(opName)) {
        return { ok: false, value: '', error: `Неизвестный оператор ${arg.content.trim()}` };
      }
      out += ` ${opName}`;
      i = arg.nextIndex;
      continue;
    }

    if (isFunctionName(cmd)) {
      out += ` ${cmd}`;
      i = j;
      continue;
    }

    return { ok: false, value: '', error: `Неизвестная команда \\${cmd}` };
  }

  return { ok: true, value: out, error: null };
}

function normalizeInput(raw: unknown): NormalizeResult {
  if (typeof raw !== 'string') {
    return { ok: false, value: '', error: 'Введите математическое выражение' };
  }

  let s = raw.trim();
  if (!s) {
    return { ok: false, value: '', error: 'Введите математическое выражение' };
  }
  if (s.length > MAX_INPUT_LENGTH) {
    return { ok: false, value: '', error: 'Выражение слишком длинное' };
  }

  // Strip optional surrounding $...$ or $$...$$
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }
  if (!s) {
    return { ok: false, value: '', error: 'Введите математическое выражение' };
  }

  // Normalize Cyrillic lookalikes first (so \frac{х+1}{2} works cleanly)
  let mapped = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    mapped += CYRILLIC_LOOKALIKES[ch] ?? ch;
  }
  s = mapped;

  // Expand LaTeX commands (\frac, \sqrt, \cdot, \pi, \left, \right, etc.)
  if (s.includes('\\')) {
    const expanded = expandLatex(s);
    if (!expanded.ok) return expanded;
    s = expanded.value;
  }

  // Verify braces are balanced and convert {...} to (...) (e.g. x^{2+1} -> x^(2+1))
  if (s.includes('{') || s.includes('}')) {
    let braceDepth = 0;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '{') braceDepth += 1;
      else if (s[i] === '}') {
        braceDepth -= 1;
        if (braceDepth < 0) {
          return { ok: false, value: '', error: 'Несогласованные фигурные скобки' };
        }
      }
    }
    if (braceDepth !== 0) {
      return { ok: false, value: '', error: 'Несогласованные фигурные скобки' };
    }
    s = s.replace(/\{/g, '(').replace(/\}/g, ')');
  }

  // Normalize LaTeX degree exponents (^° and ^(°)) to postfix °
  s = s.replace(/\^\s*\(\s*°\s*\)/g, '°').replace(/\^\s*°/g, '°');

  // Normalize Unicode operators
  s = s
    .replace(/[−–—]/g, '-')
    .replace(/[×·∙∗]/g, '*')
    .replace(/÷/g, '/')
    .replace(/π/g, ' pi ');

  // Normalize Unicode superscripts (e.g. x² -> x^(2), x⁻³ -> x^(-3))
  s = s.replace(/[⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (match) => {
    let exp = '';
    for (const ch of match) exp += SUPERSCRIPT_MAP[ch] ?? '';
    return `^(${exp})`;
  });

  // Normalize Unicode √ and ∛: √(x+1), √2, √x, √pi, ∛(-8)
  s = s.replace(/√\s*(?=\()/g, 'sqrt');
  s = s.replace(/√\s*(pi(?![A-Za-z])|\d+(?:[.,]\d+)?|[.,]\d+|[A-Za-z])/g, 'sqrt($1)');
  if (s.includes('√')) {
    return { ok: false, value: '', error: 'Укажите выражение под знаком корня' };
  }
  s = s.replace(/∛\s*(?=\()/g, 'cbrt');
  s = s.replace(/∛\s*(pi(?![A-Za-z])|\d+(?:[.,]\d+)?|[.,]\d+|[A-Za-z])/g, 'cbrt($1)');
  if (s.includes('∛')) {
    return { ok: false, value: '', error: 'Укажите выражение под знаком корня' };
  }

  return { ok: true, value: s, error: null };
}

function tokenize(source: string, userVariables: ReadonlySet<string>): TokenizeResult {
  const tokens: Token[] = [];
  const treatEAsVariable = userVariables.has('e');
  const treatUpperEAsVariable = userVariables.has('E');
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Number literal (supports '.', Russian decimal ',', and scientific notation like 1e-3 / 2.5E+4)
    if (/[0-9]/.test(ch) || ((ch === '.' || ch === ',') && /[0-9]/.test(source[i + 1] || ''))) {
      let j = i;
      let hasDot = false;
      while (j < source.length) {
        const c = source[j];
        if (/[0-9]/.test(c)) {
          j += 1;
        } else if ((c === '.' || c === ',') && !hasDot) {
          hasDot = true;
          j += 1;
        } else {
          break;
        }
      }

      // Optional scientific notation suffix `[eE][+-]?[0-9]+`
      // Skip lowercase `e` when the caller explicitly declared `e` as a variable (e.g. `2e-3`).
      const expCh = source[j];
      const allowSciExp = (expCh === 'e' && !treatEAsVariable) || (expCh === 'E' && !treatUpperEAsVariable);
      if (allowSciExp) {
        let expIdx = j + 1;
        if (source[expIdx] === '+' || source[expIdx] === '-') {
          expIdx += 1;
        }
        const digitsStart = expIdx;
        while (expIdx < source.length && /[0-9]/.test(source[expIdx])) {
          expIdx += 1;
        }
        // Only consume if at least one exponent digit follows and it is not a decimal like `2e-3.5`
        const nextAfterExp = source[expIdx];
        const followedByDecimal =
          (nextAfterExp === '.' || nextAfterExp === ',') && /[0-9]/.test(source[expIdx + 1] || '');
        if (expIdx > digitsStart && !followedByDecimal) {
          j = expIdx;
        }
      }

      const raw = source.slice(i, j);
      const normalized = raw.replace(',', '.');
      const value = Number(normalized);
      if (!Number.isFinite(value)) {
        return { ok: false, tokens: [], error: `Некорректное число «${raw}»` };
      }
      tokens.push({ type: 'number', value, raw });
      i = j;
      continue;
    }

    // Alphabetic runs: split into functions, `pi`, `e`, and single-letter variables
    if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < source.length && /[A-Za-z]/.test(source[j])) j += 1;
      const word = source.slice(i, j);

      // Look ahead past spaces to see if '(' or '_' follows this alphabetic run
      let afterWord = j;
      while (afterWord < source.length && /\s/.test(source[afterWord])) afterWord += 1;
      const followedByParen = source[afterWord] === '(';
      const followedByUnderscore = source[afterWord] === '_';

      // Exact function name match (e.g. sqrt, cbrt, sin, cos, tg, ctg, arcsin, exp, ...)
      const lowerWord = word.toLowerCase();
      if (isFunctionName(lowerWord)) {
        tokens.push({ type: 'func', name: lowerWord });
        i = j;
        continue;
      }

      // Scan inside alphabetic run to support `2ab`, `xy`, `2pi`, `2pir`, `xsin(x)`, `xlog_2(x)`, `2ex`, `e^x`
      let k = 0;
      while (k < word.length) {
        const rest = word.slice(k);
        const lowerRest = rest.toLowerCase();

        // Check if remaining suffix is a function name followed by '(' (or `log`/`sqrt` followed by '_')
        if (followedByParen || (followedByUnderscore && (lowerRest === 'log' || lowerRest === 'sqrt'))) {
          let matchedFunc: ExpressionFunctionName | null = null;
          for (const fn of FUNC_NAMES_DESC) {
            if (lowerRest === fn && (followedByParen || fn === 'log' || fn === 'sqrt')) {
              matchedFunc = fn;
              break;
            }
          }
          if (matchedFunc) {
            tokens.push({ type: 'func', name: matchedFunc });
            k += matchedFunc.length;
            continue;
          }
        }

        // Constant `pi` (exact lowercase `pi` or standalone `PI`)
        if (rest.startsWith('pi') || (k === 0 && rest === 'PI')) {
          tokens.push({ type: 'const', name: 'pi', value: Math.PI });
          k += 2;
          continue;
        }

        // Euler constant `e` (lowercase only, unless explicitly passed as a variable)
        if (word[k] === 'e' && !treatEAsVariable) {
          tokens.push({ type: 'const', name: 'e', value: Math.E });
          k += 1;
          continue;
        }

        // Single-letter variable (a-z, A-Z)
        tokens.push({ type: 'var', name: word[k] });
        k += 1;
      }

      i = j;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }

    if (ch === '|') {
      tokens.push({ type: 'pipe' });
      i += 1;
      continue;
    }

    if (ch === '_') {
      tokens.push({ type: 'underscore' });
      i += 1;
      continue;
    }

    if (ch === '°') {
      tokens.push({ type: 'deg' });
      i += 1;
      continue;
    }

    return { ok: false, tokens: [], error: `Неподдерживаемый символ «${ch}»` };
  }

  return { ok: true, tokens, error: null };
}

/**
 * Parses an algebraic expression string into an AST without `eval`/`new Function`.
 */
export function parseExpression(input: string, options?: ParseExpressionOptions): ParseExpressionResult {
  const norm = normalizeInput(input);
  if (!norm.ok) {
    return { ok: false, ast: null, variables: [], error: norm.error };
  }

  const userVariables = new Set<string>();
  if (options?.variables) {
    for (const v of options.variables) {
      const trimmed = typeof v === 'string' ? v.trim() : '';
      if (trimmed) {
        userVariables.add(CYRILLIC_LOOKALIKES[trimmed] ?? trimmed);
      }
    }
  }

  const lex = tokenize(norm.value, userVariables);
  if (!lex.ok) {
    return { ok: false, ast: null, variables: [], error: lex.error };
  }

  const { tokens } = lex;
  if (tokens.length === 0) {
    return { ok: false, ast: null, variables: [], error: 'Введите математическое выражение' };
  }

  let pos = 0;
  let nodeCount = 0;
  let absDepth = 0;
  const variableSet = new Set<string>();

  function makeNode<T extends ExpressionAst>(node: T): T {
    nodeCount += 1;
    if (nodeCount > MAX_AST_NODES) {
      throw new Error('Выражение слишком сложное');
    }
    return node;
  }

  function peek(): Token | null {
    return tokens[pos] ?? null;
  }

  function prev(): Token | null {
    return pos > 0 ? tokens[pos - 1] : null;
  }

  function consume(): Token | null {
    const tok = tokens[pos] ?? null;
    pos += 1;
    return tok;
  }

  function canStartImplicitMul(nextTok: Token | null): boolean {
    if (!nextTok) return false;
    const prevTok = prev();
    // Reject two adjacent number literals like `2 3`
    if (prevTok && prevTok.type === 'number' && nextTok.type === 'number') {
      return false;
    }
    if (
      nextTok.type === 'number' ||
      nextTok.type === 'var' ||
      nextTok.type === 'const' ||
      nextTok.type === 'func' ||
      nextTok.type === 'lparen'
    ) {
      return true;
    }
    // Allow `2|x|` or `|x||y|` at top-level abs depth without ambiguiting closing `|`
    if (nextTok.type === 'pipe' && absDepth === 0) {
      return true;
    }
    return false;
  }

  function parseExpr(depth: number): ExpressionAst {
    if (depth > MAX_RECURSION_DEPTH) {
      throw new Error('Слишком глубокая вложенность скобок');
    }
    let left = parseTerm(depth + 1);
    while (true) {
      const tok = peek();
      if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseTerm(depth + 1);
        left = makeNode({ type: 'binary', op: tok.value, left, right });
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(depth: number): ExpressionAst {
    if (depth > MAX_RECURSION_DEPTH) {
      throw new Error('Слишком глубокая вложенность скобок');
    }
    let left = parseUnary(depth + 1);
    while (true) {
      const tok = peek();
      if (tok && tok.type === 'op' && (tok.value === '*' || tok.value === '/')) {
        consume();
        const right = parseUnary(depth + 1);
        left = makeNode({ type: 'binary', op: tok.value, left, right });
      } else if (canStartImplicitMul(tok)) {
        const right = parsePower(depth + 1);
        left = makeNode({ type: 'binary', op: '*', left, right, implicit: true });
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(depth: number): ExpressionAst {
    if (depth > MAX_RECURSION_DEPTH) {
      throw new Error('Слишком глубокая вложенность скобок');
    }
    const tok = peek();
    if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const operand = parseUnary(depth + 1);
      if (tok.value === '+') return operand;
      return makeNode({ type: 'unary', op: '-', operand });
    }
    return parsePower(depth + 1);
  }

  function parsePower(depth: number): ExpressionAst {
    if (depth > MAX_RECURSION_DEPTH) {
      throw new Error('Слишком глубокая вложенность скобок');
    }
    let base = parsePrimary(depth + 1);
    if (peek()?.type === 'deg') {
      consume();
      base = makeNode({ type: 'deg', operand: base });
    }
    const tok = peek();
    if (tok && tok.type === 'op' && tok.value === '^') {
      consume();
      // Right-associative: 2^3^2 === 2^(3^2), 2^-3 === 2^(-3)
      const exponent = parseUnary(depth + 1);
      return makeNode({ type: 'binary', op: '^', left: base, right: exponent });
    }
    return base;
  }

  function parsePrimary(depth: number): ExpressionAst {
    if (depth > MAX_RECURSION_DEPTH) {
      throw new Error('Слишком глубокая вложенность скобок');
    }
    const tok = peek();
    if (!tok) {
      throw new Error('Неожиданный конец выражения');
    }

    if (tok.type === 'number') {
      consume();
      return makeNode({ type: 'number', value: tok.value, raw: tok.raw });
    }

    if (tok.type === 'const') {
      consume();
      return makeNode({ type: 'const', name: tok.name, value: tok.value });
    }

    if (tok.type === 'var') {
      consume();
      variableSet.add(tok.name);
      return makeNode({ type: 'var', name: tok.name });
    }

    if (tok.type === 'func') {
      consume();
      let fnBase: ExpressionAst | undefined;
      if ((tok.name === 'log' || tok.name === 'sqrt') && peek()?.type === 'underscore') {
        const isRoot = tok.name === 'sqrt';
        consume();
        const baseTok = peek();
        if (!baseTok) {
          throw new Error(isRoot ? 'Укажите степень корня' : 'Укажите основание логарифма');
        }
        if (baseTok.type === 'lparen') {
          consume();
          if (peek()?.type === 'rparen') {
            throw new Error(isRoot ? 'Укажите степень корня' : 'Укажите основание логарифма');
          }
          fnBase = parseExpr(depth + 1);
          const closeBase = peek();
          if (!closeBase || closeBase.type !== 'rparen') {
            throw new Error(isRoot ? 'Не закрыта скобка степени корня' : 'Не закрыта скобка основания логарифма');
          }
          consume();
        } else if (baseTok.type === 'number') {
          consume();
          fnBase = makeNode({ type: 'number', value: baseTok.value, raw: baseTok.raw });
        } else if (baseTok.type === 'const') {
          consume();
          fnBase = makeNode({ type: 'const', name: baseTok.name, value: baseTok.value });
        } else if (baseTok.type === 'var') {
          consume();
          variableSet.add(baseTok.name);
          fnBase = makeNode({ type: 'var', name: baseTok.name });
        } else {
          throw new Error(isRoot ? 'Укажите корректную степень корня' : 'Укажите корректное основание логарифма');
        }
      }

      const open = peek();
      if (open && open.type === 'lparen') {
        consume();
        if (peek()?.type === 'rparen') {
          throw new Error(`Укажите аргумент функции ${tok.name}`);
        }
        const arg = parseExpr(depth + 1);
        const close = peek();
        if (!close || close.type !== 'rparen') {
          throw new Error(`Не закрыта скобка функции ${tok.name}`);
        }
        consume();
        return makeNode(
          fnBase ? { type: 'call', name: tok.name, arg, base: fnBase } : { type: 'call', name: tok.name, arg },
        );
      }

      if (fnBase && tok.name === 'log') {
        if (
          !open ||
          open.type === 'rparen' ||
          open.type === 'op' ||
          open.type === 'underscore' ||
          open.type === 'deg'
        ) {
          throw new Error('Укажите аргумент логарифма');
        }
        const arg = parsePower(depth + 1);
        return makeNode({ type: 'call', name: tok.name, arg, base: fnBase });
      }

      throw new Error(`После функции ${tok.name} нужны скобки`);
    }

    if (tok.type === 'lparen') {
      consume();
      if (peek()?.type === 'rparen') {
        throw new Error('Пустые скобки в выражении');
      }
      const inner = parseExpr(depth + 1);
      const close = peek();
      if (!close || close.type !== 'rparen') {
        throw new Error('Не закрыта скобка');
      }
      consume();
      return inner;
    }

    if (tok.type === 'pipe') {
      consume();
      absDepth += 1;
      try {
        if (peek()?.type === 'pipe') {
          throw new Error('Пустой модуль в выражении');
        }
        const inner = parseExpr(depth + 1);
        const close = peek();
        if (!close || close.type !== 'pipe') {
          throw new Error('Не закрыт знак модуля');
        }
        consume();
        return makeNode({ type: 'call', name: 'abs', arg: inner });
      } finally {
        absDepth -= 1;
      }
    }

    throw new Error('Проверьте запись выражения');
  }

  try {
    const ast = parseExpr(0);
    if (pos < tokens.length) {
      return {
        ok: false,
        ast: null,
        variables: [],
        error: 'Лишние символы или пропущенный знак операции',
      };
    }
    const variables = [...variableSet].sort();
    return { ok: true, ast, variables, error: null };
  } catch (err) {
    return {
      ok: false,
      ast: null,
      variables: [],
      error: err instanceof Error ? err.message : 'Некорректное выражение',
    };
  }
}

/**
 * Evaluates a parsed expression AST with a variable scope.
 * Returns a finite number or `NaN` on domain/pole/overflow errors. Never throws.
 */
export function evaluateExpression(ast: ExpressionAst | null | undefined, scope: Record<string, number> = {}): number {
  if (!ast || typeof ast !== 'object') return Number.NaN;

  switch (ast.type) {
    case 'number':
      return Number.isFinite(ast.value) ? ast.value : Number.NaN;

    case 'const': {
      if (ast.name === 'e' && scope && Object.prototype.hasOwnProperty.call(scope, 'e')) {
        const override = scope.e;
        return typeof override === 'number' && Number.isFinite(override) ? override : Number.NaN;
      }
      return Number.isFinite(ast.value) ? ast.value : Number.NaN;
    }

    case 'var': {
      const val = scope && Object.prototype.hasOwnProperty.call(scope, ast.name) ? scope[ast.name] : Number.NaN;
      return typeof val === 'number' && Number.isFinite(val) ? val : Number.NaN;
    }

    case 'unary': {
      const val = evaluateExpression(ast.operand, scope);
      if (!Number.isFinite(val)) return Number.NaN;
      return ast.op === '-' ? -val : val;
    }

    case 'deg': {
      const val = evaluateExpression(ast.operand, scope);
      if (!Number.isFinite(val)) return Number.NaN;
      return (val * Math.PI) / 180;
    }

    case 'binary': {
      const left = evaluateExpression(ast.left, scope);
      const right = evaluateExpression(ast.right, scope);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return Number.NaN;

      let res: number;
      if (ast.op === '+') {
        res = left + right;
      } else if (ast.op === '-') {
        res = left - right;
      } else if (ast.op === '*') {
        res = left * right;
      } else if (ast.op === '/') {
        if (right === 0) return Number.NaN;
        res = left / right;
      } else if (ast.op === '^') {
        if (left === 0 && right < 0) return Number.NaN;
        res = Math.pow(left, right);
      } else {
        return Number.NaN;
      }
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'call': {
      const arg = evaluateExpression(ast.arg, scope);
      if (!Number.isFinite(arg)) return Number.NaN;

      let res: number;
      switch (ast.name) {
        case 'sqrt': {
          if (ast.base) {
            const degree = evaluateExpression(ast.base, scope);
            if (!Number.isFinite(degree) || degree === 0) return Number.NaN;
            if (arg < 0) {
              const rounded = Math.round(degree);
              const isOddInteger =
                Math.abs(degree - rounded) < 1e-12 && Math.abs(rounded) >= 1 && Math.abs(rounded) % 2 === 1;
              if (!isOddInteger) return Number.NaN;
              res = -Math.pow(-arg, 1 / rounded);
            } else if (arg === 0) {
              res = degree > 0 ? 0 : Number.NaN;
            } else {
              res = Math.pow(arg, 1 / degree);
            }
            break;
          }
          if (arg < 0) return Number.NaN;
          res = Math.sqrt(arg);
          break;
        }
        case 'cbrt':
          res = Math.cbrt(arg);
          break;
        case 'abs':
          res = Math.abs(arg);
          break;
        case 'sin':
          res = Math.sin(arg);
          break;
        case 'cos':
          res = Math.cos(arg);
          break;
        case 'tan':
        case 'tg':
          if (Math.abs(Math.cos(arg)) < 1e-12) return Number.NaN;
          res = Math.tan(arg);
          break;
        case 'cot':
        case 'ctg': {
          const sinVal = Math.sin(arg);
          if (Math.abs(sinVal) < 1e-12) return Number.NaN;
          res = Math.cos(arg) / sinVal;
          break;
        }
        case 'arcsin':
        case 'asin':
          if (arg < -1 - 1e-12 || arg > 1 + 1e-12) return Number.NaN;
          res = Math.asin(Math.max(-1, Math.min(1, arg)));
          break;
        case 'arccos':
        case 'acos':
          if (arg < -1 - 1e-12 || arg > 1 + 1e-12) return Number.NaN;
          res = Math.acos(Math.max(-1, Math.min(1, arg)));
          break;
        case 'arctan':
        case 'atan':
        case 'arctg':
          res = Math.atan(arg);
          break;
        case 'arccot':
        case 'acot':
        case 'arcctg':
          res = Math.PI / 2 - Math.atan(arg);
          break;
        case 'ln':
          if (arg <= 0) return Number.NaN;
          res = Math.log(arg);
          break;
        case 'log': {
          if (ast.base) {
            const baseVal = evaluateExpression(ast.base, scope);
            if (!Number.isFinite(baseVal) || baseVal <= 0 || Math.abs(baseVal - 1) < 1e-12 || arg <= 0) {
              return Number.NaN;
            }
            res = Math.log(arg) / Math.log(baseVal);
            break;
          }
          if (arg <= 0) return Number.NaN;
          res = Math.log10(arg);
          break;
        }
        case 'lg':
          if (arg <= 0) return Number.NaN;
          res = Math.log10(arg);
          break;
        case 'exp':
          res = Math.exp(arg);
          break;
        default:
          return Number.NaN;
      }
      return Number.isFinite(res) ? res : Number.NaN;
    }

    default:
      return Number.NaN;
  }
}

function numbersClose(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= EQUIVALENCE_TOLERANCE * scale;
}

function collectNumericAnchors(ast: ExpressionAst, out: number[]): void {
  if (out.length >= 8) return;
  switch (ast.type) {
    case 'number': {
      const mag = Math.abs(ast.value);
      if (Number.isFinite(mag) && mag > 1 && mag < 1e9) {
        if (!out.some((existing) => Math.abs(existing - mag) < 1e-6)) {
          out.push(mag);
        }
      }
      return;
    }
    case 'unary':
    case 'deg':
      collectNumericAnchors(ast.operand, out);
      return;
    case 'binary':
      collectNumericAnchors(ast.left, out);
      collectNumericAnchors(ast.right, out);
      return;
    case 'call':
      collectNumericAnchors(ast.arg, out);
      if (ast.base) collectNumericAnchors(ast.base, out);
      return;
    default:
      return;
  }
}

function buildSampleScopes(
  variables: readonly string[],
  baseSamples: readonly number[],
): Array<Record<string, number>> {
  const scopes: Array<Record<string, number>> = [];
  const isUnitInterval = baseSamples.every((s) => Math.abs(s) < 1);
  for (let k = 0; k < baseSamples.length; k += 1) {
    const scope: Record<string, number> = {};
    for (let j = 0; j < variables.length; j += 1) {
      if (j === 0) {
        scope[variables[j]] = baseSamples[k];
      } else {
        const step = VAR_STEPS[(j - 1) % VAR_STEPS.length];
        const frac = ((((k + 1) * step + (j + 1) * 0.3712913) % 1) + 1) % 1;
        // Spread across both negative and positive ranges independently of j=0
        const sign = (k + j * 3) % 2 === 0 ? 1 : -1;
        const absBase = Math.abs(baseSamples[k]);
        const mag = isUnitInterval
          ? 0.05 + frac * 0.9
          : absBase > 38
            ? absBase * (0.2 + frac * 1.4)
            : absBase > 5
              ? 5.5 + frac * 28.0
              : 0.21 + frac * 4.55;
        scope[variables[j]] = sign * mag;
      }
    }
    scopes.push(scope);
  }
  return scopes;
}

function buildNearZeroSampleScopes(variables: readonly string[], scale: number): Array<Record<string, number>> {
  const scopes = buildSampleScopes(variables, UNIT_INTERVAL_SAMPLES_12);
  for (const scope of scopes) {
    for (const variable of variables) {
      scope[variable] *= scale;
    }
  }
  return scopes;
}

/**
 * Checks whether two algebraic expressions are numerically equivalent over their
 * shared variable union using deterministic irrational point sampling.
 * Never throws; returns `false` on syntax error.
 */
export function expressionsEquivalent(a: string, b: string, options?: ParseExpressionOptions): boolean {
  const pa = parseExpression(a, options);
  if (!pa.ok) return false;
  const pb = parseExpression(b, options);
  if (!pb.ok) return false;

  const variables = [...new Set([...pa.variables, ...pb.variables])].sort();

  // Constant expressions (no variables)
  if (variables.length === 0) {
    const va = evaluateExpression(pa.ast);
    const vb = evaluateExpression(pb.ast);
    return numbersClose(va, vb);
  }

  let validCount = 0;
  let domainMismatchCount = 0;

  const runScopes = (scopes: readonly Record<string, number>[]): boolean => {
    for (const scope of scopes) {
      const va = evaluateExpression(pa.ast, scope);
      const vb = evaluateExpression(pb.ast, scope);
      const aFinite = Number.isFinite(va);
      const bFinite = Number.isFinite(vb);

      if (aFinite && bFinite) {
        if (!numbersClose(va, vb)) return false;
        validCount += 1;
      } else if (aFinite !== bFinite) {
        domainMismatchCount += 1;
        // A systematic domain mismatch (not an isolated pole) means expressions differ
        if (domainMismatchCount >= 2) return false;
      }
    }
    return true;
  };

  const runBatch = (baseSamples: readonly number[]): boolean => runScopes(buildSampleScopes(variables, baseSamples));

  if (!runBatch(BASE_SAMPLES_12)) return false;

  if (validCount < MIN_VALID_SAMPLES) {
    if (!runBatch(UNIT_INTERVAL_SAMPLES_12)) return false;
  }

  if (validCount < MIN_VALID_SAMPLES) {
    if (!runBatch(EXTENDED_SAMPLES_12)) return false;
  }

  if (validCount < MIN_VALID_SAMPLES) {
    if (!runBatch(WIDE_SAMPLES_12)) return false;
  }

  if (validCount < MIN_VALID_SAMPLES) {
    if (!runBatch(VERY_WIDE_SAMPLES_12)) return false;
  }

  if (validCount < MIN_VALID_SAMPLES) {
    for (const scale of NEAR_ZERO_SCALES) {
      if (!runScopes(buildNearZeroSampleScopes(variables, scale))) return false;
      if (validCount >= MIN_VALID_SAMPLES) break;
    }
  }

  if (validCount < MIN_VALID_SAMPLES) {
    const anchors: number[] = [];
    collectNumericAnchors(pa.ast, anchors);
    collectNumericAnchors(pb.ast, anchors);

    for (const anchor of anchors) {
      for (const center of [anchor, -anchor]) {
        if (validCount >= MIN_VALID_SAMPLES) break;
        const unitShifted = UNIT_INTERVAL_SAMPLES_12.map((s) => center + s);
        if (!runBatch(unitShifted)) return false;
        if (validCount >= MIN_VALID_SAMPLES) break;
        const stepScale = anchor > 1e5 ? anchor * 1e-4 : 1;
        const baseShifted = BASE_SAMPLES_12.map((s) => center + s * stepScale);
        if (!runBatch(baseShifted)) return false;
      }
      if (validCount >= MIN_VALID_SAMPLES) break;
    }
  }

  // If one side was finite where the other was undefined and we have too few valid points
  if (domainMismatchCount > 0 && validCount < MIN_VALID_SAMPLES) {
    return false;
  }

  return validCount >= MIN_VALID_SAMPLES;
}

function precedenceOf(node: ExpressionAst | null | undefined): number {
  if (!node) return 10;
  if (node.type === 'binary') {
    if (node.op === '+' || node.op === '-') return 1;
    if (node.op === '*') return 2;
    if (node.op === '/') return 3;
    if (node.op === '^') return 4;
  }
  if (node.type === 'unary') return 3;
  if (node.type === 'deg') return 4;
  return 5;
}

function hasTallLatex(node: ExpressionAst | null | undefined): boolean {
  if (!node) return false;
  if (node.type === 'binary') {
    if (node.op === '/') return true;
    return hasTallLatex(node.left) || hasTallLatex(node.right);
  }
  if (node.type === 'unary' || node.type === 'deg') return hasTallLatex(node.operand);
  if (node.type === 'call') {
    return (
      node.name === 'sqrt' ||
      node.name === 'cbrt' ||
      hasTallLatex(node.arg) ||
      (node.base ? hasTallLatex(node.base) : false)
    );
  }
  return false;
}

const SCI_NUMBER_RE = /^([0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)[eE]([+-]?[0-9]+)$/;

function isSciNumberNode(node: ExpressionAst): boolean {
  return node.type === 'number' && SCI_NUMBER_RE.test(node.raw);
}

function wrapParens(latex: string, tall: boolean): string {
  return tall ? `\\left(${latex}\\right)` : `(${latex})`;
}

function needsMulDot(left: ExpressionAst, right: ExpressionAst): boolean {
  if (isSciNumberNode(left)) return true;
  if (right.type === 'number') return true;
  if (right.type === 'deg' && right.operand.type === 'number') return true;
  if (right.type === 'unary') return true;
  if (right.type === 'binary' && right.op === '^' && right.left.type === 'number') return true;
  if (left.type === 'binary' && left.op === '/') return true;
  if (right.type === 'binary' && right.op === '/') return true;
  return false;
}

function astToLatex(node: ExpressionAst): string {
  switch (node.type) {
    case 'number': {
      const raw = String(node.raw ?? node.value);
      const sciMatch = raw.match(SCI_NUMBER_RE);
      if (sciMatch) {
        const mantissa = sciMatch[1].replace(',', '{,}');
        const exp = sciMatch[2].replace(/^\+/, '');
        return `${mantissa} \\cdot 10^{${exp}}`;
      }
      return raw.replace(',', '{,}');
    }

    case 'const':
      return node.name === 'pi' ? '\\pi' : node.name;

    case 'var':
      return node.name;

    case 'unary': {
      const inner = astToLatex(node.operand);
      const needsWrap = node.operand.type === 'binary' && (node.operand.op === '+' || node.operand.op === '-');
      return `-${needsWrap ? wrapParens(inner, hasTallLatex(node.operand)) : inner}`;
    }

    case 'deg': {
      const inner = astToLatex(node.operand);
      const needsWrap = node.operand.type === 'binary' || node.operand.type === 'unary';
      const rendered = needsWrap ? wrapParens(inner, hasTallLatex(node.operand)) : inner;
      return `${rendered}^{\\circ}`;
    }

    case 'call': {
      const arg = astToLatex(node.arg);
      if (node.name === 'sqrt') {
        return node.base ? `\\sqrt[${astToLatex(node.base)}]{${arg}}` : `\\sqrt{${arg}}`;
      }
      if (node.name === 'cbrt') return `\\sqrt[3]{${arg}}`;
      if (node.name === 'abs') return `\\left|${arg}\\right|`;
      const wrapped = wrapParens(arg, hasTallLatex(node.arg));
      if (node.name === 'log' && node.base) {
        return `\\log_{${astToLatex(node.base)}}${wrapped}`;
      }
      if (node.name === 'asin') return `\\arcsin${wrapped}`;
      if (node.name === 'acos') return `\\arccos${wrapped}`;
      if (node.name === 'atan') return `\\arctan${wrapped}`;
      if (node.name === 'acot' || node.name === 'arccot') {
        return `\\operatorname{arccot}${wrapped}`;
      }
      return `\\${node.name}${wrapped}`;
    }

    case 'binary': {
      if (node.op === '/') {
        return `\\frac{${astToLatex(node.left)}}{${astToLatex(node.right)}}`;
      }

      if (node.op === '^') {
        const baseLatex = astToLatex(node.left);
        const baseNeedsParens =
          node.left.type === 'unary' ||
          node.left.type === 'binary' ||
          isSciNumberNode(node.left) ||
          (node.left.type === 'call' && node.left.name !== 'abs');
        const renderedBase = baseNeedsParens ? wrapParens(baseLatex, hasTallLatex(node.left)) : baseLatex;
        return `${renderedBase}^{${astToLatex(node.right)}}`;
      }

      if (node.op === '*') {
        const leftLatex = astToLatex(node.left);
        const rightLatex = astToLatex(node.right);
        const wrapLeft = precedenceOf(node.left) < 2;
        const wrapRight = precedenceOf(node.right) < 2 || node.right.type === 'unary';
        const l = wrapLeft ? wrapParens(leftLatex, hasTallLatex(node.left)) : leftLatex;
        const r = wrapRight ? wrapParens(rightLatex, hasTallLatex(node.right)) : rightLatex;
        if (needsMulDot(node.left, node.right)) {
          return `${l} \\cdot ${r}`;
        }
        return `${l} ${r}`;
      }

      if (node.op === '+' || node.op === '-') {
        const leftLatex = astToLatex(node.left);
        const rightLatex = astToLatex(node.right);
        const wrapRight =
          node.op === '-' &&
          (node.right.type === 'unary' ||
            (node.right.type === 'binary' && (node.right.op === '+' || node.right.op === '-')));
        const r = wrapRight ? wrapParens(rightLatex, hasTallLatex(node.right)) : rightLatex;
        return `${leftLatex} ${node.op} ${r}`;
      }

      return '';
    }

    default:
      return '';
  }
}

/**
 * Converts a student expression into crisp LaTeX for live KaTeX preview.
 * Falls back gracefully while the student is still typing.
 */
export function expressionToLatex(raw: string, options?: ParseExpressionOptions): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const parsed = parseExpression(trimmed, options);
  if (parsed.ok && parsed.ast) {
    return astToLatex(parsed.ast);
  }

  // Fallback preview while typing an incomplete expression
  let fallback = trimmed;
  if (fallback.startsWith('$$') && fallback.endsWith('$$') && fallback.length > 4) {
    fallback = fallback.slice(2, -2).trim();
  } else if (fallback.startsWith('$') && fallback.endsWith('$') && fallback.length > 2) {
    fallback = fallback.slice(1, -1).trim();
  }

  let mapped = '';
  for (let i = 0; i < fallback.length; i += 1) {
    mapped += CYRILLIC_LOOKALIKES[fallback[i]] ?? fallback[i];
  }
  return mapped
    .replace(/[−–—]/g, '-')
    .replace(/[×·∙∗*]/g, ' \\cdot ')
    .replace(/÷/g, ' / ')
    .replace(/π/g, '\\pi')
    .replace(/\bpi\b/g, '\\pi')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/°/g, '^{\\circ}');
}
