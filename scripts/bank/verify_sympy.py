"""Classify candidate answers into AnyMath question types and independently verify with SymPy.

Supports all AnyMath auto-graded answer types:
  - `choice`
  - `number`
  - `number_set` (sorted finite list of 2..20 real numbers, e.g. `-2; 5`, `±3`, `x_1 = -1, x_2 = 4`)
  - `fraction` (`p/q`, reduced via `sympy.Rational`)
  - `interval` (real intervals & finite unions matching `src/math/interval.ts`)
  - `expression` (strict mirror of `src/math/expression.ts`, including `\\log_a` and degrees `^\\circ`/`°`)
  - `open`

Never uses `eval` or `exec`: all parsing goes through strict recursive-descent parsers and
`sympy.parsing.sympy_parser.parse_expr` with a restricted `local_dict` and empty `global_dict`.
"""

from __future__ import annotations

import argparse
import collections
import json
import math
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import sympy as sp
from sympy.parsing.sympy_parser import (
    convert_xor,
    implicit_multiplication_application,
    parse_expr,
    standard_transformations,
)

ROOT = Path(__file__).resolve().parents[2]

# ---------------------------------------------------------------------------
# Strict mirror of `src/math/expression.ts` (including `\log_a` and degrees)
# ---------------------------------------------------------------------------

MAX_EXPR_LENGTH = 500
MAX_AST_NODES = 256
MAX_RECURSION_DEPTH = 64
MAX_INTERVAL_SEGMENTS = 32
INTERVAL_MERGE_EPS = 1e-9
INTERVAL_EQUIV_TOL = 1e-7
NUMBER_SET_TOL = 1e-8

EXPRESSION_FUNCTIONS: frozenset[str] = frozenset(
    {
        "sqrt",
        "cbrt",
        "abs",
        "sin",
        "cos",
        "tan",
        "tg",
        "cot",
        "ctg",
        "arcsin",
        "asin",
        "arccos",
        "acos",
        "arctan",
        "atan",
        "arctg",
        "arccot",
        "acot",
        "arcctg",
        "ln",
        "log",
        "lg",
        "exp",
    }
)

FUNC_NAMES_DESC: tuple[str, ...] = tuple(sorted(EXPRESSION_FUNCTIONS, key=len, reverse=True))

CYRILLIC_LOOKALIKES: dict[str, str] = {
    "а": "a", "А": "A",
    "е": "e", "Е": "E",
    "к": "k", "К": "K",
    "о": "o", "О": "O",
    "р": "p", "Р": "P",
    "с": "c", "С": "C",
    "т": "t", "Т": "T",
    "у": "y", "У": "Y",
    "х": "x", "Х": "X",
}

SUPERSCRIPT_MAP: dict[str, str] = {
    "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
    "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
    "⁻": "-", "⁺": "+",
}

FRACTION_RE = re.compile(r"^(-?\d+)/(-?\d+)$")

# Hard disqualifiers that MUST stay `open` even after `number_set` / `interval` checks
_OPEN_DISQUALIFIER_RE = re.compile(
    r"(?i)"
    r"(?:\\le\b|\\ge\b|\\leq\b|\\geq\b|\\leqslant\b|\\geqslant\b|\\neq\b|\\approx\b|"
    r"[<>≤≥≠≈]|"
    r"\\iff|\\Rightarrow|\\leftrightarrow|"
    r"\\overrightarrow|\\vec\b|\\angle|\\triangle|\\parallel|\\perp|"
    r"\\begin\{|\\end\{|"
    r"\\text\{|"
    r"%|!|"
    r"\bпри\b|\bвсе\b|\bлюбое\b|\bкорней\s+нет\b|\bда\b|\bнет\b|\bне\s+существует\b)"
)

# Repeating decimal like `0,(3)` or `-2,(142857)`
_REPEATING_DECIMAL_RE = re.compile(r"\d,\d*\(\d+\)")

# Safe SymPy parser configuration (NO eval, restricted local_dict, empty global_dict)
_SYMPY_TRANSFORMS = standard_transformations + (
    implicit_multiplication_application,
    convert_xor,
)


def _cbrt_fn(x: Any) -> Any:
    return sp.real_root(x, 3)


def _log10_fn(x: Any) -> Any:
    return sp.log(x, 10)


def _logbase_fn(base: Any, arg: Any) -> Any:
    # Enforce real-domain base > 0, base != 1, arg > 0 in numeric checks via SymPy log(arg)/log(base)
    return sp.log(arg) / sp.log(base)


def _acot_fn(x: Any) -> Any:
    return sp.pi / 2 - sp.atan(x)


def _build_sympy_locals(variables: list[str]) -> dict[str, Any]:
    loc: dict[str, Any] = {
        "sqrt": sp.sqrt,
        "cbrt": _cbrt_fn,
        "abs": sp.Abs,
        "Abs": sp.Abs,
        "sin": sp.sin,
        "cos": sp.cos,
        "tan": sp.tan,
        "tg": sp.tan,
        "cot": sp.cot,
        "ctg": sp.cot,
        "arcsin": sp.asin,
        "asin": sp.asin,
        "arccos": sp.acos,
        "acos": sp.acos,
        "arctan": sp.atan,
        "atan": sp.atan,
        "arctg": sp.atan,
        "arccot": _acot_fn,
        "acot": _acot_fn,
        "arcctg": _acot_fn,
        "ln": sp.log,
        "log": _log10_fn,
        "logbase": _logbase_fn,
        "lg": _log10_fn,
        "exp": sp.exp,
        "pi": sp.pi,
        "E": sp.E,
        "e": sp.E,
        "Integer": sp.Integer,
        "Float": sp.Float,
        "Rational": sp.Rational,
        "Symbol": sp.Symbol,
    }
    for v in variables:
        if len(v) == 1 and v.isascii() and v.isalpha():
            loc[v] = sp.Symbol(v, real=True)
    return loc


# ---------------------------------------------------------------------------
# Expression.ts-compatible LaTeX expander, lexer, recursive-descent parser & SymPy emitter
# ---------------------------------------------------------------------------

def _read_latex_arg(s: str, start: int) -> tuple[str, int] | None:
    i = start
    while i < len(s) and s[i].isspace():
        i += 1
    if i >= len(s):
        return None
    if s[i] == "{":
        depth = 1
        j = i + 1
        while j < len(s) and depth > 0:
            if s[j] == "\\" and j + 1 < len(s):
                j += 2
                continue
            if s[j] == "{":
                depth += 1
            elif s[j] == "}":
                depth -= 1
            j += 1
        if depth != 0:
            return None
        return s[i + 1 : j - 1], j
    if s[i] == "\\":
        j = i + 1
        while j < len(s) and s[j].isascii() and s[j].isalpha():
            j += 1
        if j > i + 1:
            return s[i:j], j
        return None
    return s[i], i + 1


def _expand_latex_strict(inp: str, depth: int = 0) -> tuple[bool, str]:
    """Exact Python mirror of `expandLatex` in `src/math/expression.ts` (including `\\circ`)."""
    if depth > 16:
        return False, ""
    out: list[str] = []
    i = 0
    n = len(inp)
    while i < n:
        if inp[i] != "\\":
            out.append(inp[i])
            i += 1
            continue
        if i + 1 >= n:
            return False, ""
        nxt = inp[i + 1]
        if nxt in (",", ";", ":", "!", " "):
            out.append(" ")
            i += 2
            continue
        if nxt in ("{", "}"):
            return False, ""
        j = i + 1
        while j < n and inp[j].isascii() and inp[j].isalpha():
            j += 1
        cmd = inp[i + 1 : j]
        if not cmd:
            return False, ""

        if cmd in ("frac", "dfrac", "tfrac"):
            num = _read_latex_arg(inp, j)
            if not num:
                return False, ""
            den = _read_latex_arg(inp, num[1])
            if not den:
                return False, ""
            ok_n, en = _expand_latex_strict(num[0], depth + 1)
            if not ok_n:
                return False, ""
            ok_d, ed = _expand_latex_strict(den[0], depth + 1)
            if not ok_d:
                return False, ""
            out.append(f"(({en})/({ed}))")
            i = den[1]
            continue

        if cmd == "sqrt":
            cur = j
            while cur < n and inp[cur].isspace():
                cur += 1
            root_deg: str | None = None
            if cur < n and inp[cur] == "[":
                close_b = inp.find("]", cur + 1)
                if close_b == -1:
                    return False, ""
                ok_deg, edeg = _expand_latex_strict(inp[cur + 1 : close_b], depth + 1)
                if not ok_deg:
                    return False, ""
                root_deg = edeg.strip()
                cur = close_b + 1
            arg = _read_latex_arg(inp, cur)
            if not arg:
                return False, ""
            ok_a, earg = _expand_latex_strict(arg[0], depth + 1)
            if not ok_a:
                return False, ""
            if root_deg is not None:
                if root_deg == "3":
                    out.append(f"cbrt({earg})")
                else:
                    out.append(f"(({earg})^(1/({root_deg})))")
            else:
                out.append(f"sqrt({earg})")
            i = arg[1]
            continue

        if cmd in ("left", "right"):
            cur = j
            while cur < n and inp[cur].isspace():
                cur += 1
            if cur >= n:
                return False, ""
            delim = inp[cur]
            if delim in ("(", ")", "|"):
                out.append(delim)
                i = cur + 1
                continue
            if delim == "[":
                out.append("(")
                i = cur + 1
                continue
            if delim == "]":
                out.append(")")
                i = cur + 1
                continue
            if delim == ".":
                i = cur + 1
                continue
            return False, ""

        if cmd in ("cdot", "times", "ast"):
            out.append("*")
            i = j
            continue
        if cmd == "div":
            out.append("/")
            i = j
            continue
        if cmd == "pi":
            out.append(" pi ")
            i = j
            continue
        if cmd == "circ":
            out.append("°")
            i = j
            continue
        if cmd in ("quad", "qquad", "displaystyle"):
            out.append(" ")
            i = j
            continue
        if cmd == "operatorname":
            arg = _read_latex_arg(inp, j)
            if not arg:
                return False, ""
            op_name = arg[0].strip().lower()
            if op_name not in EXPRESSION_FUNCTIONS:
                return False, ""
            out.append(f" {op_name}")
            i = arg[1]
            continue
        if cmd in EXPRESSION_FUNCTIONS:
            out.append(f" {cmd}")
            i = j
            continue
        return False, ""

    return True, "".join(out)


def _strip_outer_dollars(raw: str) -> str:
    s = raw.strip()
    if s.startswith("$$") and s.endswith("$$") and len(s) > 4:
        return s[2:-2].strip()
    if s.startswith("$") and s.endswith("$") and len(s) > 2:
        return s[1:-1].strip()
    return s


