"""Извлечение текста и формул OMML (<m:oMath>) из DOCX в Markdown + LaTeX.

Использует только стандартный zipfile и lxml (без дополнительных pip-зависимостей).
"""

from __future__ import annotations

import io
import re
import zipfile
from pathlib import Path
from typing import Any

from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"

W = f"{{{W_NS}}}"
M = f"{{{M_NS}}}"

# Часто встречающиеся Unicode-символы внутри Word OMML -> чистый LaTeX.
UNICODE_MATH_MAP: dict[str, str] = {
    "\u2212": "-",  # MINUS SIGN
    "\u2013": "-",  # EN DASH inside formula
    "\u2014": "-",  # EM DASH inside formula
    "\u00d7": r"\times",
    "\u00b7": r"\cdot",
    "\u22c5": r"\cdot",
    "\u2219": r"\cdot",
    "\u00f7": r"\div",
    "\u00b1": r"\pm",
    "\u2213": r"\mp",
    "\u2264": r"\le",
    "\u2265": r"\ge",
    "\u2260": r"\ne",
    "\u2248": r"\approx",
    "\u2261": r"\equiv",
    "\u221e": r"\infty",
    "\u00b0": r"^\circ",
    "\u2220": r"\angle",
    "\u2221": r"\measuredangle",
    "\u25b3": r"\triangle",
    "\u22a5": r"\perp",
    "\u2225": r"\parallel",
    "\u2208": r"\in",
    "\u2209": r"\notin",
    "\u2282": r"\subset",
    "\u2286": r"\subseteq",
    "\u222a": r"\cup",
    "\u2229": r"\cap",
    "\u2205": r"\varnothing",
    "\u21d2": r"\Rightarrow",
    "\u21d4": r"\Leftrightarrow",
    "\u2192": r"\to",
    "\u2190": r"\leftarrow",
    "\u2194": r"\leftrightarrow",
    "\u221a": r"\sqrt",
    "\u2026": r"\ldots",
    "\u22ef": r"\cdots",
    "\u2032": "'",
    "\u2033": "''",
    "\u223c": r"\sim",
    "\u2245": r"\cong",
    "\u2200": r"\forall",
    "\u2203": r"\exists",
    # Греческие строчные
    "\u03b1": r"\alpha",
    "\u03b2": r"\beta",
    "\u03b3": r"\gamma",
    "\u03b4": r"\delta",
    "\u03b5": r"\varepsilon",
    "\u03f5": r"\epsilon",
    "\u03b6": r"\zeta",
    "\u03b7": r"\eta",
    "\u03b8": r"\theta",
    "\u03b9": r"\iota",
    "\u03ba": r"\kappa",
    "\u03bb": r"\lambda",
    "\u03bc": r"\mu",
    "\u03bd": r"\nu",
    "\u03be": r"\xi",
    "\u03c0": r"\pi",
    "\u03c1": r"\rho",
    "\u03c3": r"\sigma",
    "\u03c4": r"\tau",
    "\u03c5": r"\upsilon",
    "\u03c6": r"\varphi",
    "\u03d5": r"\phi",
    "\u03c7": r"\chi",
    "\u03c8": r"\psi",
    "\u03c9": r"\omega",
    # Греческие прописные
    "\u0393": r"\Gamma",
    "\u0394": r"\Delta",
    "\u0398": r"\Theta",
    "\u039b": r"\Lambda",
    "\u039e": r"\Xi",
    "\u03a0": r"\Pi",
    "\u03a3": r"\Sigma",
    "\u03a6": r"\Phi",
    "\u03a8": r"\Psi",
    "\u03a9": r"\Omega",
    # Операторы
    "\u2211": r"\sum",
    "\u220f": r"\prod",
    "\u222b": r"\int",
    "\u222c": r"\iint",
    "\u222e": r"\oint",
    "\u22c3": r"\bigcup",
    "\u22c2": r"\bigcap",
}

BUILTIN_FUNCS = {
    "sin", "cos", "tan", "cot", "sec", "csc",
    "arcsin", "arccos", "arctan",
    "sinh", "cosh", "tanh", "coth",
    "ln", "log", "exp", "lim", "max", "min", "sup", "inf", "det", "gcd", "arg", "deg", "dim",
}

