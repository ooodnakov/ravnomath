/**
 * Pure TypeScript SVG math label parser & HTML legend math normalizer.
 * Zero DOM, zero React, no raw HTML injection, no eval.
 */

export interface SvgMathRun {
  text: string;
  script?: 'sub' | 'sup';
  italic?: boolean;
  bold?: boolean;
  overline?: boolean;
}

const GREEK_COMMANDS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Alpha: 'Α',
  Beta: 'Β',
  Gamma: 'Γ',
  Delta: 'Δ',
  Epsilon: 'Ε',
  Zeta: 'Ζ',
  Eta: 'Η',
  Theta: 'Θ',
  Iota: 'Ι',
  Kappa: 'Κ',
  Lambda: 'Λ',
  Mu: 'Μ',
  Nu: 'Ν',
  Xi: 'Ξ',
  Omicron: 'Ο',
  Pi: 'Π',
  Rho: 'Ρ',
  Sigma: 'Σ',
  Tau: 'Τ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Chi: 'Χ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const SYMBOL_COMMANDS: Record<string, string> = {
  cdot: '·',
  times: '×',
  div: '÷',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  leqslant: '≤',
  ge: '≥',
  geq: '≥',
  geqslant: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  propto: '∝',
  infty: '∞',
  angle: '∠',
  measuredangle: '∠',
  sphericalangle: '∢',
  triangle: '△',
  bigtriangleup: '△',
  perp: '⊥',
  parallel: '∥',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  neg: '¬',
  land: '∧',
  lor: '∨',
  to: '→',
  rightarrow: '→',
  longrightarrow: '→',
  leftarrow: '←',
  longleftarrow: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  implies: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  iff: '⇔',
  mapsto: '↦',
  circ: '°',
  deg: '°',
  degree: '°',
  prime: '′',
  ldots: '…',
  dots: '…',
  cdots: '⋯',
  partial: '∂',
  nabla: '∇',
  sum: '∑',
  prod: '∏',
  int: '∫',
  mid: '|',
  vert: '|',
  Vert: '‖',
  langle: '⟨',
  rangle: '⟩',
  lfloor: '⌊',
  rfloor: '⌋',
  lceil: '⌈',
  rceil: '⌉',
  star: '⋆',
  ast: '∗',
  oplus: '⊕',
  otimes: '⊗',
};

const FUNCTION_COMMANDS: ReadonlySet<string> = new Set([
  'sin',
  'cos',
  'tan',
  'tg',
  'cot',
  'ctg',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'arctg',
  'arcctg',
  'sinh',
  'cosh',
  'tanh',
  'sh',
  'ch',
  'th',
  'ln',
  'log',
  'lg',
  'exp',
  'lim',
  'min',
  'max',
  'sup',
  'inf',
  'det',
  'gcd',
  'mod',
  'sgn',
  'arg',
]);

const IGNORED_COMMANDS: ReadonlySet<string> = new Set([
  'left',
  'right',
  'big',
  'Big',
  'bigg',
  'Bigg',
  'bigl',
  'bigr',
  'Bigl',
  'Bigr',
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'limits',
  'nolimits',
]);

const BLACKBOARD_MAP: Record<string, string> = {
  R: 'ℝ',
  Z: 'ℤ',
  N: 'ℕ',
  Q: 'ℚ',
  C: 'ℂ',
  P: 'ℙ',
  E: '𝔼',
};

const COMBINING_ARROW = '\u20D7';
const COMBINING_MACRON = '\u0304';
const COMBINING_HAT = '\u0302';
const COMBINING_TILDE = '\u0303';

interface RunStyle {
  script?: 'sub' | 'sup';
  italic?: boolean;
  bold?: boolean;
  overline?: boolean;
}

function pushRun(runs: SvgMathRun[], text: string, style: RunStyle): void {
  if (!text) return;
  const prev = runs[runs.length - 1];
  if (
    prev &&
    prev.script === style.script &&
    Boolean(prev.italic) === Boolean(style.italic) &&
    Boolean(prev.bold) === Boolean(style.bold) &&
    Boolean(prev.overline) === Boolean(style.overline)
  ) {
    prev.text += text;
    return;
  }
  const next: SvgMathRun = { text };
  if (style.script) next.script = style.script;
  if (style.italic) next.italic = true;
  if (style.bold) next.bold = true;
  if (style.overline) next.overline = true;
  runs.push(next);
}