def _normalize_expr_for_ts(raw: str) -> tuple[bool, str]:
    """Mirror `normalizeInput` from `src/math/expression.ts` (including `log_a` and `°`/`^\\circ`)."""
    if not isinstance(raw, str):
        return False, ""
    s = raw.strip()
    if not s or len(s) > MAX_EXPR_LENGTH:
        return False, ""

    s = _strip_outer_dollars(s)
    if not s or "$" in s:
        return False, ""

    if re.search(r"[а-яА-ЯёЁ]{2,}", s):
        return False, ""
    mapped = "".join(CYRILLIC_LOOKALIKES.get(ch, ch) for ch in s)
    if re.search(r"[а-яА-ЯёЁ]", mapped):
        return False, ""
    s = mapped

    # Reject mixed numbers like `2 \frac{1}{3}` inside expressions (handled as fractions, not `2 * (1/3)`)
    if re.search(r"(?:^|[+\-({*:/])\s*\d+\s*\\(?:d|t)?frac\{", s):
        return False, ""

    # Expand LaTeX commands strictly
    if "\\" in s:
        ok, expanded = _expand_latex_strict(s)
        if not ok:
            return False, ""
        s = expanded

    # Braces -> parens
    if "{" in s or "}" in s:
        depth = 0
        for ch in s:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth < 0:
                    return False, ""
        if depth != 0:
            return False, ""
        s = s.replace("{", "(").replace("}", ")")

    # Normalize LaTeX degree exponents (^° and ^(°)) to postfix °
    s = re.sub(r"\^\s*\(\s*°\s*\)", "°", s)
    s = re.sub(r"\^\s*°", "°", s)

    # Unicode operators
    s = (
        s.replace("−", "-")
        .replace("–", "-")
        .replace("—", "-")
        .replace("×", "*")
        .replace("·", "*")
        .replace("∙", "*")
        .replace("∗", "*")
        .replace("÷", "/")
        .replace("π", " pi ")
    )

    # Unicode superscripts
    def _sup_repl(m: re.Match[str]) -> str:
        exp = "".join(SUPERSCRIPT_MAP.get(ch, "") for ch in m.group(0))
        return f"^({exp})"

    s = re.sub(r"[⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+", _sup_repl, s)

    # Unicode √ and ∛
    s = re.sub(r"√\s*(?=\()", "sqrt", s)
    s = re.sub(r"√\s*(pi(?![A-Za-z])|\d+(?:[.,]\d+)?|[.,]\d+|[A-Za-z])", r"sqrt(\1)", s)
    if "√" in s:
        return False, ""
    s = re.sub(r"∛\s*(?=\()", "cbrt", s)
    s = re.sub(r"∛\s*(pi(?![A-Za-z])|\d+(?:[.,]\d+)?|[.,]\d+|[A-Za-z])", r"cbrt(\1)", s)
    if "∛" in s:
        return False, ""

    # Normalize bare single-atom trig/log call arguments like `sin x` -> `sin(x)` (excluding `log_` which handles base)
    fn_alt = "|".join(fn for fn in FUNC_NAMES_DESC if fn != "log")
    s = re.sub(
        rf"(?<![A-Za-z])({fn_alt})\s+(pi(?![A-Za-z])|\d+(?:[.,]\d+)?°?|[A-Za-z](?![A-Za-z(]))",
        r"\1(\2)",
        s,
    )

    # Normalize Russian decimal comma ONLY inside numbers (`2,5` -> `2.5`)
    if re.search(r",\s|\s,", s):
        return False, ""
    s = re.sub(r"(\d),(\d)", r"\1.\2", s)
    if "," in s:
        return False, ""

    return True, re.sub(r"\s+", " ", s).strip()


def _parse_expr_ast_and_sympy_str(
    norm: str,
    user_variables: set[str] | None = None,
) -> tuple[bool, list[str], str]:
    """Strict mirror of `tokenize` + `parseExpression` from `src/math/expression.ts`.

    Returns `(ok, sorted_variables, sympy_safe_expr_str)`.
    Converting directly from the validated AST guarantees `log_base(arg)` -> `logbase(base, arg)`
    and `operand°` -> `((operand)*pi/180)` with 100% precedence fidelity.
    """
    uvars = user_variables or set()
    treat_e_var = "e" in uvars
    treat_E_var = "E" in uvars

    tokens: list[tuple[str, str]] = []
    i = 0
    n = len(norm)
    while i < n:
        ch = norm[i]
        if ch.isspace():
            i += 1
            continue
        if ch.isdigit() or (ch == "." and i + 1 < n and norm[i + 1].isdigit()):
            j = i
            has_dot = False
            while j < n:
                c = norm[j]
                if c.isdigit():
                    j += 1
                elif c == "." and not has_dot:
                    has_dot = True
                    j += 1
                else:
                    break
            if j < n and ((norm[j] == "e" and not treat_e_var) or (norm[j] == "E" and not treat_E_var)):
                ej = j + 1
                if ej < n and norm[ej] in ("+", "-"):
                    ej += 1
                dstart = ej
                while ej < n and norm[ej].isdigit():
                    ej += 1
                followed_dec = ej < n and norm[ej] == "." and ej + 1 < n and norm[ej + 1].isdigit()
                if ej > dstart and not followed_dec:
                    j = ej
            num_raw = norm[i:j]
            try:
                val = float(num_raw)
                if not math.isfinite(val):
                    return False, [], ""
            except ValueError:
                return False, [], ""
            tokens.append(("number", num_raw))
            i = j
            continue

        if ch.isascii() and ch.isalpha():
            j = i
            while j < n and norm[j].isascii() and norm[j].isalpha():
                j += 1
            word = norm[i:j]
            after = j
            while after < n and norm[after].isspace():
                after += 1
            followed_paren = after < n and norm[after] == "("
            followed_underscore = after < n and norm[after] == "_"
            low = word.lower()
            if low in EXPRESSION_FUNCTIONS:
                tokens.append(("func", low))
                i = j
                continue
            # Reject long ASCII prose words (e.g. `months`, `none`)
            if len(word) >= 4 and not followed_paren and not (followed_underscore and low.endswith("log")) and "pi" not in low:
                return False, [], ""
            k = 0
            while k < len(word):
                rest = word[k:]
                low_rest = rest.lower()
                if followed_paren or (followed_underscore and low_rest == "log"):
                    matched_fn = next(
                        (fn for fn in FUNC_NAMES_DESC if low_rest == fn and (followed_paren or fn == "log")),
                        None,
                    )
                    if matched_fn:
                        tokens.append(("func", matched_fn))
                        k += len(matched_fn)
                        continue
                if rest.startswith("pi") or (k == 0 and rest == "PI"):
                    tokens.append(("const", "pi"))
                    k += 2
                    continue
                if word[k] == "e" and not treat_e_var:
                    tokens.append(("const", "e"))
                    k += 1
                    continue
                tokens.append(("var", word[k]))
                k += 1
            i = j
            continue

        if ch in "+-*/^":
            tokens.append(("op", ch))
            i += 1
            continue
        if ch == "(":
            tokens.append(("lparen", "("))
            i += 1
            continue
        if ch == ")":
            tokens.append(("rparen", ")"))
            i += 1
            continue
        if ch == "|":
            tokens.append(("pipe", "|"))
            i += 1
            continue
        if ch == "_":
            tokens.append(("underscore", "_"))
            i += 1
            continue
        if ch == "°":
            tokens.append(("deg", "°"))
            i += 1
            continue
        return False, [], ""

    if not tokens:
        return False, [], ""

    pos = 0
    nodes = 0
    abs_depth = 0
    var_set: set[str] = set()

    def bump() -> None:
        nonlocal nodes
        nodes += 1
        if nodes > MAX_AST_NODES:
            raise ValueError("too complex")

    def peek() -> tuple[str, str] | None:
        return tokens[pos] if pos < len(tokens) else None

    def prev() -> tuple[str, str] | None:
        return tokens[pos - 1] if pos > 0 else None

    def consume() -> tuple[str, str]:
        nonlocal pos
        tok = tokens[pos]
        pos += 1
        return tok

    def can_implicit_mul(nxt: tuple[str, str] | None) -> bool:
        if not nxt:
            return False
        prv = prev()
        if prv and prv[0] == "number" and nxt[0] == "number":
            return False
        if nxt[0] in ("number", "var", "const", "func", "lparen"):
            return True
        if nxt[0] == "pipe" and abs_depth == 0:
            return True
        return False

    def p_expr(depth: int) -> str:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        left = p_term(depth + 1)
        while True:
            t = peek()
            if t and t[0] == "op" and t[1] in ("+", "-"):
                consume()
                right = p_term(depth + 1)
                bump()
                left = f"({left}{t[1]}{right})"
            else:
                break
        return left

    def p_term(depth: int) -> str:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        left = p_unary(depth + 1)
        while True:
            t = peek()
            if t and t[0] == "op" and t[1] in ("*", "/"):
                consume()
                right = p_unary(depth + 1)
                bump()
                left = f"({left}{t[1]}{right})"
            elif can_implicit_mul(t):
                right = p_power(depth + 1)
                bump()
                left = f"({left}*{right})"
            else:
                break
        return left

    def p_unary(depth: int) -> str:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        t = peek()
        if t and t[0] == "op" and t[1] in ("+", "-"):
            consume()
            operand = p_unary(depth + 1)
            bump()
            return operand if t[1] == "+" else f"(-{operand})"
        return p_power(depth + 1)

    def p_power(depth: int) -> str:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        base = p_primary(depth + 1)
        if peek() and peek()[0] == "deg":
            consume()
            bump()
            base = f"(({base})*pi/180)"
        t = peek()
        if t and t[0] == "op" and t[1] == "^":
            consume()
            exp = p_unary(depth + 1)
            bump()
            return f"({base}**({exp}))"
        return base

    def p_primary(depth: int) -> str:
        nonlocal abs_depth
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        t = peek()
        if not t:
            raise ValueError("eof")
        if t[0] == "number":
            consume()
            bump()
            return t[1]
        if t[0] == "const":
            consume()
            bump()
            return t[1]
        if t[0] == "var":
            consume()
            var_set.add(t[1])
            bump()
            return t[1]
        if t[0] == "func":
            fn = consume()[1]
            log_base: str | None = None
            if fn == "log" and peek() and peek()[0] == "underscore":
                consume()
                bt = peek()
                if not bt:
                    raise ValueError("missing log base")
                if bt[0] == "lparen":
                    consume()
                    if peek() and peek()[0] == "rparen":
                        raise ValueError("empty log base")
                    log_base = p_expr(depth + 1)
                    cl_b = peek()
                    if not cl_b or cl_b[0] != "rparen":
                        raise ValueError("unclosed log base")
                    consume()
                elif bt[0] == "number":
                    consume()
                    bump()
                    log_base = bt[1]
                elif bt[0] == "const":
                    consume()
                    bump()
                    log_base = bt[1]
                elif bt[0] == "var":
                    consume()
                    var_set.add(bt[1])
                    bump()
                    log_base = bt[1]
                else:
                    raise ValueError("invalid log base")

            op = peek()
            if op and op[0] == "lparen":
                consume()
                if peek() and peek()[0] == "rparen":
                    raise ValueError("empty func arg")
                arg = p_expr(depth + 1)
                cl = peek()
                if not cl or cl[0] != "rparen":
                    raise ValueError("unclosed func paren")
                consume()
                bump()
                if log_base is not None:
                    return f"logbase({log_base},{arg})"
                return f"{fn}({arg})"

            if log_base is not None:
                if not op or op[0] in ("rparen", "op", "underscore", "deg"):
                    raise ValueError("missing log arg")
                arg = p_power(depth + 1)
                bump()
                return f"logbase({log_base},{arg})"

            raise ValueError("func needs paren")
        if t[0] == "lparen":
            consume()
            if peek() and peek()[0] == "rparen":
                raise ValueError("empty paren")
            inner = p_expr(depth + 1)
            cl = peek()
            if not cl or cl[0] != "rparen":
                raise ValueError("unclosed paren")
            consume()
            return f"({inner})"
        if t[0] == "pipe":
            consume()
            abs_depth += 1
            try:
                if peek() and peek()[0] == "pipe":
                    raise ValueError("empty abs")
                inner = p_expr(depth + 1)
                cl = peek()
                if not cl or cl[0] != "pipe":
                    raise ValueError("unclosed abs")
                consume()
                bump()
                return f"Abs({inner})"
            finally:
                abs_depth -= 1
        raise ValueError("unexpected")

    try:
        sympy_str = p_expr(0)
        if pos != len(tokens):
            return False, [], ""
    except ValueError:
        return False, [], ""

    return True, sorted(var_set), sympy_str


