"""Deterministic converter from sdamgia Russian verbal math alt strings to KaTeX LaTeX."""

from __future__ import annotations

import re

# Verbal math phrases that indicate unconverted sdamgia MathML speech output.
UNCONVERTED_VERBAL_RE = re.compile(
    r"(?i)"
    r"конец\s+дроби|"
    r"числитель\s*:|"
    r"знаменатель\s*:|"
    r"дробь\s*:|"
    r"целая\s+часть\s*:|"
    r"дробная\s+часть\s*:|"
    r"(?:левая|правая)\s+(?:круглая|квадратная|фигурная)\s+скобка|"
    r"(?:начало|конец)\s+аргумента|"
    r"(?:система|совокупность)\s+выражений|"
    r"конец\s+(?:системы|совокупности|модуля|степени|корня)|"
    r"новая\s+строка|"
    r"логарифм\s+по\s+основанию|"
    r"корень\s+(?:\d+-?й\s+степени\s+)?из|"
    r"кубический\s+корень\s+из|"
    r"\bв\s+(?:квадрате|кубе|степени)\b|"
    r"\bумножить\s+на\b|"
    r"\b(?:раз)?делить\s+на\b|"
    r"\bравносильно\b|"
    r"\[\[tex\s*:",
)

# Standalone Russian words permitted inside \text{...} or units during conversion.
_UNIT_WORDS = (
    "см", "мм", "дм", "км", "кг", "мг", "мин", "сек", "руб", "тыс", "млн", "млрд",
    "га", "дж", "квт", "вт", "кпа", "па", "моль", "рад", "об", "шт", "дет", "раз",
    "м", "г", "т", "л", "ч", "с", "р", "ц",
)

_SUBSCRIPT_CYR_RE = re.compile(r"_([а-яА-ЯёЁ][а-яА-ЯёЁ0-9.\-]*)")
_SUBSCRIPT_LATIN_MULTI_RE = re.compile(r"_([A-Za-z0-9]{2,})")

_SVG_ALT_RE = re.compile(r"!\[([^\]]*)\]\((?:images/)?[^)\s]+\.svg\)")
_TEX_PLACEHOLDER_RE = re.compile(r"\[\[tex:\s*(.*?)\s*\]\]", re.S)


def has_unconverted_verbal_math(text: str) -> bool:
    """Return True if text still contains unconverted sdamgia verbal math markers."""
    if not text:
        return False
    return bool(UNCONVERTED_VERBAL_RE.search(text))


def _has_balanced_braces(s: str) -> bool:
    depth = 0
    i = 0
    while i < len(s):
        ch = s[i]
        if ch == "\\" and i + 1 < len(s):
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                return False
        i += 1
    return depth == 0


def _read_balanced_parens(s: str, start: int) -> tuple[str, int] | None:
    if start >= len(s) or s[start] != "(":
        return None
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "(":
            depth += 1
        elif s[i] == ")":
            depth -= 1
            if depth == 0:
                return s[start + 1 : i], i + 1
    return None


def _read_balanced_braces(s: str, start: int) -> tuple[str, int] | None:
    if start >= len(s) or s[start] != "{":
        return None
    depth = 0
    i = start
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s):
            i += 2
            continue
        if s[i] == "{":
            depth += 1
        elif s[i] == "}":
            depth -= 1
            if depth == 0:
                return s[start + 1 : i], i + 1
        i += 1
    return None