OPERATORNAME_FUNCS = {"tg", "ctg", "lg", "arctg", "arcctg", "sh", "ch", "th", "cth"}

# Символы для <w:sym w:font="Symbol" w:char="..."/>
SYMBOL_FONT_MAP: dict[str, str] = {
    "F0B0": "°",
    "00B0": "°",
    "F0D0": "∠",
    "F044": "Δ",
    "F070": "π",
    "F061": "α",
    "F062": "β",
    "F067": "γ",
    "F0B1": "±",
    "F0A3": "≤",
    "F0B3": "≥",
    "F0B9": "≠",
    "F0BB": "≈",
    "F0B4": "×",
    "F0D7": "·",
    "F02D": "−",
    "F0D6": "√",
    "F0A5": "∞",
    "F05E": "⊥",
}


def _local(tag: Any) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.split("}", 1)[1] if "}" in tag else tag


def _attr_val(el: etree._Element | None, default: str = "") -> str:
    if el is None:
        return default
    val = el.get(f"{M}val")
    if val is None:
        val = el.get(f"{W}val")
    if val is None:
        val = el.get("val")
    return default if val is None else val


def _join_latex(parts: list[str]) -> str:
    """Склеивает фрагменты LaTeX, вставляя пробел после \\command перед буквой."""
    out = ""
    for part in parts:
        if not part:
            continue
        if out and re.search(r"\\[A-Za-z]+$", out) and re.match(r"^[A-Za-z]", part):
            out += " " + part
        else:
            out += part
    return out


def _escape_math_text(text: str) -> str:
    text = text.replace("\u00a0", " ").replace("\u2009", " ").replace("\u202f", " ").replace("\u00ad", "")
    parts: list[str] = []
    for ch in text:
        mapped = UNICODE_MATH_MAP.get(ch)
        if mapped is not None:
            parts.append(mapped)
        elif ch == "%":
            parts.append(r"\%")
        else:
            parts.append(ch)
    return _join_latex(parts)


def _wrap_script_base(base: str) -> str:
    base = base.strip()
    if not base:
        return ""
    if len(base) == 1 or re.fullmatch(r"\\[A-Za-z]+", base):
        return base
    if base.startswith("{") and base.endswith("}"):
        return base
    return "{" + base + "}"


def _wrap_braces(content: str) -> str:
    return "{" + content.strip() + "}"


def _convert_children(el: etree._Element) -> str:
    parts = [_convert_node(child) for child in el]
    return _join_latex(parts)


def _format_delim(ch: str, side: str) -> str:
    if ch == "":
        return "."
    if ch in ("{", "}"):
        return "\\" + ch
    if ch == "\u2016" or ch == "‖":
        return r"\|"
    if ch == "⟨" or ch == "\u27e8":
        return r"\langle"
    if ch == "⟩" or ch == "\u27e9":
        return r"\rangle"
    if ch == "⌊" or ch == "\u230a":
        return r"\lfloor"
    if ch == "⌋" or ch == "\u230b":
        return r"\rfloor"
    if ch == "⌈" or ch == "\u2308":
        return r"\lceil"
    if ch == "⌉" or ch == "\u2309":
        return r"\rceil"
    return ch


def _convert_delim(el: etree._Element) -> str:
    dpr = el.find(f"{M}dPr")
    beg = _attr_val(dpr.find(f"{M}begChr") if dpr is not None else None, "(")
    end = _attr_val(dpr.find(f"{M}endChr") if dpr is not None else None, ")")
    sep = _attr_val(dpr.find(f"{M}sepChr") if dpr is not None else None, ",")

    e_nodes = el.findall(f"{M}e")

    # Система уравнений: begChr="{", endChr="", внутри eqArr.
    if beg == "{" and end == "" and len(e_nodes) == 1:
        eq_arr = e_nodes[0].find(f"{M}eqArr")
        if eq_arr is not None:
            rows = [_convert_children(row).strip() for row in eq_arr.findall(f"{M}e")]
            rows = [r for r in rows if r]
            if rows:
                return r"\begin{cases} " + r" \\ ".join(rows) + r" \end{cases}"

    rendered = [_convert_children(e).strip() for e in e_nodes]
    sep_tex = _escape_math_text(sep) + " " if sep else " "
    inner = sep_tex.join(rendered)

    if beg in ("(", "[", "|") and end in (")", "]", "|") and r"\frac" not in inner and r"\begin{" not in inner:
        return f"{beg}{inner}{end}"

    left_tok = _format_delim(beg, "left")
    right_tok = _format_delim(end, "right")
    return rf"\left{left_tok}{inner}\right{right_tok}"