def parse_expression_ts_compat(
    raw: str,
    user_variables: set[str] | None = None,
) -> tuple[bool, str, list[str]]:
    """Strict Python mirror of `parseExpression` from `src/math/expression.ts`.

    Returns `(ok, normalized_ts_expr, sorted_variables)`.
    """
    ok_norm, norm = _normalize_expr_for_ts(raw)
    if not ok_norm or not norm or len(norm) > MAX_EXPR_LENGTH:
        return False, "", []
    ok_ast, variables, _ = _parse_expr_ast_and_sympy_str(norm, user_variables)
    if not ok_ast:
        return False, "", []
    return True, norm, variables


def safe_sympy_parse(expr_str: str, variables: list[str]) -> sp.Expr | None:
    """Safely parse a validated `expression.ts`-compatible string with SymPy (NO raw eval)."""
    if not expr_str or len(expr_str) > MAX_EXPR_LENGTH:
        return None
    # Guard against huge numeric exponents that could stall SymPy simplification
    for m in re.finditer(r"\^\s*\(?-?(\d+)\)?", expr_str):
        if int(m.group(1)) > 50:
            return None
    ok_norm, norm = _normalize_expr_for_ts(expr_str)
    if not ok_norm:
        return None
    ok_ast, _, sympy_str = _parse_expr_ast_and_sympy_str(norm, set(variables))
    if not ok_ast or not sympy_str:
        return None
    loc = _build_sympy_locals(variables)
    try:
        parsed = parse_expr(
            sympy_str,
            local_dict=loc,
            global_dict={},
            transformations=_SYMPY_TRANSFORMS,
            evaluate=True,
        )
        if not isinstance(parsed, sp.Basic):
            return None
        return parsed
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Strict mirror of `src/math/interval.ts`
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class IntervalSegment:
    left: float
    left_closed: bool
    right: float
    right_closed: bool


def _endpoints_close(a: float, b: float, tol: float = INTERVAL_EQUIV_TOL) -> bool:
    if a == b:
        return True
    if not math.isfinite(a) or not math.isfinite(b):
        return False
    scale = max(1.0, abs(a), abs(b))
    return abs(a - b) <= tol * scale


def _normalize_zero(val: float) -> float:
    return 0.0 if abs(val) <= 1e-15 else float(val)


def _preprocess_interval_input(raw: str) -> str:
    s = _strip_outer_dollars(raw).strip()
    s = s.replace("−", "-").replace("–", "-").replace("—", "-")
    s = re.sub(r"\\(?:left|right)\s*([()[\]])", r"\1", s)
    s = re.sub(r"\\(?:left|right)\s*(\\[{}])", r"\1", s)
    s = re.sub(r"\\(?:left|right)\s*\.", "", s)
    s = re.sub(r"\\(?:quad|qquad|displaystyle)\b", " ", s)
    s = re.sub(r"\\[,;:! ]", " ", s)
    return s.strip()


def _parse_infinity(raw: str) -> float | None:
    s = re.sub(r"\s+", "", raw.strip())
    if re.fullmatch(r"-(?:\\infty|inf|∞)", s, re.I):
        return -math.inf
    if re.fullmatch(r"\+?(?:\\infty|inf|∞)", s, re.I):
        return math.inf
    return None


def _parse_finite_endpoint(raw: str) -> tuple[bool, float]:
    trimmed = raw.strip()
    if not trimmed:
        return False, 0.0
    ok_ts, norm, variables = parse_expression_ts_compat(trimmed)
    if not ok_ts or variables:
        return False, 0.0
    sym = safe_sympy_parse(norm, [])
    if sym is None:
        return False, 0.0
    try:
        c = complex(sym.evalf(30))
        if abs(c.imag) > 1e-9 or not math.isfinite(c.real):
            return False, 0.0
        return True, _normalize_zero(c.real)
    except Exception:
        return False, 0.0


def _split_top_level(content: str, delim: str) -> list[str]:
    parts: list[str] = []
    start = 0
    pd = bd = brd = 0
    i = 0
    while i < len(content):
        ch = content[i]
        if ch == "\\" and i + 1 < len(content):
            i += 2
            continue
        if ch == "(":
            pd += 1
        elif ch == ")":
            pd = max(0, pd - 1)
        elif ch == "{":
            bd += 1
        elif ch == "}":
            bd = max(0, bd - 1)
        elif ch == "[":
            brd += 1
        elif ch == "]":
            brd = max(0, brd - 1)
        elif ch == delim and pd == 0 and bd == 0 and brd == 0:
            parts.append(content[start:i])
            start = i + 1
        i += 1
    parts.append(content[start:])
    return parts


def _parse_interval_body(body: str, left_closed: bool, right_closed: bool) -> IntervalSegment | None:
    by_semi = _split_top_level(body, ";")
    if len(by_semi) == 2:
        parts = by_semi
    elif len(by_semi) > 2:
        return None
    else:
        by_comma = _split_top_level(body, ",")
        if len(by_comma) != 2:
            return None
        parts = by_comma

    left_raw, right_raw = parts[0].strip(), parts[1].strip()
    if not left_raw or not right_raw:
        return None

    linf = _parse_infinity(left_raw)
    if linf is not None:
        if linf != -math.inf or left_closed:
            return None
        left = -math.inf
    else:
        ok_l, left = _parse_finite_endpoint(left_raw)
        if not ok_l:
            return None

    rinf = _parse_infinity(right_raw)
    if rinf is not None:
        if rinf != math.inf or right_closed:
            return None
        right = math.inf
    else:
        ok_r, right = _parse_finite_endpoint(right_raw)
        if not ok_r:
            return None

    if math.isfinite(left) and math.isfinite(right):
        if left > right + INTERVAL_MERGE_EPS:
            return None
        if abs(left - right) <= INTERVAL_MERGE_EPS:
            if not left_closed or not right_closed:
                return None
            return IntervalSegment(left, True, left, True)

    return IntervalSegment(left, left_closed, right, right_closed)


def _parse_brace_set_body(body: str) -> list[IntervalSegment] | None:
    trimmed = body.strip()
    if not trimmed:
        return []
    by_semi = _split_top_level(trimmed, ";")
    if len(by_semi) > 1:
        items = by_semi
    elif re.fullmatch(r"[+-]?\d+,\d+", trimmed):
        items = [trimmed]
    else:
        by_comma = _split_top_level(trimmed, ",")
        items = by_comma if len(by_comma) > 1 else [trimmed]
    segs: list[IntervalSegment] = []
    for raw_item in items:
        ok, val = _parse_finite_endpoint(raw_item)
        if not ok:
            return None
        segs.append(IntervalSegment(val, True, val, True))
    return segs


def _canonicalize_intervals(raw_segs: list[IntervalSegment]) -> list[IntervalSegment]:
    if not raw_segs:
        return []
    sorted_segs = sorted(
        raw_segs,
        key=lambda seg: (
            seg.left,
            0 if seg.left_closed else 1,
            seg.right,
            1 if seg.right_closed else 0,
        ),
    )
    merged: list[IntervalSegment] = [sorted_segs[0]]
    for nxt in sorted_segs[1:]:
        cur = merged[-1]
        touching = (
            math.isfinite(cur.right)
            and math.isfinite(nxt.left)
            and _endpoints_close(nxt.left, cur.right, INTERVAL_MERGE_EPS)
        )
        overlapping = (
            cur.right == math.inf
            or (math.isfinite(cur.right) and math.isfinite(nxt.left) and nxt.left < cur.right and not touching)
        )
        if overlapping or (touching and (cur.right_closed or nxt.left_closed)):
            if nxt.right == math.inf:
                merged[-1] = IntervalSegment(cur.left, cur.left_closed, math.inf, False)
            elif cur.right != math.inf:
                if _endpoints_close(nxt.right, cur.right, INTERVAL_MERGE_EPS):
                    merged[-1] = IntervalSegment(cur.left, cur.left_closed, cur.right, cur.right_closed or nxt.right_closed)
                elif nxt.right > cur.right:
                    merged[-1] = IntervalSegment(cur.left, cur.left_closed, nxt.right, nxt.right_closed)
        else:
            merged.append(nxt)
    return merged


def _format_endpoint_latex(val: float) -> str:
    if val == -math.inf:
        return r"-\infty"
    if val == math.inf:
        return r"+\infty"
    clean = _normalize_zero(val)
    if abs(clean - round(clean)) <= 1e-9:
        return str(int(round(clean)))
    return f"{clean:.6f}".rstrip("0").rstrip(".")


def format_interval_latex(segments: list[IntervalSegment]) -> str:
    """Exact mirror of `formatIntervalLatex` in `src/math/interval.ts`."""
    if not segments:
        return r"\emptyset"
    out: list[str] = []
    for seg in segments:
        if (
            math.isfinite(seg.left)
            and math.isfinite(seg.right)
            and seg.left_closed
            and seg.right_closed
            and _endpoints_close(seg.left, seg.right, INTERVAL_MERGE_EPS)
        ):
            out.append(rf"\{{{_format_endpoint_latex(seg.left)}\}}")
        else:
            lb = "[" if seg.left_closed else "("
            rb = "]" if seg.right_closed else ")"
            out.append(f"{lb}{_format_endpoint_latex(seg.left)}; {_format_endpoint_latex(seg.right)}{rb}")
    return r" \cup ".join(out)


