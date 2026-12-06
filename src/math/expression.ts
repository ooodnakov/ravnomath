/**
 * Zero-dependency recursive-descent algebraic expression parser, evaluator,
 * equivalence checker, and LaTeX formatter.
 * NEVER uses `eval` or `new Function`.
 */

export type ExpressionBinaryOp = '+' | '-' | '*' | '/' | '^';
export type ExpressionFunctionName = 'sqrt' | 'abs' | 'sin' | 'cos' | 'tan' | 'ln' | 'log';

export type ExpressionAst =
  | { type: 'number'; value: number; raw: string }
  | { type: 'const'; name: 'pi'; value: number }
  | { type: 'var'; name: string }
  | { type: 'unary'; op: '-'; operand: ExpressionAst }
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
    };

export type ParseExpressionResult =
  | { ok: true; ast: ExpressionAst; variables: string[]; error: null }
  | { ok: false; ast: null; variables: string[]; error: string };

type NormalizeResult =
  | { ok: true; value: string; error: null }
  | { ok: false; value: string; error: string };

type Token =
  | { type: 'number'; value: number; raw: string }
  | { type: 'const'; name: 'pi'; value: number }
  | { type: 'var'; name: string }
  | { type: 'func'; name: ExpressionFunctionName }
  | { type: 'op'; value: ExpressionBinaryOp }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'pipe' };

type TokenizeResult =
  | { ok: true; tokens: Token[]; error: null }
  | { ok: false; tokens: Token[]; error: string };

const MAX_INPUT_LENGTH = 500;
const MAX_AST_NODES = 256;
const MAX_RECURSION_DEPTH = 64;
const EQUIVALENCE_TOLERANCE = 1e-7;
const MIN_VALID_SAMPLES = 6;

const FUNCTIONS: ReadonlySet<string> = new Set<ExpressionFunctionName>([
  'sqrt',
  'abs',
  'sin',
  'cos',
  'tan',
  'ln',
  'log',
]);
const FUNC_NAMES_DESC: readonly ExpressionFunctionName[] = [
  'sqrt',
  'abs',
  'sin',
  'cos',
  'tan',
  'log',
  'ln',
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
  -4.3172849123,
  -2.7182818285,
  -1.6180339887,
  -0.9142135624,
  -0.4320508076,
  -0.1732050808,
  0.2360679775,
  0.5772156649,
  1.1415926536,
  1.8320508076,
  2.9182818285,
  4.6180339887,
];

// Extended shifted samples for domain-restricted expressions like sqrt(x - 5) or ln(x - 10)
const EXTENDED_SAMPLES_12: readonly number[] = [
  -37.7320508076,
  -25.4142135624,
  -18.2360679775,
  -12.6180339887,
  -8.7182818285,
  -6.1415926536,
  6.1415926536,
  8.7182818285,
  12.6180339887,
  18.2360679775,
  25.4142135624,
  37.7320508076,
];

