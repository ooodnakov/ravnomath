"""Чистое извлечение текста из нативных векторных PDF в Markdown через PyMuPDF.

Решает типовые проблемы издательских PDF-учебников:
- 1:1 декодирование Adobe Symbol PUA (U+F020..U+F0FF) для шрифтов Symbol / SymbolMT / SymbolPS;
- нормализация векторных стрелок (`Á` / 0xC1 и PUA в `ArrowsV_Lena_X` для Атанасяна,
  `MT-Extra` 0xF072/0xF075 для Смирнова);
- декодирование геометрических символов (`SymbolMat` `♠`/`♣` -> `△`, `MathA` `≤/≥/∞`,
  `MathFont1` градус `Ë` -> `°` и верифицированные подмножества операторов);
- склейка мягких переносов (`U+00AD`) и очистка непечатаемых управляющих байтов;
- снятие AES-128 owner-password через пересохранение PyMuPDF.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re

import pymupdf

VECTOR_ARROW = "\u20d7"  # combining right arrow above (a⃗, OC⃗)

# Полная 1:1 таблица Adobe Symbol Encoding -> Unicode (PUA U+F020..U+F0FF).
SYMBOL_PUA_MAP: dict[int, str] = {
    0xF020: " ",
    0xF021: "!",
    0xF022: "∀",
    0xF023: "#",
    0xF024: "∃",
    0xF025: "%",
    0xF026: "&",
    0xF027: "∋",
    0xF028: "(",
    0xF029: ")",
    0xF02A: "∗",
    0xF02B: "+",
    0xF02C: ",",
    0xF02D: "−",
    0xF02E: ".",
    0xF02F: "/",
    0xF030: "0",
    0xF031: "1",
    0xF032: "2",
    0xF033: "3",
    0xF034: "4",
    0xF035: "5",
    0xF036: "6",
    0xF037: "7",
    0xF038: "8",
    0xF039: "9",
    0xF03A: ":",
    0xF03B: ";",
    0xF03C: "<",
    0xF03D: "=",
    0xF03E: ">",
    0xF03F: "?",
    0xF040: "≅",
    0xF041: "Α",
    0xF042: "Β",
    0xF043: "Χ",
    0xF044: "Δ",
    0xF045: "Ε",
    0xF046: "Φ",
    0xF047: "Γ",
    0xF048: "Η",
    0xF049: "Ι",
    0xF04A: "ϑ",
    0xF04B: "Κ",
    0xF04C: "Λ",
    0xF04D: "Μ",
    0xF04E: "Ν",
    0xF04F: "Ο",
    0xF050: "Π",
    0xF051: "Θ",
    0xF052: "Ρ",
    0xF053: "Σ",
    0xF054: "Τ",
    0xF055: "Υ",
    0xF056: "ς",
    0xF057: "Ω",
    0xF058: "Ξ",
    0xF059: "Ψ",
    0xF05A: "Ζ",
    0xF05B: "[",
    0xF05C: "∴",
    0xF05D: "]",
    0xF05E: "⊥",
    0xF05F: "_",
    0xF060: "‾",
    0xF061: "α",
    0xF062: "β",
    0xF063: "χ",
    0xF064: "δ",
    0xF065: "ε",
    0xF066: "φ",
    0xF067: "γ",
    0xF068: "η",
    0xF069: "ι",
    0xF06A: "ϕ",
    0xF06B: "κ",
    0xF06C: "λ",
    0xF06D: "μ",
    0xF06E: "ν",
    0xF06F: "ο",
    0xF070: "π",
    0xF071: "θ",
    0xF072: "ρ",
    0xF073: "σ",
    0xF074: "τ",
    0xF075: "υ",
    0xF076: "ϖ",
    0xF077: "ω",
    0xF078: "ξ",
    0xF079: "ψ",
    0xF07A: "ζ",
    0xF07B: "{",
    0xF07C: "|",
    0xF07D: "}",
    0xF07E: "~",
    0xF0A0: " ",
    0xF0A1: "ϒ",
    0xF0A2: "′",
    0xF0A3: "≤",
    0xF0A4: "⁄",
    0xF0A5: "∞",
    0xF0A6: "ƒ",
    0xF0A7: "♣",
    0xF0A8: "♦",
    0xF0A9: "♥",
    0xF0AA: "♠",
    0xF0AB: "↔",
    0xF0AC: "←",
    0xF0AD: "↑",
    0xF0AE: "→",
    0xF0AF: "↓",
    0xF0B0: "°",
    0xF0B1: "±",
    0xF0B2: "″",
    0xF0B3: "≥",
    0xF0B4: "×",
    0xF0B5: "∝",
    0xF0B6: "∂",
    0xF0B7: "•",
    0xF0B8: "÷",
    0xF0B9: "≠",
    0xF0BA: "≡",
    0xF0BB: "≈",
    0xF0BC: "…",
    0xF0BD: "│",
    0xF0BE: "─",
    0xF0BF: "↵",
    0xF0C0: "ℵ",
    0xF0C1: "ℑ",
    0xF0C2: "ℜ",
    0xF0C3: "℘",
    0xF0C4: "⊗",
    0xF0C5: "⊕",
    0xF0C6: "∅",
    0xF0C7: "∩",
    0xF0C8: "∪",
    0xF0C9: "⊃",
    0xF0CA: "⊇",
    0xF0CB: "⊄",
    0xF0CC: "⊂",
    0xF0CD: "⊆",
    0xF0CE: "∈",
    0xF0CF: "∉",
    0xF0D0: "∠",
    0xF0D1: "∇",
    0xF0D2: "®",
    0xF0D3: "©",
    0xF0D4: "™",
    0xF0D5: "∏",
    0xF0D6: "√",
    0xF0D7: "·",
    0xF0D8: "¬",
    0xF0D9: "∧",
    0xF0DA: "∨",
    0xF0DB: "⇔",
    0xF0DC: "⇐",
    0xF0DD: "⇑",
    0xF0DE: "⇒",
    0xF0DF: "⇓",
    0xF0E0: "◊",
    0xF0E1: "⟨",
    0xF0E2: "®",
    0xF0E3: "©",
    0xF0E4: "™",
    0xF0E5: "∑",
    0xF0E6: "(",
    0xF0E7: "|",
    0xF0E8: "(",
    0xF0E9: "[",
    0xF0EA: "|",
    0xF0EB: "[",
    0xF0EC: "{",
    0xF0ED: "{",
    0xF0EE: "{",
    0xF0EF: "|",
    0xF0F1: "⟩",
    0xF0F2: "∫",
    0xF0F3: "⌠",
    0xF0F4: "│",
    0xF0F5: "⌡",
    0xF0F6: ")",
    0xF0F7: "|",
    0xF0F8: ")",
    0xF0F9: "]",
    0xF0FA: "|",
    0xF0FB: "]",
    0xF0FC: "}",
    0xF0FD: "}",
    0xF0FE: "}",
}

MT_EXTRA_PUA_MAP: dict[int, str] = {
    0xF03A: ":",
    0xF068: "ℏ",
    0xF06C: "ℓ",
    0xF072: VECTOR_ARROW,
    0xF075: "",  # горизонтальный удлинитель стрелки вектора
}

MATH_A_CTRL_MAP: dict[str, str] = {
    "\x02": "≤",
    "\x03": "≥",
    "\x04": "∞",
}

SYMBOL_MAT_MAP: dict[str, str] = {
    "♠": "△",
    "♣": "△",
}

# Верифицированные подмножества MathFont1/SymbolPS для конкретных учебников «Просвещения».
SLUG_FONT_CTRL_MAPS: dict[str, dict[str, dict[str, str]]] = {
    "atanasyan-10-11": {
        "MathFont1": {
            "\x02": "△",
            "\x03": "~",
            "\x04": "∞",
            "\x05": "◡",
        },
    },
    "makarychev-7": {
        "MathFont1": {
            "\x05": "·",
            "\x07": ">",
            "\x08": "<",
            "\x0b": "|",
        },
    },
    "makarychev-8": {
        "MathFont1": {
            "\x03": "·",
            "\x06": "≥",
            "\x07": "≤",
            "\x0c": "∞",
        },
        "SymbolPS": {
            "\x02": "≠",
        },
    },
}

_SYMBOL_FONT_RE = re.compile(r"^(?:[A-Z]{6}\+)?(?:Symbol(?:MT|PS)?)$", re.IGNORECASE)
_MT_EXTRA_FONT_RE = re.compile(r"^(?:[A-Z]{6}\+)?MT[-_ ]?Extra", re.IGNORECASE)
_ARROWS_FONT_RE = re.compile(r"ArrowsV_Lena", re.IGNORECASE)
_MATH_A_FONT_RE = re.compile(r"^(?:[A-Z]{6}\+)?MathA\b", re.IGNORECASE)
_SYMBOL_MAT_FONT_RE = re.compile(r"^(?:[A-Z]{6}\+)?SymbolMat\b", re.IGNORECASE)
_MATH_FONT1_RE = re.compile(r"^(?:[A-Z]{6}\+)?MathFont1\b", re.IGNORECASE)
_SYMBOL_PS_RE = re.compile(r"^(?:[A-Z]{6}\+)?SymbolPS\b", re.IGNORECASE)

_UNICODE_SPACES_RE = re.compile(r"[\u00a0\u2000-\u200a\u202f\u205f\u3000]")
_SOFT_HYPHEN_BREAK_RE = re.compile(r"\u00ad[ \t]*\n[ \t]*")
_STRAY_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_TRAILING_WS_RE = re.compile(r"[ \t]+$", re.MULTILINE)
_EXCESS_BLANKS_RE = re.compile(r"\n{3,}")


@dataclass(frozen=True)
class ConvertStats:
    pages: int
    sample_chars: int
    total_chars: int
    lines: int
    remaining_pua: int
    remaining_ctrl: int


def decode_symbol_pua(text: str) -> str:
    """1:1 декодирует символы Adobe Symbol из диапазона PUA U+F020..U+F0FF."""
    if not text:
        return text
    return text.translate(SYMBOL_PUA_MAP)


def normalize_vector_arrows_text(text: str) -> str:
    """Нормализует `Á` (0xC1) в комбинационную стрелку вектора (`aÁ` -> `a⃗`)."""
    if "Á" not in text:
        return text
    return text.replace("Á", VECTOR_ARROW)


def _normalize_span_text(text: str, font: str, slug: str | None = None) -> str:
    """Нормализует отдельный текстовый спан с учётом имени PDF-шрифта."""
    if not text:
        return ""

    if _ARROWS_FONT_RE.search(font):
        out_chars: list[str] = []
        for ch in text:
            cp = ord(ch)
            if ch == "Á" or (0xF020 <= cp <= 0xF0FF) or cp < 0x20:
                out_chars.append(VECTOR_ARROW)
            else:
                out_chars.append(ch)
        return "".join(out_chars)

    if _MT_EXTRA_FONT_RE.search(font):
        return text.translate(MT_EXTRA_PUA_MAP)

    if _SYMBOL_MAT_FONT_RE.search(font):
        for src, dst in SYMBOL_MAT_MAP.items():
            text = text.replace(src, dst)
        return text

    if _MATH_A_FONT_RE.search(font):
        for src, dst in MATH_A_CTRL_MAP.items():
            text = text.replace(src, dst)

    if slug and slug in SLUG_FONT_CTRL_MAPS:
        slug_maps = SLUG_FONT_CTRL_MAPS[slug]
        if _MATH_FONT1_RE.search(font) and "MathFont1" in slug_maps:
            for src, dst in slug_maps["MathFont1"].items():
                text = text.replace(src, dst)
        if _SYMBOL_PS_RE.search(font) and "SymbolPS" in slug_maps:
            for src, dst in slug_maps["SymbolPS"].items():
                text = text.replace(src, dst)

    if _SYMBOL_FONT_RE.search(font):
        text = decode_symbol_pua(text)
    elif any(0xF020 <= ord(ch) <= 0xF0FF for ch in text):
        text = decode_symbol_pua(text)

    return text


def normalize_pdf_text(text: str, *, slug: str | None = None) -> str:
    """Очищает уже извлечённый текст: Symbol PUA, `Á`-векторы, мягкие переносы, пробелы и ctrl."""
    if not text:
        return ""

    work = text.replace("\r\n", "\n").replace("\r", "\n")
    work = decode_symbol_pua(work)

    if slug == "atanasyan-10-11":
        work = normalize_vector_arrows_text(work)

    # Градус в Vilenkin 6 (`MathFont1` кодирует `°` как `Ë` после числа)
    work = re.sub(r"(\d)Ë", r"\1°", work)

    # Мягкие переносы (в том числе на стыке строк)
    work = _SOFT_HYPHEN_BREAK_RE.sub("", work)
    work = work.replace("\u00ad", "")

    # Тонкие и неразрывные пробелы -> обычный пробел
    work = _UNICODE_SPACES_RE.sub(" ", work)

    # Непечатаемые управляющие байты
    work = _STRAY_CTRL_RE.sub("", work)

    # Убираем повторные стрелки вектора подряд (например от удлинителя в MT-Extra)
    work = re.sub(rf"{VECTOR_ARROW}{{2,}}", VECTOR_ARROW, work)

    work = _TRAILING_WS_RE.sub("", work)
    work = _EXCESS_BLANKS_RE.sub("\n\n", work)
    return work


def extract_page_text_pymupdf(page: pymupdf.Page, *, slug: str | None = None) -> str:
    """Извлекает текст одной страницы PDF через `get_text('dict')` с font-aware декодированием."""
    data = page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)
    lines_out: list[str] = []
    for block in data.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            parts: list[str] = []
            for span in line.get("spans", []):
                raw = span.get("text", "")
                if not raw:
                    continue
                parts.append(_normalize_span_text(raw, span.get("font", ""), slug=slug))
            joined = "".join(parts)
            if joined:
                lines_out.append(joined)
    return normalize_pdf_text("\n".join(lines_out), slug=slug)


def extract_pdf_pages_pymupdf(
    path: Path,
    *,
    limit: int | None = None,
    slug: str | None = None,
) -> tuple[int, list[str]]:
    """Возвращает `(total_pages, page_texts)` через PyMuPDF."""
    with pymupdf.open(str(path)) as doc:
        total = len(doc)
        count = total if limit is None else min(total, limit)
        pages = [extract_page_text_pymupdf(doc[i], slug=slug) for i in range(count)]
    return total, pages


def strip_pdf_owner_password(src: Path, dst: Path) -> int:
    """Пересохраняет PDF без шифрования (снимает AES-128 owner-password). Возвращает число страниц."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    with pymupdf.open(str(src)) as doc:
        pages = len(doc)
        doc.save(str(dst), encryption=pymupdf.PDF_ENCRYPT_NONE, deflate=True)
    return pages