def parse_interval_set_ts_compat(raw: str) -> tuple[bool, list[IntervalSegment]]:
    """Exact Python mirror of `parseIntervalSet` from `src/math/interval.ts`."""
    if not isinstance(raw, str) or len(raw) > MAX_EXPR_LENGTH:
        return False, []
    s = _preprocess_interval_input(raw)
    if not s:
        return False, []

    segments: list[IntervalSegment] = []
    i = 0
    length = len(s)
    expect_seg = True
    parts_count = 0

    while i < length:
        while i < length and s[i].isspace():
            i += 1
        if i >= length:
            break

        if not expect_seg:
            rest = s[i:]
            m_u = re.match(r"^\\(?:cup|bigcup)\b", rest)
            if m_u:
                i += len(m_u.group(0))
                expect_seg = True
                continue
            if s[i] in ("∪", "⋃"):
                i += 1
                expect_seg = True
                continue
            if s[i] in ("U", "u") and (i + 1 >= length or not s[i + 1].isalnum()):
                i += 1
                expect_seg = True
                continue
            return False, []

        parts_count += 1
        if parts_count > MAX_INTERVAL_SEGMENTS:
            return False, []

        rest = s[i:]
        # 1. Empty set
        m_et = re.match(r"(?i)^\\text\s*\{\s*(?:нет\s+решений|пустое\s+множество)\s*\}", rest)
        if m_et:
            i += len(m_et.group(0))
            expect_seg = False
            continue
        m_el = re.match(r"^\\(?:emptyset|varnothing)\b", rest)
        if m_el:
            i += len(m_el.group(0))
            expect_seg = False
            continue
        if s[i] == "∅":
            i += 1
            expect_seg = False
            continue
        m_er = re.match(r"(?i)^(?:нет\s+решений|пустое\s+множество)(?=$|[\s∪⋃\\]|U\b|u\b)", rest)
        if m_er:
            i += len(m_er.group(0))
            expect_seg = False
            continue

        # 2. All reals
        m_rl = re.match(r"^\\mathbb\s*\{\s*R\s*\}|^\\mathbb\s+R(?![A-Za-z0-9])|^\\R(?![A-Za-z0-9])", rest)
        if m_rl:
            segments.append(IntervalSegment(-math.inf, False, math.inf, False))
            i += len(m_rl.group(0))
            expect_seg = False
            continue
        if s[i] == "ℝ" or (s[i] == "R" and (i + 1 >= length or not s[i + 1].isalnum())):
            segments.append(IntervalSegment(-math.inf, False, math.inf, False))
            i += 1
            expect_seg = False
            continue

        # 3. Escaped brace set \{ ... \}
        if s[i] == "\\" and i + 1 < length and s[i + 1] == "{":
            j = i + 2
            inner_bd = 0
            found = False
            while j < length:
                if s[j] == "\\" and j + 1 < length and s[j + 1] == "}" and inner_bd == 0:
                    found = True
                    break
                if s[j] == "\\" and j + 1 < length:
                    j += 2
                    continue
                if s[j] == "{":
                    inner_bd += 1
                elif s[j] == "}":
                    inner_bd = max(0, inner_bd - 1)
                j += 1
            if not found:
                return False, []
            bsegs = _parse_brace_set_body(s[i + 2 : j])
            if bsegs is None:
                return False, []
            segments.extend(bsegs)
            i = j + 2
            expect_seg = False
            continue

        # 4. Plain brace set { ... }
        if s[i] == "{":
            j = i + 1
            depth = 1
            while j < length and depth > 0:
                if s[j] == "\\" and j + 1 < length:
                    j += 2
                    continue
                if s[j] == "{":
                    depth += 1
                elif s[j] == "}":
                    depth -= 1
                j += 1
            if depth != 0:
                return False, []
            bsegs = _parse_brace_set_body(s[i + 1 : j - 1])
            if bsegs is None:
                return False, []
            segments.extend(bsegs)
            i = j
            expect_seg = False
            continue

        # 5. Interval (a; b), [a; b], (a; b], [a; b)
        if s[i] in ("(", "["):
            left_closed = s[i] == "["
            j = i + 1
            pd = bd = brd = 0
            right_closed: bool | None = None
            while j < length:
                ch = s[j]
                if ch == "\\" and j + 1 < length:
                    if s.startswith("\\sqrt", j):
                        k = j + 5
                        while k < length and s[k].isspace():
                            k += 1
                        if k < length and s[k] == "[":
                            brd += 1
                            j = k + 1
                            continue
                    j += 2
                    continue
                if ch == "{":
                    bd += 1
                elif ch == "}":
                    if bd == 0:
                        return False, []
                    bd -= 1
                elif ch == "(":
                    pd += 1
                elif ch == ")":
                    if pd == 0 and bd == 0 and brd == 0:
                        right_closed = False
                        break
                    if pd == 0:
                        return False, []
                    pd -= 1
                elif ch == "[":
                    brd += 1
                elif ch == "]":
                    if pd == 0 and bd == 0 and brd == 0:
                        right_closed = True
                        break
                    if brd == 0:
                        return False, []
                    brd -= 1
                j += 1
            if right_closed is None:
                return False, []
            seg = _parse_interval_body(s[i + 1 : j], left_closed, right_closed)
            if seg is None:
                return False, []
            segments.append(seg)
            i = j + 1
            expect_seg = False
            continue

        return False, []

    if expect_seg or len(segments) > MAX_INTERVAL_SEGMENTS:
        return False, []
    return True, _canonicalize_intervals(segments)


def _intervals_equal(a: list[IntervalSegment], b: list[IntervalSegment]) -> bool:
    if len(a) != len(b):
        return False
    for sa, sb in zip(a, b):
        if sa.left_closed != sb.left_closed or sa.right_closed != sb.right_closed:
            return False
        if not _endpoints_close(sa.left, sb.left) or not _endpoints_close(sa.right, sb.right):
            return False
    return True


# ---------------------------------------------------------------------------
# Strict Answer Classifier (`choice` | `number` | `number_set` | `fraction` | `interval` | `expression` | `open`)
# ---------------------------------------------------------------------------

_NUMERIC_UNIT_SUFFIX_RE = re.compile(
    r"^\s*([+-]?\d+(?:[.,]\d+)?)\s*"
    r"(см|мм|дм|м|км|кг|г|т|л|ч|мин|с|руб\.?|рублей|р\.?|шт\.?|деталей|тетрадей|человек|человека|станков|подписчиков|лошадей|чурбачков|м/с|км/ч|га)"
    r"\.?\s*$",
    re.I,
)

_PROMPT_ASKS_NUMBER_RE = re.compile(
    r"(?i)(?:сколько|чему\s+равн|найдите\s+(?:массу|длину|площадь|объ[её]м|расстояние|скорость|время|стоимость|количество|число|значение|периметр|радиус|высоту|сторону)|"
    r"в\s+(?:см|мм|дм|м|км|кг|г|т|л|ч|мин|руб|метрах|сантиметрах|километрах|граммах|килограммах|часах|минутах))"
)

_PROMPT_IS_EQUATION_RE = re.compile(
    r"(?i)(?:решите\s+уравнение|найдите\s+корень|найдите\s+корни|найдите\s+нули\s+функции|при\s+каком\s+значении|при\s+каких\s+значениях)"
)

_PROMPT_IS_INTERVAL_RE = re.compile(
    r"(?i)(?:неравенств|область\s+определения|область\s+значений|множество\s+значений|промежут|возраста|убыва|положительн|отрицательн|при\s+каких\s+значениях)"
)

_PROMPT_IS_COORD_OR_SYSTEM_RE = re.compile(
    r"(?i)(?:систем[ауы]\s+уравнени|координат|точк[ауие]\s+пересечения|вершин[ауы]|пар[ауы]\s+чисел)"
)


def _to_clean_num(val: float) -> int | float:
    val = _normalize_zero(val)
    if abs(val - round(val)) <= 1e-12:
        return int(round(val))
    return float(val)


def _try_parse_exact_finite_num_token(raw: str) -> tuple[bool, int | float | None]:
    """Parse a single finite int, decimal, or exact terminating rational token (e.g. `0.5`, `-2`, `-1/4`)."""
    w = _strip_outer_dollars(raw).strip()
    w = w.replace("−", "-").replace("–", "-").replace("—", "-").replace("\xa0", " ").replace(r"\,", "").strip()
    w = w.rstrip(".").strip()
    if not w:
        return False, None
    if re.fullmatch(r"[+-]?\d{1,3}(?: \d{3})+(?:,\d+)?", w):
        w = w.replace(" ", "")
    if re.fullmatch(r"[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)", w):
        norm = w.replace(",", ".")
        try:
            fval = float(norm)
        except ValueError:
            return False, None
        if not math.isfinite(fval) or abs(fval) > 1e15:
            return False, None
        return True, _to_clean_num(fval)
    # Check terminating fraction (denominator has only prime factors 2 and 5 -> exact float!)
    ok_f, fval_obj = _try_parse_fraction(w)
    if ok_f and fval_obj is not None:
        if isinstance(fval_obj, int):
            return True, fval_obj
        p_s, q_s = fval_obj.split("/")
        q = abs(int(q_s))
        rem = q
        while rem % 2 == 0:
            rem //= 2
        while rem % 5 == 0:
            rem //= 5
        if rem == 1 and q <= 10000:
            return True, _to_clean_num(int(p_s) / int(q_s))
    return False, None


def _try_parse_number(s: str, prompt: str) -> tuple[bool, int | float | None]:
    """Parse a single finite number (handling Russian comma, thousands spaces, unambiguous unit suffix)."""
    work = _strip_outer_dollars(s).strip()
    work = work.replace("−", "-").replace("–", "-").replace("—", "-").replace("\xa0", " ").replace(r"\,", "")
    work = work.rstrip(".").strip()
    if not work:
        return False, None
    if re.fullmatch(r"[+-]?\d{1,3}(?: \d{3})+(?:,\d+)?", work):
        work = work.replace(" ", "")

    if re.fullmatch(r"[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)", work):
        norm = work.replace(",", ".")
        try:
            fval = float(norm)
        except ValueError:
            return False, None
        if not math.isfinite(fval) or abs(fval) > 1e15:
            return False, None
        if "." not in norm:
            return True, int(norm)
        if fval.is_integer() and len(norm.split(".")[1].rstrip("0")) == 0:
            return True, int(fval)
        return True, fval

    m_unit = _NUMERIC_UNIT_SUFFIX_RE.match(work)
    if m_unit and _PROMPT_ASKS_NUMBER_RE.search(prompt or ""):
        norm = m_unit.group(1).replace(",", ".")
        try:
            fval = float(norm)
        except ValueError:
            return False, None
        if not math.isfinite(fval) or abs(fval) > 1e15:
            return False, None
        if "." not in norm:
            return True, int(norm)
        return True, fval

    return False, None