function readBalancedGroup(src: string, start: number, open = '{', close = '}'): [string, number] {
  if (src[start] !== open) return ['', start];
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        return [src.slice(start + 1, i), i + 1];
      }
    }
    i += 1;
  }
  return [src.slice(start + 1), src.length];
}

function readCommandName(src: string, slashIdx: number): [string, number] {
  const next = src[slashIdx + 1];
  if (!next) return ['', slashIdx + 1];
  if (!/[a-zA-Z]/.test(next)) {
    return [next, slashIdx + 2];
  }
  let end = slashIdx + 2;
  while (end < src.length && /[a-zA-Z]/.test(src[end])) {
    end += 1;
  }
  return [src.slice(slashIdx + 1, end), end];
}

function skipSpaces(src: string, pos: number): number {
  let i = pos;
  while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i += 1;
  return i;
}

/**
 * Reads one LaTeX argument: either `{...}` or a single `\command` or single char.
 */
function readLatexArg(src: string, pos: number): [string, number] {
  const p = skipSpaces(src, pos);
  if (p >= src.length) return ['', p];
  if (src[p] === '{') {
    return readBalancedGroup(src, p, '{', '}');
  }
  if (src[p] === '\\') {
    const [cmd, next] = readCommandName(src, p);
    return [`\\${cmd}`, next];
  }
  return [src[p], p + 1];
}

function needsParensInFrac(text: string, isDenominator: boolean): boolean {
  const t = text.trim();
  if (t.length <= 1) return false;
  // Already wrapped in outer matching parens
  if (t.startsWith('(') && t.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < t.length - 1; i += 1) {
      if (t[i] === '(') depth += 1;
      else if (t[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (wrapsAll) return false;
  }
  let depth = 0;
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (i > 0 && (ch === '+' || ch === '-' || ch === '−' || ch === '±')) return true;
      if (isDenominator && (ch === '·' || ch === '×' || ch === '/' || ch === ' ')) return true;
    }
  }
  return false;
}

function runsToPlain(runs: readonly SvgMathRun[]): string {
  return runs.map((r) => r.text).join('');
}