def _replace_systems(text: str) -> str:
    """Convert `система выражений ... конец системы` and `совокупность выражений ... конец совокупности`."""
    pattern = re.compile(
        r"(?i)(система|совокупность)\s+выражений\s+(.*?)\s+конец\s+(?:системы|совокупности)",
        re.S,
    )
    # Process innermost first by repeating until fixed point (max 10 passes)
    out = text
    for _ in range(10):
        # Match innermost (one that does not contain another start marker inside)
        m = re.search(
            r"(?i)(система|совокупность)\s+выражений\s+((?:(?!(?:система|совокупность)\s+выражений).)*?)\s+конец\s+(?:системы|совокупности)",
            out,
            re.S,
        )
        if not m:
            break
        kind = m.group(1).lower()
        body = m.group(2).strip()
        # Split rows on `новая строка`
        raw_rows = re.split(r"(?i)\bновая\s+строка\b", body)
        rows: list[str] = []
        for r in raw_rows:
            r_clean = r.strip().rstrip(",;").strip()
            if r_clean:
                rows.append(_convert_core(r_clean))
        joined = r" \\ ".join(rows)
        if kind == "система":
            repl = rf"\begin{{cases}} {joined} \end{{cases}}"
        else:
            repl = rf"\left[\begin{{aligned}} {joined} \end{{aligned}}\right."
        out = out[: m.start()] + " " + repl + " " + out[m.end() :]
    return out


def _replace_roots_arg(text: str) -> str:
    """Convert nested `корень [N-й степени] из: начало аргумента: ... конец аргумента`."""
    out = text
    start_re = re.compile(
        r"(?i)(кубический\s+корень\s+из|корень\s+(\d+)(?:-?й)?\s+степени\s+из|корень\s+из)\s*:\s*начало\s+аргумента\s*:"
    )
    open_arg_re = re.compile(r"(?i)начало\s+аргумента\s*:")
    close_arg_re = re.compile(r"(?i)конец\s+аргумента")

    for _ in range(30):
        m = start_re.search(out)
        if not m:
            break
        head = m.group(1).lower()
        deg = m.group(2)
        if head.startswith("кубический"):
            deg = "3"
        # Scan forward for balanced `начало аргумента:` / `конец аргумента`
        pos = m.end()
        depth = 1
        end_match = None
        while pos < len(out):
            mo = open_arg_re.search(out, pos)
            mc = close_arg_re.search(out, pos)
            if not mc:
                break
            if mo and mo.start() < mc.start():
                depth += 1
                pos = mo.end()
            else:
                depth -= 1
                if depth == 0:
                    end_match = mc
                    break
                pos = mc.end()
        if not end_match:
            break
        inner = out[m.end() : end_match.start()].strip()
        inner_tex = _convert_core(inner)
        if deg:
            repl = rf"\sqrt[{deg}]{{{inner_tex}}}"
        else:
            repl = rf"\sqrt{{{inner_tex}}}"
        out = out[: m.start()] + " " + repl + " " + out[end_match.end() :]
    return out


def _replace_mixed_fractions(text: str) -> str:
    """Convert `целая часть: W, дробная часть: числитель: N, знаменатель: D [конец дроби]`."""
    # Note: in sdamgia alt text, mixed fractions often omit `конец дроби`.
    # The denominator ends before an operator, closing paren, `конец дроби`, or end of string.
    pat = re.compile(
        r"(?i)целая\s+часть\s*:\s*([^,;]+?)\s*,\s*дробная\s+часть\s*:\s*числитель\s*:\s*([^,;]+?)\s*,\s*знаменатель\s*:\s*"
        r"([^\s,;:=+<>()]+(?:\s*(?:конец\s+дроби))?)"
    )

    def _sub(m: re.Match[str]) -> str:
        whole = _convert_core(m.group(1).strip())
        num = _convert_core(m.group(2).strip())
        den_raw = re.sub(r"(?i)\s*конец\s+дроби\s*$", "", m.group(3)).strip()
        den_raw = den_raw.rstrip(".,;")
        den = _convert_core(den_raw)
        return rf" {whole}\frac{{{num}}}{{{den}}} "

    return pat.sub(_sub, text)