def _try_parse_fraction(s: str) -> tuple[bool, str | int | None]:
    """Parse exact fractions and mixed numbers into canonical reduced `p/q` (or int if q==1)."""
    work = re.sub(r"(\d)\s*\$([^$]+)\$", r"\1 \2", s.strip())
    work = _strip_outer_dollars(work).strip()
    work = work.replace("−", "-").replace("–", "-").replace("—", "-").replace("\xa0", " ").strip()
    work = work.rstrip(".").strip()
    if not work:
        return False, None

    m_slash = re.fullmatch(r"([+-]?\d+)\s*/\s*([+-]?\d+)", work)
    if m_slash:
        p, q = int(m_slash.group(1)), int(m_slash.group(2))
        if q == 0:
            return False, None
        r = sp.Rational(p, q)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    m_mixed_slash = re.fullmatch(r"([+-]?\d+)\s+(\d+)\s*/\s*(\d+)", work)
    if m_mixed_slash:
        whole_s, num_s, den_s = m_mixed_slash.group(1), m_mixed_slash.group(2), m_mixed_slash.group(3)
        whole, num, den = int(whole_s), int(num_s), int(den_s)
        if den == 0:
            return False, None
        sign = -1 if whole_s.startswith("-") else 1
        r = sp.Rational(sign * (abs(whole) * den + num), den)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    m_lfrac = re.fullmatch(r"([+-]?)\s*\\(?:d|t)?frac\{\s*([+-]?\d+)\s*\}\{\s*([+-]?\d+)\s*\}", work)
    if m_lfrac:
        sign = -1 if m_lfrac.group(1) == "-" else 1
        p, q = sign * int(m_lfrac.group(2)), int(m_lfrac.group(3))
        if q == 0:
            return False, None
        r = sp.Rational(p, q)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    m_lmixed = re.fullmatch(r"([+-]?\d+)\s*\\(?:d|t)?frac\{\s*(\d+)\s*\}\{\s*(\d+)\s*\}", work)
    if m_lmixed:
        whole_s = m_lmixed.group(1)
        whole, num, den = int(whole_s), int(m_lmixed.group(2)), int(m_lmixed.group(3))
        if den == 0:
            return False, None
        sign = -1 if whole_s.startswith("-") else 1
        r = sp.Rational(sign * (abs(whole) * den + num), den)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    return False, None


def _canonicalize_number_set(values: list[int | float]) -> list[int | float]:
    """Sort ascending and deduplicate within 1e-8 (matching `canonicalNumberSet` in `lib.ts`)."""
    ordered = sorted(_to_clean_num(float(v)) for v in values)
    deduped: list[int | float] = []
    for v in ordered:
        if not deduped or abs(float(v) - float(deduped[-1])) > NUMBER_SET_TOL:
            deduped.append(v)
    return deduped


def _try_parse_number_set(raw: str, prompt: str) -> tuple[bool, list[int | float]]:
    """Parse multi-root / unordered numeric sets (`-2; 5`, `±3`, `x_1 = -1, x_2 = 4`, `1; 2; 3`).

    Guards against coordinate pairs `(2; 5)`, intervals `(-2; 5]`, and multi-variable systems `x = 1, y = 2`.
    """
    s = raw.strip()
    if not s or len(s) > MAX_EXPR_LENGTH:
        return False, []
    # Strip outer `$` and normalize spacing / unicode dashes
    work = s.replace("$$", "").replace("$", "").strip()
    work = work.replace("−", "-").replace("–", "-").replace("—", "-").replace("\xa0", " ")
    work = work.replace(r"\;", " ").replace(r"\,", " ").rstrip(".").strip()
    if not work:
        return False, []

    # Reject intervals, coordinate pairs `(a; b)`, sets `{...}`, inequalities, infinity, degrees
    if re.search(r"[()[\]{}<>≤≥≠≈∞]|\\infty|\\cup|\\cap|\\circ|°", work):
        return False, []
    if _REPEATING_DECIMAL_RE.search(work):
        return False, []
    if _PROMPT_IS_COORD_OR_SYSTEM_RE.search(prompt or ""):
        return False, []

    # Split delimiters carefully so Russian decimal commas (`0,2`, `-1,5`) are NEVER split!
    # 1) When `;` is present, `;` (and `или`/`и`) is the list separator — keep `,` as decimal separator!
    # 2) Otherwise require `, ` (comma followed by >=1 space) or `или`/`и` or `±`/`\pm`.
    if ";" in work:
        raw_parts = re.split(r"\s*;\s*|\s+(?:или|и)\s+", work, flags=re.I)
    elif re.search(r",\s+|\b(?:или|и)\b|\\pm|±", work, re.I):
        raw_parts = re.split(r",\s+(?:или\s+)?|\s+(?:или|и)\s+", work, flags=re.I)
    else:
        return False, []

    raw_parts = [p.strip() for p in raw_parts if p.strip()]
    if not raw_parts or len(raw_parts) > 20:
        return False, []

    nums: list[int | float] = []
    seen_base_vars: set[str] = set()

    for part in raw_parts:
        # Handle optional `x_1 = ...`, `x_{2} = ...`, `x = ...`, `a = ...`
        if "=" in part:
            if part.count("=") != 1:
                return False, []
            lhs, rhs = part.split("=", 1)
            m_var = re.fullmatch(r"([a-zA-Zа-яА-ЯёЁ])(?:_\{?\d+\}?|\d+)?", lhs.strip())
            if not m_var:
                return False, []
            v_base = CYRILLIC_LOOKALIKES.get(m_var.group(1), m_var.group(1))
            if not (v_base.isascii() and v_base.isalpha()):
                return False, []
            seen_base_vars.add(v_base)
            # Multi-variable system (`x = 1, y = 2`) is NOT a `number_set`!
            if len(seen_base_vars) > 1:
                return False, []
            part = rhs.strip()

        # Handle `±N` or `\pm N`
        m_pm = re.fullmatch(r"(?:±|\\pm)\s*(.+)", part)
        if m_pm:
            ok_v, val = _try_parse_exact_finite_num_token(m_pm.group(1))
            if not ok_v or val is None:
                return False, []
            nums.append(_to_clean_num(-float(val)))
            nums.append(_to_clean_num(float(val)))
            continue

        ok_v, val = _try_parse_exact_finite_num_token(part)
        if not ok_v or val is None:
            return False, []
        nums.append(val)

    canon = _canonicalize_number_set(nums)
    if 2 <= len(canon) <= 20:
        return True, canon
    return False, []


def _try_parse_interval_answer(raw: str, prompt: str) -> tuple[bool, str, list[IntervalSegment]]:
    """Classify an answer as `interval` if it is a genuine real interval/union (not a coordinate pair)."""
    s = raw.strip()
    if not s or len(s) > MAX_EXPR_LENGTH:
        return False, "", []
    inner = _preprocess_interval_input(s)
    if not inner:
        return False, "", []

    # Guard: bare `нет решений` / `пустое множество` ONLY becomes `interval` on inequality/domain prompts
    if re.fullmatch(r"(?i)(?:\\text\s*\{\s*)?(?:нет\s+решений|пустое\s+множество)\s*\}?", inner):
        if not _PROMPT_IS_INTERVAL_RE.search(prompt or ""):
            return False, "", []

    # Guard: standalone `R` only when prompt is interval/domain/inequality (not geometry radius `R`!)
    if inner == "R" and not _PROMPT_IS_INTERVAL_RE.search(prompt or ""):
        return False, "", []

    # Guard: plain single open `(a; b)` or `(a, b)` without infinity/bracket/union could be a coordinate pair!
    has_inf = bool(re.search(r"\\infty|∞|\binf\b", inner, re.I))
    has_bracket = "[" in inner or "]" in inner
    has_union = bool(re.search(r"\\cup|\\bigcup|∪|⋃|\b[Uu]\b", inner))
    has_set_symbol = bool(re.search(r"\\emptyset|\\varnothing|∅|\\mathbb|ℝ|\\\{|\{", inner))
    if not (has_inf or has_bracket or has_union or has_set_symbol):
        # Single open `(a; b)` -> require interval/inequality prompt AND exclude coordinate/system prompts!
        if _PROMPT_IS_COORD_OR_SYSTEM_RE.search(prompt or ""):
            return False, "", []
        if not _PROMPT_IS_INTERVAL_RE.search(prompt or ""):
            return False, "", []

    # Also reject coordinate pairs even with prompt ambiguity if multiple `(x; y), (u; v)` separated by comma (interval.ts rejects that too)
    ok_iv, segs = parse_interval_set_ts_compat(s)
    if not ok_iv:
        return False, "", []

    # Guard: single-point `{c}` without union/interval context stays `number` or `open` unless explicit set notation on interval prompt
    if (
        len(segs) == 1
        and math.isfinite(segs[0].left)
        and math.isfinite(segs[0].right)
        and segs[0].left_closed
        and segs[0].right_closed
        and _endpoints_close(segs[0].left, segs[0].right, INTERVAL_MERGE_EPS)
        and not _PROMPT_IS_INTERVAL_RE.search(prompt or "")
    ):
        return False, "", []

    return True, format_interval_latex(segs), segs


def _has_real_domain_samples(sym_expr: sp.Expr, variables: list[str]) -> bool:
    """Verify the expression evaluates to a finite real number on at least 6 points using
    the exact deterministic `buildSampleScopes` algorithm from `src/math/expression.ts`.
    """
    base_samples = (
        -4.3172849123, -2.7182818285, -1.6180339887, -0.9142135624, -0.4320508076, -0.1732050808,
        0.2360679775, 0.5772156649, 1.1415926536, 1.8320508076, 2.9182818285, 4.6180339887,
    )
    unit_samples = (
        -0.9412783419, -0.7836194207, -0.6291407358, -0.3718294061, -0.2149083726, -0.0684192735,
        0.0917384625, 0.2184930716, 0.3917284063, 0.5294182736, 0.7318492065, 0.8937162849,
    )
    ext_samples = (
        -37.7320508076, -25.4142135624, -18.2360679775, -12.6180339887, -8.7182818285, -6.1415926536,
        6.1415926536, 8.7182818285, 12.6180339887, 18.2360679775, 25.4142135624, 37.7320508076,
    )
    var_steps = (
        0.6180339887498949, 0.4142135623730951, 0.7320508075688772, 0.2360679774997897,
        0.6457513110645907, 0.3166247903553998, 0.6055512754639891, 0.1231056256176605,
    )
    if not variables:
        try:
            v = complex(sym_expr.evalf())
            return abs(v.imag) < 1e-9 and math.isfinite(v.real)
        except Exception:
            return False

    syms = [sp.Symbol(v, real=True) for v in variables]
    try:
        valid = 0
        for batch in (base_samples, unit_samples, ext_samples):
            is_unit = all(abs(x) < 1.0 for x in batch)
            for k, val0 in enumerate(batch):
                subs: dict[sp.Symbol, float] = {syms[0]: val0}
                for j in range(1, len(syms)):
                    step = var_steps[(j - 1) % len(var_steps)]
                    frac = (((k + 1) * step + (j + 1) * 0.3712913) % 1.0 + 1.0) % 1.0
                    sign = 1.0 if (k + j * 3) % 2 == 0 else -1.0
                    if is_unit:
                        mag = 0.05 + frac * 0.9
                    elif abs(val0) > 5.0:
                        mag = 5.5 + frac * 28.0
                    else:
                        mag = 0.21 + frac * 4.55
                    subs[syms[j]] = sign * mag
                try:
                    c = complex(sym_expr.evalf(subs=subs))
                    if abs(c.imag) < 1e-7 and math.isfinite(c.real):
                        valid += 1
                except Exception:
                    continue
            if valid >= 6:
                return True
        return valid >= 6
    except Exception:
        return False