function parseMathChunk(src: string, baseStyle: RunStyle, out: SvgMathRun[]): void {
  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    // Brace group: unwrap recursively
    if (ch === '{') {
      const [inner, next] = readBalancedGroup(src, i, '{', '}');
      parseMathChunk(inner, baseStyle, out);
      i = next;
      continue;
    }
    if (ch === '}') {
      i += 1;
      continue;
    }

    // Subscript / Superscript
    if (ch === '_' || ch === '^') {
      const isSup = ch === '^';
      const [arg, next] = readLatexArg(src, i + 1);
      // Special case: `^\circ` or `^{\circ}` or `^\deg` -> inline degree symbol `°` (not double-raised!)
      if (isSup && /^\\(?:circ|deg|degree)$/.test(arg.trim())) {
        pushRun(out, '°', baseStyle);
        i = next;
        continue;
      }
      const scriptStyle: RunStyle = {
        ...baseStyle,
        script: baseStyle.script ?? (isSup ? 'sup' : 'sub'),
      };
      parseMathChunk(arg, scriptStyle, out);
      i = next;
      continue;
    }

    // LaTeX command
    if (ch === '\\') {
      const [cmd, next] = readCommandName(src, i);
      if (!cmd) {
        i = next;
        continue;
      }

      // Escaped single-char punctuation or spacing
      if (cmd === ',' || cmd === ';' || cmd === ':' || cmd === ' ' || cmd === 'quad' || cmd === 'qquad') {
        pushRun(out, ' ', baseStyle);
        i = next;
        continue;
      }
      if (cmd === '!') {
        i = next;
        continue;
      }
      if (cmd === '{' || cmd === '}' || cmd === '%' || cmd === '$' || cmd === '_' || cmd === '&' || cmd === '#') {
        pushRun(out, cmd, baseStyle);
        i = next;
        continue;
      }
      if (cmd === '\\') {
        pushRun(out, ' ', baseStyle);
        i = next;
        continue;
      }

      if (IGNORED_COMMANDS.has(cmd)) {
        i = next;
        continue;
      }

      if (GREEK_COMMANDS[cmd]) {
        pushRun(out, GREEK_COMMANDS[cmd], baseStyle);
        // Consume a single LaTeX command-terminating space before an identifier (`\Delta x` -> `Δx`)
        i = src[next] === ' ' && /^[A-Za-z0-9]/.test(src.slice(next + 1)) ? next + 1 : next;
        continue;
      }

      if (SYMBOL_COMMANDS[cmd]) {
        pushRun(out, SYMBOL_COMMANDS[cmd], baseStyle);
        if ((cmd === 'triangle' || cmd === 'bigtriangleup' || cmd === 'angle') && src[next] === ' ' && /^[A-Za-z]/.test(src.slice(next + 1))) {
          i = next + 1;
        } else {
          i = next;
        }
        continue;
      }

      if (FUNCTION_COMMANDS.has(cmd)) {
        pushRun(out, cmd, { ...baseStyle, italic: false });
        // Add space if immediately followed by a variable or command (e.g. `\cos\alpha` -> `cos α`)
        const rest = src.slice(next);
        if (/^(?:\\[a-zA-Z]|[A-Za-z0-9])/.test(rest)) {
          pushRun(out, ' ', baseStyle);
        }
        i = next;
        continue;
      }

      if (cmd === 'operatorname') {
        const [arg, after] = readLatexArg(src, next);
        const subRuns: SvgMathRun[] = [];
        parseMathChunk(arg, { ...baseStyle, italic: false }, subRuns);
        for (const r of subRuns) pushRun(out, r.text, r);
        const rest = src.slice(after);
        if (/^(?:\\[a-zA-Z]|[A-Za-z0-9])/.test(rest)) {
          pushRun(out, ' ', baseStyle);
        }
        i = after;
        continue;
      }

      if (cmd === 'vec' || cmd === 'overrightarrow' || cmd === 'overleftarrow') {
        const [arg, after] = readLatexArg(src, next);
        const innerRuns: SvgMathRun[] = [];
        parseMathChunk(arg, baseStyle, innerRuns);
        if (innerRuns.length > 0) {
          for (let rIdx = 0; rIdx < innerRuns.length; rIdx += 1) {
            const r = innerRuns[rIdx];
            const isLast = rIdx === innerRuns.length - 1;
            const decorated = isLast ? `${r.text}${COMBINING_ARROW}` : r.text;
            pushRun(out, decorated, r);
          }
        }
        i = after;
        continue;
      }

      if (cmd === 'overline' || cmd === 'bar') {
        const [arg, after] = readLatexArg(src, next);
        const innerRuns: SvgMathRun[] = [];
        parseMathChunk(arg, baseStyle, innerRuns);
        const plain = runsToPlain(innerRuns);
        if (innerRuns.length === 1 && plain.length === 1) {
          pushRun(out, `${plain}${COMBINING_MACRON}`, innerRuns[0]);
        } else {
          for (const r of innerRuns) {
            pushRun(out, r.text, { ...r, overline: true });
          }
        }
        i = after;
        continue;
      }

      if (cmd === 'hat' || cmd === 'widehat') {
        const [arg, after] = readLatexArg(src, next);
        const innerRuns: SvgMathRun[] = [];
        parseMathChunk(arg, baseStyle, innerRuns);
        if (innerRuns.length > 0) {
          const last = innerRuns[innerRuns.length - 1];
          last.text += COMBINING_HAT;
          for (const r of innerRuns) pushRun(out, r.text, r);
        }
        i = after;
        continue;
      }

      if (cmd === 'tilde' || cmd === 'widetilde') {
        const [arg, after] = readLatexArg(src, next);
        const innerRuns: SvgMathRun[] = [];
        parseMathChunk(arg, baseStyle, innerRuns);
        if (innerRuns.length > 0) {
          const last = innerRuns[innerRuns.length - 1];
          last.text += COMBINING_TILDE;
          for (const r of innerRuns) pushRun(out, r.text, r);
        }
        i = after;
        continue;
      }

      if (cmd === 'sqrt') {
        let p = skipSpaces(src, next);
        let rootIdx: string | null = null;
        if (src[p] === '[') {
          const [idxText, afterIdx] = readBalancedGroup(src, p, '[', ']');
          rootIdx = idxText;
          p = afterIdx;
        }
        const [arg, after] = readLatexArg(src, p);
        if (rootIdx !== null) {
          parseMathChunk(rootIdx, { ...baseStyle, script: 'sup' }, out);
        }
        const innerRuns: SvgMathRun[] = [];
        parseMathChunk(arg, baseStyle, innerRuns);
        const plain = runsToPlain(innerRuns).trim();
        const simple = /^[A-Za-z0-9α-ωΑ-Ω]+$/.test(plain) && innerRuns.every((r) => !r.script);
        pushRun(out, '√', baseStyle);
        if (simple) {
          for (const r of innerRuns) pushRun(out, r.text, r);
        } else {
          pushRun(out, '(', baseStyle);
          for (const r of innerRuns) pushRun(out, r.text, r);
          pushRun(out, ')', baseStyle);
        }
        i = after;
        continue;
      }

      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
        const [numArg, afterNum] = readLatexArg(src, next);
        const [denArg, afterDen] = readLatexArg(src, afterNum);
        const numRuns: SvgMathRun[] = [];
        const denRuns: SvgMathRun[] = [];
        parseMathChunk(numArg, baseStyle, numRuns);
        parseMathChunk(denArg, baseStyle, denRuns);
        const numPlain = runsToPlain(numRuns);
        const denPlain = runsToPlain(denRuns);
        const wrapNum = needsParensInFrac(numPlain, false);
        const wrapDen = needsParensInFrac(denPlain, true);

        if (wrapNum) pushRun(out, '(', baseStyle);
        for (const r of numRuns) pushRun(out, r.text, r);
        if (wrapNum) pushRun(out, ')', baseStyle);
        pushRun(out, '/', baseStyle);
        if (wrapDen) pushRun(out, '(', baseStyle);
        for (const r of denRuns) pushRun(out, r.text, r);
        if (wrapDen) pushRun(out, ')', baseStyle);

        i = afterDen;
        continue;
      }

      if (cmd === 'text' || cmd === 'mathrm' || cmd === 'textrm' || cmd === 'rm' || cmd === 'mathit') {
        const [arg, after] = readLatexArg(src, next);
        parseMathChunk(arg, { ...baseStyle, italic: cmd === 'mathit' }, out);
        i = after;
        continue;
      }

      if (cmd === 'mathbf' || cmd === 'textbf' || cmd === 'boldsymbol' || cmd === 'bm') {
        const [arg, after] = readLatexArg(src, next);
        parseMathChunk(arg, { ...baseStyle, bold: true }, out);
        i = after;
        continue;
      }

      if (cmd === 'mathbb') {
        const [arg, after] = readLatexArg(src, next);
        const mapped = arg
          .trim()
          .split('')
          .map((c) => BLACKBOARD_MAP[c] ?? c)
          .join('');
        pushRun(out, mapped, baseStyle);
        i = after;
        continue;
      }

      if (cmd === 'mathcal') {
        const [arg, after] = readLatexArg(src, next);
        parseMathChunk(arg, baseStyle, out);
        i = after;
        continue;
      }

      // Unknown LaTeX command: strip the leading backslash cleanly so no raw `\` leaks
      pushRun(out, cmd, baseStyle);
      i = next;
      continue;
    }

    // ASCII operators inside math mode
    if (src.startsWith('<=', i)) {
      pushRun(out, '≤', baseStyle);
      i += 2;
      continue;
    }
    if (src.startsWith('>=', i)) {
      pushRun(out, '≥', baseStyle);
      i += 2;
      continue;
    }
    if (src.startsWith('!=', i)) {
      pushRun(out, '≠', baseStyle);
      i += 2;
      continue;
    }
    if (ch === '-') {
      pushRun(out, '−', baseStyle);
      i += 1;
      continue;
    }
    if (ch === "'") {
      pushRun(out, '′', baseStyle);
      i += 1;
      continue;
    }
    if (ch === '~') {
      pushRun(out, ' ', baseStyle);
      i += 1;
      continue;
    }

    pushRun(out, ch, baseStyle);
    i += 1;
  }
}