def _convert_acc(el: etree._Element) -> str:
    apr = el.find(f"{M}accPr")
    chr_val = _attr_val(apr.find(f"{M}chr") if apr is not None else None, "\u0302")
    body = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
    if not body:
        return ""
    if chr_val in ("\u20d7", "\u2192", "→"):
        cmd = r"\overrightarrow" if len(re.sub(r"[^A-Za-zА-Яа-я0-9]", "", body)) > 1 else r"\vec"
        return f"{cmd}{{{body}}}"
    if chr_val in ("\u20d6", "\u2190", "←"):
        return rf"\overleftarrow{{{body}}}"
    if chr_val in ("\u0304", "\u0305", "¯", "_"):
        return rf"\overline{{{body}}}"
    if chr_val in ("\u0302", "^"):
        return rf"\hat{{{body}}}"
    if chr_val in ("\u0303", "~"):
        return rf"\tilde{{{body}}}"
    if chr_val == "\u0307":
        return rf"\dot{{{body}}}"
    if chr_val == "\u0308":
        return rf"\ddot{{{body}}}"
    return rf"\overline{{{body}}}"


def _convert_group_chr(el: etree._Element) -> str:
    gpr = el.find(f"{M}groupChrPr")
    chr_val = _attr_val(gpr.find(f"{M}chr") if gpr is not None else None, "\u23df")
    pos = _attr_val(gpr.find(f"{M}pos") if gpr is not None else None, "bot")
    body = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
    if not body:
        return ""
    if chr_val in ("\u2192", "\u20d7", "→"):
        return rf"\overrightarrow{{{body}}}"
    if chr_val in ("\u2190", "\u20d6", "←"):
        return rf"\overleftarrow{{{body}}}"
    if chr_val in ("\u2194", "↔"):
        return rf"\overleftrightarrow{{{body}}}"
    if chr_val in ("\u23de", "{", "⏞") or (pos == "top" and chr_val == "\u23df"):
        return rf"\overbrace{{{body}}}"
    if chr_val in ("\u23df", "}", "⏟"):
        return rf"\underbrace{{{body}}}"
    return rf"\overline{{{body}}}" if pos == "top" else rf"\underline{{{body}}}"


def _convert_func(el: etree._Element) -> str:
    fname_el = el.find(f"{M}fName")
    arg_el = el.find(f"{M}e")
    raw_name = _convert_children(fname_el).strip() if fname_el is not None else ""
    arg = _convert_children(arg_el).strip() if arg_el is not None else ""

    clean_name = raw_name.strip()
    if clean_name in BUILTIN_FUNCS:
        fn_tex = "\\" + clean_name
    elif clean_name in OPERATORNAME_FUNCS:
        fn_tex = rf"\operatorname{{{clean_name}}}"
    elif clean_name.startswith("\\"):
        fn_tex = clean_name
    else:
        fn_tex = raw_name

    if not arg:
        return fn_tex
    return _join_latex([fn_tex + " ", arg])


def _convert_nary(el: etree._Element) -> str:
    npr = el.find(f"{M}naryPr")
    chr_val = _attr_val(npr.find(f"{M}chr") if npr is not None else None, "\u222b")
    op = UNICODE_MATH_MAP.get(chr_val, r"\int")
    sub = _convert_children(el.find(f"{M}sub")).strip() if el.find(f"{M}sub") is not None else ""
    sup = _convert_children(el.find(f"{M}sup")).strip() if el.find(f"{M}sup") is not None else ""
    body = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
    res = op
    if sub:
        res += f"_{{{sub}}}"
    if sup:
        res += f"^{{{sup}}}"
    if body:
        res = _join_latex([res + " ", body])
    return res