def classify_answer(
    raw_answer: str,
    prompt: str,
    options: list[str] | None = None,
) -> tuple[str, Any, list[str], Any]:
    """Strictly classify `raw_answer` into `(inferred_type, normalized_answer, variables, parsed_payload)`.

    `parsed_payload` is:
      - `sp.Expr` for `number`, `fraction`, `expression`
      - `list[int | float]` for `number_set`
      - `list[IntervalSegment]` for `interval`
      - `None` for `choice`, `open`
    """
    ans = (raw_answer or "").strip()

    # 1. Choice
    if isinstance(options, list) and 2 <= len(options) <= 10:
        clean_opts = [o.strip() for o in options if isinstance(o, str) and o.strip() and len(o.strip()) <= 300]
        if len(clean_opts) == len(options) and len(set(clean_opts)) == len(clean_opts):
            if ans in clean_opts:
                return "choice", ans, [], None

    if not ans:
        return "open", None, [], None

    # 2. Interval (`(-\infty; 2]`, `(-1; 3) \cup [5; +\infty)`, `\emptyset`, `(-\infty; +\infty)`)
    ok_iv, canon_iv, segs = _try_parse_interval_answer(ans, prompt)
    if ok_iv:
        return "interval", canon_iv, [], segs

    # 3. Number set (`-2; 5`, `±3`, `x_1 = -1, x_2 = 4`, `1; 2; 3`)
    ok_ns, num_set = _try_parse_number_set(ans, prompt)
    if ok_ns:
        return "number_set", num_set, [], num_set

    # 4. Hard open disqualifiers for scalar types
    ans_no_lspace = ans.replace(r"\;", " ").replace(r"\,", " ")
    if ";" in ans_no_lspace:
        return "open", ans, [], None
    if _OPEN_DISQUALIFIER_RE.search(ans):
        return "open", ans, [], None
    if _REPEATING_DECIMAL_RE.search(ans):
        return "open", ans, [], None
    if re.search(r"\\pm|\\mp|±|∓|\\infty|∞|\\cup|\\cap|\\in\b|\\notin\b|\\varnothing|\\emptyset|∅", ans):
        return "open", ans, [], None
    stripped_d = _strip_outer_dollars(ans)
    if re.search(r"[\[\]]", stripped_d) and not re.search(r"\\sqrt\[", stripped_d):
        return "open", ans, [], None

    # 5. Single-variable equation answer unwrapping (e.g. `x = -2` or `$a = 1/3$` for equation prompts ONLY)
    work = ans
    if "=" in stripped_d:
        if stripped_d.count("=") == 1 and _PROMPT_IS_EQUATION_RE.search(prompt or ""):
            lhs_eq, rhs_eq = stripped_d.split("=", 1)
            lhs_clean = lhs_eq.strip()
            if len(lhs_clean) == 1 and (lhs_clean.isascii() and lhs_clean.isalpha() or lhs_clean in CYRILLIC_LOOKALIKES):
                work = rhs_eq.strip()
            else:
                return "open", ans, [], None
        else:
            return "open", ans, [], None

    # 6. Number
    ok_num, num_val = _try_parse_number(work, prompt)
    if ok_num and num_val is not None:
        sym_val = sp.Integer(num_val) if isinstance(num_val, int) else sp.nsimplify(num_val, rational=False)
        return "number", num_val, [], sym_val

    # 7. Exact fraction / mixed number
    ok_frac, frac_val = _try_parse_fraction(work)
    if ok_frac and frac_val is not None:
        if isinstance(frac_val, int):
            return "number", frac_val, [], sp.Integer(frac_val)
        m_fr = FRACTION_RE.fullmatch(frac_val)
        if m_fr and int(m_fr.group(2)) != 0:
            return "fraction", frac_val, [], sp.Rational(int(m_fr.group(1)), int(m_fr.group(2)))

    # 8. Expression (strictly compatible with updated `src/math/expression.ts` including `\log_a` & degrees)
    if "=" in work:
        return "open", ans, [], None

    ok_ts, norm_expr, variables = parse_expression_ts_compat(work)
    if ok_ts and norm_expr:
        sym_expr = safe_sympy_parse(norm_expr, variables)
        if sym_expr is not None and _has_real_domain_samples(sym_expr, variables):
            return "expression", norm_expr, variables, sym_expr

    return "open", ans, [], None


# ---------------------------------------------------------------------------
# Independent SymPy Prompt Auto-Solver & Verifier
# ---------------------------------------------------------------------------

_EVAL_PROMPT_RE = re.compile(
    r"(?i)(?:вычислите|найдите\s+значение\s+выражения|найдите\s+значение\s+дроби|выполните\s+действия)"
)
_SIMPLIFY_PROMPT_RE = re.compile(
    r"(?i)(?:упростите\s+выражение|раскройте\s+скобки|приведите\s+подобные|"
    r"разложите\s+на\s+множители|представьте\s+в\s+виде\s+(?:многочлена|дроби|степени|одночлена)|"
    r"преобразуйте\s+в\s+(?:многочлен|дробь)|сократите\s+дробь|выполните\s+умножение)"
)
_EQUATION_PROMPT_RE = re.compile(
    r"(?i)(?:решите\s+уравнение|найдите\s+корень\s+уравнения|найдите\s+корни\s+уравнения|найдите\s+нули\s+функции)"
)
_INEQUALITY_PROMPT_RE = re.compile(r"(?i)решите\s+неравенство")

_MIN_ROOT_HINT_RE = re.compile(r"(?i)меньший\s+из\s+корней|наименьший\s+корень")
_MAX_ROOT_HINT_RE = re.compile(r"(?i)больший\s+из\s+корней|наибольший\s+корень")
_CONCAT_ROOTS_RE = re.compile(r"(?i)без\s+пробелов")
_CONCAT_DESC_RE = re.compile(r"(?i)порядке\s+убывания")
_ROUNDING_PRECISION_RE = re.compile(r"(?i)округлите\s+до\s+(целых|десятых|сотых|тысячных)")

_MIXED_FRAC_IN_PROMPT_RE = re.compile(
    r"(^|[+\-({*:/,\s])(\d+)\s*\\(?:d|t)?frac\{\s*(\d+)\s*\}\{\s*(\d+)\s*\}"
)


def _expand_mixed_fractions_in_prompt_expr(raw: str) -> str:
    """Convert LaTeX mixed numbers (`3\\frac{6}{7}`) in prompt expressions to `(3 + \\frac{6}{7})`."""
    return _MIXED_FRAC_IN_PROMPT_RE.sub(r"\1(\2 + \\frac{\3}{\4})", raw)


def _extract_math_segments(prompt: str) -> list[str]:
    segs: list[str] = []
    for m in re.finditer(r"\$\$([^$]+)\$\$|\$([^$\n]+)\$", prompt):
        seg = (m.group(1) or m.group(2) or "").strip()
        if seg:
            segs.append(seg)
    return segs


def _extract_substitutions(prompt: str) -> dict[sp.Symbol, sp.Expr]:
    m_pri = re.search(r"(?i)\bпри\s+(.+)$", prompt)
    if not m_pri:
        return {}
    tail = m_pri.group(1)
    # Truncate trailing exam instructions like `. В ответ запишите полученное число.`
    tail = re.split(
        r"(?i)(?:\.\s*(?:в\s+ответ|ответ|запишите|если|округлите)|\bв\s+ответ\s+запишите\b|\bответ\s+округлите\b)",
        tail,
        maxsplit=1,
    )[0]
    tail_clean = tail.replace("$", "").rstrip(".?!")
    subs: dict[sp.Symbol, sp.Expr] = {}
    # Split substitution clauses WITHOUT breaking Russian decimal commas like `a = 0,4` or `b = 36,7`!
    for part in re.split(r";|\bи\b|,\s+|,(?=[a-zA-Zа-яА-ЯёЁ])", tail_clean):
        part = part.strip()
        if "=" not in part:
            continue
        lhs, rhs = part.split("=", 1)
        var = lhs.strip()
        if len(var) == 1:
            var = CYRILLIC_LOOKALIKES.get(var, var)
        if not (len(var) == 1 and var.isascii() and var.isalpha()):
            continue
        rhs = rhs.strip()
        ok_f, fval = _try_parse_fraction(rhs)
        if ok_f and fval is not None:
            if isinstance(fval, int):
                subs[sp.Symbol(var, real=True)] = sp.Integer(fval)
            else:
                p, q = fval.split("/")
                subs[sp.Symbol(var, real=True)] = sp.Rational(int(p), int(q))
            continue
        ok_n, nval = _try_parse_number(rhs, "")
        if ok_n and nval is not None:
            subs[sp.Symbol(var, real=True)] = sp.Integer(nval) if isinstance(nval, int) else sp.nsimplify(nval)
            continue
        ok_e, e_norm, e_vars = parse_expression_ts_compat(rhs)
        if ok_e and not e_vars:
            se = safe_sympy_parse(e_norm, [])
            if se is not None:
                subs[sp.Symbol(var, real=True)] = se
    return subs


def _extract_primary_expression_from_prompt(prompt: str) -> str | None:
    core = re.split(r"(?i)\bпри\s+|\bесли\s+уравнение\b|\bв\s+ответ\s+запишите\b", prompt, maxsplit=1)[0].strip()
    if ":" in core:
        before_colon, after_colon = core.split(":", 1)
        if re.search(r"[а-яА-ЯёЁ]{3,}\s*$", before_colon.strip()):
            cand = after_colon.strip().rstrip(".?!")
            if cand and ";" not in cand and not re.search(r"[а-яА-ЯёЁ]{2,}", cand):
                stripped = cand.replace("$$", "").replace("$", "").strip()
                if stripped:
                    return stripped

    segs = _extract_math_segments(core)
    if len(segs) == 1:
        after_seg = re.sub(r"\$\$[^$]+\$\$|\$[^$\n]+\$", "", core, count=1)
        if re.search(r"(?:^|\s)[:+\-*/^]\s*\d", after_seg):
            return None
        return segs[0]
    return None


def _exprs_equivalent_sympy(a: sp.Expr, b: sp.Expr, variables: list[str]) -> bool | None:
    try:
        diff = a - b
        if diff == 0:
            return True
        if not variables and not a.free_symbols and not b.free_symbols:
            try:
                va = complex(a.evalf(30))
                vb = complex(b.evalf(30))
                if abs(va.imag) < 1e-12 and abs(vb.imag) < 1e-12 and math.isfinite(va.real) and math.isfinite(vb.real):
                    scale = max(1.0, abs(va.real), abs(vb.real))
                    return abs(va.real - vb.real) <= 1e-9 * scale
            except Exception:
                pass
            sim = sp.simplify(diff)
            if sim == 0:
                return True
            if sim.is_number and sim.is_zero is False:
                return False
            return None

        if len(str(diff)) <= 250:
            try:
                if sp.expand(diff) == 0:
                    return True
            except Exception:
                pass
            try:
                if sp.simplify(sp.together(diff)) == 0:
                    return True
            except Exception:
                pass

        all_syms = sorted(list(a.free_symbols | b.free_symbols), key=lambda s: s.name)
        samples = [-2.7182818285, -1.6180339887, -0.4320508076, 0.5772156649, 1.4142135624, 2.9182818285, 4.6180339887]
        valid = 0
        mismatches = 0
        for k, x0 in enumerate(samples):
            subs = {all_syms[0]: x0}
            for j in range(1, len(all_syms)):
                subs[all_syms[j]] = x0 * (0.6180339887 * (j + 1)) + (0.3712913 * (k + 1) * ((-1) ** (k + j)))
            try:
                va = complex(a.evalf(subs=subs))
                vb = complex(b.evalf(subs=subs))
                if abs(va.imag) < 1e-7 and abs(vb.imag) < 1e-7 and math.isfinite(va.real) and math.isfinite(vb.real):
                    valid += 1
                    scale = max(1.0, abs(va.real), abs(vb.real))
                    if abs(va.real - vb.real) > 1e-6 * scale:
                        mismatches += 1
            except Exception:
                continue
        if mismatches >= 2:
            return False
        if valid >= 5 and mismatches == 0:
            return True
        return None
    except Exception:
        return None