/**
 * Parses non-`$` plain text while recognizing unambiguous inline math constructs
 * like `x_0`, `x^3`, `M(x_0; f(x_0))`, `(-1)^n`, `e^(-x)`, `\vec{\tau}`, `\Delta`, `\alpha`.
 */
function parsePlainWithAutoMath(src: string, out: SvgMathRun[]): void {
  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    // Unwrapped LaTeX command (e.g. `\Delta y`, `\alpha`, `\vec{a}`)
    if (ch === '\\' && i + 1 < src.length && /[a-zA-Z]/.test(src[i + 1])) {
      // Parse just this command (and its arguments if any) via parseMathChunk
      const [cmd, next] = readCommandName(src, i);
      const takesOneArg =
        cmd === 'vec' ||
        cmd === 'overrightarrow' ||
        cmd === 'overleftarrow' ||
        cmd === 'overline' ||
        cmd === 'bar' ||
        cmd === 'hat' ||
        cmd === 'tilde' ||
        cmd === 'sqrt' ||
        cmd === 'text' ||
        cmd === 'mathrm' ||
        cmd === 'mathbf' ||
        cmd === 'mathbb' ||
        cmd === 'operatorname';
      const takesTwoArgs = cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac';
      let endPos = next;
      if (takesTwoArgs) {
        const [, p1] = readLatexArg(src, endPos);
        const [, p2] = readLatexArg(src, p1);
        endPos = p2;
      } else if (takesOneArg) {
        if (cmd === 'sqrt' && src[skipSpaces(src, endPos)] === '[') {
          const [, afterOpt] = readBalancedGroup(src, skipSpaces(src, endPos), '[', ']');
          endPos = afterOpt;
        }
        const [, p1] = readLatexArg(src, endPos);
        endPos = p1;
      }
      parseMathChunk(src.slice(i, endPos), {}, out);
      i = endPos;
      continue;
    }

    // Subscript outside `$...$`: e.g. `x_0`, `A_1`, `m_c`, `M_b`, `x_{n+1}`, `log_2`
    if (ch === '_' && i > 0) {
      const prevChar = src[i - 1];
      const validBase = /[A-Za-z0-9)\]|α-ωΑ-Ω]/.test(prevChar);
      if (validBase) {
        if (src[i + 1] === '{') {
          const [inner, next] = readBalancedGroup(src, i + 1, '{', '}');
          parseMathChunk(inner, { script: 'sub' }, out);
          i = next;
          continue;
        }
        // Single digit/number (`_0`, `_12`) or single letter not followed by another letter (`_c`, `_n`, `_a`)
        const numMatch = src.slice(i + 1).match(/^(\d+)/);
        if (numMatch) {
          pushRun(out, numMatch[1], { script: 'sub' });
          i += 1 + numMatch[1].length;
          continue;
        }
        const singleLetter = src.slice(i + 1).match(/^([A-Za-z])(?![A-Za-z])/);
        if (singleLetter) {
          pushRun(out, singleLetter[1], { script: 'sub' });
          i += 2;
          continue;
        }
      }
    }

    // Superscript outside `$...$`: e.g. `x^3`, `(-1)^n`, `e^(-x)`, `x^{n+1}`, `90^\circ`
    if (ch === '^' && i > 0) {
      const prevChar = src[i - 1];
      const validBase = /[A-Za-z0-9)\]|α-ωΑ-Ω]/.test(prevChar);
      if (validBase) {
        if (src[i + 1] === '{') {
          const [inner, next] = readBalancedGroup(src, i + 1, '{', '}');
          if (/^\\(?:circ|deg|degree)$/.test(inner.trim())) {
            pushRun(out, '°', {});
          } else {
            parseMathChunk(inner, { script: 'sup' }, out);
          }
          i = next;
          continue;
        }
        if (src[i + 1] === '(') {
          const [inner, next] = readBalancedGroup(src, i + 1, '(', ')');
          parseMathChunk(inner, { script: 'sup' }, out);
          i = next;
          continue;
        }
        if (src[i + 1] === '\\') {
          const [cmd, next] = readCommandName(src, i + 1);
          if (cmd === 'circ' || cmd === 'deg' || cmd === 'degree') {
            pushRun(out, '°', {});
          } else {
            parseMathChunk(`\\${cmd}`, { script: 'sup' }, out);
          }
          i = next;
          continue;
        }
        const expMatch = src.slice(i + 1).match(/^([+-]?\d+|[A-Za-z])(?![A-Za-z])/);
        if (expMatch) {
          pushRun(out, expMatch[1].replace('-', '−'), { script: 'sup' });
          i += 1 + expMatch[1].length;
          continue;
        }
      }
    }

    // Unwrapped `sqrt(...)` in plain text
    if (src.startsWith('sqrt(', i) && (i === 0 || !/[A-Za-z]/.test(src[i - 1]))) {
      const [inner, next] = readBalancedGroup(src, i + 4, '(', ')');
      const innerRuns: SvgMathRun[] = [];
      parsePlainWithAutoMath(inner, innerRuns);
      const plain = runsToPlain(innerRuns).trim();
      const simple = /^[A-Za-z0-9α-ωΑ-Ω]+$/.test(plain) && innerRuns.every((r) => !r.script);
      pushRun(out, '√', {});
      if (simple) {
        for (const r of innerRuns) pushRun(out, r.text, r);
      } else {
        pushRun(out, '(', {});
        for (const r of innerRuns) pushRun(out, r.text, r);
        pushRun(out, ')', {});
      }
      i = next;
      continue;
    }

    // Comparison operators in plain labels
    if (src.startsWith('<=', i)) {
      pushRun(out, '≤', {});
      i += 2;
      continue;
    }
    if (src.startsWith('>=', i)) {
      pushRun(out, '≥', {});
      i += 2;
      continue;
    }
    if (src.startsWith('!=', i)) {
      pushRun(out, '≠', {});
      i += 2;
      continue;
    }

    pushRun(out, ch, {});
    i += 1;
  }
}