def _replace_fractions(text: str) -> str:
    """Convert nested `дробь: числитель: N, знаменатель: D конец дроби` (including empty-denom glitch)."""
    # First fix the sdamgia glitch: `знаменатель: конец дроби <token>` -> `знаменатель: <token> конец дроби`
    out = re.sub(
        r"(?i)(знаменатель\s*:)\s*конец\s+дроби\s+([0-9]+(?:[.,][0-9]+)?|[a-zA-Z])",
        r"\1 \2 конец дроби",
        text,
    )

    open_re = re.compile(r"(?i)дробь\s*:\s*числитель\s*:")
    close_re = re.compile(r"(?i)конец\s+дроби")
    delim_re = re.compile(r"(?i),?\s*знаменатель\s*:")

    for _ in range(60):
        # Find the LAST (innermost) open_re before its matching close_re
        opens = list(open_re.finditer(out))
        if not opens:
            break
        replaced = False
        for m_open in reversed(opens):
            m_close = close_re.search(out, m_open.end())
            if not m_close:
                continue
            inner = out[m_open.end() : m_close.start()]
            # Ensure no nested `дробь: числитель:` inside `inner`
            if open_re.search(inner):
                continue
            m_delim = delim_re.search(inner)
            if not m_delim:
                continue
            num_raw = inner[: m_delim.start()].strip().rstrip(",")
            den_raw = inner[m_delim.end() :].strip()
            num_tex = _convert_core(num_raw)
            den_tex = _convert_core(den_raw)
            repl = rf"\frac{{{num_tex}}}{{{den_tex}}}"
            out = out[: m_open.start()] + " " + repl + " " + out[m_close.end() :]
            replaced = True
            break
        if not replaced:
            break
    return out


def _replace_powers(text: str) -> str:
    """Convert `в степени: начало аргумента: ...`, `в степени (...)`, `в степени <atom>`, `в квадрате`, `в кубе`."""
    out = text
    # 1. `в степени: начало аргумента: ... конец аргумента`
    start_re = re.compile(r"(?i)\bв\s+степени\s*:\s*начало\s+аргумента\s*:")
    close_re = re.compile(r"(?i)конец\s+аргумента")
    for _ in range(20):
        m = start_re.search(out)
        if not m:
            break
        mc = close_re.search(out, m.end())
        if not mc:
            break
        inner = _convert_core(out[m.end() : mc.start()].strip())
        out = out[: m.start()] + f"^{{{inner}}}" + out[mc.end() :]

    # 2. `в квадрате` and `в кубе`
    out = re.sub(r"(?i)\s*\bв\s+квадрате\b", "^{2}", out)
    out = re.sub(r"(?i)\s*\bв\s+кубе\b", "^{3}", out)

    # 3. `в степени (...)` with balanced parens
    pow_paren_re = re.compile(r"(?i)\s*\bв\s+степени\s*\(")
    for _ in range(30):
        m = pow_paren_re.search(out)
        if not m:
            break
        res = _read_balanced_parens(out, m.end() - 1)
        if not res:
            break
        inner, end_idx = res
        inner_clean = inner.strip()
        out = out[: m.start()] + f"^{{{inner_clean}}}" + out[end_idx:]

    # 4. `в степени <atom>` (e.g. `в степени 7`, `в степени -2`, `в степени x`, `в степени \frac{1}{2}`)
    def _pow_atom_repl(m: re.Match[str]) -> str:
        exp = m.group(1).strip()
        return f"^{{{exp}}}"

    out = re.sub(
        r"(?i)\s*\bв\s+степени\s+(-?\s*(?:\\frac\{[^{}]*\}\{[^{}]*\}|[0-9]+(?:[.,][0-9]+)?|[a-zA-Z]))",
        _pow_atom_repl,
        out,
    )
    return out