// Irrational steps per variable index so multi-variable points stay linearly independent
const VAR_STEPS: readonly number[] = [
  0.6180339887498949,
  0.4142135623730951,
  0.7320508075688772,
  0.2360679774997897,
  0.6457513110645907,
  0.3166247903553998,
  0.6055512754639891,
  0.1231056256176605,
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
        out += `((${expArg.value})^(1/(${rootDegree})))`;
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

    if (cmd === 'quad' || cmd === 'qquad' || cmd === 'displaystyle') {
      out += ' ';
      i = j;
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

  // Normalize Unicode √: √(x+1), √2, √x, √pi
  s = s.replace(/√\s*(?=\()/g, 'sqrt');
  s = s.replace(/√\s*(pi(?![A-Za-z])|\d+(?:[.,]\d+)?|[.,]\d+|[A-Za-z])/g, 'sqrt($1)');
  if (s.includes('√')) {
    return { ok: false, value: '', error: 'Укажите выражение под знаком корня' };
  }

  return { ok: true, value: s, error: null };
}

function tokenize(source: string): TokenizeResult {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Number literal (supports '.' and Russian decimal ',')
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

    // Alphabetic runs: split into functions, `pi`, and single-letter variables
    if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < source.length && /[A-Za-z]/.test(source[j])) j += 1;
      const word = source.slice(i, j);

      // Look ahead past spaces to see if '(' follows this alphabetic run
      let afterWord = j;
      while (afterWord < source.length && /\s/.test(source[afterWord])) afterWord += 1;
      const followedByParen = source[afterWord] === '(';

      // Exact function name match (e.g. sqrt, sin, cos, tan, abs, ln, log)
      const lowerWord = word.toLowerCase();
      if (isFunctionName(lowerWord)) {
        tokens.push({ type: 'func', name: lowerWord });
        i = j;
        continue;
      }

      // Scan inside alphabetic run to support `2ab`, `xy`, `2pi`, `2pir`, `xsin(x)`
      let k = 0;
      while (k < word.length) {
        const rest = word.slice(k);
        const lowerRest = rest.toLowerCase();

        // Check if remaining suffix is a function name followed by '(' (e.g. `xsin(x)`)
        if (followedByParen) {
          let matchedFunc: ExpressionFunctionName | null = null;
          for (const fn of FUNC_NAMES_DESC) {
            if (lowerRest === fn) {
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

    return { ok: false, tokens: [], error: `Неподдерживаемый символ «${ch}»` };
  }

  return { ok: true, tokens, error: null };
}

/**
 * Parses an algebraic expression string into an AST without `eval`/`new Function`.
 */
export function parseExpression(input: string): ParseExpressionResult {
  const norm = normalizeInput(input);
  if (!norm.ok) {
    return { ok: false, ast: null, variables: [], error: norm.error };
  }

  const lex = tokenize(norm.value);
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
    const base = parsePrimary(depth + 1);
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
      const open = peek();
      if (!open || open.type !== 'lparen') {
        throw new Error(`После функции ${tok.name} нужны скобки`);
      }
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
      return makeNode({ type: 'call', name: tok.name, arg });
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
export function evaluateExpression(
  ast: ExpressionAst | null | undefined,
  scope: Record<string, number> = {},
): number {
  if (!ast || typeof ast !== 'object') return Number.NaN;

  switch (ast.type) {
    case 'number':
      return Number.isFinite(ast.value) ? ast.value : Number.NaN;

    case 'const':
      return Number.isFinite(ast.value) ? ast.value : Number.NaN;

    case 'var': {
      const val =
        scope && Object.prototype.hasOwnProperty.call(scope, ast.name)
          ? scope[ast.name]
          : Number.NaN;
      return typeof val === 'number' && Number.isFinite(val) ? val : Number.NaN;
    }

    case 'unary': {
      const val = evaluateExpression(ast.operand, scope);
      if (!Number.isFinite(val)) return Number.NaN;
      return ast.op === '-' ? -val : val;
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
        case 'sqrt':
          if (arg < 0) return Number.NaN;
          res = Math.sqrt(arg);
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
          if (Math.abs(Math.cos(arg)) < 1e-12) return Number.NaN;
          res = Math.tan(arg);
          break;
        case 'ln':
          if (arg <= 0) return Number.NaN;
          res = Math.log(arg);
          break;
        case 'log':
          if (arg <= 0) return Number.NaN;
          res = Math.log10(arg);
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

function buildSampleScopes(
  variables: readonly string[],
  baseSamples: readonly number[],
): Array<Record<string, number>> {
  const scopes: Array<Record<string, number>> = [];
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
        const mag = Math.abs(baseSamples[k]) > 5
          ? 5.5 + frac * 28.0
          : 0.21 + frac * 4.55;
        scope[variables[j]] = sign * mag;
      }
    }
    scopes.push(scope);
  }
  return scopes;
}

/**
 * Checks whether two algebraic expressions are numerically equivalent over their
 * shared variable union using deterministic irrational point sampling.
 * Never throws; returns `false` on syntax error.
 */
export function expressionsEquivalent(a: string, b: string): boolean {
  const pa = parseExpression(a);
  if (!pa.ok) return false;
  const pb = parseExpression(b);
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

  const runBatch = (baseSamples: readonly number[]): boolean => {
    const scopes = buildSampleScopes(variables, baseSamples);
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

  if (!runBatch(BASE_SAMPLES_12)) return false;

  if (validCount < MIN_VALID_SAMPLES) {
    if (!runBatch(EXTENDED_SAMPLES_12)) return false;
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
  return 5;
}

function hasTallLatex(node: ExpressionAst | null | undefined): boolean {
  if (!node) return false;
  if (node.type === 'binary') {
    if (node.op === '/') return true;
    return hasTallLatex(node.left) || hasTallLatex(node.right);
  }
  if (node.type === 'unary') return hasTallLatex(node.operand);
  if (node.type === 'call') return node.name === 'sqrt' || hasTallLatex(node.arg);
  return false;
}

function wrapParens(latex: string, tall: boolean): string {
  return tall ? `\\left(${latex}\\right)` : `(${latex})`;
}

function needsMulDot(left: ExpressionAst, right: ExpressionAst): boolean {
  if (right.type === 'number') return true;
  if (right.type === 'unary') return true;
  if (right.type === 'binary' && right.op === '^' && right.left.type === 'number') return true;
  if (left.type === 'binary' && left.op === '/') return true;
  if (right.type === 'binary' && right.op === '/') return true;
  return false;
}

function astToLatex(node: ExpressionAst): string {
  switch (node.type) {
    case 'number':
      return String(node.raw ?? node.value).replace(',', '{,}');

    case 'const': {
      const constName: string = node.name;
      return constName === 'pi' ? '\\pi' : constName;
    }

    case 'var':
      return node.name;

    case 'unary': {
      const inner = astToLatex(node.operand);
      const needsWrap = node.operand.type === 'binary' && (node.operand.op === '+' || node.operand.op === '-');
      return `-${needsWrap ? wrapParens(inner, hasTallLatex(node.operand)) : inner}`;
    }

    case 'call': {
      const arg = astToLatex(node.arg);
      if (node.name === 'sqrt') return `\\sqrt{${arg}}`;
      if (node.name === 'abs') return `\\left|${arg}\\right|`;
      return `\\${node.name}${wrapParens(arg, hasTallLatex(node.arg))}`;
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
          (node.left.type === 'call' && node.left.name !== 'abs');
        const renderedBase = baseNeedsParens
          ? wrapParens(baseLatex, hasTallLatex(node.left))
          : baseLatex;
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
export function expressionToLatex(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const parsed = parseExpression(trimmed);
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
    .replace(/³/g, '^3');
}