def _convert_node(el: etree._Element) -> str:
    tag = _local(el.tag)
    if tag in (
        "rPr", "ctrlPr", "fPr", "radPr", "dPr", "sSupPr", "sSubPr", "sSubSupPr",
        "sPrePr", "accPr", "funcPr", "groupChrPr", "naryPr", "eqArrPr", "barPr",
        "limLowPr", "limUppPr", "mPr", "boxPr", "borderBoxPr", "phantPr", "oMathParaPr",
        "bookmarkStart", "bookmarkEnd", "proofErr",
    ):
        return ""

    if tag in ("oMath", "oMathPara", "e", "num", "den", "deg", "sub", "sup", "lim", "fName"):
        return _convert_children(el)

    if tag == "r":
        parts = []
        for child in el:
            ctag = _local(child.tag)
            if ctag == "t" and child.text:
                parts.append(_escape_math_text(child.text))
        return _join_latex(parts)

    if tag == "t":
        return _escape_math_text(el.text or "")

    if tag == "f":
        fpr = el.find(f"{M}fPr")
        ftype = _attr_val(fpr.find(f"{M}type") if fpr is not None else None, "bar")
        num = _convert_children(el.find(f"{M}num")).strip() if el.find(f"{M}num") is not None else ""
        den = _convert_children(el.find(f"{M}den")).strip() if el.find(f"{M}den") is not None else ""
        if ftype == "noBar":
            return rf"\binom{{{num}}}{{{den}}}"
        if ftype == "lin":
            return f"({num})/({den})"
        return rf"\frac{{{num}}}{{{den}}}"

    if tag == "sSup":
        base = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        sup = _convert_children(el.find(f"{M}sup")).strip() if el.find(f"{M}sup") is not None else ""
        if not sup:
            return base
        return f"{_wrap_script_base(base)}^{_wrap_braces(sup)}"

    if tag == "sSub":
        base = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        sub = _convert_children(el.find(f"{M}sub")).strip() if el.find(f"{M}sub") is not None else ""
        if not sub:
            return base
        return f"{_wrap_script_base(base)}_{_wrap_braces(sub)}"

    if tag == "sSubSup":
        base = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        sub = _convert_children(el.find(f"{M}sub")).strip() if el.find(f"{M}sub") is not None else ""
        sup = _convert_children(el.find(f"{M}sup")).strip() if el.find(f"{M}sup") is not None else ""
        out = _wrap_script_base(base)
        if sub:
            out += f"_{_wrap_braces(sub)}"
        if sup:
            out += f"^{_wrap_braces(sup)}"
        return out

    if tag == "sPre":
        sub = _convert_children(el.find(f"{M}sub")).strip() if el.find(f"{M}sub") is not None else ""
        sup = _convert_children(el.find(f"{M}sup")).strip() if el.find(f"{M}sup") is not None else ""
        base = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        prefix = "{}"
        if sub:
            prefix += f"_{_wrap_braces(sub)}"
        if sup:
            prefix += f"^{_wrap_braces(sup)}"
        return prefix + base

    if tag == "rad":
        rpr = el.find(f"{M}radPr")
        deg_hide = _attr_val(rpr.find(f"{M}degHide") if rpr is not None else None, "")
        deg_el = el.find(f"{M}deg")
        deg = _convert_children(deg_el).strip() if deg_el is not None else ""
        body = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        if deg and deg_hide not in ("1", "on", "true"):
            return rf"\sqrt[{deg}]{{{body}}}"
        return rf"\sqrt{{{body}}}"

    if tag == "d":
        return _convert_delim(el)

    if tag == "acc":
        return _convert_acc(el)

    if tag == "groupChr":
        return _convert_group_chr(el)

    if tag == "bar":
        bpr = el.find(f"{M}barPr")
        pos = _attr_val(bpr.find(f"{M}pos") if bpr is not None else None, "top")
        body = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        return rf"\underline{{{body}}}" if pos == "bot" else rf"\overline{{{body}}}"

    if tag == "func":
        return _convert_func(el)

    if tag == "nary":
        return _convert_nary(el)

    if tag == "limLow":
        base = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        lim = _convert_children(el.find(f"{M}lim")).strip() if el.find(f"{M}lim") is not None else ""
        return f"{base}_{{{lim}}}" if lim else base

    if tag == "limUpp":
        base = _convert_children(el.find(f"{M}e")).strip() if el.find(f"{M}e") is not None else ""
        lim = _convert_children(el.find(f"{M}lim")).strip() if el.find(f"{M}lim") is not None else ""
        return f"{base}^{{{lim}}}" if lim else base

    if tag == "eqArr":
        rows = [_convert_children(e).strip() for e in el.findall(f"{M}e")]
        rows = [r for r in rows if r]
        if len(rows) <= 1:
            return rows[0] if rows else ""
        return r"\begin{aligned} " + r" \\ ".join(rows) + r" \end{aligned}"

    if tag == "m":
        rows = []
        for mr in el.findall(f"{M}mr"):
            cells = [_convert_children(e).strip() for e in mr.findall(f"{M}e")]
            rows.append(" & ".join(cells))
        if not rows:
            return ""
        return r"\begin{matrix} " + r" \\ ".join(rows) + r" \end{matrix}"

    if tag in ("box", "borderBox", "phant"):
        e_el = el.find(f"{M}e")
        return _convert_children(e_el) if e_el is not None else _convert_children(el)

    return _convert_children(el)