def _replace_simple_roots(text: str) -> str:
    """Convert `корень из <atom>` (without `начало аргумента`)."""
    out = re.sub(
        r"(?i)\bкубический\s+корень\s+из\s+(\\frac\{[^{}]*\}\{[^{}]*\}|\([^()]*\)|[0-9]+(?:[.,][0-9]+)?|[a-zA-Z])",
        lambda m: rf"\sqrt[3]{{{m.group(1).strip('()')}}}",
        text,
    )
    out = re.sub(
        r"(?i)\bкорень\s+(\d+)(?:-?й)?\s+степени\s+из\s+(\\frac\{[^{}]*\}\{[^{}]*\}|\([^()]*\)|[0-9]+(?:[.,][0-9]+)?|[a-zA-Z])",
        lambda m: rf"\sqrt[{m.group(1)}]{{{m.group(2).strip('()')}}}",
        out,
    )
    out = re.sub(
        r"(?i)\bкорень\s+из\s+(\\frac\{[^{}]*\}\{[^{}]*\}|\([^()]*\)|[0-9]+(?:[.,][0-9]+)?|[a-zA-Z](?:_[A-Za-z0-9]+)?)",
        lambda m: rf"\sqrt{{{m.group(1)}}}",
        out,
    )
    return out


def _replace_undersets(text: str) -> str:
    """Clean sdamgia `\\underset <cond> \\mathop равносильно` -> `\\iff` (preserving condition when simple)."""
    # Replace `\underset <cond> \mathop равносильно` or `\mathop равносильно`
    out = re.sub(r"\\mathop\s+равносильно", r" \\iff ", text)
    # Handle `\underset<cond>\iff` or `\underset <cond> \iff`
    out = re.sub(
        r"\\underset\s*([^\s\\][^\\]*?)\s*\\iff",
        lambda m: rf" \xLeftrightarrow{{{_convert_core(m.group(1).strip())}}} "
        if len(m.group(1).strip()) <= 30
        else r" \iff ",
        out,
    )
    return out