/**
 * Splits `raw` on `$...$` / `$$...$$` delimiters and parses both math segments
 * and auto-detected math tokens into flat, coalesced SVG `<tspan>` runs.
 */
export function parseSvgMathRuns(raw: string): SvgMathRun[] {
  if (!raw) return [];
  const runs: SvgMathRun[] = [];
  let i = 0;
  let textBuf = '';

  const flushText = () => {
    if (!textBuf) return;
    parsePlainWithAutoMath(textBuf, runs);
    textBuf = '';
  };

  while (i < raw.length) {
    if (raw[i] === '\\' && raw[i + 1] === '$') {
      textBuf += '$';
      i += 2;
      continue;
    }

    if (raw[i] === '$') {
      const isDouble = raw[i + 1] === '$';
      const delim = isDouble ? '$$' : '$';
      const start = i + delim.length;
      let close = -1;
      for (let j = start; j < raw.length; j += 1) {
        if (raw[j] === '\\' && j + 1 < raw.length) {
          j += 1;
          continue;
        }
        if (isDouble) {
          if (raw[j] === '$' && raw[j + 1] === '$') {
            close = j;
            break;
          }
        } else if (raw[j] === '$') {
          close = j;
          break;
        }
      }

      if (close !== -1) {
        flushText();
        const mathContent = raw.slice(start, close);
        parseMathChunk(mathContent, {}, runs);
        i = close + delim.length;
        continue;
      }
      // Unclosed `$`: strip stray `$` instead of leaking it raw
      i += delim.length;
      continue;
    }

    textBuf += raw[i];
    i += 1;
  }

  flushText();

  // Collapse multiple consecutive spaces inside each run cleanly
  for (const r of runs) {
    r.text = r.text.replace(/[ \t]{2,}/g, ' ');
  }
  return runs.filter((r) => r.text.length > 0);
}