def omml_to_latex(element: etree._Element) -> str:
    """Конвертирует элемент <m:oMath> или <m:oMathPara> в строку LaTeX (без $)."""
    tex = _convert_node(element)
    tex = re.sub(r"[ \t]+", " ", tex).strip()
    return tex


def _extract_w_run(run: etree._Element) -> str:
    rpr = run.find(f"{W}rPr")
    vert = ""
    if rpr is not None:
        va = rpr.find(f"{W}vertAlign")
        if va is not None:
            vert = _attr_val(va, "")

    pieces: list[str] = []
    for child in run:
        ctag = _local(child.tag)
        if ctag == "t" and child.text:
            pieces.append(child.text)
        elif ctag == "tab":
            pieces.append(" ")
        elif ctag in ("br", "cr"):
            pieces.append("\n")
        elif ctag == "noBreakHyphen":
            pieces.append("-")
        elif ctag == "softHyphen":
            continue
        elif ctag == "sym":
            char_hex = (child.get(f"{W}char") or child.get("char") or "").upper()
            if char_hex in SYMBOL_FONT_MAP:
                pieces.append(SYMBOL_FONT_MAP[char_hex])
    text = "".join(pieces)
    if not text:
        return ""
    if vert == "superscript" and text.strip():
        s = text.strip()
        return f"$^{{{s}}}$"
    if vert == "subscript" and text.strip():
        s = text.strip()
        return f"$_{{{s}}}$"
    return text


def _append_piece(parts: list[str], piece: str) -> None:
    """Добавляет фрагмент к абзацу, не допуская ложного склеивания '$...$' + '$...$' в '$$'."""
    if not piece:
        return
    if parts and parts[-1].endswith("$"):
        if (
            not parts[-1].endswith("$$")
            and piece.startswith("$")
            and not piece.startswith("$$")
        ):
            inner = piece[1:]
            if inner.startswith(("^", "_")):
                parts[-1] = parts[-1][:-1] + inner
                return
            parts.append(" ")
        elif (
            not parts[-1].startswith(("$_{", "$^{"))
            and re.match(r"^[А-Яа-яЁё]", piece)
        ):
            parts.append(" ")
    parts.append(piece)