def _convert_core(text: str) -> str:
    """Core conversion pipeline for a single verbal math string."""
    s = text.replace("\xa0", " ").replace("\u2009", " ").strip()
    if not s:
        return ""

    # Normalize `\thinspace` between digits: `40 \thinspace 000` -> `40\,000`
    s = re.sub(r"\s*\\thinspace\s*", r"\\,", s)

    # Fix Cyrillic 'ц елая часть' typo seen in OCR/alt occasionally
    s = re.sub(r"(?i)\bц\s+елая\s+часть\s*:", "целая часть:", s)

    # 1. Systems & collections first (they split rows)
    s = _replace_systems(s)

    # 2. Mixed fractions (`целая часть: ..., дробная часть: ...`)
    s = _replace_mixed_fractions(s)

    # 3. Nested fractions (`дробь: числитель: ..., знаменатель: ... конец дроби`)
    s = _replace_fractions(s)

    # 4. Nested roots (`корень из: начало аргумента: ... конец аргумента`)
    s = _replace_roots_arg(s)

    # 5. Undersets / `\mathop равносильно`
    s = _replace_undersets(s)

    # 6. Brackets (before powers so `в степени (...)` works!)
    s = re.sub(r"(?i)\bлевая\s+круглая\s+скобка\b", "(", s)
    s = re.sub(r"(?i)\bправая\s+круглая\s+скобка\b", ")", s)
    s = re.sub(r"(?i)\bлевая\s+квадратная\s+скобка\b", "[", s)
    s = re.sub(r"(?i)\bправая\s+квадратная\s+скобка\b", "]", s)
    s = re.sub(r"(?i)\bлевая\s+фигурная\s+скобка\b", r"\\{", s)
    s = re.sub(r"(?i)\bправая\s+фигурная\s+скобка\b", r"\\}", s)
    s = re.sub(
        r"(?i)\bмодуль\s*:\s*начало\s+аргумента\s*:(.*?)\s*конец\s+аргумента",
        lambda m: f"|{_convert_core(m.group(1).strip())}|",
        s,
    )
    s = re.sub(
        r"(?i)\bмодуль\s+(.*?)\s+конец\s+модуля",
        lambda m: f"|{_convert_core(m.group(1).strip())}|",
        s,
    )

    # 7. Operators & relations (before powers so `в степени минус 2` becomes `в степени -2`? Better: convert `плюс`/`минус` inside parens first)
    s = re.sub(r"(?i)\bплюс\s*[-–]?\s*минус\b", r" \\pm ", s)
    s = re.sub(r"(?i)\bминус\s*[-–]?\s*плюс\b", r" \\mp ", s)
    s = re.sub(r"(?i)\bбольше\s+или\s+равно\b", r" \\ge ", s)
    s = re.sub(r"(?i)\bменьше\s+или\s+равно\b", r" \\le ", s)
    s = re.sub(r"(?i)\bне\s+равно\b", r" \\neq ", s)
    s = re.sub(r"(?i)\bприблизительно\s+равно\b|\bпримерно\s+равно\b", r" \\approx ", s)
    s = re.sub(r"(?i)\bбольше\b", " > ", s)
    s = re.sub(r"(?i)\bменьше\b", " < ", s)
    s = re.sub(r"(?i)\bравносильно\b", r" \\iff ", s)
    s = re.sub(r"(?i)\bне\s+принадлежит\b", r" \\notin ", s)
    s = re.sub(r"(?i)\bпринадлежит\b", r" \\in ", s)
    s = re.sub(r"(?i)\bумножить\s+на\b", r" \\cdot ", s)
    s = re.sub(r"(?i)\b(?:раз)?делить\s+на\b", " : ", s)
    s = re.sub(r"(?i)\bплюс\s+бесконечность\b", r"+\\infty", s)
    s = re.sub(r"(?i)\bминус\s+бесконечность\b", r"-\\infty", s)
    s = re.sub(r"(?i)\bбесконечность\b", r"\\infty", s)
    s = re.sub(r"(?i)\bпустое\s+множество\b", r"\\varnothing", s)
    s = re.sub(r"(?i)\bобъединение\b", r" \\cup ", s)
    s = re.sub(r"(?i)\bпересечение\b", r" \\cap ", s)
    s = re.sub(r"(?i)\bплюс\b", " + ", s)
    s = re.sub(r"(?i)\bминус\b", " - ", s)

    # 8. Logarithms (after powers or handle parenthesized bases too; run again after powers)
    s = re.sub(
        r"(?i)\bлогарифм\s+по\s+основанию\s+(\\frac\{[^{}]*\}\{[^{}]*\}|[0-9]+(?:[.,][0-9]+)?|[a-zA-Z])\b",
        lambda m: rf" \log_{{{m.group(1)}}} ",
        s,
    )
    s = re.sub(r"(?i)\bдесятичный\s+логарифм\b", r" \\lg ", s)
    s = re.sub(r"(?i)\bнатуральный\s+логарифм\b", r" \\ln ", s)

    # 9. Trig & Greek
    s = re.sub(r"(?i)\bарксинус\b", r" \\arcsin ", s)
    s = re.sub(r"(?i)\bарккосинус\b", r" \\arccos ", s)
    s = re.sub(r"(?i)\bарктангенс\b", r" \\operatorname{arctg} ", s)
    s = re.sub(r"(?i)\bарккотангенс\b", r" \\operatorname{arcctg} ", s)
    s = re.sub(r"(?i)\bсинус\b", r" \\sin ", s)
    s = re.sub(r"(?i)\bкосинус\b", r" \\cos ", s)
    s = re.sub(r"(?i)\bкотангенс\b", r" \\operatorname{ctg} ", s)
    s = re.sub(r"(?i)\bтангенс\b", r" \\operatorname{tg} ", s)
    s = re.sub(r"(?i)\bальфа\b", r" \\alpha ", s)
    s = re.sub(r"(?i)\bбета\b", r" \\beta ", s)
    s = re.sub(r"(?i)\bгамма\b", r" \\gamma ", s)
    s = re.sub(r"(?i)\bдельта\b", r" \\Delta ", s)
    s = re.sub(r"(?i)\bфи\b", r" \\varphi ", s)
    s = re.sub(r"(?i)\bомега\b", r" \\omega ", s)
    s = re.sub(r"(?i)\bлямбда\b", r" \\lambda ", s)
    s = re.sub(r"(?<![а-яА-ЯёЁA-Za-z])[Пп]и(?![а-яА-ЯёЁA-Za-z])", r" \\pi ", s)
    s = re.sub(r"(?i)\bугол\b", r" \\angle ", s)

    # 10. Degrees (`180 градусов` -> `180^{\circ}`, `36,8 градусовC` -> `36,8^{\circ}\text{C}`)
    s = re.sub(r"(?i)\s*\bградус(?:а|ов)?(?=[CС](?![а-яА-ЯёЁA-Za-z])|\b)", r"^{\\circ}", s)

    # 11. Simple roots (`корень из x`) & powers (`в квадрате`, `в кубе`, `в степени ...`)
    s = _replace_simple_roots(s)
    s = _replace_powers(s)

    # 11b. Parenthesized logarithm base (e.g. `логарифм по основанию (2^{2}) x`)
    log_paren_re = re.compile(r"(?i)\bлогарифм\s+по\s+основанию\s*\(")
    for _ in range(15):
        m = log_paren_re.search(s)
        if not m:
            break
        res = _read_balanced_parens(s, m.end() - 1)
        if not res:
            break
        inner, end_idx = res
        s = s[: m.start()] + rf" \log_{{{inner.strip()}}} " + s[end_idx:]

    # 12. Fix `\log _53` -> `\log_{5} 3` (TeX single-char subscript rule!), concatenated sdamgia TeX cmds,
    # and Russian/multi-char subscripts
    s = re.sub(r"\\log\s*_([0-9a-zA-Z])", r"\\log_{\1} ", s)
    s = re.sub(r"\\overrightarrow([A-Za-z]{1,4})\b", r"\\overrightarrow{\1}", s)
    s = re.sub(r"\\vec([a-zA-Z])\b", r"\\vec{\1}", s)
    s = re.sub(r"\\overline([A-Za-z0-9]{1,3})\b", r"\\overline{\1}", s)
    s = re.sub(r"\\mathrm(const)\b", r"\\mathrm{\1}", s)
    s = re.sub(r"\\(d|t)?frac([a-zA-Z0-9])([a-zA-Z0-9])\b", r"\\\1frac{\2}{\3}", s)
    s = re.sub(r"\\anlge\b", r"\\angle", s)
    s = re.sub(r"\\beginmatrix\b", r"\\begin{matrix}", s)
    s = re.sub(r"\\endmatrix\b", r"\\end{matrix}", s)
    s = _SUBSCRIPT_CYR_RE.sub(lambda m: rf"_{{\text{{{m.group(1)}}}}}", s)
    s = _SUBSCRIPT_LATIN_MULTI_RE.sub(lambda m: rf"_{{{m.group(1)}}}", s)

    # 13. Normalize whitespace cleanly
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"\(\s+", "(", s)
    s = re.sub(r"\s+\)", ")", s)
    s = re.sub(r"\[\s+", "[", s)
    s = re.sub(r"\s+\]", "]", s)
    s = re.sub(r"\s+,", ",", s)
    s = re.sub(r"\s+;", ";", s)
    # Fix unary minus spacing after `=` or `(` or at start: `= - 500` -> `= -500`
    s = re.sub(r"(^|[=(\[;,<>])\s*-\s+", r"\1 -", s).strip()
    return s


