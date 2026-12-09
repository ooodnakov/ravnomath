"""Classify candidate answers into AnyMath question types and independently verify with SymPy.

Never uses `eval` or `exec`: all parsing goes through a strict recursive-descent mirror of
`src/math/expression.ts` and `sympy.parsing.sympy_parser.parse_expr` with a restricted
`local_dict` and empty `global_dict`.
"""

from __future__ import annotations

import argparse
import collections
import json
import math
import os
import re
import sys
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
# Strict mirror of `src/math/expression.ts`
# ---------------------------------------------------------------------------

MAX_EXPR_LENGTH = 500
MAX_AST_NODES = 256
MAX_RECURSION_DEPTH = 64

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

# Hard disqualifiers that MUST stay `open` (never coerce into number/fraction/expression)
_OPEN_DISQUALIFIER_RE = re.compile(
    r"(?i)"
    r"(?:\\pm|\\mp|±|∓|"
    r"\\infty|∞|"
    r"\\cup|\\cap|\\in\b|\\notin\b|\\varnothing|∅|"
    r"\\le\b|\\ge\b|\\leq\b|\\geq\b|\\leqslant\b|\\geqslant\b|\\neq\b|\\approx\b|"
    r"[<>≤≥≠≈]|"
    r"\\iff|\\Rightarrow|\\leftrightarrow|"
    r"\\log_|"
    r"\\circ|°|"
    r"\\overrightarrow|\\vec\b|\\angle|\\triangle|\\parallel|\\perp|"
    r"\\begin\{|\\end\{|"
    r"\\text\{|"
    r"%|!|"
    r"\bили\b|\bпри\b|\bвсе\b|\bлюбое\b|\bкорней\s+нет\b|\bнет\s+решений\b|\bда\b|\bнет\b|\bне\s+существует\b)"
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
# Expression.ts-compatible LaTeX expander, lexer, and recursive-descent parser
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
    """Exact Python mirror of `expandLatex` in `src/math/expression.ts`."""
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
    """Mirror `normalizeInput` from `src/math/expression.ts` (plus parenthesizing `sin x` -> `sin(x)` safely)."""
    if not isinstance(raw, str):
        return False, ""
    s = raw.strip()
    if not s or len(s) > MAX_EXPR_LENGTH:
        return False, ""

    s = _strip_outer_dollars(s)
    if not s or "$" in s:
        return False, ""

    # Reject non-lookalike Cyrillic letters BEFORE mapping so prose words never turn into variables!
    # Wait: allow Cyrillic ONLY if EVERY Cyrillic letter in `s` is a known lookalike AND there are no
    # multi-char Russian words (>= 2 consecutive Cyrillic chars)!
    if re.search(r"[а-яА-ЯёЁ]{2,}", s):
        return False, ""
    mapped = "".join(CYRILLIC_LOOKALIKES.get(ch, ch) for ch in s)
    if re.search(r"[а-яА-ЯёЁ]", mapped):
        return False, ""
    s = mapped

    # Reject mixed numbers like `2 \frac{1}{3}` inside expressions (handled as fractions, not `2 * (1/3)`!)
    if re.search(r"(?:^|[+\-(])\s*\d+\s*\\(?:d|t)?frac\{", s):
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

    # Normalize bare trig/log call arguments like `sin x` -> `sin(x)` or `cos 2x`?
    # Only wrap single-atom arg `fn <single_var_or_num_or_pi>` when not followed by `(`
    fn_alt = "|".join(FUNC_NAMES_DESC)
    s = re.sub(
        rf"(?<![A-Za-z])({fn_alt})\s+(pi(?![A-Za-z])|\d+(?:[.,]\d+)?|[A-Za-z](?![A-Za-z(]))",
        r"\1(\2)",
        s,
    )

    # Normalize Russian decimal comma ONLY inside numbers (`2,5` -> `2.5`)
    # Reject comma with spaces or non-digit neighbors (e.g. `(2, 3)` coordinate pairs!)
    if re.search(r",\s|\s,", s):
        return False, ""
    s = re.sub(r"(\d),(\d)", r"\1.\2", s)
    if "," in s:
        return False, ""

    return True, re.sub(r"\s+", " ", s).strip()


def parse_expression_ts_compat(
    raw: str,
    user_variables: set[str] | None = None,
) -> tuple[bool, str, list[str]]:
    """Strict Python mirror of `parseExpression` from `src/math/expression.ts`.

    Returns `(ok, normalized_ascii_expr, sorted_variables)`.
    """
    ok_norm, norm = _normalize_expr_for_ts(raw)
    if not ok_norm or not norm or len(norm) > MAX_EXPR_LENGTH:
        return False, "", []

    uvars = user_variables or set()
    treat_e_var = "e" in uvars
    treat_E_var = "E" in uvars

    # Tokenize (mirrors `tokenize` in `src/math/expression.ts`)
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
            # Optional sci notation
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
                    return False, "", []
            except ValueError:
                return False, "", []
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
            low = word.lower()
            if low in EXPRESSION_FUNCTIONS:
                tokens.append(("func", low))
                i = j
                continue
            # Reject long ASCII English words (e.g. `months`, `True`, `none`) from being split into 6 single-letter variables!
            # In math expressions, implicit products of > 3 distinct letters without spaces (like `months`) are prose typos!
            if len(word) >= 4 and not followed_paren and "pi" not in low:
                return False, "", []
            k = 0
            while k < len(word):
                rest = word[k:]
                low_rest = rest.lower()
                if followed_paren:
                    matched_fn = next((fn for fn in FUNC_NAMES_DESC if low_rest == fn), None)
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
        return False, "", []

    if not tokens:
        return False, "", []

    # Recursive-descent parse (mirrors `parseExpression` in `src/math/expression.ts`)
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

    def p_expr(depth: int) -> None:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        p_term(depth + 1)
        while True:
            t = peek()
            if t and t[0] == "op" and t[1] in ("+", "-"):
                consume()
                p_term(depth + 1)
                bump()
            else:
                break

    def p_term(depth: int) -> None:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        p_unary(depth + 1)
        while True:
            t = peek()
            if t and t[0] == "op" and t[1] in ("*", "/"):
                consume()
                p_unary(depth + 1)
                bump()
            elif can_implicit_mul(t):
                p_power(depth + 1)
                bump()
            else:
                break

    def p_unary(depth: int) -> None:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        t = peek()
        if t and t[0] == "op" and t[1] in ("+", "-"):
            consume()
            p_unary(depth + 1)
            bump()
            return
        p_power(depth + 1)

    def p_power(depth: int) -> None:
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        p_primary(depth + 1)
        t = peek()
        if t and t[0] == "op" and t[1] == "^":
            consume()
            p_unary(depth + 1)
            bump()

    def p_primary(depth: int) -> None:
        nonlocal abs_depth
        if depth > MAX_RECURSION_DEPTH:
            raise ValueError("depth")
        t = peek()
        if not t:
            raise ValueError("eof")
        if t[0] == "number":
            consume()
            bump()
            return
        if t[0] == "const":
            consume()
            bump()
            return
        if t[0] == "var":
            consume()
            var_set.add(t[1])
            bump()
            return
        if t[0] == "func":
            consume()
            op = peek()
            if not op or op[0] != "lparen":
                raise ValueError("func needs paren")
            consume()
            if peek() and peek()[0] == "rparen":
                raise ValueError("empty func arg")
            p_expr(depth + 1)
            cl = peek()
            if not cl or cl[0] != "rparen":
                raise ValueError("unclosed func paren")
            consume()
            bump()
            return
        if t[0] == "lparen":
            consume()
            if peek() and peek()[0] == "rparen":
                raise ValueError("empty paren")
            p_expr(depth + 1)
            cl = peek()
            if not cl or cl[0] != "rparen":
                raise ValueError("unclosed paren")
            consume()
            return
        if t[0] == "pipe":
            consume()
            abs_depth += 1
            try:
                if peek() and peek()[0] == "pipe":
                    raise ValueError("empty abs")
                p_expr(depth + 1)
                cl = peek()
                if not cl or cl[0] != "pipe":
                    raise ValueError("unclosed abs")
                consume()
                bump()
            finally:
                abs_depth -= 1
            return
        raise ValueError("unexpected")

    try:
        p_expr(0)
        if pos != len(tokens):
            return False, "", []
    except ValueError:
        return False, "", []

    return True, norm, sorted(var_set)


def _convert_abs_pipes_for_sympy(expr_str: str) -> str:
    """Convert balanced `|...|` into `Abs(...)` for SymPy parsing."""
    if "|" not in expr_str:
        return expr_str
    out: list[str] = []
    depth = 0
    for i, ch in enumerate(expr_str):
        if ch != "|":
            out.append(ch)
            continue
        # Heuristic: open Abs( if at start or preceded by operator/open-paren, else close )
        prev_ch = expr_str[:i].rstrip()[-1:] if expr_str[:i].rstrip() else ""
        if depth == 0 or prev_ch in ("", "+", "-", "*", "/", "^", "("):
            out.append("Abs(")
            depth += 1
        else:
            out.append(")")
            depth -= 1
    if depth != 0:
        return expr_str
    return "".join(out)


def safe_sympy_parse(expr_str: str, variables: list[str]) -> sp.Expr | None:
    """Safely parse a validated `expression.ts`-compatible string with SymPy (NO raw eval)."""
    if not expr_str or len(expr_str) > MAX_EXPR_LENGTH:
        return None
    # Reject huge numeric exponents that could stall SymPy simplification
    for m in re.finditer(r"\^\s*\(?-?(\d+)\)?", expr_str):
        if int(m.group(1)) > 50:
            return None
    prep = _convert_abs_pipes_for_sympy(expr_str)
    loc = _build_sympy_locals(variables)
    try:
        parsed = parse_expr(
            prep,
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
# Strict Answer Classifier (`choice` | `number` | `fraction` | `expression` | `open`)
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
    r"(?i)(?:решите\s+уравнение|найдите\s+корень|найдите\s+корни|найдите\s+нули\s+функции|при\s+каком\s+значении)"
)


def _try_parse_number(s: str, prompt: str) -> tuple[bool, int | float | None]:
    """Parse a single finite number (handling Russian comma, thousands spaces, unambiguous unit suffix)."""
    work = _strip_outer_dollars(s).strip()
    work = work.replace("−", "-").replace("–", "-").replace("—", "-").replace("\xa0", " ").replace(r"\,", "")
    work = work.rstrip(".").strip()
    if not work:
        return False, None
    # Strip spaces inside thousands groups like `11 592` -> `11592` or `49 050` -> `49050`
    if re.fullmatch(r"[+-]?\d{1,3}(?: \d{3})+(?:,\d+)?", work):
        work = work.replace(" ", "")

    # Pure integer or decimal (Russian comma or ASCII dot)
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

    # Unambiguous trailing unit ONLY when prompt explicitly asks for a number/quantity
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
    # First normalize `34$\frac{2}{3}$` -> `34 \frac{2}{3}`
    work = re.sub(r"(\d)\s*\$([^$]+)\$", r"\1 \2", s.strip())
    work = _strip_outer_dollars(work).strip()
    work = work.replace("−", "-").replace("–", "-").replace("—", "-").replace("\xa0", " ").strip()
    work = work.rstrip(".").strip()
    if not work:
        return False, None

    # 1. Plain slash fraction `p/q`
    m_slash = re.fullmatch(r"([+-]?\d+)\s*/\s*([+-]?\d+)", work)
    if m_slash:
        p, q = int(m_slash.group(1)), int(m_slash.group(2))
        if q == 0:
            return False, None
        r = sp.Rational(p, q)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    # 2. Mixed slash fraction `1 2/3` or `-2 1/4`
    m_mixed_slash = re.fullmatch(r"([+-]?\d+)\s+(\d+)\s*/\s*(\d+)", work)
    if m_mixed_slash:
        whole_s, num_s, den_s = m_mixed_slash.group(1), m_mixed_slash.group(2), m_mixed_slash.group(3)
        whole, num, den = int(whole_s), int(num_s), int(den_s)
        if den == 0:
            return False, None
        sign = -1 if whole_s.startswith("-") else 1
        r = sp.Rational(sign * (abs(whole) * den + num), den)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    # 3. Pure LaTeX fraction `-\frac{13}{30}` or `\dfrac{2}{5}`
    m_lfrac = re.fullmatch(r"([+-]?)\s*\\(?:d|t)?frac\{\s*([+-]?\d+)\s*\}\{\s*([+-]?\d+)\s*\}", work)
    if m_lfrac:
        sign = -1 if m_lfrac.group(1) == "-" else 1
        p, q = sign * int(m_lfrac.group(2)), int(m_lfrac.group(3))
        if q == 0:
            return False, None
        r = sp.Rational(p, q)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    # 4. Mixed LaTeX fraction `1\frac{2}{3}` or `-5\frac{8}{9}`
    m_lmixed = re.fullmatch(
        r"([+-]?\d+)\s*\\(?:d|t)?frac\{\s*(\d+)\s*\}\{\s*(\d+)\s*\}",
        work,
    )
    if m_lmixed:
        whole_s = m_lmixed.group(1)
        whole, num, den = int(whole_s), int(m_lmixed.group(2)), int(m_lmixed.group(3))
        if den == 0:
            return False, None
        sign = -1 if whole_s.startswith("-") else 1
        r = sp.Rational(sign * (abs(whole) * den + num), den)
        return True, int(r.p) if r.q == 1 else f"{r.p}/{r.q}"

    return False, None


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
) -> tuple[str, str | int | float | None, list[str], sp.Expr | None]:
    """Strictly classify `raw_answer` into `(inferred_type, normalized_answer, variables, sympy_expr)`."""
    ans = (raw_answer or "").strip()

    # 1. Choice
    if isinstance(options, list) and 2 <= len(options) <= 10:
        clean_opts = [o.strip() for o in options if isinstance(o, str) and o.strip() and len(o.strip()) <= 300]
        if len(clean_opts) == len(options) and len(set(clean_opts)) == len(clean_opts):
            if ans in clean_opts:
                return "choice", ans, [], None

    if not ans:
        return "open", None, [], None

    # 2. Hard open disqualifiers (intervals, multi-roots, inequalities, sets, degrees, repeating decimals, prose)
    # Strip LaTeX spacing `\;` before checking for `;`
    ans_no_lspace = ans.replace(r"\;", " ").replace(r"\,", " ")
    if ";" in ans_no_lspace:
        return "open", ans, [], None
    if _OPEN_DISQUALIFIER_RE.search(ans):
        return "open", ans, [], None
    if _REPEATING_DECIMAL_RE.search(ans):
        return "open", ans, [], None
    # Intervals `[0; 1]`, `(0, 1)`, coordinate pairs `(-5, 10)`
    stripped_d = _strip_outer_dollars(ans)
    if re.search(r"[\[\]]", stripped_d) and not re.search(r"\\sqrt\[", stripped_d):
        return "open", ans, [], None

    # 3. Single-variable equation answer unwrapping (e.g. `x = -2` or `$a = 1/3$` for equation prompts ONLY)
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

    # 4. Number
    ok_num, num_val = _try_parse_number(work, prompt)
    if ok_num and num_val is not None:
        sym_val = sp.Integer(num_val) if isinstance(num_val, int) else sp.nsimplify(num_val, rational=False)
        return "number", num_val, [], sym_val

    # 5. Exact fraction / mixed number
    ok_frac, frac_val = _try_parse_fraction(work)
    if ok_frac and frac_val is not None:
        if isinstance(frac_val, int):
            return "number", frac_val, [], sp.Integer(frac_val)
        m_fr = FRACTION_RE.fullmatch(frac_val)
        if m_fr and int(m_fr.group(2)) != 0:
            return "fraction", frac_val, [], sp.Rational(int(m_fr.group(1)), int(m_fr.group(2)))

    # 6. Expression (strictly compatible with `src/math/expression.ts` AND SymPy-parseable)
    # Reject answers with `=` or `_` (subscripts not supported by expression.ts)
    if "=" in work or "_" in work:
        return "open", ans, [], None

    ok_ts, norm_expr, variables = parse_expression_ts_compat(work)
    if ok_ts and norm_expr:
        # Also verify SymPy parses it cleanly AND it has real-valued domain samples
        sym_expr = safe_sympy_parse(norm_expr, variables)
        if sym_expr is not None and _has_real_domain_samples(sym_expr, variables):
            # Reject single bare variable if raw_answer was prose or single-letter typo unless math context
            # (e.g. `a` is valid for "Упростите: 2a - a", fine!)
            return "expression", norm_expr, variables, sym_expr

    # 7. Default fallback -> open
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
    r"(?i)(?:решите\s+уравнение|найдите\s+корень\s+уравнения|найдите\s+нули\s+функции)"
)