def _format_sympy_val(val: sp.Expr) -> str:
    try:
        s = str(sp.simplify(val)) if len(str(val)) < 120 else str(val)
        return s[:160]
    except Exception:
        return str(val)[:160]


def _sympy_set_to_intervals(sol_set: sp.Set) -> list[IntervalSegment] | None:
    """Convert a SymPy `Set` (Interval / Union / FiniteSet / EmptySet) into canonical `IntervalSegment[]`."""
    if sol_set is sp.S.EmptySet:
        return []
    if sol_set is sp.S.Reals:
        return [IntervalSegment(-math.inf, False, math.inf, False)]
    if isinstance(sol_set, sp.Interval):
        l_val = -math.inf if sol_set.start is sp.S.NegativeInfinity else float(sol_set.start.evalf())
        r_val = math.inf if sol_set.end is sp.S.Infinity else float(sol_set.end.evalf())
        if not (math.isfinite(l_val) or l_val == -math.inf):
            return None
        if not (math.isfinite(r_val) or r_val == math.inf):
            return None
        return [IntervalSegment(_normalize_zero(l_val) if math.isfinite(l_val) else l_val, not sol_set.left_open, _normalize_zero(r_val) if math.isfinite(r_val) else r_val, not sol_set.right_open)]
    if isinstance(sol_set, sp.FiniteSet):
        segs: list[IntervalSegment] = []
        for elem in sol_set:
            c = complex(elem.evalf())
            if abs(c.imag) > 1e-8 or not math.isfinite(c.real):
                return None
            v = _normalize_zero(c.real)
            segs.append(IntervalSegment(v, True, v, True))
        return _canonicalize_intervals(segs)
    if isinstance(sol_set, sp.Union):
        all_segs: list[IntervalSegment] = []
        for arg in sol_set.args:
            sub = _sympy_set_to_intervals(arg)
            if sub is None:
                return None
            all_segs.extend(sub)
        return _canonicalize_intervals(all_segs)
    return None


def _solve_single_var_equation_real(prompt: str) -> list[sp.Expr] | None:
    """Solve a single-variable polynomial/rational/simple equation from prompt and return real roots."""
    raw_eq = _extract_primary_expression_from_prompt(prompt)
    if not raw_eq or "=" not in raw_eq or raw_eq.count("=") != 1:
        return None
    raw_eq_clean = _expand_mixed_fractions_in_prompt_expr(raw_eq.replace(":", "/"))
    lhs_s, rhs_s = raw_eq_clean.split("=", 1)

    if re.search(r"(?i)нули\s+функции", prompt):
        if lhs_s.strip().lower() in ("y", "f(x)"):
            lhs_s, rhs_s = rhs_s, "0"

    ok_l, norm_l, vars_l = parse_expression_ts_compat(lhs_s)
    ok_r, norm_r, vars_r = parse_expression_ts_compat(rhs_s)
    if not (ok_l and ok_r):
        return None
    eq_vars = sorted(set(vars_l) | set(vars_r))
    if len(eq_vars) != 1:
        return None

    sym_l = safe_sympy_parse(norm_l, eq_vars)
    sym_r = safe_sympy_parse(norm_r, eq_vars)
    if sym_l is None or sym_r is None:
        return None

    var_sym = sp.Symbol(eq_vars[0], real=True)
    diff_eq = sym_l - sym_r
    if diff_eq.has(sp.sin, sp.cos, sp.tan, sp.cot, sp.asin, sp.acos, sp.atan, sp.Abs):
        return None

    # Guard 1: skip multi-radical equations (>= 2 variable-bearing non-integer powers)
    # to avoid SymPy's `unrad()` exponential RAM/CPU blowup.
    pows = diff_eq.atoms(sp.Pow)
    radical_pows = [p for p in pows if not p.exp.is_Integer and p.base.has(var_sym)]
    if len(radical_pows) >= 2:
        return None

    # Guard 2: skip equations with >= 3 variable-exponent powers/exponentials or any
    # variable exponent that is not a polynomial of degree <= 2 in `var_sym`.
    var_exps = [p.exp for p in pows if p.exp.has(var_sym)] + [
        e.args[0] for e in diff_eq.atoms(sp.exp) if e.args[0].has(var_sym)
    ]
    if len(var_exps) >= 3:
        return None
    for exp_expr in var_exps:
        try:
            exp_poly = sp.Poly(exp_expr, var_sym)
            if exp_poly.degree() > 2:
                return None
        except Exception:
            return None

    try:
        poly = sp.Poly(sp.together(diff_eq).as_numer_denom()[0], var_sym)
        if poly.degree() > 4:
            return None
    except Exception:
        if len(str(diff_eq)) > 100:
            return None

    try:
        sols = sp.solve(sp.Eq(sym_l, sym_r), var_sym, rational=False)
    except Exception:
        return None

    real_sols: list[sp.Expr] = []
    for s in sols:
        try:
            c = complex(s.evalf())
            if abs(c.imag) < 1e-8 and math.isfinite(c.real):
                check = complex((sym_l - sym_r).evalf(subs={var_sym: c.real}))
                if abs(check.imag) < 1e-6 and abs(check.real) < 1e-5:
                    real_sols.append(s)
        except Exception:
            continue
    return real_sols