def _wrap_units_and_connectors(s: str) -> str:
    """Wrap Russian units and short math connectors in `\\text{...}` once at top level (avoiding double-wrapping)."""
    # Protect existing `\text{...}` spans using placeholders
    protected: list[str] = []

    def _stash(m: re.Match[str]) -> str:
        protected.append(m.group(0))
        return f"\x00TXT{len(protected) - 1}\x00"

    work = re.sub(r"\\text\{[^{}]*\}", _stash, s)

    unit_alt = "|".join(sorted(_UNIT_WORDS, key=len, reverse=True))
    work = re.sub(
        rf"(?i)(\d)\s*({unit_alt})(?![а-яА-ЯёЁA-Za-z])",
        lambda m: rf"{m.group(1)}\,\text{{{m.group(2)}}}",
        work,
    )
    # Re-stash newly created `\text{...}`
    work = re.sub(r"\\text\{[^{}]*\}", _stash, work)

    multi_units = "|".join(sorted([u for u in _UNIT_WORDS if len(u) >= 2], key=len, reverse=True))
    work = re.sub(
        rf"(?i)(?<![а-яА-ЯёЁA-Za-z\\])({multi_units})(?![а-яА-ЯёЁA-Za-z])",
        lambda m: rf"\text{{{m.group(1)}}}",
        work,
    )
    work = re.sub(r"\\text\{[^{}]*\}", _stash, work)

    for conn in ("или", "при", "где", "и"):
        work = re.sub(
            rf"(?<![а-яА-ЯёЁ\\])\b{conn}\b(?![а-яА-ЯёЁ])",
            rf" \\text{{ {conn} }} ",
            work,
        )

    for idx, val in enumerate(protected):
        work = work.replace(f"\x00TXT{idx}\x00", val)
    return re.sub(r"\s+", " ", work).strip()