_MIN_ROOT_HINT_RE = re.compile(r"(?i)меньший\s+из\s+корней|наименьший\s+корень")
_MAX_ROOT_HINT_RE = re.compile(r"(?i)больший\s+из\s+корней|наибольший\s+корень")


def _extract_math_segments(prompt: str) -> list[str]:
    """Extract inline/display `$...$` math segments from prompt."""
    segs: list[str] = []
    for m in re.finditer(r"\$\$([^$]+)\$\$|\$([^$\n]+)\$", prompt):
        seg = (m.group(1) or m.group(2) or "").strip()
        if seg:
            segs.append(seg)
    return segs


def _extract_substitutions(prompt: str) -> dict[sp.Symbol, sp.Expr]:
    """Extract `при $a = -2$, $b = 3$` or `при a = 2 и b = 5` substitutions from prompt."""
    m_pri = re.search(r"(?i)\bпри\s+(.+)$", prompt)
    if not m_pri:
        return {}
    tail = m_pri.group(1)
    # Strip `$` and split by `,`, `;`, `и`
    tail_clean = tail.replace("$", "").rstrip(".?!")
    subs: dict[sp.Symbol, sp.Expr] = {}
    for part in re.split(r"[,;]|\bи\b", tail_clean):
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
    """Extract the single expression/equation to verify from a self-contained prompt."""
    # Cut off `при ...` substitution suffix and `Если уравнение имеет...` suffix
    core = re.split(r"(?i)\bпри\s+|\bесли\s+уравнение\b|\bв\s+ответ\s+запишите\b", prompt, maxsplit=1)[0].strip()

    # If the prompt has `Instruction: <math expr>` where everything after the first `:` has no Cyrillic prose,
    # take the whole post-colon slice with `$` stripped so partially-wrapped OCR like `$(2786 + 886)$ : 8.` stays intact!
    if ":" in core:
        before_colon, after_colon = core.split(":", 1)
        # Ensure `:` is an instruction colon (preceded by Russian text), NOT a division operator!
        if re.search(r"[а-яА-ЯёЁ]{3,}\s*$", before_colon.strip()):
            cand = after_colon.strip().rstrip(".?!")
            # Skip if multiple separate equations/expressions joined by `;`
            if cand and ";" not in cand and not re.search(r"[а-яА-ЯёЁ]{2,}", cand):
                stripped = cand.replace("$$", "").replace("$", "").strip()
                if stripped:
                    return stripped

    segs = _extract_math_segments(core)
    if len(segs) == 1:
        # Guard against partially-wrapped expressions like `$(2786 + 886)$ : 8.`
        after_seg = re.sub(r"\$\$[^$]+\$\$|\$[^$\n]+\$", "", core, count=1)
        if re.search(r"(?:^|\s)[:+\-*/^]\s*\d", after_seg):
            return None
        return segs[0]
    return None