def _extract_paragraph(p_el: etree._Element, stats: dict[str, int]) -> str:
    parts: list[str] = []

    def walk(node: etree._Element) -> None:
        for child in node:
            ctag = _local(child.tag)
            if ctag == "r":
                _append_piece(parts, _extract_w_run(child))
            elif ctag == "oMath":
                stats["omath_count"] += 1
                tex = omml_to_latex(child)
                if tex:
                    _append_piece(parts, f"${tex}$")
            elif ctag == "oMathPara":
                inner = child.findall(f"{M}oMath")
                if inner:
                    for om in inner:
                        stats["omath_count"] += 1
                        tex = omml_to_latex(om)
                        if tex:
                            _append_piece(parts, f"$${tex}$$")
                else:
                    stats["omath_count"] += 1
                    tex = omml_to_latex(child)
                    if tex:
                        _append_piece(parts, f"$${tex}$$")
            elif ctag in ("hyperlink", "ins", "smartTag", "sdt", "sdtContent"):
                walk(child)

    walk(p_el)
    raw = "".join(parts)
    raw = raw.replace("\u00a0", " ").replace("\u2009", " ").replace("\u202f", " ").replace("\u00ad", "")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.split("\n")]
    text = "\n".join(line for line in lines if line).strip()
    if not text:
        return ""

    # Определяем стиль заголовка Word, если он задан.
    ppr = p_el.find(f"{W}pPr")
    if ppr is not None:
        pstyle = ppr.find(f"{W}pStyle")
        style_val = _attr_val(pstyle, "")
        m = re.match(r"^(?:Heading|Заголовок)\s*([1-6])$", style_val, re.I)
        if m and not text.startswith("#"):
            level = min(6, max(1, int(m.group(1))))
            text = "#" * level + " " + text
    return text


def _extract_table(tbl_el: etree._Element, stats: dict[str, int]) -> list[str]:
    stats["tables"] += 1
    out_rows: list[str] = []
    for tr in tbl_el.findall(f"{W}tr"):
        cells: list[str] = []
        for tc in tr.findall(f"{W}tc"):
            cell_parts: list[str] = []
            for p in tc.findall(f"{W}p"):
                txt = _extract_paragraph(p, stats)
                if txt:
                    stats["paragraphs"] += 1
                    cell_parts.append(txt.replace("\n", " "))
            cell_text = " ".join(cell_parts).strip()
            if cell_text:
                cells.append(cell_text)
        if cells:
            out_rows.append(" | ".join(cells))
    return out_rows


def docx_xml_to_markdown(xml_bytes: bytes) -> tuple[str, dict[str, int]]:
    """Преобразует байты word/document.xml в (markdown, stats)."""
    root = etree.fromstring(xml_bytes)
    body = root.find(f"{W}body")
    if body is None:
        body = root

    stats = {"paragraphs": 0, "omath_count": 0, "tables": 0}
    blocks: list[str] = []

    for child in body:
        ctag = _local(child.tag)
        if ctag == "p":
            text = _extract_paragraph(child, stats)
            if text:
                stats["paragraphs"] += 1
                blocks.append(text)
        elif ctag == "tbl":
            rows = _extract_table(child, stats)
            if rows:
                blocks.append("\n".join(rows))
        elif ctag == "sdt":
            sdt_content = child.find(f"{W}sdtContent")
            if sdt_content is not None:
                for sub in sdt_content:
                    if _local(sub.tag) == "p":
                        text = _extract_paragraph(sub, stats)
                        if text:
                            stats["paragraphs"] += 1
                            blocks.append(text)
                    elif _local(sub.tag) == "tbl":
                        rows = _extract_table(sub, stats)
                        if rows:
                            blocks.append("\n".join(rows))

    markdown = "\n\n".join(blocks).strip()
    markdown = re.sub(r"\n{3,}", "\n\n", markdown)
    return markdown, stats


def extract_docx_to_markdown(source: Path | str | bytes) -> tuple[str, dict[str, int]]:
    """Читает DOCX (путь или байты) и возвращает (markdown, stats)."""
    if isinstance(source, bytes):
        zf_input: Any = io.BytesIO(source)
    else:
        zf_input = Path(source)

    with zipfile.ZipFile(zf_input) as zf:
        xml_bytes = zf.read("word/document.xml")
    return docx_xml_to_markdown(xml_bytes)