def verbal_to_latex(alt: str) -> tuple[str, bool]:
    """Convert a sdamgia verbal math alt string into `(latex_without_dollars, fully_converted)`.

    Trailing sentence punctuation (`.` or `,` or `;`) is stripped from the returned LaTeX.
    """
    raw = (alt or "").strip()
    if not raw:
        return "", False

    # Strip trailing sentence punctuation before conversion
    core = raw.rstrip()
    if core.endswith(".") and not core.endswith("..."):
        core = core[:-1].rstrip()
    if core.endswith(","):
        core = core[:-1].rstrip()

    converted = _convert_core(core)
    if not converted:
        return "", False
    converted = _wrap_units_and_connectors(converted)

    # Verify conversion cleanliness:
    # 1. No leftover verbal math markers
    if has_unconverted_verbal_math(converted):
        return converted, False
    # 2. Balanced braces
    if not _has_balanced_braces(converted):
        return converted, False
    # 3. Check for stray unconverted Cyrillic words outside `\text{...}`
    without_text = re.sub(r"\\text\{[^{}]*\}", "", converted)
    if re.search(r"[а-яА-ЯёЁ]{2,}", without_text):
        return converted, False

    return converted, True


def convert_sdamgia_text(text: str) -> tuple[str, bool]:
    """Replace sdamgia SVG image alts and `[[tex: ...]]` placeholders with `$...$` KaTeX.

    Returns `(converted_text, needs_llm_math_cleanup)`.
    """
    if not text:
        return "", False

    needs_cleanup = False

    def _replace_match(raw_alt: str) -> str:
        nonlocal needs_cleanup
        alt = raw_alt.strip()
        if not alt:
            needs_cleanup = True
            return ""
        # Extract trailing sentence punctuation to place outside `$...$`
        trailing = ""
        m_trail = re.search(r"([.,;?!]+)$", alt)
        if m_trail and not alt.endswith("..."):
            trailing = m_trail.group(1)
            alt_body = alt[: m_trail.start()].strip()
        else:
            alt_body = alt

        latex, ok = verbal_to_latex(alt_body)
        if not ok or not latex:
            needs_cleanup = True
            if latex:
                return f"${latex}${trailing}"
            return f"{raw_alt}"
        return f"${latex}${trailing}"

    out = _SVG_ALT_RE.sub(lambda m: _replace_match(m.group(1)), text)
    out = _TEX_PLACEHOLDER_RE.sub(lambda m: _replace_match(m.group(1)), out)

    if has_unconverted_verbal_math(out):
        needs_cleanup = True

    # Clean redundant spaces before punctuation
    out = re.sub(r"\s+([.,;:])", r"\1", out)
    out = re.sub(r"[ \t]{2,}", " ", out)
    return out.strip(), needs_cleanup