def verify_candidate_with_sympy(
    prompt: str,
    inferred_type: str,
    normalized_answer: Any,
    variables: list[str],
    parsed_payload: Any,
) -> tuple[str, str | None, str | None]:
    """Independently verify self-contained arithmetic, algebraic, equation, or inequality prompts with SymPy.

    Returns `(sympy_status, sympy_note, sympy_computed)`.
    """
    if inferred_type in ("open", "choice"):
        return "skipped", None, None

    if parsed_payload is None:
        return "error", "Failed to parse normalized answer", None

    default_status = "parsed"
    if not prompt or len(prompt) > 400:
        return default_status, None, None

    # 1. Interval inequality verification (`Решите неравенство: ...`)
    if inferred_type == "interval":
        expected_segs: list[IntervalSegment] = parsed_payload
        if _INEQUALITY_PROMPT_RE.search(prompt):
            raw_ineq = _extract_primary_expression_from_prompt(prompt)
            if raw_ineq:
                ineq_s = (
                    raw_ineq.replace(r"\leqslant", "<=")
                    .replace(r"\geqslant", ">=")
                    .replace(r"\leq", "<=")
                    .replace(r"\geq", ">=")
                    .replace(r"\le", "<=")
                    .replace(r"\ge", ">=")
                    .replace("≤", "<=")
                    .replace("≥", ">=")
                )
                m_rel = re.match(r"^(.+?)(<=|>=|<|>)(.+)$", ineq_s)
                # Ensure single inequality (not chained `-1 < x < 3`)
                if m_rel and not re.search(r"[<>]", m_rel.group(1)) and not re.search(r"[<>]", m_rel.group(3)):
                    lhs_s, op_s, rhs_s = m_rel.group(1), m_rel.group(2), m_rel.group(3)
                    ok_l, norm_l, vl = parse_expression_ts_compat(lhs_s)
                    ok_r, norm_r, vr = parse_expression_ts_compat(rhs_s)
                    ivars = sorted(set(vl) | set(vr))
                    if ok_l and ok_r and len(ivars) == 1:
                        sl = safe_sympy_parse(norm_l, ivars)
                        sr = safe_sympy_parse(norm_r, ivars)
                        if sl is not None and sr is not None:
                            vsym = sp.Symbol(ivars[0], real=True)
                            diff_ineq = sl - sr
                            bad_funcs = (
                                sp.sin,
                                sp.cos,
                                sp.tan,
                                sp.cot,
                                sp.asin,
                                sp.acos,
                                sp.atan,
                                sp.log,
                                sp.exp,
                                sp.Abs,
                            )
                            ineq_pows = diff_ineq.atoms(sp.Pow) | sl.atoms(sp.Pow) | sr.atoms(sp.Pow)
                            has_bad_pow = any(
                                p.exp.has(vsym) or not p.exp.is_Integer for p in ineq_pows
                            )
                            if (
                                not diff_ineq.has(*bad_funcs)
                                and not sl.has(*bad_funcs)
                                and not sr.has(*bad_funcs)
                                and not has_bad_pow
                            ):
                                try:
                                    num, den = sp.together(diff_ineq).as_numer_denom()
                                    num_poly = sp.Poly(num, vsym)
                                    den_poly = sp.Poly(den, vsym)
                                    if num_poly.degree() <= 4 and den_poly.degree() <= 4:
                                        rel_obj = {"<": sp.Lt, ">": sp.Gt, "<=": sp.Le, ">=": sp.Ge}[op_s](sl, sr)
                                        sol_set = sp.solveset(rel_obj, vsym, domain=sp.S.Reals)
                                        comp_segs = _sympy_set_to_intervals(sol_set)
                                        if comp_segs is not None:
                                            comp_latex = format_interval_latex(comp_segs)
                                            if _intervals_equal(comp_segs, expected_segs):
                                                return "verified", None, comp_latex
                                            return (
                                                "mismatch",
                                                f"Inequality solution {comp_latex} != answer {normalized_answer}",
                                                comp_latex,
                                            )
                                except Exception:
                                    pass
        return default_status, None, None

    # 2. Multi-root `number_set` equation verification
    if inferred_type == "number_set":
        expected_nums: list[int | float] = parsed_payload
        if _EQUATION_PROMPT_RE.search(prompt):
            real_sols = _solve_single_var_equation_real(prompt)
            if real_sols:
                comp_nums = _canonicalize_number_set([float(r.evalf()) for r in real_sols])
                comp_str = json.dumps(comp_nums)
                if len(comp_nums) == len(expected_nums) and all(
                    abs(float(a) - float(b)) <= 1e-6 * max(1.0, abs(float(a)), abs(float(b)))
                    for a, b in zip(comp_nums, expected_nums)
                ):
                    return "verified", None, comp_str
                return (
                    "mismatch",
                    f"Equation roots {comp_str} != answer {expected_nums}",
                    comp_str,
                )
        return default_status, None, None

    expected_sym: sp.Expr = parsed_payload

    # 3. Single-root Equation / Function-Zero Solving
    if _EQUATION_PROMPT_RE.search(prompt):
        real_sols = _solve_single_var_equation_real(prompt)
        if not real_sols:
            return default_status, None, None

        target_sols = real_sols
        if len(real_sols) > 1:
            if _MIN_ROOT_HINT_RE.search(prompt):
                target_sols = [min(real_sols, key=lambda r: float(r.evalf()))]
            elif _MAX_ROOT_HINT_RE.search(prompt):
                target_sols = [max(real_sols, key=lambda r: float(r.evalf()))]

        if len(target_sols) == 1:
            eq_res = _exprs_equivalent_sympy(target_sols[0], expected_sym, [])
            computed_str = _format_sympy_val(target_sols[0])
            if eq_res is True:
                return "verified", None, computed_str
            if eq_res is False:
                return (
                    "mismatch",
                    f"Equation root {computed_str} != answer {normalized_answer}",
                    computed_str,
                )
        else:
            # Handle OGE/EGE prompts asking to concatenate roots without spaces (`без пробелов в порядке возрастания/убывания`)
            if _CONCAT_ROOTS_RE.search(prompt):
                try:
                    num_roots = sorted(
                        {_to_clean_num(float(r.evalf())) for r in real_sols},
                        reverse=bool(_CONCAT_DESC_RE.search(prompt)),
                    )
                except Exception:
                    num_roots = []
                if len(num_roots) >= 2 and all(isinstance(v, int) for v in num_roots):
                    concat_str = "".join(str(v) for v in num_roots)
                    ans_str = str(normalized_answer).strip()
                    if concat_str == ans_str:
                        return "verified", None, concat_str
                    return (
                        "mismatch",
                        f"Concatenated roots {concat_str} != answer {normalized_answer}",
                        concat_str,
                    )
                return default_status, "Concatenated non-integer roots; skipped exact match", None
            matches_any = any(_exprs_equivalent_sympy(r, expected_sym, []) is True for r in real_sols)
            computed_str = ", ".join(_format_sympy_val(r) for r in real_sols)
            if not matches_any:
                return (
                    "mismatch",
                    f"Equation roots [{computed_str}] do not include answer {normalized_answer}",
                    computed_str,
                )
            return default_status, f"Multiple roots [{computed_str}]; single root listed", computed_str
        return default_status, None, None

    # 4. Arithmetic / Numeric Evaluation (`Вычислите`, `Найдите значение выражения` with optional `при ...`)
    if _EVAL_PROMPT_RE.search(prompt):
        raw_expr = _extract_primary_expression_from_prompt(prompt)
        if not raw_expr or "=" in raw_expr:
            return default_status, None, None
        raw_expr_clean = _expand_mixed_fractions_in_prompt_expr(raw_expr.replace(":", "/"))
        ok_p, norm_p, vars_p = parse_expression_ts_compat(raw_expr_clean)
        if not ok_p:
            return default_status, None, None
        sym_p = safe_sympy_parse(norm_p, vars_p)
        if sym_p is None:
            return default_status, None, None

        def _check_numeric_match(computed_expr: sp.Expr, label: str) -> tuple[str, str | None, str | None]:
            eq_res = _exprs_equivalent_sympy(computed_expr, expected_sym, [])
            computed_str = _format_sympy_val(computed_expr)
            if eq_res is True:
                return "verified", None, computed_str
            m_rnd = _ROUNDING_PRECISION_RE.search(prompt)
            if m_rnd and isinstance(normalized_answer, (int, float)):
                digits_map = {"целых": 0, "десятых": 1, "сотых": 2, "тысячных": 3}
                digits = digits_map.get(m_rnd.group(1).lower(), 1)
                try:
                    c_val = complex(computed_expr.evalf(30))
                    if abs(c_val.imag) < 1e-12 and math.isfinite(c_val.real):
                        # Accept standard half-up or banker's rounding within 1e-9
                        step = 10 ** digits
                        half_up = math.floor(c_val.real * step + 0.5 + 1e-12) / step if c_val.real >= 0 else -math.floor(-c_val.real * step + 0.5 + 1e-12) / step
                        if (
                            abs(round(c_val.real, digits) - float(normalized_answer)) <= 1e-9
                            or abs(half_up - float(normalized_answer)) <= 1e-9
                        ):
                            return "verified", None, computed_str
                except Exception:
                    pass
            if eq_res is False:
                return (
                    "mismatch",
                    f"{label} {computed_str} != answer {normalized_answer}",
                    computed_str,
                )
            return default_status, None, None

        subs = _extract_substitutions(prompt)
        if vars_p:
            if subs and all(sp.Symbol(v, real=True) in subs for v in vars_p):
                sym_eval = sym_p.subs(subs)
                return _check_numeric_match(sym_eval, "Evaluated value")
            elif not subs and set(vars_p) == set(variables):
                eq_res = _exprs_equivalent_sympy(sym_p, expected_sym, vars_p)
                computed_str = _format_sympy_val(sym_p)
                if eq_res is True:
                    return "verified", None, computed_str
                if eq_res is False:
                    return (
                        "mismatch",
                        f"Algebraic result {computed_str} != answer {normalized_answer}",
                        computed_str,
                    )
        else:
            return _check_numeric_match(sym_p, "Computed")
        return default_status, None, None

    # 5. Algebraic Simplification / Factoring / Expansion
    if _SIMPLIFY_PROMPT_RE.search(prompt):
        raw_expr = _extract_primary_expression_from_prompt(prompt)
        if not raw_expr or "=" in raw_expr:
            return default_status, None, None
        raw_expr_clean = _expand_mixed_fractions_in_prompt_expr(raw_expr.replace(":", "/"))
        ok_p, norm_p, vars_p = parse_expression_ts_compat(raw_expr_clean)
        if not ok_p:
            return default_status, None, None
        sym_p = safe_sympy_parse(norm_p, vars_p)
        if sym_p is None:
            return default_status, None, None

        subs = _extract_substitutions(prompt)
        if subs:
            if all(sp.Symbol(v, real=True) in subs for v in vars_p):
                sym_eval = sym_p.subs(subs)
                eq_res = _exprs_equivalent_sympy(sym_eval, expected_sym, [])
                computed_str = _format_sympy_val(sym_eval)
                if eq_res is True:
                    return "verified", None, computed_str
                if eq_res is False:
                    return (
                        "mismatch",
                        f"Evaluated {computed_str} != answer {normalized_answer}",
                        computed_str,
                    )
            return default_status, None, None

        all_vars = sorted(set(vars_p) | set(variables))
        eq_res = _exprs_equivalent_sympy(sym_p, expected_sym, all_vars)
        computed_str = _format_sympy_val(sym_p)
        if eq_res is True:
            return "verified", None, computed_str
        if eq_res is False:
            return (
                "mismatch",
                f"Simplified {computed_str} != answer {normalized_answer}",
                computed_str,
            )

    return default_status, None, None


# ---------------------------------------------------------------------------
# Batch Processing & Statistics
# ---------------------------------------------------------------------------

def verify_record(rec: dict[str, Any]) -> dict[str, Any]:
    """Classify and SymPy-verify a single candidate dict (returns updated copy)."""
    prompt = str(rec.get("prompt") or "")
    raw_answer = str(rec.get("raw_answer") or "")
    options = rec.get("options") if isinstance(rec.get("options"), list) else None

    inferred_type, norm_ans, variables, payload = classify_answer(raw_answer, prompt, options)
    sympy_status, sympy_note, sympy_computed = verify_candidate_with_sympy(
        prompt, inferred_type, norm_ans, variables, payload
    )

    out = dict(rec)
    out["inferred_type"] = inferred_type
    out["normalized_answer"] = norm_ans
    out["variables"] = variables
    out["sympy_status"] = sympy_status
    out["sympy_note"] = sympy_note
    out["sympy_computed"] = sympy_computed
    return out


def build_stats(records: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute structured summary statistics for `sympy-stats.json`."""
    by_source: collections.Counter[str] = collections.Counter()
    by_grade: collections.Counter[str] = collections.Counter()
    by_type: collections.Counter[str] = collections.Counter()
    by_status: collections.Counter[str] = collections.Counter()
    has_figure = 0
    has_dirty_ocr = 0
    needs_llm_math_cleanup = 0
    clean_ready = 0

    for r in records:
        by_source[str(r.get("source") or "unknown")] += 1
        g = r.get("grade")
        by_grade[str(g) if g is not None else "unknown"] += 1
        by_type[str(r.get("inferred_type") or "null")] += 1
        by_status[str(r.get("sympy_status") or "skipped")] += 1
        if r.get("has_figure"):
            has_figure += 1
        if r.get("has_dirty_ocr"):
            has_dirty_ocr += 1
        if r.get("needs_llm_math_cleanup"):
            needs_llm_math_cleanup += 1
        if (
            not r.get("has_figure")
            and not r.get("has_dirty_ocr")
            and not r.get("needs_llm_math_cleanup")
            and r.get("sympy_status") != "mismatch"
        ):
            clean_ready += 1

    return {
        "total": len(records),
        "clean_ready": clean_ready,
        "by_source": dict(sorted(by_source.items())),
        "by_grade": dict(sorted(by_grade.items(), key=lambda kv: (kv[0] == "unknown", int(kv[0]) if kv[0].isdigit() else 99))),
        "by_inferred_type": dict(sorted(by_type.items())),
        "by_sympy_status": dict(sorted(by_status.items())),
        "has_figure": has_figure,
        "has_dirty_ocr": has_dirty_ocr,
        "needs_llm_math_cleanup": needs_llm_math_cleanup,
    }


def _resolve_library_dir() -> Path:
    env_val = os.environ.get("ANYMATH_LIBRARY_DIR")
    if env_val:
        return Path(env_val).expanduser().resolve()
    return (ROOT / "library").resolve()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Classify and SymPy-verify AnyMath bank candidates.")
    parser.add_argument(
        "--in",
        dest="in_path",
        default=None,
        help="Input candidates.jsonl path (default: <library>/bank-staging/candidates.jsonl).",
    )
    parser.add_argument(
        "--out",
        dest="out_path",
        default=None,
        help="Output verified.jsonl path (default: <library>/bank-staging/verified.jsonl).",
    )
    parser.add_argument(
        "--stats",
        dest="stats_path",
        default=None,
        help="Output sympy-stats.json path (default: <library>/bank-staging/sympy-stats.json).",
    )
    args = parser.parse_args(argv)

    default_staging = _resolve_library_dir() / "bank-staging"
    in_path = Path(args.in_path).expanduser().resolve() if args.in_path else (default_staging / "candidates.jsonl")
    out_path = Path(args.out_path).expanduser().resolve() if args.out_path else (default_staging / "verified.jsonl")
    stats_path = Path(args.stats_path).expanduser().resolve() if args.stats_path else (default_staging / "sympy-stats.json")

    if not in_path.is_file():
        print(f"Input file not found: {in_path}", file=sys.stderr)
        return 1

    verified: list[dict[str, Any]] = []
    with in_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            verified.append(verify_record(rec))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8", newline="\n") as fh:
        for rec in verified:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

    stats = build_stats(verified)
    stats_path.parent.mkdir(parents=True, exist_ok=True)
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"Verified {len(verified)} candidates -> {out_path}")
    print(f"Stats -> {stats_path}")
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