/**
 * Plain-text representation of an SVG math label (for `aria-label`, `<title>`, and diagnostics).
 */
export function formatSvgMathPlainText(raw: string): string {
  return parseSvgMathRuns(raw)
    .map((r) => r.text)
    .join('')
    .trim();
}

// ---------------------------------------------------------------------------
// HTML Legend / Title Auto-Math Normalizer (feeds into `<MathText>`)
// ---------------------------------------------------------------------------

const UNICODE_GREEK_TO_LATEX: Record<string, string> = {
  α: '\\alpha ',
  β: '\\beta ',
  γ: '\\gamma ',
  δ: '\\delta ',
  ε: '\\varepsilon ',
  ζ: '\\zeta ',
  η: '\\eta ',
  θ: '\\theta ',
  λ: '\\lambda ',
  μ: '\\mu ',
  ν: '\\nu ',
  ξ: '\\xi ',
  π: '\\pi ',
  ρ: '\\rho ',
  σ: '\\sigma ',
  τ: '\\tau ',
  φ: '\\varphi ',
  χ: '\\chi ',
  ψ: '\\psi ',
  ω: '\\omega ',
  Δ: '\\Delta ',
  Σ: '\\Sigma ',
  Ω: '\\Omega ',
  Π: '\\Pi ',
  Φ: '\\Phi ',
};