def count_text_artifacts(text: str) -> tuple[int, int]:
    """Возвращает `(pua_count, ctrl_count)` для диагностики качества извлечения."""
    pua = sum(1 for ch in text if 0xF000 <= ord(ch) <= 0xF0FF)
    ctrl = sum(1 for ch in text if ord(ch) < 0x20 and ch not in "\n\r\t")
    return pua, ctrl


def convert_pdf_to_md(
    pdf_path: Path,
    md_path: Path,
    *,
    title: str,
    author: str,
    grade: str,
    year: str | int,
    source_url: str,
    slug: str | None = None,
    sample_pages: int = 20,
    license_note: str = "локальная копия для личного использования, в git не попадает",
) -> ConvertStats:
    """Конвертирует нативный векторный PDF в чистый Markdown-файл с метаданными в шапке."""
    total_pages, page_texts = extract_pdf_pages_pymupdf(pdf_path, slug=slug)
    sample_chars = len("\n".join(page_texts[:sample_pages]).strip())
    body = "\n".join(page_texts)
    header = (
        f"# {title}\n\n"
        f"{author} — {grade}, {year}\n\n"
        f"**Текстовый слой: есть.** "
        f"По первым {min(sample_pages, total_pages)} страницам извлечено {sample_chars} символов "
        f"(всего страниц в PDF: {total_pages}, конвертер: PyMuPDF).\n\n"
        f"Источник: {source_url}\n\n"
        f"{license_note}.\n\n---\n\n"
    )
    full_text = header + body + ("\n" if body and not body.endswith("\n") else "")
    md_path.parent.mkdir(parents=True, exist_ok=True)
    md_path.write_text(full_text, encoding="utf-8")
    pua, ctrl = count_text_artifacts(body)
    return ConvertStats(
        pages=total_pages,
        sample_chars=sample_chars,
        total_chars=len(body),
        lines=full_text.count("\n"),
        remaining_pua=pua,
        remaining_ctrl=ctrl,
    )