def _exprs_equivalent_sympy(a: sp.Expr, b: sp.Expr, variables: list[str]) -> bool | None:
    """Check whether two SymPy expressions are equivalent. Returns True, False, or None (inconclusive)."""
    try:
        diff = a - b
        # Guard against huge expansions
        if diff == 0:
            return True
        if not variables and not a.free_symbols and not b.free_symbols:
            try:
                va = complex(a.evalf(30))
                vb = complex(b.evalf(30))
                if abs(va.imag) < 1e-12 and abs(vb.imag) < 1e-12 and math.isfinite(va.real) and math.isfinite(vb.real):
                    scale = max(1.0, abs(va.real), abs(vb.real))
                    if abs(va.real - vb.real) <= 1e-9 * scale:
                        return True
                    return False
            except Exception:
                pass
            sim = sp.simplify(diff)
            if sim == 0:
                return True
            if sim.is_number and sim.is_zero is False:
                return False
            return None

        # Symbolic check for reasonable-size algebraic expressions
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

        # Deterministic numerical verification at irrational sample points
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


def verify_candidate_with_sympy(
    prompt: str,
    inferred_type: str,
    normalized_answer: str | int | float | None,
    variables: list[str],
    expected_sym: sp.Expr | None,
) -> tuple[str, str | None, str | None]:
    """Independently verify self-contained arithmetic, algebraic, or equation prompts with SymPy.

    Returns `(sympy_status, sympy_note, sympy_computed)`.
    """
    if inferred_type in ("open", "choice"):
        return "skipped", None, None

    if expected_sym is None:
        return "error", "Failed to parse normalized answer with SymPy", None

    # Default status for cleanly parsed non-auto-solvable answers (word problems, geometry, etc.)
    default_status = "parsed"

    # Skip prompts that clearly contain multi-sentence word problems or proofs
    if not prompt or len(prompt) > 400:
        return default_status, None, None

    # 1. Equation / Function-Zero Solving
    if _EQUATION_PROMPT_RE.search(prompt):
        raw_eq = _extract_primary_expression_from_prompt(prompt)
        if not raw_eq or "=" not in raw_eq or raw_eq.count("=") != 1:
            return default_status, None, None
        # Convert `:` to `/` for division in Russian school math ONLY if no ratios
        raw_eq_clean = raw_eq.replace(":", "/")
        lhs_s, rhs_s = raw_eq_clean.split("=", 1)

        # Handle `Найдите нули функции: y = -0.8x + 12` -> solve `-0.8x + 12 = 0`
        if re.search(r"(?i)нули\s+функции", prompt):
            if lhs_s.strip().lower() in ("y", "f(x)"):
                lhs_s, rhs_s = rhs_s, "0"

        ok_l, norm_l, vars_l = parse_expression_ts_compat(lhs_s)
        ok_r, norm_r, vars_r = parse_expression_ts_compat(rhs_s)
        if not (ok_l and ok_r):
            return default_status, None, None
        eq_vars = sorted(set(vars_l) | set(vars_r))
        if len(eq_vars) != 1:
            return default_status, None, None

        sym_l = safe_sympy_parse(norm_l, eq_vars)
        sym_r = safe_sympy_parse(norm_r, eq_vars)
        if sym_l is None or sym_r is None:
            return default_status, None, None

        var_sym = sp.Symbol(eq_vars[0], real=True)
        diff_eq = sym_l - sym_r
        # Restrict auto-solve to safe algebraic/simple equations (skip slow transcendental solvers)
        if diff_eq.has(sp.sin, sp.cos, sp.tan, sp.cot, sp.asin, sp.acos, sp.atan, sp.Abs):
            return default_status, None, None
        try:
            poly = sp.Poly(sp.together(diff_eq).as_numer_denom()[0], var_sym)
            if poly.degree() > 4:
                return default_status, None, None
        except Exception:
            # Allow simple linear radical / log / exp equations, skip complex ones
            if len(str(diff_eq)) > 100:
                return default_status, None, None

        try:
            sols = sp.solve(sp.Eq(sym_l, sym_r), var_sym)
        except Exception:
            return default_status, None, None

        real_sols: list[sp.Expr] = []
        for s in sols:
            try:
                c = complex(s.evalf())
                if abs(c.imag) < 1e-8 and math.isfinite(c.real):
                    # Verify root satisfies original equation (guards against extraneous radical/rational roots!)
                    check = complex((sym_l - sym_r).evalf(subs={var_sym: c.real}))
                    if abs(check.imag) < 1e-6 and abs(check.real) < 1e-5:
                        real_sols.append(s)
            except Exception:
                continue

        if not real_sols:
            return default_status, None, None

        # Choose target root if prompt asks for smaller/larger root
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
            # Multiple real roots, but answer only gave a single number — check if it's NOT even one of the roots!
            matches_any = any(_exprs_equivalent_sympy(r, expected_sym, []) is True for r in real_sols)
            computed_str = ", ".join(_format_sympy_val(r) for r in real_sols)
            if not matches_any:
                return (
                    "mismatch",
                    f"Equation roots [{computed_str}] do not include answer {normalized_answer}",
                    computed_str,
                )
            # If equation has multiple roots and prompt didn't ask for min/max, keep as parsed (or note incomplete)
            return default_status, f"Multiple roots [{computed_str}]; single root listed", computed_str
        return default_status, None, None

    # 2. Arithmetic / Numeric Evaluation (`Вычислите`, `Найдите значение выражения` with optional `при ...`)
    if _EVAL_PROMPT_RE.search(prompt):
        raw_expr = _extract_primary_expression_from_prompt(prompt)
        if not raw_expr or "=" in raw_expr:
            return default_status, None, None
        # Convert Russian division `:` to `/` ONLY when not a ratio word problem
        raw_expr_clean = raw_expr.replace(":", "/")
        ok_p, norm_p, vars_p = parse_expression_ts_compat(raw_expr_clean)
        if not ok_p:
            return default_status, None, None
        sym_p = safe_sympy_parse(norm_p, vars_p)
        if sym_p is None:
            return default_status, None, None

        subs = _extract_substitutions(prompt)
        if vars_p:
            # If variables exist, check whether all are substituted (numeric eval) or none (algebraic simplify)
            if subs and all(sp.Symbol(v, real=True) in subs for v in vars_p):
                sym_eval = sym_p.subs(subs)
                eq_res = _exprs_equivalent_sympy(sym_eval, expected_sym, [])
                computed_str = _format_sympy_val(sym_eval)
                if eq_res is True:
                    return "verified", None, computed_str
                if eq_res is False:
                    return (
                        "mismatch",
                        f"Evaluated value {computed_str} != answer {normalized_answer}",
                        computed_str,
                    )
            elif not subs and set(vars_p) == set(variables):
                # `Выполните действия: (a+b)^2` -> algebraic equivalence check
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
            # Pure numeric arithmetic expression!
            eq_res = _exprs_equivalent_sympy(sym_p, expected_sym, [])
            computed_str = _format_sympy_val(sym_p)
            if eq_res is True:
                return "verified", None, computed_str
            if eq_res is False:
                return (
                    "mismatch",
                    f"Computed {computed_str} != answer {normalized_answer}",
                    computed_str,
                )
        return default_status, None, None

    # 3. Algebraic Simplification / Factoring / Expansion
    if _SIMPLIFY_PROMPT_RE.search(prompt):
        raw_expr = _extract_primary_expression_from_prompt(prompt)
        if not raw_expr or "=" in raw_expr:
            return default_status, None, None
        raw_expr_clean = raw_expr.replace(":", "/")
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

    inferred_type, norm_ans, variables, sym_expr = classify_answer(raw_answer, prompt, options)
    sympy_status, sympy_note, sympy_computed = verify_candidate_with_sympy(
        prompt, inferred_type, norm_ans, variables, sym_expr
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