function convertBalancedCall(src: string, fnName: string, replacer: (inner: string) => string): string {
  let out = '';
  let i = 0;
  const needle = `${fnName}(`;
  while (i < src.length) {
    const idx = src.indexOf(needle, i);
    if (idx === -1) {
      out += src.slice(i);
      break;
    }
    if (idx > 0 && /[A-Za-z\\]/.test(src[idx - 1])) {
      out += src.slice(i, idx + needle.length);
      i = idx + needle.length;
      continue;
    }
    out += src.slice(i, idx);
    const [inner, after] = readBalancedGroup(src, idx + fnName.length, '(', ')');
    out += replacer(convertBalancedCall(inner, fnName, replacer));
    i = after;
  }
  return out;
}

function convertParenExponents(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '^' && src[i + 1] === '(') {
      const [inner, after] = readBalancedGroup(src, i + 1, '(', ')');
      out += `^{${convertParenExponents(inner)}}`;
      i = after;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

function asciiMathToKaTeX(expr: string): string {
  let s = expr.trim();
  // Convert `e^(-x)`, `2e^(kx)` -> `e^{-x}`, `2e^{kx}`
  s = convertParenExponents(s);
  // Convert `sqrt(...)` -> `\sqrt{...}`
  s = convertBalancedCall(s, 'sqrt', (inner) => `\\sqrt{${inner}}`);
  // Convert Russian decimal comma `0,5` -> `0{,}5`
  s = s.replace(/(\d),(\d)/g, '$1{,}$2');
  // Convert `<=`, `>=`, `!=`
  s = s.replace(/<=/g, '\\le ').replace(/>=/g, '\\ge ').replace(/!=/g, '\\ne ');
  // Convert `*` between letters/sqrt or numbers
  s = s.replace(/\s*\*\s*(?=\\sqrt|[a-zA-Z(])/g, ' ');
  s = s.replace(/\s*\*\s*/g, ' \\cdot ');
  // Convert standard function names (`log_2`, `sin`, `cos`, `ln`, `lg`, `tg`, `ctg`)
  s = s.replace(/(^|[^\\A-Za-z])(arcsin|arccos|arctan|sin|cos|tan|cot|log|ln|lg|exp)(?=[_(\s]|$)/g, '$1\\$2');
  // Convert Greek unicode chars to LaTeX commands
  s = s.replace(/[α-ωΔΣΩΠΦ]/g, (ch) => UNICODE_GREEK_TO_LATEX[ch] ?? ch);
  return s.replace(/\s{2,}/g, ' ').trim();
}

const HAS_CYRILLIC_RE = /[А-Яа-яЁё]/;
const HAS_HTML_MATH_SYNTAX_RE = /(?:\^|_[0-9A-Za-z{]|\\|sqrt\(|<=|>=|!=)/;

/**
 * Normalizes a legend or diagram title string for `<MathText>` rendering:
 * - If `$` delimiters are already present, returns `raw` unchanged.
 * - If no ASCII math tokens (`^`, `_`, `sqrt(`, `<=`, `>=`, `\`) are present, returns `raw` unchanged.
 * - Pure ASCII math strings (e.g. `y = x^3 - 3x`, `y = log_2(x)`, `y = 2e^(kx)`, `y = -b*sqrt(1 - x^2/a^2)`)
 *   are converted to valid KaTeX and wrapped in `$...$`.
 * - Mixed Russian + math strings (e.g. `Функция y = x^3 - 3x и касательная`, `y = x^3 (нечётная)`,
 *   `Плотность f(x) = λe^(-λx)`) wrap only the math spans in `$...$`.
 */
export function formatMathLabelForKaTeX(raw: string): string {
  if (!raw || raw.includes('$')) return raw;
  if (!HAS_HTML_MATH_SYNTAX_RE.test(raw)) return raw;

  // Case 1: Pure math expression (no Cyrillic letters at all)
  if (!HAS_CYRILLIC_RE.test(raw)) {
    // Handle `y = x^2 (x >= 0)` cleanly: split trailing parenthetical condition if present
    const condMatch = raw.match(/^(.*\S)\s+(\([^()]*(?:<=|>=|<|>|=)[^()]*\))$/);
    if (condMatch) {
      const main = asciiMathToKaTeX(condMatch[1]);
      const cond = asciiMathToKaTeX(condMatch[2].slice(1, -1));
      return `$${main}$ ($${cond}$)`;
    }
    return `$${asciiMathToKaTeX(raw)}$`;
  }

  // Case 2: Mixed Russian prose + math fragments
  // Split around Cyrillic runs (including Cyrillic words inside parentheses like `(нечётная)`)
  // and colon prefixes like `Плотность Exp(1): `
  const result = raw.replace(
    /([^А-Яа-яЁё:]+)(?=$|[А-Яа-яЁё:]|\s+[А-Яа-яЁё])/g,
    (segment) => {
      // Keep leading/trailing whitespace & outer punctuation outside `$...$`
      const leadMatch = segment.match(/^(\s*)/);
      const lead = leadMatch ? leadMatch[1] : '';
      let body = segment.slice(lead.length);
      let trail = '';
      const trailMatch = body.match(/([\s.,;!?()]*)$/);
      if (trailMatch && trailMatch[1]) {
        // Keep balanced closing parens that belong to the math expression (e.g. `log_2(x)`, `e^(-x)`)
        let t = trailMatch[1];
        let cut = body.length - t.length;
        const openCount = (body.slice(0, cut).match(/\(/g) ?? []).length;
        const closeCount = (body.slice(0, cut).match(/\)/g) ?? []).length;
        let neededClose = Math.max(0, openCount - closeCount);
        let idx = 0;
        while (idx < t.length && neededClose > 0 && t[idx] === ')') {
          idx += 1;
          neededClose -= 1;
        }
        cut += idx;
        trail = body.slice(cut);
        body = body.slice(0, cut);
      }

      if (!body) return segment;

      // Only convert spans that actually contain math syntax (`^`, `_`, `sqrt(`, `<=`, `>=`, or `=`)
      if (!HAS_HTML_MATH_SYNTAX_RE.test(body) && !/[A-Za-zα-ωΑ-Ω]\s*=/.test(body)) {
        return segment;
      }

      // If comma separates two inequalities like `x^2 + y^2 <= 4, x + y >= 1`, wrap each side
      if (/,\s+/.test(body) && /(?:<=|>=|=)/.test(body)) {
        const parts = body.split(/(,\s+)/);
        const converted = parts
          .map((p) => (/^,\s+$/.test(p) ? p : `$${asciiMathToKaTeX(p)}$`))
          .join('');
        return `${lead}${converted}${trail}`;
      }

      // Trim stray leading `(` that opens a Cyrillic parenthetical like `(` before `нечётная`
      if (body.endsWith('(') && !body.slice(0, -1).includes('(')) {
        trail = `(${trail}`;
        body = body.slice(0, -1).trimEnd();
      }

      return `${lead}$${asciiMathToKaTeX(body)}$${trail}`;
    },
  );

  return result;
}
