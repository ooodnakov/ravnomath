"""Extract structured math task candidates from all library sources into candidates.jsonl.

Sources supported:
  - textbooks: 10 GPU-OCR textbooks (`*-gpu-ocr.md`) + 3 clean native text-layer textbooks
    (`merzlyak-5.md`, `vilenkin-6.md`, `atanasyan-7-9.md`) in `<lib>/01-uchebniki/`
    (note: `pogorelov-7-9.md` and `alimov-10-11.md` have corrupted PDF font/ABBYY text layers
    and are intentionally skipped until GPU-OCR'd)
  - sdamgia: `<lib>/sdamgia/<exam>/problems.jsonl` + legacy `<lib>/**/sdamgia-t*.md`
  - problems_ru: `<lib>/00-programma-i-karta-tem/problems-ru/problems.jsonl` + legacy `*.md`
  - ptlab: `<lib>/08-veroyatnost-i-statistika/ptlab-vertical/md/*.md`
  - vasmirnov: `<lib>/07-geometriya/smirnov-didakt/md/*.md`
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

# Support running as `python scripts/bank/extract_candidates.py` or importing as module.
_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from verbal_math import convert_sdamgia_text, has_unconverted_verbal_math

ROOT = Path(__file__).resolve().parents[2]

FIGURE_RE = re.compile(
    r"(?i)"
    r"(?:\bрис\.\s*\d+|"
    r"рисунк(?:е|у|а|ом|ам|ах|ов)?|"
    r"черт[её]ж(?:е|у|а|ом|ам|ах|ей)?|"
    r"изображ[её]н(?:о|а|ы|н(?:ый|ая|ое|ые))?|"
    r"\bна\s+графике\b|"
    r"\bпо\s+графику\b|"
    r"\bпо\s+диаграмме\b|"
    r"\bна\s+диаграмме\b|"
    r"\bна\s+клетчатой\s+бумаге\b)"
)

DIRTY_OCR_PUA_RE = re.compile(r"[\uE000-\uF8FF\uFFFD\x00-\x08\x0B\x0C\x0E-\x1F]")
DIRTY_OCR_GLYPH_RE = re.compile(r"/g\d{2,}|/mat\d+")
DIRTY_OCR_REPEAT_RE = re.compile(r"(?i)\brepeat\b|(\b\S{2,}\b)(?:\s+\1){3,}")
# Mixed Cyrillic+Latin inside the same word (e.g. `сtantimetров`, `tetraedр`)
_MIXED_SCRIPT_WORD_RE = re.compile(r"(?:[а-яА-ЯёЁ]+[A-Za-z]+|[A-Za-z]+[а-яА-ЯёЁ]+)[а-яА-ЯёЁA-Za-z]*")

# Canonical Russian sub-item label order (skipping ё, й)
RU_SUB_LETTERS = ("а", "б", "в", "г", "д", "е", "ж", "з", "и", "к", "л", "м", "н", "о", "п")

# Static OCR lookalike map for single sub-labels
SUB_LABEL_LOOKALIKES: dict[str, str] = {
    "a": "а",
    "A": "а",
    "А": "а",
    "а": "а",
    "b": "б",
    "6": "б",
    "Б": "б",
    "б": "б",
    "B": "в",
    "v": "в",
    "V": "в",
    "В": "в",
    "в": "в",
    "r": "г",
    "g": "г",
    "Г": "г",
    "г": "г",
    "d": "д",
    "D": "д",
    "Д": "д",
    "д": "д",
    "e": "е",
    "E": "е",
    "Е": "е",
    "е": "е",
    "ж": "ж",
    "Ж": "ж",
    "з": "з",
    "З": "з",
    "и": "и",
    "И": "и",
    "к": "к",
    "К": "к",
    "k": "к",
    "K": "к",
    "л": "л",
    "Л": "л",
    "l": "л",
    "L": "л",
    "м": "м",
    "М": "м",
    "m": "м",
    "M": "м",
    "н": "н",
    "Н": "н",
    "п": "п",
    "П": "п",
}

LATIN_SEQ_TO_RU: dict[str, str] = {
    "a": "а",
    "b": "б",
    "c": "в",
    "d": "г",
    "e": "д",
    "f": "е",
    "g": "ж",
    "h": "з",
}


@dataclass(frozen=True)
class TextbookSpec:
    filename: str
    source_id: str
    slug: str
    grade: int
    grades: tuple[int, ...]
    subject: str
    num_style: str  # "dotted" | "int" | "int_nodot" | "dotted_plus_review" | "section_int"
    body_pages: tuple[int, int]
    answer_pages: tuple[int, int]
    default_difficulty: int = 2
    glitch_answer_pages: tuple[int, ...] = ()
    subdir: str = ""  # "" for 01-uchebniki/, "scans-reserve" for 01-uchebniki/scans-reserve/
    bold_answer_nums: bool = False
    require_exercise_section: bool = False
    stop_body_re: str | None = None
    stop_answer_re: str | None = None


TEXTBOOK_SPECS: tuple[TextbookSpec, ...] = (
    TextbookSpec(
        filename="vilenkin-5-gpu-ocr.md",
        source_id="vilenkin-5-gpu-ocr",
        slug="vilenkin-5",
        grade=5,
        grades=(5,),
        subject="Математика",
        num_style="dotted",
        body_pages=(5, 155),
        answer_pages=(156, 156),
        default_difficulty=1,
    ),
    TextbookSpec(
        filename="vilenkin-5-part2-gpu-ocr.md",
        source_id="vilenkin-5-part2-gpu-ocr",
        slug="vilenkin-5-part2",
        grade=5,
        grades=(5,),
        subject="Математика",
        num_style="dotted",
        body_pages=(3, 169),
        answer_pages=(170, 174),
        default_difficulty=1,
    ),
    TextbookSpec(
        filename="alimov-10-11-gpu-ocr.md",
        source_id="alimov-10-11-gpu-ocr",
        slug="alimov-10-11",
        grade=10,
        grades=(10, 11),
        subject="Алгебра и начала математического анализа",
        num_style="int_nodot",
        body_pages=(5, 432),
        answer_pages=(433, 459),
        default_difficulty=3,
    ),
    TextbookSpec(
        filename="makarychev-7-gpu-ocr.md",
        source_id="makarychev-7-gpu-ocr",
        slug="makarychev-7",
        grade=7,
        grades=(7,),
        subject="Алгебра",
        num_style="int",
        body_pages=(5, 246),
        answer_pages=(249, 254),
        default_difficulty=2,
        glitch_answer_pages=(253,),
    ),
    TextbookSpec(
        filename="nikolsky-7-gpu-ocr.md",
        source_id="nikolsky-7-gpu-ocr",
        slug="nikolsky-7",
        grade=7,
        grades=(7,),
        subject="Алгебра",
        num_style="int",
        body_pages=(5, 274),
        answer_pages=(277, 285),
        default_difficulty=2,
    ),
    TextbookSpec(
        filename="makarychev-8-gpu-ocr.md",
        source_id="makarychev-8-gpu-ocr",
        slug="makarychev-8",
        grade=8,
        grades=(8,),
        subject="Алгебра",
        num_style="int",
        body_pages=(6, 303),
        answer_pages=(305, 317),
        default_difficulty=2,
    ),
    TextbookSpec(
        filename="merzlyak-8-gpu-ocr.md",
        source_id="merzlyak-8-gpu-ocr",
        slug="merzlyak-8",
        grade=8,
        grades=(8,),
        subject="Алгебра",
        num_style="dotted",
        body_pages=(4, 342),
        answer_pages=(343, 362),
        default_difficulty=3,
    ),
    TextbookSpec(
        filename="makarychev-9-gpu-ocr.md",
        source_id="makarychev-9-gpu-ocr",
        slug="makarychev-9",
        grade=9,
        grades=(9,),
        subject="Алгебра",
        num_style="int",
        body_pages=(3, 254),
        answer_pages=(256, 269),
        default_difficulty=3,
    ),
    TextbookSpec(
        filename="nikolsky-9-gpu-ocr.md",
        source_id="nikolsky-9-gpu-ocr",
        slug="nikolsky-9",
        grade=9,
        grades=(9,),
        subject="Алгебра",
        num_style="int",
        body_pages=(5, 318),
        answer_pages=(321, 333),
        default_difficulty=3,
    ),
    TextbookSpec(
        filename="nikolsky-10-11-gpu-ocr.md",
        source_id="nikolsky-10-11-gpu-ocr",
        slug="nikolsky-10",
        grade=10,
        grades=(10,),  # Verified: this book is grade 10 ONLY.
        subject="Алгебра и начала математического анализа",
        num_style="dotted_plus_review",
        body_pages=(4, 408),
        answer_pages=(411, 428),
        default_difficulty=3,
    ),
    TextbookSpec(
        filename="atanasyan-10-11-gpu-ocr.md",
        source_id="atanasyan-10-11-gpu-ocr",
        slug="atanasyan-10-11",
        grade=10,
        grades=(10, 11),
        subject="Геометрия",
        num_style="int_nodot",
        body_pages=(10, 234),
        answer_pages=(235, 249),
        default_difficulty=3,
    ),
    TextbookSpec(
        filename="smirnov-10-11-gpu-ocr.md",
        source_id="smirnov-10-11-gpu-ocr",
        slug="smirnov-10-11",
        grade=10,
        grades=(10, 11),
        subject="Геометрия",
        num_style="section_int",
        body_pages=(10, 271),
        answer_pages=(272, 283),
        default_difficulty=3,
    ),
    # Reserve GPU-OCR textbooks in `01-uchebniki/scans-reserve/`
    TextbookSpec(
        filename="vysotsky-vis-7-9-part1-gpu-ocr.md",
        source_id="vysotsky-vis-7-9-part1-gpu-ocr",
        slug="vysotsky-vis-7-9-part1",
        grade=7,
        grades=(7, 8),
        subject="Вероятность и статистика",
        num_style="int_nodot",
        body_pages=(5, 172),
        answer_pages=(173, 176),
        default_difficulty=2,
        subdir="scans-reserve",
        bold_answer_nums=True,
        require_exercise_section=True,
    ),
    TextbookSpec(
        filename="vysotsky-vis-7-9-part2-gpu-ocr.md",
        source_id="vysotsky-vis-7-9-part2-gpu-ocr",
        slug="vysotsky-vis-7-9-part2",
        grade=8,
        grades=(8, 9),
        subject="Вероятность и статистика",
        num_style="int_nodot",
        body_pages=(3, 98),
        answer_pages=(99, 103),
        default_difficulty=3,
        subdir="scans-reserve",
        bold_answer_nums=True,
        require_exercise_section=True,
    ),
    TextbookSpec(
        filename="vysotsky-vis-10-11-gpu-ocr.md",
        source_id="vysotsky-vis-10-11-gpu-ocr",
        slug="vysotsky-vis-10-11",
        grade=10,
        grades=(10, 11),
        subject="Вероятность и статистика",
        num_style="int_nodot",
        body_pages=(6, 289),
        answer_pages=(290, 297),
        default_difficulty=3,
        subdir="scans-reserve",
        bold_answer_nums=True,
        require_exercise_section=True,
    ),
    TextbookSpec(
        filename="merzlyak-6-gpu-ocr.md",
        source_id="merzlyak-6-gpu-ocr",
        slug="merzlyak-6",
        grade=6,
        grades=(6,),
        subject="Математика",
        num_style="int",
        body_pages=(4, 292),
        answer_pages=(293, 300),
        default_difficulty=2,
        subdir="scans-reserve",
        bold_answer_nums=True,
    ),
    TextbookSpec(
        filename="galitsky-8-9-gpu-ocr.md",
        source_id="galitsky-8-9-gpu-ocr",
        slug="galitsky-8-9",
        grade=8,
        grades=(8, 9),
        subject="Алгебра",
        num_style="dotted",
        body_pages=(4, 202),
        answer_pages=(226, 265),
        default_difficulty=4,
        subdir="scans-reserve",
        stop_body_re=r"(?i)ТЕМАТИЧЕСКИЕ\s+СЕРИИ",
        stop_answer_re=r"(?i)(?:ТЕМАТИЧЕСКИЕ\s+СЕРИИ|\*Серия\s+1\.\*)",
    ),
    TextbookSpec(
        filename="skanavi-gpu-ocr.md",
        source_id="skanavi-gpu-ocr",
        slug="skanavi",
        grade=10,
        grades=(9, 10, 11),
        subject="Алгебра и начала математического анализа",
        num_style="dotted",
        body_pages=(6, 472),
        answer_pages=(492, 620),
        default_difficulty=4,
        subdir="scans-reserve",
        stop_body_re=r"(?i)ВАРИАНТЫ\s+ЗАДАНИЙ\s+ДЛЯ\s+САМОПРОВЕРКИ",
        stop_answer_re=r"(?i)(?:ОТВЕТЫ\s+К\s+ВАРИАНТАМ|ВАРИАНТЫ\s+ЗАДАНИЙ\s+ДЛЯ\s+САМОПРОВЕРКИ)",
    ),
)

_VYSOTSKY_7_9_PART1_CHAPTER_META: dict[str, tuple[int, str]] = {
    "I": (7, "Представление данных"),
    "II": (7, "Описательная статистика"),
    "III": (7, "Случайная изменчивость"),
    "IV": (7, "Графы"),
    "V": (7, "Логические утверждения и высказывания"),
    "VI": (7, "Случайные события и вероятность"),
    "VII": (8, "Множества и логика"),
    "VIII": (8, "Случайные события и вероятность"),
    "IX": (8, "Рассеивание данных"),
}

_VYSOTSKY_7_9_PART2_CHAPTER_META: dict[str, tuple[int, str]] = {
    "X": (8, "Графы"),
    "XI": (8, "Множества и логика"),
    "XII": (8, "Случайные события и вероятность"),
    "XIII": (8, "Условная вероятность и независимые события"),
    "XIV": (9, "Комбинаторика и вероятность"),
    "XV": (9, "Геометрическая вероятность и испытания Бернулли"),
    "XVI": (9, "Геометрическая вероятность и испытания Бернулли"),
    "XVII": (9, "Случайные величины"),
}

_VYSOTSKY_10_11_CHAPTER_META: dict[str, tuple[int, str]] = {
    "I": (10, "Описательная статистика"),
    "II": (10, "Графы"),
    "III": (10, "Случайные события и вероятность"),
    "IV": (10, "Комбинаторика и бином Ньютона"),
    "V": (10, "Геометрическая вероятность и испытания Бернулли"),
    "VI": (10, "Случайные величины"),
    "VII": (10, "Случайные величины"),
    "VIII": (11, "Случайные величины"),
    "IX": (11, "Статистика, корреляция и регрессия"),
    "X": (11, "Статистика, корреляция и регрессия"),
    "XI": (11, "Дискретные и непрерывные распределения"),
    "XII": (11, "Дискретные и непрерывные распределения"),
    "XIII": (11, "Статистика, корреляция и регрессия"),
    "XIV": (11, "Случайные величины"),
}

_GALITSKY_SEC_META: dict[str, tuple[int, str]] = {
    "1": (8, "Повторение курса алгебры 7 класса"),
    "2": (8, "Рациональные дроби"),
    "3": (8, "Делимость целых чисел"),
    "4": (8, "Квадратные корни"),
    "5": (8, "Квадратные уравнения"),
    "6": (8, "Неравенства"),
    "7": (8, "Степень с целым показателем"),
    "8": (9, "Функции и квадратный трёхчлен"),
    "9": (9, "Уравнения и системы уравнений"),
    "10": (9, "Системы уравнений"),
    "11": (9, "Неравенства и метод интервалов"),
    "12": (9, "Числовые последовательности и прогрессии"),
    "13": (9, "Тригонометрические выражения и формулы"),
}

# Chapter number -> (grade, grades, subject, topic, default bare-formula prefix)
_SKANAVI_CHAPTER_META: dict[int, tuple[int, tuple[int, ...], str, str, str]] = {
    1: (9, (9,), "Алгебра", "Выражения и вычисления", "Вычислите значение выражения:"),
    2: (9, (9, 10), "Алгебра", "Рациональные дроби", "Упростите выражение:"),
    3: (10, (10, 11), "Алгебра и начала математического анализа", "Тригонометрические выражения и формулы", "Упростите тригонометрическое выражение:"),
    4: (9, (9,), "Алгебра", "Числовые последовательности и прогрессии", ""),
    5: (10, (10, 11), "Вероятность и статистика", "Комбинаторика и бином Ньютона", ""),
    6: (9, (9, 10), "Алгебра", "Уравнения и системы уравнений", "Решите уравнение:"),
    7: (10, (10, 11), "Алгебра и начала математического анализа", "Логарифмы", "Решите уравнение:"),
    8: (10, (10, 11), "Алгебра и начала математического анализа", "Тригонометрические функции и уравнения", "Решите уравнение:"),
    9: (10, (10, 11), "Алгебра и начала математического анализа", "Неравенства и метод интервалов", "Решите неравенство:"),
    10: (9, (8, 9), "Геометрия", "Избранные теоремы планиметрии", ""),
    11: (11, (10, 11), "Геометрия", "Многогранники и сечения", ""),
    12: (11, (10, 11), "Геометрия", "Объёмы и комбинации тел", ""),
    13: (9, (9, 10), "Алгебра", "Текстовые задачи", ""),
    14: (11, (10, 11), "Алгебра и начала математического анализа", "Задачи с параметром", ""),
    15: (11, (11,), "Алгебра и начала математического анализа", "Производная и исследование функций", ""),
    16: (11, (10, 11), "Геометрия", "Объёмы и комбинации тел", ""),
    17: (11, (10, 11), "Геометрия", "Векторы и метод координат в пространстве", ""),
    18: (11, (11,), "Алгебра и начала математического анализа", "Многочлены и комплексные числа", ""),
}

SDAMGIA_EXAM_META: dict[str, tuple[int, str]] = {
    "vpr5": (5, "Математика"),
    "vpr6": (6, "Математика"),
    "vpr7": (7, "Алгебра"),
    "vpr8": (8, "Алгебра"),
    "oge": (9, "Подготовка к ОГЭ"),
    "ege": (11, "Подготовка к ЕГЭ"),
    "egeb": (11, "Подготовка к ЕГЭ"),
}


# ---------------------------------------------------------------------------
# Shared normalization, fingerprinting, and quality flags
# ---------------------------------------------------------------------------

def prompt_fingerprint(prompt: str) -> str:
    """16-hex SHA-256 prefix of lowercased whitespace/punctuation-normalized prompt."""
    norm = (prompt or "").lower().replace("ё", "е")
    norm = re.sub(r"[\s\u00a0]+", " ", norm).strip()
    norm = re.sub(r"[.,;:!?«»\"'()\[\]{}—–\-]", "", norm)
    norm = re.sub(r"\s+", " ", norm).strip()
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()[:16]


def detect_has_figure(text: str) -> bool:
    """Return True if prompt text references a figure, chart, or diagram."""
    if not text:
        return False
    return bool(FIGURE_RE.search(text))


def _has_unbalanced_dollars(text: str) -> bool:
    if not text or "$" not in text:
        return False
    # Strip paired backslashes first, then escaped `\$`, so `\\$` stays an unescaped `$`
    cleaned = re.sub(r"\\\\", "", text).replace(r"\$", "")
    # Remove $$...$$ blocks first
    cleaned = re.sub(r"\$\$.*?\$\$", "", cleaned, flags=re.S)
    if "$$" in cleaned:
        return True
    return cleaned.count("$") % 2 != 0


def detect_has_dirty_ocr(prompt: str, raw_answer: str = "") -> bool:
    """Detect unreadable OCR artifacts, PUA chars, repeat loops, or severe script corruption."""
    combined = f"{prompt}\n{raw_answer}"
    if DIRTY_OCR_PUA_RE.search(combined):
        return True
    if DIRTY_OCR_GLYPH_RE.search(combined):
        return True
    if DIRTY_OCR_REPEAT_RE.search(combined):
        return True
    if _has_unbalanced_dollars(prompt) or _has_unbalanced_dollars(raw_answer):
        return True
    # Strip math segments before checking mixed-script prose corruption
    prose = re.sub(r"\$\$.*?\$\$|\$[^$]*\$", " ", combined, flags=re.S)
    mixed = [w for w in _MIXED_SCRIPT_WORD_RE.findall(prose) if len(w) >= 4]
    # Flag if prose has multiple corrupted mixed-script words or a heavily corrupted long word
    if len(mixed) >= 2:
        return True
    if any(len(w) >= 7 and re.search(r"[a-z]{2,}", w) and re.search(r"[а-яё]{2,}", w) for w in mixed):
        return True
    return False


def slugify_id(value: str) -> str:
    """Convert an arbitrary string into a compact ASCII-safe slug for candidate_id."""
    translit = {
        "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e",
        "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
        "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
        "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sch",
        "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
    }
    out = []
    for ch in value.lower():
        if ch in translit:
            out.append(translit[ch])
        elif ch.isascii() and (ch.isalnum() or ch in "-_"):
            out.append(ch)
        else:
            out.append("-")
    slug = re.sub(r"-{2,}", "-", "".join(out)).strip("-")
    return slug[:64] or "item"


def make_candidate(
    *,
    candidate_id: str,
    source: str,
    source_id: str,
    source_ref: str,
    textbook_id: str | None = None,
    section_ref: str | None = None,
    url: str | None,
    grade: int | None,
    grades: list[int],
    subject: str,
    exam: str | None,
    topic_hint: str,
    difficulty_hint: int,
    exercise_number: str | None,
    sub_label: str | None,
    parent_prompt: str | None,
    prompt: str,
    raw_answer: str,
    options: list[str] | None = None,
    hint: str | None = None,
    solution: str | None = None,
    has_figure: bool | None = None,
    has_dirty_ocr: bool | None = None,
    needs_llm_math_cleanup: bool = False,
) -> dict[str, Any]:
    """Build a candidate record conforming strictly to the shared 31-key JSONL contract."""
    clean_prompt = _clean_text(prompt)
    clean_answer = _clean_text(raw_answer)
    clean_parent = _clean_text(parent_prompt) if parent_prompt else None
    clean_hint = _clean_text(hint) if hint else None
    clean_solution = _clean_text(solution) if solution else None
    clean_topic = _clean_topic(topic_hint)
    clean_tb_id = textbook_id.strip().lower() if isinstance(textbook_id, str) and textbook_id.strip() else None
    clean_sec_ref = _clean_text(section_ref)[:200] if section_ref else None
    clean_ex_num = exercise_number.strip().rstrip("*") if isinstance(exercise_number, str) and exercise_number.strip() else None

    fig = bool(has_figure) if has_figure is not None else detect_has_figure(clean_prompt)
    dirty = bool(has_dirty_ocr) if has_dirty_ocr is not None else detect_has_dirty_ocr(clean_prompt, clean_answer)

    return {
        "candidate_id": candidate_id[:80],
        "fingerprint": prompt_fingerprint(clean_prompt),
        "source": source,
        "source_id": source_id,
        "source_ref": source_ref,
        "textbook_id": clean_tb_id,
        "section_ref": clean_sec_ref or None,
        "url": url,
        "grade": grade,
        "grades": grades,
        "subject": subject,
        "exam": exam,
        "topic_hint": clean_topic,
        "difficulty_hint": max(1, min(5, int(difficulty_hint))),
        "exercise_number": clean_ex_num,
        "sub_label": sub_label,
        "parent_prompt": clean_parent,
        "prompt": clean_prompt,
        "raw_answer": clean_answer,
        "options": options,
        "hint": clean_hint,
        "solution": clean_solution,
        "has_figure": fig,
        "has_dirty_ocr": dirty,
        "needs_llm_math_cleanup": bool(needs_llm_math_cleanup),
        "inferred_type": None,
        "normalized_answer": None,
        "variables": [],
        "sympy_status": "skipped",
        "sympy_note": None,
        "sympy_computed": None,
    }


def _clean_text(text: str | None) -> str:
    if not text:
        return ""
    s = text.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ")
    # Rejoin Russian hyphenated line breaks (`многочле-\nна` -> `многочлена`)
    s = re.sub(r"([а-яА-ЯёЁ])-\s*\n\s*([а-яА-ЯёЁ])", r"\1\2", s)
    # Collapse internal newlines to spaces while keeping display math readable
    s = re.sub(r"[ \t]*\n[ \t]*", " ", s)
    s = re.sub(r"[ \t]{2,}", " ", s)
    # Strip markdown bold wrappers around whole tokens inside extracted text if stray
    return s.strip()


def _clean_topic(topic: str | None) -> str:
    if not topic:
        return ""
    s = re.sub(r"^#{1,4}\s*", "", topic.strip())
    s = s.replace("**", "").replace("*", "")
    s = re.sub(r"\s+", " ", s).strip(" .:-")
    # Strip trailing page numbers like `§ 1. Числа и выражения 11`
    s = re.sub(r"\s+\d{1,3}$", "", s).strip()
    return s[:120]


def normalize_sub_label(raw: str) -> str:
    """Normalize a single OCR sub-item label (`a`->`а`, `b`->`б`, `6`->`б`, `r`->`г`, `d`->`д`, `e`->`е`, `B`->`в`)."""
    token = raw.strip().rstrip(").").strip()
    if not token:
        return ""
    if token.isdigit() and token != "6":
        return token
    return SUB_LABEL_LOOKALIKES.get(token, token.lower())


def normalize_sub_label_sequence(raw_labels: list[str]) -> list[str]:
    """Context-aware normalization of an ordered list of raw sub-labels in one exercise or answer block.

    Handles three real GPU-OCR patterns:
      1. Numeric sequences `1) 2) 3) 4) 5) 6)`: keeps `'6'` numeric instead of converting to `'б'`.
      2. Latin alphabetical OCR `a) b) c) d)`: maps `a->а, b->б, c->в, d->г, e->д`.
      3. Cyrillic lookalike OCR `a) 6) b) r) d) e)`: maps `6->б`, `b->в` (when preceded by `б`/`6`), `r->г`, `d->д`, `e->е`.
    """
    cleaned = [r.strip().rstrip(").").strip() for r in raw_labels]
    if not cleaned:
        return []

    # Case 1: numeric sub-item list (e.g. Merzlyak / Vilenkin `1) 2) 3) 4) 5) 6)`)
    digit_count = sum(1 for c in cleaned if c.isdigit())
    non_six_digits = sum(1 for c in cleaned if c.isdigit() and c != "6")
    if non_six_digits >= 1 and digit_count >= len(cleaned) * 0.6:
        return [c for c in cleaned]

    # Case 2: Latin a, b, c, d sequence (contains `c` right after `b` and no `б`/`6`)
    lower_set = {c.lower() for c in cleaned}
    has_cyr_b = "б" in lower_set or "6" in lower_set
    if "c" in lower_set and not has_cyr_b and ("a" in lower_set or "b" in lower_set):
        return [LATIN_SEQ_TO_RU.get(c.lower(), normalize_sub_label(c)) for c in cleaned]

    # Case 3: Cyrillic + OCR lookalikes (`a)->а`, `6)->б`, `b)->б` OR `b)->в` after `б`/`6`!)
    result: list[str] = []
    seen_b = False
    for idx, tok in enumerate(cleaned):
        if tok in ("б", "Б", "6"):
            result.append("б")
            seen_b = True
        elif tok == "b":
            if seen_b:
                result.append("в")
            else:
                # Look ahead: if next token is `в`/`B` -> this `b` is `б`;
                # if previous was `а`/`a` and next is `г`/`r` -> keep brief default `б` unless `б` already seen
                result.append("б")
                seen_b = True
        elif tok in ("c", "C"):
            # `c)` in Nikolsky sometimes OCR'd for `в)` when preceded by `б)`!
            if seen_b and "в" not in result:
                result.append("в")
            else:
                result.append("с")
        else:
            norm = normalize_sub_label(tok)
            if norm == "б":
                seen_b = True
            result.append(norm)
    return result


# ---------------------------------------------------------------------------
# Source 1: 10 GPU-OCR Textbooks
# ---------------------------------------------------------------------------

_PAGE_SPLIT_RE = re.compile(r"(?m)^(?=(?:##\s*Страница\s+\d+|<!--\s*page\s+\d+\s*-->))")
_PAGE_HEADER_RE = re.compile(r"^(?:##\s*Страница\s+(\d+)|<!--\s*page\s+(\d+)\s*-->)")

# Matches sub-item markers like `а)`, `б)`, `a)`, `6)`, `b)`, `r)`, `d)`, `e)`, `B)`, `1)`, `2)`
# Requires delimiter boundary before marker and whitespace or math after `)`.
_SUB_MARKER_RE = re.compile(
    r"(?:^|(?<=[\s;.\n]))"
    r"(?:\*\*)?"
    r"([абвгдежзиклмнопАБВГДЕЖЗИКЛМНaAbBcCdDeErvgkB6]|[1-9]\d?)"
    r"\s*[)\}]"
    r"(?:\*\*)?"
    r"(?=\s|[\$(«\"'\-0-9а-яА-ЯёЁA-Za-z])"
)

# Grouped sub-labels in answers, e.g. `a), б), д) Нет.` or `a), 6), b) Да;`
_GROUPED_SUB_PREFIX_RE = re.compile(
    r"^((?:(?:[абвгдежзиклмнопАБВГДЕЖЗИКЛМНaAbBcCdDeErvgkB6])\s*\)\s*,\s*)+)"
    r"([абвгдежзиклмнопАБВГДЕЖЗИКЛМНaAbBcCdDeErvgkB6])\s*\)\s*"
)


def _split_pages(text: str) -> dict[int, str]:
    """Split a GPU-OCR markdown file into `{page_num: page_body}`."""
    parts = _PAGE_SPLIT_RE.split(text)
    pages: dict[int, str] = {}
    for part in parts:
        m = _PAGE_HEADER_RE.match(part)
        if m:
            pnum = int(m.group(1) or m.group(2))
            body = part[m.end() :].strip()
            pages[pnum] = body
    if not pages:
        # Fallback if test fixture has no page headers
        pages[1] = text
    return pages


def _strip_latex_bold_markers(s: str) -> str:
    return re.sub(r"\*\*([^*]+)\*\*", r"\1", s)


def _split_subitems(block_text: str, *, is_answer: bool = False) -> tuple[str, dict[str, str]]:
    """Split an exercise or answer block into `(parent_text, {normalized_sub_label: sub_text})`.

    Supports:
      - Standard Cyrillic/OCR sub-labels `а) ...; б) ...; в) ...`
      - Numeric sub-items `1) ...; 2) ...`
      - Grouped answer sub-labels `а), б), д) Да; в) Нет`
    """
    # Strip markdown bold stars around sub-labels so `**а)**` is recognized cleanly
    work = re.sub(r"\*\*([а-яА-ЯёЁa-zA-Z0-9]{1,2}\s*\))\*\*", r"\1", block_text)
    if is_answer:
        # Fix Nikolsky GPU-OCR quirk where italic `д)` in answers becomes `$\pi)$`
        work = re.sub(r"\$\\pi\)\$", "д)", work)
    work = work.replace("\r\n", "\n")

    # Find candidate sub-item markers outside `$...$` math spans!
    math_spans: list[tuple[int, int]] = []
    for mm in re.finditer(r"\$\$.*?\$\$|\$[^$\n]*\$", work, re.S):
        math_spans.append((mm.start(), mm.end()))

    def _in_math(pos: int) -> bool:
        for a, b in math_spans:
            if a <= pos < b:
                return True
        return False

    matches: list[tuple[int, int, str]] = []
    for m in _SUB_MARKER_RE.finditer(work):
        if _in_math(m.start()):
            continue
        raw_lbl = m.group(1)
        # Guard against closing paren of a parenthetical word or number like `(рис. 5)` or `(1)`
        before = work[: m.start()]
        # Check if there is an unclosed `(` right before this token within 40 chars
        last_open = before.rfind("(")
        last_close = before.rfind(")")
        if last_open > last_close and (m.start() - last_open) <= 45:
            continue
        # Guard against multi-digit numbers > 20 being treated as sub-items
        if raw_lbl.isdigit() and int(raw_lbl) > 20:
            continue
        # For `6)` as first marker: only allow if followed by `б`/`в`/`b`/`г`/`r` or preceded by `а`/`a`
        matches.append((m.start(), m.end(), raw_lbl))

    if not matches:
        return block_text.strip(), {}

    # Filter false-positive single isolated markers (e.g. a lone `1)` or `а)` in prose)
    # Wait: in answers, a single sub-item IS valid (e.g. `1089. a) (3; 0,5)` or `984. в) 5`),
    # whereas in exercise prompts, a single `1)` inside a word problem might not be a sub-item
    # unless preceded by `:` or newline or at start.
    valid_matches: list[tuple[int, int, str]] = []
    for idx, (s_pos, e_pos, lbl) in enumerate(matches):
        # Reject lowercase Latin single letters like `x)` or `y)` or `n)` that aren't valid sub-labels
        if not lbl.isdigit() and lbl not in SUB_LABEL_LOOKALIKES and lbl.lower() not in ("c", "f"):
            continue
        valid_matches.append((s_pos, e_pos, lbl))

    if not valid_matches:
        return block_text.strip(), {}

    # Reject if there's only 1 match and it's a random high digit like `5)` without `1)` (unless is_answer)
    if len(valid_matches) == 1 and not is_answer:
        only_lbl = valid_matches[0][2]
        if only_lbl.isdigit() and only_lbl != "1":
            return block_text.strip(), {}
        if not only_lbl.isdigit() and normalize_sub_label(only_lbl) not in ("а", "б", "в"):
            return block_text.strip(), {}

    # Check if numeric vs alphabetic labels are mixed; keep the dominant kind
    alpha_matches = [m for m in valid_matches if not m[2].isdigit() or m[2] == "6"]
    digit_matches = [m for m in valid_matches if m[2].isdigit()]
    if digit_matches and any(m[2] == "1" for m in digit_matches) and len(digit_matches) >= len(alpha_matches):
        chosen = digit_matches
    else:
        # Remove digits except `6` (OCR lookalike for `б`) if we're in alphabetic mode
        chosen = [m for m in valid_matches if not m[2].isdigit() or m[2] == "6"]
        # If `6` is the ONLY match in alphabetic mode and not is_answer, ignore it
        if len(chosen) == 1 and chosen[0][2] == "6" and not is_answer:
            return block_text.strip(), {}

    if not chosen:
        return block_text.strip(), {}

    # Collapse grouped answer markers like `a), 6), b) Да` where only `,` sits between consecutive markers
    groups: list[tuple[int, int, list[str]]] = []
    i = 0
    while i < len(chosen):
        start_i, end_i, lbl_i = chosen[i]
        lbls = [lbl_i]
        cur_end = end_i
        while i + 1 < len(chosen):
            next_s, next_e, next_lbl = chosen[i + 1]
            between = work[cur_end:next_s].strip()
            if between in (",", "и", ", и"):
                lbls.append(next_lbl)
                cur_end = next_e
                i += 1
            else:
                break
        groups.append((start_i, cur_end, lbls))
        i += 1

    # Normalize ALL raw labels in order across all groups
    flat_raw = [lbl for _, _, lbls in groups for lbl in lbls]
    flat_norm = normalize_sub_label_sequence(flat_raw)

    parent_text = work[: groups[0][0]].strip()
    subs: dict[str, str] = {}
    cursor = 0
    for g_idx, (g_start, g_end, lbls) in enumerate(groups):
        next_start = groups[g_idx + 1][0] if g_idx + 1 < len(groups) else len(work)
        val = work[g_end:next_start].strip()
        # Strip trailing `;` or `,` (but keep trailing `.` inside sentences or strip simple `;`)
        val = val.rstrip(";").strip()
        if is_answer:
            val = val.rstrip(".,;").strip()
        norm_lbls = flat_norm[cursor : cursor + len(lbls)]
        cursor += len(lbls)
        if not val:
            continue
        for nl in norm_lbls:
            if nl and nl not in subs:
                subs[nl] = val

    return parent_text, subs


def _compose_subitem_prompt(parent_prompt: str | None, sub_body: str) -> str:
    """Cleanly compose `parent_prompt` + sub-item body into a standalone prompt."""
    body = _clean_text(sub_body).rstrip(";").strip()
    parent = _clean_text(parent_prompt) if parent_prompt else ""
    if not parent:
        if body and body[-1] not in ".?!:":
            return body + "."
        return body
    if parent.endswith((":", "—", "-")):
        composed = f"{parent} {body}"
    elif parent.endswith((".", "?", "!")):
        composed = f"{parent} {body}"
    else:
        composed = f"{parent}: {body}"
    if composed and composed[-1] not in ".?!":
        composed += "."
    return composed


def _parse_answer_section_standard(
    pages: dict[int, str],
    spec: TextbookSpec,
) -> dict[str, tuple[str, int]]:
    """Parse answer blocks `{join_key: (raw_answer_block, answer_page)}` for standard & dotted textbooks.

    Guards against 2-column OCR glitches (e.g. Makarychev 7 p.253) by checking monotonicity
    and rejecting duplicate/colliding answer keys on glitch pages.
    """
    start_p, end_p = spec.answer_pages
    # Build regex for answer numbers based on num_style and bold_answer_nums
    if spec.num_style == "dotted":
        # Match `1.11.`, `**1.8.**`, `**1.8**.`, `40.36.`, `1.032.`, `**1.55\*.**`
        if spec.bold_answer_nums:
            num_re = re.compile(
                r"(?:^|(?<=[\s\n]))\*\*(\d{1,2}\.\d{1,3})(?:\\?\*)?(?:\.\*\*|\*\*\.)(?=\s)"
            )
        else:
            num_re = re.compile(
                r"(?:^|(?<=[\s\n]))(?:\*\*)?(\d{1,2}\.\d{1,3})(?:\\?\*)?(?:\*\*)?\.(?:\*\*)?(?=\s)"
            )
    elif spec.num_style == "dotted_plus_review":
        # Both `1.5.` (chapter answers) and `74.` (review answers on p.424–428)
        num_re = re.compile(
            r"(?:^|(?<=[\s\n]))(?:\*\*)?(\d{1,2}\.\d{1,3}|\d{1,4})(?:\\?\*)?(?:\*\*)?\.(?:\*\*)?(?=\s)"
        )
    elif spec.bold_answer_nums:
        # Strict bold integer keys (`**29.**` or `**361**.`) so unbolded numeric answer values (`942.`) never hijack monotonicity!
        num_re = re.compile(
            r"(?:^|(?<=[\s\n]))\*\*(\d{1,4})(?:\\?\*)?(?:\.\*\*|\*\*\.)(?=\s)"
        )
    else:
        # Standard integer exercises `15.`, `412.`, `**1001.**`, `**361**.`
        num_re = re.compile(
            r"(?:^|(?<=[\s\n]))(?:\*\*)?(\d{1,4})(?:\\?\*)?(?:\*\*)?\.(?:\*\*)?(?=\s)"
        )

    # Concatenate answer pages while remembering page offsets
    chunks: list[tuple[int, int, int]] = []  # (start_off, end_off, page_num)
    buf_parts: list[str] = []
    offset = 0
    for pnum in sorted(pages):
        if not (start_p <= pnum <= end_p):
            continue
        pbody = pages[pnum]
        # Strip running header lines like `Ответы`, `Глава I`, `§ 1`, bare page numbers
        lines = []
        for line in pbody.splitlines():
            st = line.strip()
            if re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?Ответы(?:\s+и\s+указания)?(?:\*\*)?$", st, re.I):
                continue
            if re.match(r"^\$?\d{2,3}\$?$", st):
                continue
            if re.search(r"ЭБС\s+Лань|©\s*АО\s*«?Издательство", st, re.I):
                continue
            lines.append(line)
        cleaned = "\n".join(lines).strip()
        if not cleaned:
            continue
        if buf_parts:
            buf_parts.append("\n")
            offset += 1
        chunks.append((offset, offset + len(cleaned), pnum))
        buf_parts.append(cleaned)
        offset += len(cleaned)

    full = "".join(buf_parts)
    if not full:
        return {}

    def _page_at(pos: int) -> int:
        for a, b, pn in chunks:
            if a <= pos <= b:
                return pn
        return start_p

    # Locate math spans so decimals or numbers inside `$...$` aren't mistaken for exercise numbers.
    # Bound span length so an unclosed `$$` on an OCR page never swallows subsequent pages!
    math_spans = [
        (m.start(), m.end())
        for m in re.finditer(r"\$\$[^$]{1,350}?\$\$|\$[^$\n]{1,200}?\$", full, re.S)
    ]

    def _in_math(pos: int) -> bool:
        for a, b in math_spans:
            if a <= pos < b:
                return True
        return False

    # Detect review section start (for nikolsky-10-11 `Задания для повторения` / nikolsky-9 `Задания на исследование`)
    review_reset_pos: int | None = None
    m_res = re.search(r"(?i)Задания\s+на\s+исследование", full)
    if m_res:
        # Stop before `Задания на исследование` in nikolsky-9 (separate 1..N numbering)
        full = full[: m_res.start()]
    m_chk = re.search(r"(?i)(?:#{1,4}\s*)?(?:\*\*)?Ответы\s+к\s+заданиям\s+«?Проверь\s+себя", full)
    if m_chk:
        # Stop before `Ответы к заданиям «Проверь себя!»` in alimov-10-11 (separate 1..N per chapter)
        full = full[: m_chk.start()]
    if spec.stop_answer_re:
        m_stop = re.search(spec.stop_answer_re, full)
        if m_stop:
            full = full[: m_stop.start()]

    # Collect raw hits
    hits: list[tuple[int, int, str, int]] = []  # (start, end, key, page)
    in_review = False
    for m in num_re.finditer(full):
        if _in_math(m.start()):
            continue
        num_str = m.group(1)
        # Skip heading markers like `§ 1.` or `Глава 1.` or `п. 91.` or `стр. 12.` or `рис. 4.`
        prefix = full[max(0, m.start() - 15) : m.start()]
        if re.search(r"(?i)(?:§|Глава|п\.|рис\.|стр\.|задачи|задач|пример)\s*$", prefix):
            continue
        # Skip numbers immediately preceded by `-`, `+`, `=`, `/`, `(`, `,` (math values like `- 5.`)
        if re.search(r"[-+=/(,;]\s*$", prefix) and not re.search(r"[.;\n]\s*$", prefix):
            continue
        # Skip year numbers (e.g. `1980.`, `2010.`) while preserving high exercise numbers (e.g. Alimov 1601..1624)
        if "." not in num_str and int(num_str) > 1800:
            continue
        # Skip numbers that look like sentence-ending numeric answers followed by a new sentence?
        # Wait: in answers like `**980. 64.** **984. a)**`, `64.` is the ANSWER to 980, NOT exercise 64!
        # Checking monotonicity cleanly distinguishes `64.` (answer to 980) from exercise `984.`!!
        pnum = _page_at(m.start())
        hits.append((m.start(), m.end(), num_str, pnum))

    # Filter hits using monotonicity!
    filtered: list[tuple[int, int, str, int]] = []
    seen_counts: dict[str, int] = {}
    last_val: tuple[int, int] = (0, 0)

    def _num_tuple(s: str) -> tuple[int, int]:
        if "." in s:
            a, b = s.split(".", 1)
            return (int(a), int(b))
        return (int(s), 0)

    # For dotted_plus_review: detect transition from dotted (`14.7.`) to integer review (`1.`, `74.`)
    saw_dotted = False
    for idx, (s_pos, e_pos, num_str, pnum) in enumerate(hits):
        is_dotted = "." in num_str
        val = _num_tuple(num_str)

        if spec.num_style == "dotted_plus_review":
            if is_dotted:
                saw_dotted = True
            elif saw_dotted and not in_review:
                # Transition to review exercises once we passed §14 (p.424+)
                if pnum >= 424:
                    in_review = True
                    last_val = (0, 0)
                else:
                    # Plain integer inside dotted section is an answer value (e.g. `1.`), not an exercise number!
                    continue
            elif not saw_dotted and not is_dotted:
                continue

        # Monotonicity guard:
        # In answers, exercise numbers strictly increase (except minor OCR 2-column hiccups or chapter resets).
        # Specifically: an answer value like `64.` after `980.` has val=(64,0) << last_val=(980,0)!
        if filtered:
            prev_val = last_val
            if val <= prev_val:
                # Look ahead to see if the next 2 hits resume from `val` (genuine reset) or stay near `prev_val` (noise/glitch)
                ahead_vals = [_num_tuple(h[2]) for h in hits[idx + 1 : idx + 4]]
                if pnum in spec.glitch_answer_pages:
                    # Glitch page (e.g. makarychev-7 p.253): allow `966` after false-start `979` ONLY if subsequent hits increase from `val`!
                    increasing_from_val = sum(1 for av in ahead_vals if val < av < prev_val or av > val) >= 2
                    if increasing_from_val and prev_val[0] - val[0] <= 20:
                        # The previous hit was likely the out-of-order glitch! Mark previous as colliding/dropped if needed
                        if filtered and filtered[-1][3] in spec.glitch_answer_pages:
                            bad_key = filtered.pop()[2]
                            seen_counts[bad_key] = seen_counts.get(bad_key, 0) + 2
                        last_val = val
                    else:
                        # e.g. `64.` after `980.`, or second `979.` after `991.` -> skip!
                        if val[0] == prev_val[0] or (prev_val[0] - val[0] <= 20):
                            seen_counts[num_str] = seen_counts.get(num_str, 0) + 1
                        continue
                else:
                    # Non-glitch page: e.g. numeric answer `3.` or `0.` inside answer to `38.5.` -> skip!
                    continue
            # Also reject wild forward jump followed immediately by return to previous range
            # (e.g. decimal `15.5.` inside dotted answers or year/value `1980.` inside integer answers)
            if "." in num_str and (val[0] - prev_val[0]) > 2:
                ahead_dotted = [_num_tuple(h[2]) for h in hits[idx + 1 : idx + 5] if "." in h[2]]
                if ahead_dotted and all(av[0] < val[0] for av in ahead_dotted):
                    continue
            if "." not in num_str and (val[0] - prev_val[0]) > 80:
                ahead_ints = [_num_tuple(h[2]) for h in hits[idx + 1 : idx + 4] if "." not in h[2]]
                if ahead_ints and all(av[0] < val[0] for av in ahead_ints):
                    continue

        key = f"rep-{num_str}" if in_review else num_str
        filtered.append((s_pos, e_pos, key, pnum))
        seen_counts[key] = seen_counts.get(key, 0) + 1
        last_val = val

    # Slice answer bodies between consecutive filtered hits
    answers: dict[str, tuple[str, int]] = {}
    for i, (s_pos, e_pos, key, pnum) in enumerate(filtered):
        if seen_counts.get(key, 0) > 1 and pnum in spec.glitch_answer_pages:
            # Drop colliding keys from known 2-column glitch page so we never attach wrong answer
            continue
        next_s = filtered[i + 1][0] if i + 1 < len(filtered) else len(full)
        body = full[e_pos:next_s].strip()
        # Strip trailing chapter/section header that precedes next chapter's answers
        body = re.sub(r"\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Глава\s+[IVX0-9]+|ГЛАВА\s+[IVX0-9]+|Ответы\s+к\s+главе\s+\d+|§\s*\d+\*?)(?:\*\*)?\s*$", "", body).strip()
        # Strip trailing `Задания для повторения` header
        body = re.sub(r"\s*Задания\s+для\s+повторения\s*$", "", body, flags=re.I).strip()
        # Strip dangling trailing exercise number at EOF (e.g. `**8.340.**` with no answer text yet)
        body = re.sub(r"\s*\*\*\d{1,2}\.\d{1,3}\.?\*\*\s*$", "", body).strip()
        if body and key not in answers:
            answers[key] = (body, pnum)

    return answers


def _parse_answer_section_smirnov(
    pages: dict[int, str],
    spec: TextbookSpec,
) -> dict[str, tuple[str, int]]:
    """Parse Smirnov 10-11 answers grouped by `§ N. 1. ... 2. ...` -> key `§{N}.{num}`."""
    start_p, end_p = spec.answer_pages
    chunks: list[tuple[int, int, int]] = []
    parts: list[str] = []
    off = 0
    for pnum in sorted(pages):
        if not (start_p <= pnum <= end_p):
            continue
        cleaned = re.sub(r"(?m)^\s*(?:ОТВЕТЫ|\d{2,3})\s*$", "", pages[pnum]).strip()
        if not cleaned:
            continue
        if parts:
            parts.append("\n")
            off += 1
        chunks.append((off, off + len(cleaned), pnum))
        parts.append(cleaned)
        off += len(cleaned)
    full = "".join(parts)
    if not full:
        return {}

    def _page_at(pos: int) -> int:
        for a, b, pn in chunks:
            if a <= pos <= b:
                return pn
        return start_p

    sec_re = re.compile(r"§\s*(\d+)\*?\.")
    sec_matches = list(sec_re.finditer(full))
    answers: dict[str, tuple[str, int]] = {}
    num_re = re.compile(r"(?:^|(?<=[\s\n]))(\d{1,2})\.(?=\s)")

    for idx, sm in enumerate(sec_matches):
        sec_num = sm.group(1)
        sec_start = sm.end()
        sec_end = sec_matches[idx + 1].start() if idx + 1 < len(sec_matches) else len(full)
        sec_body = full[sec_start:sec_end]
        math_spans = [
            (m.start(), m.end())
            for m in re.finditer(r"\$\$[^$]{1,350}?\$\$|\$[^$\n]{1,200}?\$", sec_body, re.S)
        ]

        def _in_math(pos: int) -> bool:
            return any(a <= pos < b for a, b in math_spans)

        num_hits: list[tuple[int, int, int]] = []
        last_n = 0
        for nm in num_re.finditer(sec_body):
            if _in_math(nm.start()):
                continue
            n = int(nm.group(1))
            if n <= last_n or n > 60:
                continue
            num_hits.append((nm.start(), nm.end(), n))
            last_n = n

        for j, (ns, ne, n) in enumerate(num_hits):
            n_next = num_hits[j + 1][0] if j + 1 < len(num_hits) else len(sec_body)
            ans_txt = sec_body[ne:n_next].strip()
            if ans_txt:
                key = f"§{sec_num}.{n}"
                if key not in answers:
                    answers[key] = (ans_txt, _page_at(sec_start + ns))
    return answers


def _compute_textbook_difficulty(
    default_difficulty: int,
    grade: int | None,
    *,
    is_starred: bool = False,
    in_hard_section: bool = False,
) -> int:
    diff = max(1, min(5, int(default_difficulty)))
    if is_starred or in_hard_section:
        g = grade if isinstance(grade, int) else 8
        if g >= 9:
            return 5
        if g >= 7:
            return max(diff + 1, 4)
        return min(5, diff + 2)
    return diff


def _build_section_ref(chapter_num: str | None, sec_num: str | None, fallback_topic: str) -> str | None:
    parts: list[str] = []
    if chapter_num:
        parts.append(f"Глава {chapter_num}")
    if sec_num:
        parts.append(f"§ {sec_num}")
    if parts:
        return ", ".join(parts)
    clean_fb = _clean_topic(fallback_topic)
    return clean_fb[:200] if clean_fb else None


def _extract_body_exercises(
    pages: dict[int, str],
    spec: TextbookSpec,
    valid_answer_keys: set[str],
) -> list[dict[str, Any]]:
    """Extract exercise blocks from body pages with chapter/section topic tracking and shared range headers."""
    start_p, end_p = spec.body_pages
    exercises: list[dict[str, Any]] = []

    current_chapter = ""
    current_chapter_num: str | None = None
    current_section = ""
    current_sec_num: str | None = None
    in_review = False
    in_hard_section = False
    current_group_diff: int | None = None  # Skanavi Группа А=3, Б=4, В=5

    # Shared instruction header like `Решите неравенство (63—68):` or `**Решите уравнения (1.37—1.41):**`
    range_instruction: tuple[str, tuple[int, int], tuple[int, int]] | None = None
    range_re = re.compile(
        r"^(?:\*\*)?(.{8,140}?)\s*\(\s*(\d+(?:\.\d+)?)\s*[—–\-]\s*(\d+(?:\.\d+)?)\s*\)\s*[:.]?(?:\*\*)?\s*$"
    )

    def _num_tuple(s: str) -> tuple[int, int]:
        if "." in s:
            a, b = s.split(".", 1)
            return (int(a), int(b))
        return (int(s), 0)

    # Line-start exercise detector per numbering style (group 2 captures optional `*` hard-exercise marker)
    if spec.num_style == "dotted":
        ex_line_re = re.compile(r"^(?:#{1,4}\s*)?(?:\*\*)?(\d{1,2}\.\d{1,3})(\\?\*)?\.?(?:\*\*)?\s+(.+)$")
    elif spec.num_style == "dotted_plus_review":
        ex_line_dotted_re = re.compile(r"^(?:#{1,4}\s*)?(?:\*\*)?(\d{1,2}\.\d{1,3})(\\?\*)?\.?(?:\*\*)?\s+(.+)$")
        ex_line_int_re = re.compile(r"^(?:#{1,4}\s*)?(?:\*\*)?(\d{1,3})(\\?\*)?\.(?:\*\*)?\s+(.+)$")
    elif spec.num_style == "int_nodot":
        ex_line_re = re.compile(r"^(?:#{1,4}\s*)?(?:\*\*)?(\d{1,4})(\\?\*)?\.?(?:\*\*)?\s+(.+)$")
    elif spec.num_style == "section_int":
        ex_line_re = re.compile(r"^(?:#{1,4}\s*)?(?:\*\*)?(\d{1,3})(\\?\*)?\.(?:\*\*)?\s+(.+)$")
    else:
        ex_line_re = re.compile(r"^(?:#{1,4}\s*)?(?:\*\*)?(\d{1,4})(\\?\*)?\.(?:\*\*)?\s+(.+)$")

    cur_ex: dict[str, Any] | None = None
    in_section_exercises = (spec.num_style != "section_int") and (not spec.require_exercise_section)
    stop_body_pat = re.compile(spec.stop_body_re) if spec.stop_body_re else None
    stopped_body = False

    def _flush_current() -> None:
        nonlocal cur_ex
        if cur_ex is not None:
            cur_ex["raw_text"] = "\n".join(cur_ex["lines"]).strip()
            exercises.append(cur_ex)
            cur_ex = None

    for pnum in sorted(pages):
        if stopped_body:
            break
        if not (start_p <= pnum <= end_p):
            continue
        page_text = pages[pnum]
        # Skip legend / table-of-symbols pages (`Условные обозначения`)
        if pnum <= 8 and re.search(r"(?i)Условные\s+обозначения", page_text):
            continue
        for raw_line in page_text.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if stop_body_pat is not None and stop_body_pat.search(line):
                _flush_current()
                stopped_body = True
                break
            # Ignore isolated running page numbers, running part headers, and digital-library watermarks
            if re.match(r"^\$?\d{1,3}\$?$", line):
                continue
            if re.search(r"ЭБС\s+Лань|©\s*АО\s*«?Издательство", line, re.I):
                continue
            if re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?ЧАСТЬ\s+[I1V]+(?:\.|\b)", line):
                continue

            # Detect Skanavi difficulty group headers (`Группа А`, `Группа Б`, `Группа В` — incl. Latin A/B)
            if spec.slug == "skanavi":
                m_grp = re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?Группа\s+([АБВAB])(?:\*\*)?\s*$", line, re.I)
                if m_grp:
                    _flush_current()
                    g_ch = m_grp.group(1).upper()
                    current_group_diff = 3 if g_ch in ("А", "A") else (4 if g_ch in ("Б", "B") else 5)
                    continue

            # Detect review section start in Nikolsky 10
            if spec.num_style == "dotted_plus_review" and pnum >= 385 and re.search(
                r"(?i)Задания\s+для\s+повторения", line
            ):
                _flush_current()
                in_review = True
                in_hard_section = False
                current_section = "Задания для повторения"
                continue

            # Detect Chapter / Section headers (including Vysotsky Roman-numeral headers `# IV Графы`)
            m_ch = re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?(?:Глава|ГЛАВА)\s+([IVX0-9]+)\.?\s*(.*)$", line)
            if not m_ch and spec.slug.startswith("vysotsky-vis"):
                m_ch = re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?([IVX]{1,4})\s+([А-ЯЁ][а-яА-ЯёЁ\s,–-]{3,80})$", line)
            if m_ch and len(line) < 120:
                _flush_current()
                current_chapter_num = m_ch.group(1)
                in_hard_section = False
                if spec.require_exercise_section:
                    in_section_exercises = False
                rest = _clean_topic(m_ch.group(2))
                if rest:
                    current_chapter = rest
                continue

            m_sec = re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?§\s*(\d+)(\\?\*)?\.?\s*(.*)$", line)
            if m_sec and len(line) < 130:
                _flush_current()
                current_sec_num = m_sec.group(1)
                in_hard_section = bool(m_sec.group(2))
                if spec.num_style == "section_int" or spec.require_exercise_section:
                    in_section_exercises = False
                sec_title = _clean_topic(m_sec.group(3))
                if sec_title and not re.match(r"^\d+\)", sec_title):
                    current_section = sec_title
                continue

            # In require_exercise_section textbooks (Vysotsky ViS), numbered theory paragraphs (`# 12 ...`) and `**Вопросы**` pause exercise collection
            if spec.require_exercise_section:
                if re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?Вопросы(?:\s+для\s+повторения)?(?:\*\*)?\s*$", line, re.I):
                    _flush_current()
                    in_section_exercises = False
                    continue
                if re.match(r"^#{1,3}\s+\d{1,2}\*?\s+[А-ЯЁ]", line):
                    _flush_current()
                    in_section_exercises = False
                    sec_title = _clean_topic(re.sub(r"^#{1,3}\s+\d{1,2}\*?\s+", "", line))
                    if sec_title:
                        current_section = sec_title
                    continue

            # Detect hard-problem subsection headers across textbooks
            if re.match(
                r"^(?:#{1,4}\s*)?(?:\*\*)?(?:Задачи|Упражнения)\s+повышенн(?:ой|ого)\s+(?:трудности|сложности|уровня)(?:\*\*)?\s*$",
                line,
                re.I,
            ):
                _flush_current()
                in_hard_section = True
                if spec.num_style == "section_int" or spec.require_exercise_section:
                    in_section_exercises = True
                continue

            # In section_int / require_exercise_section textbooks, exercises begin after `Упражнения` / `Задачи` header
            if (spec.num_style == "section_int" or spec.require_exercise_section) and re.match(
                r"^(?:#{1,4}\s*)?(?:\*\*)?(?:Упражнения|Задачи(?:\s+повышенной\s+трудности|\s+для\s+повторения|\s+к\s+главе[^.]*)?)(?:\*\*)?\s*$",
                line,
                re.I,
            ):
                _flush_current()
                in_section_exercises = True
                continue

            if (spec.num_style == "section_int" or spec.require_exercise_section) and not in_section_exercises:
                continue

            # Detect shared range instruction headers like `Решите неравенство (63—68):`
            m_rng = range_re.match(line)
            if m_rng:
                _flush_current()
                lo = _num_tuple(m_rng.group(2))
                hi = _num_tuple(m_rng.group(3))
                if lo <= hi:
                    range_instruction = (m_rng.group(1).strip().rstrip(":") + ":", lo, hi)
                continue

            # Check if line starts a new exercise
            ex_num: str | None = None
            ex_star: bool = False
            ex_rest: str = ""
            if spec.num_style == "dotted_plus_review":
                m_ex = (ex_line_int_re if in_review else ex_line_dotted_re).match(line)
                if m_ex:
                    ex_num, ex_star, ex_rest = m_ex.group(1), bool(m_ex.group(2)), m_ex.group(3)
            else:
                m_ex = ex_line_re.match(line)
                if m_ex:
                    ex_num, ex_star, ex_rest = m_ex.group(1), bool(m_ex.group(2)), m_ex.group(3)

            if ex_num is not None:
                # Construct join_key and check against known answers to avoid confusing
                # paragraph headers (`12 Тетраэдр`), numbered lists in theory (`1. ...`), or formulas (`24 °C.`)
                if spec.num_style == "section_int":
                    if not current_sec_num:
                        if cur_ex is not None:
                            cur_ex["lines"].append(line)
                        continue
                    join_key = f"§{current_sec_num}.{ex_num}"
                elif spec.num_style == "dotted_plus_review" and in_review:
                    join_key = f"rep-{ex_num}"
                else:
                    join_key = ex_num

                is_known_ans = join_key in valid_answer_keys
                looks_like_unit = bool(
                    re.match(
                        r"^(?:см|мм|дм|м|км|кг|г|т|л|ч|мин|°C|°|ц|руб|коп|лет|года?|месяц|дней|дня|тыс\.|млн|млрд|чел|%)\b",
                        ex_rest,
                        re.I,
                    )
                )
                looks_like_wrapped_prose = (
                    spec.num_style == "int_nodot"
                    and not line.startswith("**")
                    and bool(re.match(r"^[а-яё]", ex_rest))
                    and not re.match(r"^[абвгдежзиклмн]\)", ex_rest)
                )
                looks_like_heading = (
                    spec.num_style == "int_nodot"
                    and "." not in line[: len(ex_num) + 3]
                    and len(ex_rest) < 35
                    and not ex_rest.endswith((".", "?", ":"))
                    and "$" not in ex_rest
                )
                looks_like_exercise = (
                    not looks_like_unit
                    and not looks_like_wrapped_prose
                    and not looks_like_heading
                    and (
                        is_known_ans
                        or (
                            (len(ex_rest) >= 12 or ex_rest.endswith(":") or re.match(r"^[аa1]\)", ex_rest))
                            and (
                                "." in ex_num
                                or (
                                    cur_ex is not None
                                    and cur_ex["num_raw"].isdigit()
                                    and ex_num.isdigit()
                                    and 0 < int(ex_num) - int(cur_ex["num_raw"]) <= 5
                                )
                            )
                        )
                    )
                )

                if looks_like_exercise:
                    _flush_current()
                    topic = current_section or current_chapter or spec.subject
                    shared_prompt: str | None = None
                    if range_instruction is not None:
                        r_text, r_lo, r_hi = range_instruction
                        nt = _num_tuple(ex_num)
                        if r_lo <= nt <= r_hi:
                            shared_prompt = r_text
                    cur_ex = {
                        "join_key": join_key,
                        "num_raw": ex_num,
                        "is_starred": ex_star,
                        "in_hard_section": in_hard_section,
                        "group_diff": current_group_diff,
                        "chapter_num": current_chapter_num,
                        "section_num": current_sec_num,
                        "section_ref": _build_section_ref(current_chapter_num, current_sec_num, topic),
                        "page": pnum,
                        "topic": topic,
                        "shared_prompt": shared_prompt,
                        "lines": [ex_rest],
                    }
                    continue

            # Stop collecting into current exercise when a theory / summary header appears
            if cur_ex is not None:
                if re.match(r"^(?:#{1,4}\s*)?(?:\*\*)?(?:ПРИМЕР\s+\d|Теорема\s|Определение\s|Свойство\s+\d|Вопросы\s+для\s+повторения|Контрольные\s+вопросы|Упражнения\s+для\s+повторения|Задача\s+от\s+мудрой\s+совы|Задания\s+в\s+тестовой\s+форме|Итоги\s+главы|Дружим\s+с\s+компьютером|ОСНОВНЫЕ\s+ФОРМУЛЫ)", line, re.I) or re.match(r"^#{1,3}\s", line):
                    _flush_current()
                elif len(cur_ex["lines"]) < 35:
                    cur_ex["lines"].append(line)

    _flush_current()
    return exercises


def extract_textbook_file(
    path: Path,
    spec: TextbookSpec | None = None,
) -> list[dict[str, Any]]:
    """Extract joined (exercise, answer) candidates from a single GPU-OCR textbook markdown file."""
    text = path.read_text(encoding="utf-8", errors="replace")
    pages = _split_pages(text)
    max_page = max(pages) if pages else 1

    # Auto-detect spec if called on a custom fixture in unit tests (or small synthetic file)
    if spec is None or max_page < spec.answer_pages[0]:
        ans_start = max_page
        for pn in sorted(pages):
            if re.search(r"(?im)^(?:#{1,4}\s*)?(?:\*\*)?Ответы\b", pages[pn]):
                ans_start = pn
                break
        base_slug = re.sub(r"-gpu-ocr$", "", path.stem)
        spec = TextbookSpec(
            filename=path.name,
            source_id=spec.source_id if spec else path.stem,
            slug=spec.slug if spec else base_slug,
            grade=spec.grade if spec else 7,
            grades=spec.grades if spec else (7,),
            subject=spec.subject if spec else "Алгебра",
            num_style=spec.num_style if spec else "int",
            body_pages=(min(pages), max(min(pages), ans_start - 1)),
            answer_pages=(ans_start, max_page),
            default_difficulty=spec.default_difficulty if spec else 2,
            subdir=spec.subdir if spec else "",
            bold_answer_nums=spec.bold_answer_nums if spec else False,
            require_exercise_section=spec.require_exercise_section if spec else False,
            stop_body_re=spec.stop_body_re if spec else None,
            stop_answer_re=spec.stop_answer_re if spec else None,
        )

    if spec.num_style == "section_int":
        answers = _parse_answer_section_smirnov(pages, spec)
    else:
        answers = _parse_answer_section_standard(pages, spec)

    if not answers:
        return []

    exercises = _extract_body_exercises(pages, spec, set(answers.keys()))
    # Keep first occurrence per join_key (avoid duplicate matches from TOC/index/examples)
    ex_by_key: dict[str, dict[str, Any]] = {}
    for ex in exercises:
        jk = ex["join_key"]
        if jk in answers and jk not in ex_by_key:
            ex_by_key[jk] = ex

    candidates: list[dict[str, Any]] = []
    for jk, ex in ex_by_key.items():
        ans_block, ans_page = answers[jk]
        ex_text = ex["raw_text"]
        ex_page = ex["page"]
        ex_num_display = jk if spec.num_style == "section_int" else ex["num_raw"]
        shared_prompt = ex.get("shared_prompt")

        ex_parent, ex_subs = _split_subitems(ex_text, is_answer=False)
        ans_parent, ans_subs = _split_subitems(ans_block, is_answer=True)

        # If exercise has a shared range instruction (`Решите неравенство (63—68):`) and empty/tiny own parent
        effective_parent = ex_parent
        if shared_prompt and (not effective_parent or len(effective_parent) < 4):
            effective_parent = shared_prompt
        elif shared_prompt and not ex_subs:
            ex_text = _compose_subitem_prompt(shared_prompt, ex_text)

        ex_grade = spec.grade
        ex_grades = list(spec.grades)
        ex_subject = spec.subject
        ex_topic = ex["topic"]
        ex_section_ref = ex.get("section_ref")
        ex_default_diff = spec.default_difficulty

        if spec.slug == "alimov-10-11":
            if ex_page < 230:
                ex_grade, ex_grades, ex_subject = 10, [10], "Алгебра и начала математического анализа"
            elif ex_page < 318:
                ex_grade, ex_grades, ex_subject = 11, [11], "Алгебра и начала математического анализа"
            elif ex_page < 337:
                ex_grade, ex_grades, ex_subject = 10, [10], "Вероятность и статистика"
            elif ex_page < 383:
                ex_grade, ex_grades, ex_subject = 11, [11], "Вероятность и статистика"
            else:
                ex_grade, ex_grades, ex_subject = 11, [10, 11], "Алгебра и начала математического анализа"
        elif spec.slug == "vysotsky-vis-7-9-part1":
            ch_num = ex.get("chapter_num")
            if ch_num in _VYSOTSKY_7_9_PART1_CHAPTER_META:
                g_ch, t_ch = _VYSOTSKY_7_9_PART1_CHAPTER_META[ch_num]
                ex_grade, ex_grades, ex_topic = g_ch, [g_ch], t_ch
                ex_section_ref = f"Глава {ch_num}. {t_ch}"
        elif spec.slug == "vysotsky-vis-7-9-part2":
            ch_num = ex.get("chapter_num")
            if ch_num in _VYSOTSKY_7_9_PART2_CHAPTER_META:
                g_ch, t_ch = _VYSOTSKY_7_9_PART2_CHAPTER_META[ch_num]
                ex_grade, ex_grades, ex_topic = g_ch, [g_ch], t_ch
                ex_section_ref = f"Глава {ch_num}. {t_ch}"
        elif spec.slug == "vysotsky-vis-10-11":
            ch_num = ex.get("chapter_num")
            if ch_num in _VYSOTSKY_10_11_CHAPTER_META:
                g_ch, t_ch = _VYSOTSKY_10_11_CHAPTER_META[ch_num]
                ex_grade, ex_grades, ex_topic = g_ch, [g_ch], t_ch
                ex_section_ref = f"Глава {ch_num}. {t_ch}"
        elif spec.slug == "galitsky-8-9":
            sec_key = ex["num_raw"].split(".", 1)[0]
            if sec_key in _GALITSKY_SEC_META:
                g_s, t_s = _GALITSKY_SEC_META[sec_key]
                ex_grade, ex_grades, ex_topic = g_s, [g_s], t_s
                ex_section_ref = f"§ {sec_key}. {t_s}"
        elif spec.slug == "skanavi":
            ch_str = ex["num_raw"].split(".", 1)[0]
            if ch_str.isdigit() and int(ch_str) in _SKANAVI_CHAPTER_META:
                g_s, gs_s, subj_s, top_s, bare_prefix = _SKANAVI_CHAPTER_META[int(ch_str)]
                ex_grade, ex_grades, ex_subject, ex_topic = g_s, list(gs_s), subj_s, top_s
                ex_section_ref = f"Глава {ch_str}. {top_s}"
                if bare_prefix and not shared_prompt and not re.search(r"[а-яА-ЯёЁ]{3,}", ex_text):
                    if ex_subs and (not effective_parent or not re.search(r"[а-яА-ЯёЁ]{3,}", effective_parent)):
                        effective_parent = bare_prefix
                    elif not ex_subs:
                        ex_text = _compose_subitem_prompt(bare_prefix, ex_text)
            if isinstance(ex.get("group_diff"), int):
                ex_default_diff = ex["group_diff"]

        ex_diff = _compute_textbook_difficulty(
            ex_default_diff,
            ex_grade,
            is_starred=bool(ex.get("is_starred")),
            in_hard_section=bool(ex.get("in_hard_section")),
        )
        # Join per sub-item when BOTH exercise and answer have matching sub-labels!
        common_labels = [lbl for lbl in ex_subs if lbl in ans_subs]
        if common_labels:
            for lbl in common_labels:
                sub_prompt = _compose_subitem_prompt(effective_parent, ex_subs[lbl])
                sub_ans = ans_subs[lbl]
                if not sub_prompt or not sub_ans:
                    continue
                # Extract optional hint (`Указание. ...`) from answer text
                sub_ans_clean, sub_hint = _split_answer_hint(sub_ans)
                if not sub_ans_clean:
                    continue
                cid = f"tb-{spec.slug}-{slugify_id(ex_num_display)}-{slugify_id(lbl)}"
                ref = f"№ {ex_num_display} {lbl}) (стр. {ex_page} / отв. стр. {ans_page})"
                candidates.append(
                    make_candidate(
                        candidate_id=cid,
                        source="textbook_ocr",
                        source_id=spec.source_id,
                        source_ref=ref,
                        textbook_id=spec.slug,
                        section_ref=ex_section_ref,
                        url=None,
                        grade=ex_grade,
                        grades=ex_grades,
                        subject=ex_subject,
                        exam=None,
                        topic_hint=ex_topic,
                        difficulty_hint=ex_diff,
                        exercise_number=ex_num_display,
                        sub_label=lbl,
                        parent_prompt=effective_parent or None,
                        prompt=sub_prompt,
                        raw_answer=sub_ans_clean,
                        hint=sub_hint,
                    )
                )
        else:
            # Whole-exercise join ONLY when neither side looks like a mismatched sub-item slice
            if ans_subs and not ex_subs:
                # Answer has sub-items `а) ...; б) ...` that didn't split in exercise — still valid as whole exercise if short
                pass
            if ex_subs and ans_subs and not common_labels:
                # Sub-labels completely disagreed -> skip to avoid misaligned answer!
                continue
            whole_ans, whole_hint = _split_answer_hint(ans_block)
            if not whole_ans:
                continue
            # Skip pure-hint entries with no actual answer (e.g. `Указание. Воспользоваться теоремой...`)
            if len(ex_text) < 10:
                continue
            cid = f"tb-{spec.slug}-{slugify_id(ex_num_display)}"
            ref = f"№ {ex_num_display} (стр. {ex_page} / отв. стр. {ans_page})"
            candidates.append(
                make_candidate(
                    candidate_id=cid,
                    source="textbook_ocr",
                    source_id=spec.source_id,
                    source_ref=ref,
                    textbook_id=spec.slug,
                    section_ref=ex_section_ref,
                    url=None,
                    grade=ex_grade,
                    grades=ex_grades,
                    subject=ex_subject,
                    exam=None,
                    topic_hint=ex_topic,
                    difficulty_hint=ex_diff,
                    exercise_number=ex_num_display,
                    sub_label=None,
                    parent_prompt=shared_prompt,
                    prompt=ex_text,
                    raw_answer=whole_ans,
                    hint=whole_hint,
                )
            )
    return candidates


def _split_answer_hint(ans_text: str) -> tuple[str, str | None]:
    """Separate trailing `*Указание.* ...` / `*Указание*. ...` / `Указание. ...` from the answer value."""
    s = ans_text.strip()
    m = re.search(r"(?i)(?:^|\s)\*?Указание\.?\*?\.?\s*(.+)$", s)
    if not m:
        return s.rstrip(".").strip() if len(s) < 60 and not s.endswith("...") else s, None
    ans_part = s[: m.start()].strip().rstrip(".").strip()
    hint_part = m.group(1).strip()
    return ans_part, hint_part or None


@dataclass(frozen=True)
class TextLayerTextbookSpec:
    filename: str
    source_id: str
    slug: str
    grade: int
    grades: tuple[int, ...]
    subject: str
    num_style: str  # "int" | "dotted" | "int_nodot" | "section_int" | "dotted_plus_review"
    default_difficulty: int = 2
    subdir: str = ""  # "" for 01-uchebniki/, "extra" for 01-uchebniki/extra/


TEXT_LAYER_TEXTBOOK_SPECS: tuple[TextLayerTextbookSpec, ...] = (
    TextLayerTextbookSpec(
        filename="merzlyak-5.md",
        source_id="merzlyak-5",
        slug="merzlyak-5",
        grade=5,
        grades=(5,),
        subject="Математика",
        num_style="int",
        default_difficulty=1,
    ),
    TextLayerTextbookSpec(
        filename="vilenkin-6.md",
        source_id="vilenkin-6",
        slug="vilenkin-6",
        grade=6,
        grades=(6,),
        subject="Математика",
        num_style="dotted",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="vilenkin-6-part2.md",
        source_id="vilenkin-6-part2",
        slug="vilenkin-6-part2",
        grade=6,
        grades=(6,),
        subject="Математика",
        num_style="dotted",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="atanasyan-7-9.md",
        source_id="atanasyan-7-9",
        slug="atanasyan-7-9",
        grade=7,
        grades=(7, 8, 9),
        subject="Геометрия",
        num_style="int_nodot",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="pogorelov-7-9.md",
        source_id="pogorelov-7-9",
        slug="pogorelov-7-9",
        grade=7,
        grades=(7, 8, 9),
        subject="Геометрия",
        num_style="section_int",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="tyurin-vysotsky-vis-7-9.md",
        source_id="tyurin-vysotsky-vis-7-9",
        slug="tyurin-vysotsky-vis-7-9",
        grade=8,
        grades=(7, 8, 9),
        subject="Вероятность и статистика",
        num_style="section_int",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="vis-10-11-mccme.md",
        source_id="vis-10-11-mccme",
        slug="vis-10-11-mccme",
        grade=10,
        grades=(10, 11),
        subject="Вероятность и статистика",
        num_style="int",
        default_difficulty=3,
    ),
    TextLayerTextbookSpec(
        filename="makarychev-7.md",
        source_id="makarychev-7",
        slug="makarychev-7",
        grade=7,
        grades=(7,),
        subject="Алгебра",
        num_style="int",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="makarychev-8.md",
        source_id="makarychev-8",
        slug="makarychev-8",
        grade=8,
        grades=(8,),
        subject="Алгебра",
        num_style="int",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="nikolsky-7.md",
        source_id="nikolsky-7",
        slug="nikolsky-7",
        grade=7,
        grades=(7,),
        subject="Алгебра",
        num_style="int",
        default_difficulty=2,
    ),
    TextLayerTextbookSpec(
        filename="nikolsky-9.md",
        source_id="nikolsky-9",
        slug="nikolsky-9",
        grade=9,
        grades=(9,),
        subject="Алгебра",
        num_style="int",
        default_difficulty=3,
    ),
    TextLayerTextbookSpec(
        filename="nikolsky-10.md",
        source_id="nikolsky-10",
        slug="nikolsky-10",
        grade=10,
        grades=(10,),
        subject="Алгебра и начала математического анализа",
        num_style="dotted_plus_review",
        default_difficulty=3,
    ),
    TextLayerTextbookSpec(
        filename="nikolsky-11.md",
        source_id="nikolsky-11",
        slug="nikolsky-11",
        grade=11,
        grades=(11,),
        subject="Алгебра и начала математического анализа",
        num_style="dotted",
        default_difficulty=3,
    ),
    TextLayerTextbookSpec(
        filename="atanasyan-10-11.md",
        source_id="atanasyan-10-11",
        slug="atanasyan-10-11",
        grade=10,
        grades=(10, 11),
        subject="Геометрия",
        num_style="int_nodot",
        default_difficulty=3,
    ),
    TextLayerTextbookSpec(
        filename="smirnov-10-11.md",
        source_id="smirnov-10-11",
        slug="smirnov-10-11",
        grade=10,
        grades=(10, 11),
        subject="Геометрия",
        num_style="section_int",
        default_difficulty=3,
    ),
    TextLayerTextbookSpec(
        filename="pogorelov-10-11.md",
        source_id="pogorelov-10-11",
        slug="pogorelov-10-11",
        grade=10,
        grades=(10, 11),
        subject="Геометрия",
        num_style="section_int",
        default_difficulty=3,
        subdir="extra",
    ),
    TextLayerTextbookSpec(
        filename="mordkovich-9.md",
        source_id="mordkovich-9",
        slug="mordkovich-9",
        grade=9,
        grades=(9,),
        subject="Алгебра",
        num_style="dotted",
        default_difficulty=3,
        subdir="extra",
    ),
    TextLayerTextbookSpec(
        filename="nikolsky-5.md",
        source_id="nikolsky-5",
        slug="nikolsky-5",
        grade=5,
        grades=(5,),
        subject="Математика",
        num_style="int",
        default_difficulty=1,
        subdir="extra",
    ),
    TextLayerTextbookSpec(
        filename="nikolsky-6.md",
        source_id="nikolsky-6",
        slug="nikolsky-6",
        grade=6,
        grades=(6,),
        subject="Математика",
        num_style="int",
        default_difficulty=2,
        subdir="extra",
    ),
)

_ATANASYAN_CHAPTER_META: dict[str, tuple[int, str]] = {
    "I": (7, "Начальные геометрические сведения"),
    "II": (7, "Треугольники"),
    "III": (7, "Параллельные прямые"),
    "IV": (7, "Соотношения в треугольнике"),
    "V": (7, "Окружность и построения"),
    "VI": (8, "Четырёхугольники"),
    "VII": (8, "Площади фигур"),
    "VIII": (8, "Подобие треугольников"),
    "IX": (8, "Окружность"),
    "X": (9, "Векторы"),
    "XI": (9, "Метод координат"),
    "XII": (9, "Соотношения в треугольнике"),
    "XIII": (9, "Окружность и правильные многоугольники"),
    "XIV": (9, "Движения плоскости"),
    "XV": (9, "Подобие треугольников"),
}

_ATANASYAN_10_11_CHAPTER_META: dict[str, tuple[int, str]] = {
    "I": (10, "Параллельность в пространстве"),
    "II": (10, "Перпендикулярность в пространстве"),
    "III": (10, "Многогранники и сечения"),
    "IV": (10, "Векторы и метод координат в пространстве"),
    "V": (11, "Векторы и метод координат в пространстве"),
    "VI": (11, "Тела вращения"),
    "VII": (11, "Объёмы и комбинации тел"),
    "VIII": (9, "Избранные теоремы планиметрии"),
}

_POGORELOV_7_9_SEC_META: dict[str, tuple[int, str]] = {
    "1": (7, "Начальные геометрические сведения"),
    "2": (7, "Начальные геометрические сведения"),
    "3": (7, "Треугольники"),
    "4": (7, "Параллельные прямые"),
    "5": (7, "Окружность и построения"),
    "6": (8, "Четырёхугольники"),
    "7": (8, "Тригонометрия прямоугольного треугольника"),
    "8": (8, "Метод координат"),
    "9": (9, "Движения плоскости"),
    "10": (9, "Векторы"),
    "11": (8, "Подобие треугольников"),
    "12": (9, "Соотношения в треугольнике"),
    "13": (9, "Окружность и правильные многоугольники"),
    "14": (8, "Площади фигур"),
}

_VIS_10_11_CHAPTER_META: dict[str, tuple[int, str]] = {
    "I": (10, "Случайные события и вероятность"),
    "II": (10, "Условная вероятность и формула Байеса"),
    "III": (10, "Комбинаторика и бином Ньютона"),
    "IV": (10, "Случайные величины"),
    "V": (10, "Случайные величины"),
    "VI": (10, "Случайные величины"),
    "VII": (10, "Случайные величины"),
    "VIII": (11, "Дискретные и непрерывные распределения"),
    "IX": (11, "Геометрическая вероятность и испытания Бернулли"),
    "X": (11, "Статистика, корреляция и регрессия"),
    "XI": (11, "Статистика, корреляция и регрессия"),
    "XII": (11, "Статистика, корреляция и регрессия"),
}

_PRASOLOV_CHAPTER_META: dict[int, tuple[int, str, int]] = {
    1: (8, "Подобие треугольников", 4),
    2: (8, "Окружность", 4),
    3: (8, "Окружность", 4),
    4: (8, "Площади фигур", 4),
    5: (9, "Избранные теоремы планиметрии", 4),
    6: (8, "Четырёхугольники", 4),
    7: (9, "Окружность и правильные многоугольники", 4),
    8: (9, "Окружность и построения", 4),
    9: (9, "Избранные теоремы планиметрии", 4),
    10: (9, "Избранные теоремы планиметрии", 4),
    11: (9, "Избранные теоремы планиметрии", 4),
    12: (9, "Соотношения в треугольнике", 4),
    13: (9, "Векторы", 4),
    14: (9, "Избранные теоремы планиметрии", 4),
    15: (9, "Движения плоскости", 4),
    16: (9, "Движения плоскости", 4),
    17: (9, "Движения плоскости", 4),
    18: (9, "Движения плоскости", 4),
    19: (9, "Движения плоскости", 4),
    20: (9, "Избранные теоремы планиметрии", 4),
    21: (9, "Избранные теоремы планиметрии", 4),
    22: (9, "Избранные теоремы планиметрии", 4),
    23: (9, "Избранные теоремы планиметрии", 4),
    24: (9, "Избранные теоремы планиметрии", 4),
    25: (9, "Избранные теоремы планиметрии", 4),
    26: (9, "Избранные теоремы планиметрии", 4),
    27: (9, "Избранные теоремы планиметрии", 4),
    28: (9, "Избранные теоремы планиметрии", 4),
    29: (9, "Движения плоскости", 4),
    30: (9, "Избранные теоремы планиметрии", 4),
    31: (11, "Тела вращения", 4),
}

# Deterministic CMap table for `pogorelov-7-9.md` PDF font `/matNNN` tokens & `ш`-hyphens
_POGORELOV_MAT_PREFIXES: tuple[tuple[str, str], ...] = (
    ("/mat165", "°"),
    ("/mat116", "|"),
    ("/mat114", "''"),
    ("/mat113", "'"),
    ("/mat112", "°"),
    ("/mat91", "△"),
    ("/mat70", "→"),
    ("/mat54", "∼"),
    ("/mat49", "∠"),
    ("/mat46", "⊥"),
    ("/mat45", "∥"),
    ("/mat42", "<"),
    ("/mat41", "≥"),
    ("/mat40", ">"),
    ("/mat39", ">"),
    ("/mat35", "≈"),
    ("/mat33", "≠"),
    ("/mat8", "·"),
)


def decode_pogorelov_cmap(text: str) -> str:
    """Deterministically decode Pogorelov 7-9 PDF `/matNNN` font codes and `ш` soft-hyphens."""
    work = text
    # 1. Rejoin `ш\n` word-wrap hyphens (`Разош\nбьём` -> `Разобьём`, `обозначаетш\nся` -> `обозначается`)
    work = re.sub(r"([а-яА-ЯёЁ])ш\s*\n\s*([а-яА-ЯёЁ])", r"\1\2", work)
    # 2. Inline `ш`-hyphen inside compound words (`какойшнибудь`, `пошразному`, `какшлибо`)
    work = re.sub(r"([а-яА-ЯёЁ]{2,})ш(нибудь|либо|то|таки)\b", r"\1-\2", work)
    work = re.sub(r"\b(по)ш([а-яё]{3,})\b", r"\1-\2", work, flags=re.I)
    # 3. Replace known `/matNNN` prefixes, preserving glued trailing digits (`/mat16536` -> `°36`, `/mat491` -> `∠1`)
    for code, sym in _POGORELOV_MAT_PREFIXES:
        work = re.sub(rf"{re.escape(code)}(\d*)", lambda m, s=sym: s + m.group(1), work)
    return work


def _normalize_math_alphanum(text: str) -> str:
    """Convert Unicode Mathematical Italic/Bold Latin letters (U+1D400..U+1D7FF) to plain ASCII."""
    out: list[str] = []
    for ch in text:
        cp = ord(ch)
        if 0x1D400 <= cp <= 0x1D419:
            out.append(chr(ord("A") + (cp - 0x1D400)))
        elif 0x1D41A <= cp <= 0x1D433:
            out.append(chr(ord("a") + (cp - 0x1D41A)))
        elif 0x1D434 <= cp <= 0x1D44D:
            out.append(chr(ord("A") + (cp - 0x1D434)))
        elif 0x1D44E <= cp <= 0x1D467:
            out.append(chr(ord("a") + (cp - 0x1D44E)))
        elif cp == 0x210E:  # italic h
            out.append("h")
        else:
            out.append(ch)
    return "".join(out)


_BROKEN_PDF_FRAC_RE = re.compile(
    r"(?:^|[\s;(])"
    r"(?:"
    r"\d{1,2}\s+\d{1,2}\s+\d{1,2}(?=[\s;.,)]|$)"  # e.g. `4 2 3`, `1 3 7`, `72 1 40`
    r"|\d{1,2}\s+\d{1,2}(?=\s*(?:[;.,)]|$|м2|м3|см2?|дм2?|мм2?|км|кг|г\b|т\b|л\b|ч\b|мин\b|га\b))"
    r")"
)
_BROKEN_PDF_MISSING_NUM_RE = re.compile(
    r"(?i)(?:\bравен\s+(?:см|мм|дм|м|км)\b|\bи\s+(?:см|мм|дм|м|км)\b|\?\s+\?\s+\?)"
)
_BROKEN_PDF_VAR_DENOM_RE = re.compile(r"(?:^|[\s(])[a-zA-Zа-яА-Я]\s+\d(?:\s|$|[.,;])")


def _has_text_layer_math_corruption(prompt: str, answer: str) -> bool:
    """Detect broken PDF text-layer fractions/radicals (lost fraction bar, vanished numbers, tall bracket pieces)."""
    combined = f"{prompt}\n{answer}"
    if _BROKEN_PDF_MISSING_NUM_RE.search(combined):
        return True
    # Tall multi-line PDF bracket fragments (`⎛`, `⎝`, `⎜`, `⎡`, `⎣`, `⎢`, `⎞`, `⎠`, `⎤`, `⎦`, `¤`)
    if re.search(r"[\u239b-\u23ae\u00a4]", combined):
        return True
    if _BROKEN_PDF_FRAC_RE.search(answer):
        return True
    # Check prompt for obvious broken fraction runs like `1 2 + 3 4`, `3 5 от`, `2 5 которого`
    if re.search(
        r"(?:^|[\s(])\d{1,2}\s+\d{1,2}\s*(?:[+\-·:=]|от\b|числа\b|части\b|частей\b|которого\b|которой\b|которых\b|того\b|всех\b|этого\b|этой\b|пути\b|участка\b|поля\b|книги\b|класса\b|запаса\b|расстояния\b|времени\b|длины\b|массы\b|площади\b|объёма\b)",
        prompt,
    ):
        return True
    if re.search(r"(?:^|[\s(])\d{1,2}\s+\d{1,2}\s+\d{1,2}(?=[\s.,;)]|$)", prompt):
        return True
    # Flattened PDF superscript exponent right after closing parenthesis, e.g. `(− 1)2` or `(a + b)3`
    if re.search(r"\)\d(?:\s|[.,;+\-·:=]|$)", combined):
        return True
    # Broken vertical fraction in geometry answer like `a 2` (from `a\n2` = a/2)
    if re.fullmatch(r"\s*[a-zA-Z]\s+\d+\.?\s*", answer):
        return True
    # Broken isolated single-letter + digit denominator like `S = a 2` or `h = b 3`
    if re.search(r"=\s*[a-zA-Z]\s+\d(?:\s|$|[.,;])", answer):
        return True
    # Broken standalone operator sequences from exploded multi-line fractions (`a b + c` -> `= +`, `+ ;`)
    if re.search(r"(?:^|\s)[=+\-]\s+[=+\-*/;](?:\s|$)", combined):
        return True
    return False


def _merge_lone_exercise_numbers(lines: list[str]) -> list[str]:
    """Join lines consisting solely of an exercise number (`1.`, `24.`, `1.12.`) with the next non-empty line."""
    merged: list[str] = []
    i = 0
    n = len(lines)
    while i < n:
        st = lines[i].strip()
        if re.fullmatch(r"\d{1,4}(?:\.\d{1,3})?\*?\.", st):
            j = i + 1
            while j < n and not lines[j].strip():
                j += 1
            if j < n:
                nxt = lines[j].strip()
                if not re.match(r"^(?:Глава|ГЛАВА|§\s*\d+|Упражнения|Задачи|ОТВЕТЫ|Ответы|\d{1,4}\.$)", nxt, re.I):
                    merged.append(f"{st} {nxt}")
                    i = j + 1
                    continue
        merged.append(lines[i])
        i += 1
    return merged


def _parse_answer_section_section_int(
    pages: dict[int, str],
    spec: TextbookSpec,
    *,
    section_pattern: str = r"§\s*(\d+)\*?\.?",
) -> dict[str, tuple[str, int]]:
    """Parse section-indexed answers (`§ N. 1. ...` or `К п. N. 1. ...`) into `{§N.num: (answer, page)}`."""
    start_p, end_p = spec.answer_pages
    chunks: list[tuple[int, int, int]] = []
    parts: list[str] = []
    off = 0
    for pnum in sorted(pages):
        if not (start_p <= pnum <= end_p):
            continue
        cleaned = re.sub(r"(?m)^\s*(?:ОТВЕТЫ|Ответы(?:\s+и\s+указания(?:\s+к\s+задачам)?)?|\d{2,3})\s*$", "", pages[pnum], flags=re.I).strip()
        if not cleaned:
            continue
        if parts:
            parts.append("\n")
            off += 1
        chunks.append((off, off + len(cleaned), pnum))
        parts.append(cleaned)
        off += len(cleaned)
    full = "".join(parts)
    if not full:
        return {}

    def _page_at(pos: int) -> int:
        for a, b, pn in chunks:
            if a <= pos <= b:
                return pn
        return start_p

    sec_re = re.compile(section_pattern, re.I)
    sec_matches = list(sec_re.finditer(full))
    answers: dict[str, tuple[str, int]] = {}
    num_re = re.compile(r"(?:^|(?<=[\s\n]))(\d{1,3})\*?\.(?=\s)")

    for idx, sm in enumerate(sec_matches):
        sec_num = sm.group(1)
        sec_start = sm.end()
        sec_end = sec_matches[idx + 1].start() if idx + 1 < len(sec_matches) else len(full)
        sec_body = full[sec_start:sec_end]
        math_spans = [
            (m.start(), m.end())
            for m in re.finditer(r"\$\$[^$]{1,350}?\$\$|\$[^$\n]{1,200}?\$", sec_body, re.S)
        ]

        def _in_math(pos: int) -> bool:
            return any(a <= pos < b for a, b in math_spans)

        num_hits: list[tuple[int, int, int]] = []
        last_n = 0
        for nm in num_re.finditer(sec_body):
            if _in_math(nm.start()):
                continue
            n = int(nm.group(1))
            if n <= last_n or n > 150:
                continue
            num_hits.append((nm.start(), nm.end(), n))
            last_n = n

        for j, (ns, ne, n) in enumerate(num_hits):
            n_next = num_hits[j + 1][0] if j + 1 < len(num_hits) else len(sec_body)
            ans_txt = sec_body[ne:n_next].strip()
            if ans_txt:
                key = f"§{sec_num}.{n}"
                if key not in answers:
                    answers[key] = (ans_txt, _page_at(sec_start + ns))
    return answers


def _preprocess_text_layer_book(
    text: str,
    spec: TextLayerTextbookSpec,
) -> tuple[dict[int, str], int, dict[str, tuple[int, str]]]:
    """Split a native PDF text-layer markdown file into `(virtual_pages, ans_page, chapter_overrides)`.

    Virtual page 1 holds the cleaned body; virtual page 2 holds the cleaned answers section.
    """
    work = text.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ").replace("\t", " ")
    # Remove soft hyphens (very common in LitRes/Prosveshchenie PDFs like Atanasyan 7-9)
    work = re.sub(r"\u00ad\s*\n\s*", "", work)
    work = work.replace("\u00ad", "")

    if spec.slug in ("vilenkin-6", "vilenkin-6-part2"):
        work = re.sub(r"(\d)Ë", r"\1°", work)
    if spec.slug == "pogorelov-7-9":
        work = decode_pogorelov_cmap(work)
    if spec.slug == "pogorelov-10-11":
        # Pogorelov 10-11 PDF encodes soft hyphens as `!` (`Докажи!\nте`, `какие!нибудь`)
        work = re.sub(r"([а-яА-ЯёЁ])!\s*\n\s*([а-яА-ЯёЁ])", r"\1\2", work)
        work = re.sub(r"([а-яА-ЯёЁ]{2,})!(нибудь|либо|то|таки)\b", r"\1-\2", work, flags=re.I)
        work = re.sub(r"\b(по)!([а-яё]{3,})\b", r"\1-\2", work, flags=re.I)

    lines = work.splitlines()
    n_lines = len(lines)
    body_start = 0
    body_end = n_lines
    ans_start = n_lines
    ans_end = n_lines

    if spec.slug == "merzlyak-5":
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and re.match(r"^Глава\s+1\.", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.6) and re.match(
                r"^Ответы\s+и\s+указания\s+к\s+упражнениям$", st, re.I
            ):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Ответы\s+к\s+заданиям\s+в\s+тестовой\s+форме|Алфавитно-предметный\s+указатель|Оглавление)",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug in ("vilenkin-6", "vilenkin-6-part2"):
        sec_pat = r"^§\s*1\." if spec.slug == "vilenkin-6" else r"^§\s*4\."
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > int(n_lines * 0.01) and re.match(sec_pat, st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.75) and re.match(r"^ОТВЕТЫ$", st):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:ПРЕДМЕТНЫЙ\s+УКАЗАТЕЛЬ|ОГЛАВЛЕНИЕ)$",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug in ("atanasyan-7-9", "atanasyan-10-11"):
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 50 and re.match(r"^(?:Введение|Глава\s+I)\b", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.7) and re.match(
                r"^Ответы\s+и\s+указания$", st, re.I
            ):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Предметный\s+указатель|Задачи\s+для\s+подготовки\s+к\s+ЕГЭ|Оглавление)$",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug == "smirnov-10-11":
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 80 and re.match(r"^§\s*1\.", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.75) and re.match(r"^ОТВЕТЫ$", st):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Предметный\s+указатель|Содержание|Оглавление|Абсцисса\s+точки)",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug == "pogorelov-7-9":
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 30 and re.search(r"(?:^|\D)1§\s*$", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.75) and re.match(
                r"^(?:\d{2,3}\s+)?Ответы\s+и\s+указания(?:\s+к\s+задачам)?$", st, re.I
            ):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Предметный\s+указатель|Оглавление|Содержание)\b",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug == "pogorelov-10-11":
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 20 and st == "§":
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.75) and re.match(
                r"^(?:\d{2,3}\s+)?Ответы\s+и\s+указания(?:\s+к\s+задачам)?$", st, re.I
            ):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Предметный\s+указатель|Оглавление|Содержание)\b",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug == "tyurin-vysotsky-vis-7-9":
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 100 and re.match(r"^Глава\s+I\.", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.8) and re.match(
                r"^Ответы\s+и\s+указания$", st, re.I
            ):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Предметный\s+указатель|Содержание|Оглавление|У\s*ч\s*е\s*б\s*н\s*о\s*е)",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug == "vis-10-11-mccme":
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 120 and re.match(r"^Глава\s+I\b", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.78) and re.match(r"^Ответы$", st):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Ответы\s+к\s+заданиям\s+контрольных|Предметный\s+указатель|Содержание|Оглавление)",
                st,
                re.I,
            ):
                ans_end = i
                break
    elif spec.slug in ("makarychev-7", "makarychev-8", "nikolsky-5", "nikolsky-6", "nikolsky-7", "nikolsky-9", "nikolsky-10", "nikolsky-11", "mordkovich-9"):
        for i, ln in enumerate(lines):
            st = ln.strip()
            if body_start == 0 and i > 40 and re.match(r"^(?:Глава\s+[1I]\b|§\s*1\.)", st):
                body_start = i
            elif ans_start == n_lines and i > int(n_lines * 0.75) and re.match(r"^Ответы$", st, re.I):
                body_end = i
                ans_start = i + 1
            elif ans_start < n_lines and i > ans_start and re.match(
                r"^(?:Предметный\s+указатель|Оглавление|Содержание|Список\s+литературы|Задания\s+на\s+исследование)",
                st,
                re.I,
            ):
                ans_end = i
                break

    body_lines_raw = lines[body_start:body_end]
    ans_lines_raw = lines[ans_start:ans_end]

    if spec.slug in ("smirnov-10-11", "pogorelov-10-11", "makarychev-7", "makarychev-8", "nikolsky-5", "nikolsky-6", "nikolsky-7", "nikolsky-9", "nikolsky-10", "nikolsky-11", "mordkovich-9"):
        body_lines_raw = _merge_lone_exercise_numbers(body_lines_raw)

    # Clean running headers / margin noise specific to each text-layer PDF
    body_lines: list[str] = []
    pog10_sec_counter = 0
    for ln in body_lines_raw:
        st = ln.strip()
        if spec.slug == "atanasyan-7-9":
            if re.match(r"^Глава\s+[IVX]+\d+\s*$", st):
                continue
            if re.match(r"^(?:Ответы\s*$|и\s+указания\s*$)", st, re.I):
                continue
            m_ch = re.match(r"^Глава\s+([IVX]+)\s*\.?\s*(.*)$", st)
            if m_ch and m_ch.group(1) in _ATANASYAN_CHAPTER_META:
                rom = m_ch.group(1)
                _, ch_title = _ATANASYAN_CHAPTER_META[rom]
                body_lines.append(f"Глава {rom}. {ch_title}")
                continue
        elif spec.slug == "atanasyan-10-11":
            if re.match(r"^Глава\s+[IVX]+\d+\s*$", st):
                continue
            m_ch = re.match(r"^Глава\s+([IVX]+)\s*\.?\s*(.*)$", st)
            if m_ch and m_ch.group(1) in _ATANASYAN_10_11_CHAPTER_META:
                rom = m_ch.group(1)
                _, ch_title = _ATANASYAN_10_11_CHAPTER_META[rom]
                body_lines.append(f"Глава {rom}. {ch_title}")
                continue
        elif spec.slug in ("vilenkin-6", "vilenkin-6-part2"):
            if re.match(r"^\d{1,3}\d\.\s+[А-ЯЁ\s]{6,}$", st):
                continue
            if re.match(r"^\d\.\d{1,3}$", st):
                continue
            if st in ("Л", "%"):
                continue
        elif spec.slug == "merzlyak-5":
            if re.match(r"^Упражнения\s+для\s+повторения\s+курса\s+математики", st, re.I):
                body_lines.append("§ 39. Повторение курса математики 5 класса")
                continue
            if re.match(r"^Дружим\s+с\s+компьютером", st, re.I):
                body_lines.append("Глава 5. Десятичные дроби")
                continue
            st_norm = re.sub(r"^§\s+(\d+)\s+\.", r"§ \1.", st)
            if st_norm != st:
                body_lines.append(st_norm)
                continue
        elif spec.slug == "tyurin-vysotsky-vis-7-9":
            if re.match(r"^cyan\s+с\.", st, re.I):
                continue
            # Paragraph titles like `10. Среднее значение`, `11. Медиана`, `59. Дисперсия числа успехов`
            m_p = re.match(r"^(\d{1,2})\.\s+([А-ЯЁ][а-яА-ЯёЁ\s,–-]{3,70})$", st)
            if m_p and not st.endswith(("?", ".")):
                body_lines.append(f"§ {m_p.group(1)}. {m_p.group(2).strip()}")
                body_lines.append("Упражнения")
                continue
        elif spec.slug == "vis-10-11-mccme":
            if re.match(r"^cyan\s+с\.", st, re.I):
                continue
            m_ch = re.match(r"^Глава\s+([IVX]+)\.\s*(.*)$", st)
            if m_ch and m_ch.group(1) in _VIS_10_11_CHAPTER_META:
                rom = m_ch.group(1)
                _, ch_title = _VIS_10_11_CHAPTER_META[rom]
                body_lines.append(f"Глава {rom}. {ch_title}")
                continue
        elif spec.slug == "pogorelov-7-9":
            m_s = re.search(r"(?:^|\D)(\d{1,2})§\s*$", st)
            if m_s and len(st) < 90:
                snum = m_s.group(1)
                stitle = _POGORELOV_7_9_SEC_META.get(snum, (7, "Геометрия"))[1]
                body_lines.append(f"§ {snum}. {stitle}")
                continue
            if re.match(r"^Задачи\s*$", st, re.I):
                body_lines.append("Задачи")
                continue
        elif spec.slug == "pogorelov-10-11":
            if st == "§":
                pog10_sec_counter += 1
                pog10_topics = {
                    1: "Введение в стереометрию",
                    2: "Параллельность в пространстве",
                    3: "Перпендикулярность в пространстве",
                    4: "Векторы и метод координат в пространстве",
                    5: "Многогранники и сечения",
                    6: "Тела вращения",
                    7: "Объёмы и комбинации тел",
                    8: "Объёмы и комбинации тел",
                    9: "Объёмы и комбинации тел",
                }
                body_lines.append(f"§ {pog10_sec_counter}. {pog10_topics.get(pog10_sec_counter, 'Стереометрия')}")
                continue
            if re.match(r"^Пункт\s+\d+", st, re.I):
                continue
            if re.match(r"^Задачи\s*$", st, re.I):
                body_lines.append("Задачи")
                continue
        elif spec.slug == "smirnov-10-11":
            if re.match(r"^(?:ПОВТОРЕНИЕ|ГЛАВА\s+[IVX]+|\d{1,3})$", st):
                continue
        body_lines.append(ln)

    ans_lines: list[str] = []
    for ln in ans_lines_raw:
        st = ln.strip()
        if spec.slug in ("atanasyan-7-9", "atanasyan-10-11"):
            if re.match(r"^(?:Ответы|и\s+указания|[789]\s+класс|10\s+класс|11\s+класс|Глава\s+[IVX]+|Введение|\d{3})$", st, re.I):
                continue
        elif spec.slug == "merzlyak-5":
            ln = re.sub(r"(?:^|(?<=\s))(\d)\s+(\d)\s+\.(?=\s)", r"\1\2.", ln)
            ln = re.sub(r"(?:^|(?<=\s))(\d)\s+(\d)\s+(\d)\s+\.(?=\s)", r"\1\2\3.", ln)
        elif spec.slug in ("vilenkin-6", "vilenkin-6-part2"):
            if re.match(r"^§\s*\d+\.", st):
                continue
        elif spec.slug == "tyurin-vysotsky-vis-7-9":
            if re.match(r"^cyan\s+с\.", st, re.I):
                continue
        elif spec.slug == "vis-10-11-mccme":
            if re.match(r"^(?:К\s+главе\s+[IVX]+|Ответы|\d{3})$", st, re.I):
                continue
            # Fix glued `10.1024.` -> `10. 1024.`
            ln = re.sub(r"^(\d{1,3})\.(\d)", r"\1. \2", ln)
        elif spec.slug in ("pogorelov-7-9", "pogorelov-10-11"):
            if re.match(r"^(?:\d{2,3}\s+)?Ответы\s+и\s+указания", st, re.I):
                continue
        elif spec.slug in ("makarychev-7", "makarychev-8", "nikolsky-5", "nikolsky-6", "nikolsky-7", "nikolsky-9", "nikolsky-10", "nikolsky-11", "mordkovich-9"):
            if re.match(r"^(?:Ответы|Глава\s+[IVX0-9]+|\d{3})$", st, re.I):
                continue
            # Strip inline `§ 1 ` prefixes before dotted answer numbers in Mordkovich/Nikolsky
            ln = re.sub(r"^\s*§\s*\d+\.?\s+", "", ln)
        ans_lines.append(ln)

    ans_text = "\n".join(ans_lines)
    ans_text = re.sub(r"([а-яА-ЯёЁ])-\s*\n\s*([а-яА-ЯёЁ])", r"\1\2", ans_text)

    body_text = "\n".join(body_lines)
    if spec.slug == "atanasyan-7-9":
        chapter_overrides = _ATANASYAN_CHAPTER_META
    elif spec.slug == "atanasyan-10-11":
        chapter_overrides = _ATANASYAN_10_11_CHAPTER_META
    elif spec.slug == "pogorelov-7-9":
        chapter_overrides = _POGORELOV_7_9_SEC_META
    elif spec.slug == "vis-10-11-mccme":
        chapter_overrides = _VIS_10_11_CHAPTER_META
    else:
        chapter_overrides = {}
    return {1: body_text, 2: ans_text}, 2, chapter_overrides


def extract_text_layer_textbook_file(
    path: Path,
    spec: TextLayerTextbookSpec,
) -> list[dict[str, Any]]:
    """Extract clean joined `(exercise, answer)` candidates from a native PDF text-layer markdown file."""
    text = path.read_text(encoding="utf-8", errors="replace")
    pages, ans_page, chapter_overrides = _preprocess_text_layer_book(text, spec)
    if not pages.get(2, "").strip():
        return []

    tb_spec = TextbookSpec(
        filename=spec.filename,
        source_id=spec.source_id,
        slug=spec.slug,
        grade=spec.grade,
        grades=spec.grades,
        subject=spec.subject,
        num_style=spec.num_style,
        body_pages=(1, 1),
        answer_pages=(ans_page, ans_page),
        default_difficulty=spec.default_difficulty,
    )

    if spec.slug == "vis-10-11-mccme":
        # Line-start answers (`1. 36.`, `2. 8.`, `413. ...`); require non-empty content on line and guard against denominator jumps (`512.`)
        ans_text = pages.get(ans_page, "")
        hits = list(re.finditer(r"(?m)^(\d{1,3})\*?\.[ \t]+(\S)", ans_text))
        answers = {}
        last_n = 0
        filtered_hits: list[tuple[int, int, str]] = []
        for idx_h, hm in enumerate(hits):
            n = int(hm.group(1))
            if not (last_n < n <= 800):
                continue
            # Reject wild forward jump caused by a wrapped denominator when subsequent keys resume near last_n
            if n - last_n > 35:
                ahead = [int(h.group(1)) for h in hits[idx_h + 1 : idx_h + 5]]
                if ahead and any(last_n < a < n for a in ahead):
                    continue
            filtered_hits.append((hm.start(), hm.end() - 1, str(n)))
            last_n = n
        for idx_h, (hs, he, k) in enumerate(filtered_hits):
            nxt = filtered_hits[idx_h + 1][0] if idx_h + 1 < len(filtered_hits) else len(ans_text)
            val = ans_text[he:nxt].strip().rstrip(".").strip()
            if val and k not in answers:
                answers[k] = (val, ans_page)
    elif spec.num_style == "section_int":
        sec_pat = r"К\s+п\.\s*(\d+)\.?" if spec.slug == "tyurin-vysotsky-vis-7-9" else r"§\s*(\d+)\*?\.?"
        answers = _parse_answer_section_section_int(pages, tb_spec, section_pattern=sec_pat)
    else:
        answers = _parse_answer_section_standard(pages, tb_spec)
    if not answers:
        return []

    exercises = _extract_body_exercises(pages, tb_spec, set(answers.keys()))
    ex_by_key: dict[str, dict[str, Any]] = {}
    for ex in exercises:
        jk = ex["join_key"]
        if jk in answers and jk not in ex_by_key:
            ex_by_key[jk] = ex

    title_to_grade: dict[str, int] = {title: g for g, title in chapter_overrides.values()}

    candidates: list[dict[str, Any]] = []
    for jk, ex in ex_by_key.items():
        ans_block, _ = answers[jk]
        ex_text = ex["raw_text"]
        ex_num_display = jk if spec.num_style == "section_int" else ex["num_raw"]
        shared_prompt = ex.get("shared_prompt")
        topic_hint = ex["topic"]
        grade_for_ex = title_to_grade.get(topic_hint, spec.grade)
        grades_for_ex = [grade_for_ex] if topic_hint in title_to_grade else list(spec.grades)
        ex_diff = _compute_textbook_difficulty(
            spec.default_difficulty,
            grade_for_ex,
            is_starred=bool(ex.get("is_starred")),
            in_hard_section=bool(ex.get("in_hard_section")),
        )

        ex_parent, ex_subs = _split_subitems(ex_text, is_answer=False)
        ans_parent, ans_subs = _split_subitems(ans_block, is_answer=True)

        effective_parent = ex_parent
        if shared_prompt and (not effective_parent or len(effective_parent) < 4):
            effective_parent = shared_prompt
        elif shared_prompt and not ex_subs:
            ex_text = _compose_subitem_prompt(shared_prompt, ex_text)

        common_labels = [lbl for lbl in ex_subs if lbl in ans_subs]
        if common_labels:
            for lbl in common_labels:
                sub_prompt = _compose_subitem_prompt(effective_parent, ex_subs[lbl])
                sub_ans = ans_subs[lbl]
                if not sub_prompt or not sub_ans:
                    continue
                sub_ans_clean, sub_hint = _split_answer_hint(sub_ans)
                if not sub_ans_clean:
                    continue
                dirty = detect_has_dirty_ocr(sub_prompt, sub_ans_clean) or _has_text_layer_math_corruption(
                    sub_prompt, sub_ans_clean
                )
                cid = f"tb-{spec.slug}-{slugify_id(ex_num_display)}-{slugify_id(lbl)}"
                ref = f"№ {ex_num_display} {lbl})"
                candidates.append(
                    make_candidate(
                        candidate_id=cid,
                        source="textbook_ocr",
                        source_id=spec.source_id,
                        source_ref=ref,
                        textbook_id=spec.slug,
                        section_ref=ex.get("section_ref"),
                        url=None,
                        grade=grade_for_ex,
                        grades=grades_for_ex,
                        subject=spec.subject,
                        exam=None,
                        topic_hint=topic_hint,
                        difficulty_hint=ex_diff,
                        exercise_number=ex_num_display,
                        sub_label=lbl,
                        parent_prompt=effective_parent or None,
                        prompt=sub_prompt,
                        raw_answer=sub_ans_clean,
                        hint=sub_hint,
                        has_dirty_ocr=dirty,
                    )
                )
        else:
            if ex_subs and ans_subs and not common_labels:
                continue
            whole_ans, whole_hint = _split_answer_hint(ans_block)
            if not whole_ans or len(ex_text) < 10:
                continue
            dirty = detect_has_dirty_ocr(ex_text, whole_ans) or _has_text_layer_math_corruption(
                ex_text, whole_ans
            )
            cid = f"tb-{spec.slug}-{slugify_id(ex_num_display)}"
            ref = f"№ {ex_num_display}"
            candidates.append(
                make_candidate(
                    candidate_id=cid,
                    source="textbook_ocr",
                    source_id=spec.source_id,
                    source_ref=ref,
                    textbook_id=spec.slug,
                    section_ref=ex.get("section_ref"),
                    url=None,
                    grade=grade_for_ex,
                    grades=grades_for_ex,
                    subject=spec.subject,
                    exam=None,
                    topic_hint=topic_hint,
                    difficulty_hint=ex_diff,
                    exercise_number=ex_num_display,
                    sub_label=None,
                    parent_prompt=shared_prompt,
                    prompt=ex_text,
                    raw_answer=whole_ans,
                    hint=whole_hint,
                    has_dirty_ocr=dirty,
                )
            )
    return candidates


def extract_prasolov_planimetry(path: Path) -> list[dict[str, Any]]:
    """Extract chapter-paired `(problem, solution)` candidates from `extra/prasolov-planimetry.md`."""
    if not path.is_file():
        return []
    raw = _normalize_math_alphanum(path.read_text(encoding="utf-8", errors="replace"))
    raw = re.sub(r"\u00ad\s*\n\s*", "", raw).replace("\u00ad", "")
    lines = raw.splitlines()

    # Locate body start (first `1.1.` after TOC)
    body_start = 0
    for i, ln in enumerate(lines):
        if i > 350 and re.match(r"^Глава\s+1\.", ln.strip()):
            body_start = i
            break
    if body_start == 0:
        return []

    chapter_num = 1
    chapter_title = "Подобные треугольники"
    in_solutions = False
    problems: dict[str, dict[str, Any]] = {}
    solutions: dict[str, str] = {}

    cur_key: str | None = None
    cur_lines: list[str] = []
    cur_is_sol = False
    cur_star = False
    cur_meta: tuple[int, str, int] = (9, "Избранные теоремы планиметрии", 4)

    def _flush() -> None:
        nonlocal cur_key, cur_lines
        if cur_key is None:
            return
        body = _clean_text("\n".join(cur_lines))
        if cur_is_sol:
            if body and cur_key not in solutions:
                solutions[cur_key] = body
        else:
            if len(body) >= 18 and cur_key not in problems:
                g, top, diff = cur_meta
                problems[cur_key] = {
                    "prompt": body,
                    "grade": g,
                    "topic": top,
                    "difficulty": 5 if (cur_star and chapter_num >= 20) else diff,
                    "chapter": chapter_num,
                    "chapter_title": chapter_title,
                }
        cur_key = None
        cur_lines = []

    prob_re = re.compile(r"^(\d{1,2}\.\d{1,3})(\*)?\.\s+(.+)$")

    for ln in lines[body_start:]:
        st = ln.strip()
        if not st or re.fullmatch(r"\d{1,3}", st):
            continue
        if re.match(r"^(?:Предметный\s+указатель|Указатель|Список\s+литературы)$", st, re.I):
            _flush()
            break
        m_ch = re.match(r"^Глава\s+(\d{1,2})\.\s*(.+)$", st)
        if m_ch and len(st) < 110:
            new_ch = int(m_ch.group(1))
            # Running header repeats same chapter name; only switch mode when chapter changes!
            if new_ch != chapter_num:
                _flush()
                chapter_num = new_ch
                chapter_title = _clean_topic(m_ch.group(2))
                in_solutions = False
            continue
        if re.fullmatch(r"Решения", st):
            _flush()
            in_solutions = True
            continue
        if re.match(r"^§\s*\d+\.", st):
            _flush()
            continue

        m_p = prob_re.match(st)
        if m_p:
            pnum = m_p.group(1)
            p_ch = int(pnum.split(".", 1)[0])
            if p_ch == chapter_num:
                _flush()
                cur_key = pnum
                cur_star = bool(m_p.group(2))
                cur_is_sol = in_solutions
                cur_meta = _PRASOLOV_CHAPTER_META.get(chapter_num, (9, "Избранные теоремы планиметрии", 4))
                cur_lines = [m_p.group(3).strip()]
                continue
        if cur_key is not None and len(cur_lines) < 30:
            cur_lines.append(st)
    _flush()

    out: list[dict[str, Any]] = []
    for pnum, info in problems.items():
        sol = solutions.get(pnum, "")
        if not sol:
            continue
        prompt = info["prompt"]
        # Extract concise `Ответ: ...` if present at end of solution, else use short solution summary
        m_ans = re.search(r"(?i)Ответ\s*:\s*([^.\n]{1,160})", sol)
        raw_ans = m_ans.group(1).strip() if m_ans else sol[:350].strip()
        dirty = detect_has_dirty_ocr(prompt, raw_ans) or _has_text_layer_math_corruption(prompt, raw_ans)
        if dirty:
            continue
        out.append(
            make_candidate(
                candidate_id=f"tb-prasolov-planimetry-{slugify_id(pnum)}",
                source="textbook_ocr",
                source_id="prasolov-planimetry",
                source_ref=f"№ {pnum} (Глава {info['chapter']})",
                textbook_id="prasolov-planimetry",
                section_ref=f"Глава {info['chapter']}. {info['chapter_title']}",
                url=None,
                grade=info["grade"],
                grades=[info["grade"]],
                subject="Геометрия",
                exam=None,
                topic_hint=info["topic"],
                difficulty_hint=info["difficulty"],
                exercise_number=pnum,
                sub_label=None,
                parent_prompt=None,
                prompt=prompt,
                raw_answer=raw_ans,
                solution=sol[:3000],
                has_dirty_ocr=False,
            )
        )
    return out


_VYSOTSKY_LISTKI_SPECS: tuple[tuple[str, str, int, tuple[int, ...], int], ...] = (
    ("vysotsky-listki-7.md", "vysotsky-listki-7", 7, (7,), 2),
    ("vysotsky-listki-8-ch1.md", "vysotsky-listki-8-ch1", 8, (8,), 2),
    ("vysotsky-listki-8-ch2.md", "vysotsky-listki-8-ch2", 8, (8,), 2),
    ("vysotsky-listki-9.md", "vysotsky-listki-9", 9, (9,), 3),
    ("vysotsky-listki-10-11.md", "vysotsky-listki-10-11", 10, (10, 11), 3),
)


def extract_vysotsky_worksheets(extra_dir: Path) -> list[dict[str, Any]]:
    """Extract clean numbered Probability & Statistics tasks from Vysotsky 2026 worksheets."""
    if not extra_dir.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for fname, slug, grade, grades, default_diff in _VYSOTSKY_LISTKI_SPECS:
        p = extra_dir / fname
        if not p.is_file():
            continue
        raw = p.read_text(encoding="utf-8", errors="replace")
        raw = re.sub(r"\u00ad\s*\n\s*", "", raw).replace("\u00ad", "")
        lines = raw.splitlines()
        cur_topic = f"Вероятность и статистика ({grade} класс)"
        cur_num: str | None = None
        cur_star = False
        cur_lines: list[str] = []
        seq_idx = 0

        def _flush() -> None:
            nonlocal cur_num, cur_lines, seq_idx
            if cur_num is None:
                return
            pr = _clean_text("\n".join(cur_lines))
            if len(pr) >= 24 and not _has_text_layer_math_corruption(pr, "") and not detect_has_dirty_ocr(pr, ""):
                seq_idx += 1
                diff = _compute_textbook_difficulty(default_diff, grade, is_starred=cur_star)
                out.append(
                    make_candidate(
                        candidate_id=f"ptlab-{slug}-{seq_idx}-{slugify_id(cur_num)}",
                        source="ptlab_vertical",
                        source_id=slug,
                        source_ref=f"{slug} № {cur_num}",
                        textbook_id=None,
                        section_ref=cur_topic,
                        url=None,
                        grade=grade,
                        grades=list(grades),
                        subject="Вероятность и статистика",
                        exam=None,
                        topic_hint=cur_topic,
                        difficulty_hint=diff,
                        exercise_number=cur_num,
                        sub_label=None,
                        parent_prompt=None,
                        prompt=pr,
                        raw_answer="",
                    )
                )
            cur_num = None
            cur_lines = []

        for ln in lines:
            st = ln.strip()
            if not st or st.startswith("#") or st.startswith("**Текстовый слой") or st.startswith("Источник:"):
                continue
            if re.match(r"^(?:И\.\s*ВЫСОЦКИЙ|г\.\s*Москва|Начало\s+см\.|ЛИСТКИ|ПО\s+ВЕРОЯТНОСТИ|И\s+СТАТИСТИКЕ|\d{1,2}\s+класс|Повторение|\d{1,3})$", st, re.I):
                _flush()
                continue
            m_t = re.match(r"^(\d{1,2})(\*)?\.\s+(.+)$", st)
            if m_t and len(m_t.group(3)) >= 12:
                _flush()
                cur_num = m_t.group(1)
                cur_star = bool(m_t.group(2))
                cur_lines = [m_t.group(3).strip()]
                continue
            # Short standalone capitalized heading sets topic for upcoming worksheet block
            if (
                cur_num is None
                and 8 <= len(st) <= 75
                and re.match(r"^[А-ЯЁ]", st)
                and not st.endswith((".", "?", "!", ":", ";"))
                and not re.search(r"\d{3,}", st)
            ):
                cur_topic = st
                continue
            if cur_num is not None and len(cur_lines) < 20:
                cur_lines.append(st)
        _flush()
    return out


_ZIV_7_TOPIC_META: dict[tuple[str, str], tuple[str, int]] = {
    ("sam", "1"): ("Начальные геометрические сведения", 2),
    ("sam", "2"): ("Начальные геометрические сведения", 2),
    ("sam", "3"): ("Начальные геометрические сведения", 2),
    ("sam", "4"): ("Начальные геометрические сведения", 2),
    ("sam", "5"): ("Начальные геометрические сведения", 2),
    ("sam", "6"): ("Треугольники", 2),
    ("sam", "7"): ("Треугольники", 2),
    ("sam", "8"): ("Треугольники", 2),
    ("sam", "9"): ("Треугольники", 2),
    ("sam", "10"): ("Треугольники", 3),
    ("sam", "11"): ("Окружность и построения", 2),
    ("sam", "12"): ("Окружность и построения", 2),
    ("sam", "13"): ("Параллельные прямые", 2),
    ("sam", "14"): ("Параллельные прямые", 2),
    ("sam", "15"): ("Параллельные прямые", 2),
    ("sam", "16"): ("Параллельные прямые", 3),
    ("sam", "17"): ("Соотношения в треугольнике", 2),
    ("sam", "18"): ("Соотношения в треугольнике", 2),
    ("sam", "19"): ("Соотношения в треугольнике", 2),
    ("sam", "20"): ("Соотношения в треугольнике", 2),
    ("sam", "21"): ("Соотношения в треугольнике", 2),
    ("sam", "22"): ("Соотношения в треугольнике", 2),
    ("sam", "23"): ("Окружность и построения", 3),
    ("sam", "24"): ("Окружность и построения", 2),
    ("sam", "25"): ("Окружность и построения", 3),
    ("sam", "26"): ("Соотношения в треугольнике", 3),
    ("kontr", "1"): ("Начальные геометрические сведения", 3),
    ("kontr", "2"): ("Треугольники", 3),
    ("kontr", "3"): ("Параллельные прямые", 3),
    ("kontr", "4"): ("Соотношения в треугольнике", 3),
    ("kontr", "5"): ("Соотношения в треугольнике", 3),
}


def extract_ziv_7_geom(path: Path) -> list[dict[str, Any]]:
    """Extract Grade 7 Geometry tasks from `scans-reserve/ziv-7-geom-gpu-ocr.md` via exact (kind, work, variant, num) join."""
    if not path.is_file():
        return []
    pages = _split_pages(path.read_text(encoding="utf-8", errors="replace"))
    if not pages:
        return []

    # Auto-detect answer start page (p.107 in full book, or `ОТВЕТЫ` header in test fixtures)
    ans_start = 107
    if max(pages) < 107:
        for pn in sorted(pages):
            if re.search(r"(?im)^(?:#{1,4}\s*)?(?:\*\*)?ОТВЕТЫ\b", pages[pn]):
                ans_start = pn
                break

    # 1. Parse answers (`Самостоятельные работы` / `Контрольные работы` -> `С—N`/`К—N` -> `Вар. V. 1. ...`)
    ans_map: dict[tuple[str, str, str, str], tuple[str, int]] = {}
    kind = ""
    work = ""
    for pn in sorted(pages):
        if pn < ans_start:
            continue
        pbody = pages[pn]
        if re.search(r"(?im)^(?:#{1,4}\s*)?(?:\*\*)?СОДЕРЖАНИЕ\b", pbody):
            break
        for raw_ln in pbody.splitlines():
            ln = raw_ln.strip()
            if not ln or re.fullmatch(r"\d{1,3}", ln):
                continue
            if re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?Самостоятельные\s+работы", ln, re.I):
                kind, work = "sam", ""
                continue
            if re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?Контрольные\s+работы", ln, re.I):
                kind, work = "kontr", ""
                continue
            if re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?Математические\s+диктанты", ln, re.I):
                kind, work = "", ""
                continue
            m_wk = re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?([СК])[—–\-](\d+)(?:\\?\*)?(?:\*\*)?\s*$", ln)
            if m_wk:
                kind = "sam" if m_wk.group(1) == "С" else "kontr"
                work = m_wk.group(2)
                continue
            m_var = re.match(r"^(?:[*\-]\s+)?(?:\*{1,2})?Вар\.\s*(\d+)\.?(?:\*{1,2})?\s*(.+)$", ln)
            if m_var and kind and work:
                var = m_var.group(1)
                rest = m_var.group(2).strip()
                math_spans = [
                    (m.start(), m.end())
                    for m in re.finditer(r"\$\$[^$]{1,350}?\$\$|\$[^$\n]{1,200}?\$", rest, re.S)
                ]

                def _in_m(pos: int) -> bool:
                    return any(a <= pos < b for a, b in math_spans)

                hits = []
                last_n = 0
                for hm in re.finditer(r"(?:^|(?<=\s))(\d{1,2}[аб]?)(?:\\?\*)?\.(?=\s)", rest):
                    if _in_m(hm.start()):
                        continue
                    n_int = int(re.match(r"\d+", hm.group(1)).group(0))  # type: ignore[union-attr]
                    if last_n <= n_int <= 10:
                        hits.append((hm.start(), hm.end(), hm.group(1)))
                        last_n = n_int
                for i, (hs, he, tnum) in enumerate(hits):
                    nxt = hits[i + 1][0] if i + 1 < len(hits) else len(rest)
                    val = rest[he:nxt].strip().rstrip(".").strip()
                    key = (kind, work, var, tnum)
                    if val and key not in ans_map:
                        ans_map[key] = (val, pn)

    if not ans_map:
        return []

    # 2. Parse body tasks (`САМОСТОЯТЕЛЬНЫЕ РАБОТЫ` -> `ВАРИАНТ V` -> `С—N`, `КОНТРОЛЬНЫЕ РАБОТЫ` -> `К—N` -> `Вариант V`)
    body_tasks: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    b_kind = ""
    b_var = ""
    b_work = ""
    b_work_has_fig = False
    cur_k: tuple[str, str, str, str] | None = None
    cur_star = False
    cur_page = 1
    cur_work_fig = False
    cur_lines: list[str] = []

    def _flush() -> None:
        nonlocal cur_k, cur_lines
        if cur_k is not None:
            txt = "\n".join(cur_lines).strip()
            if cur_k not in body_tasks and len(txt) >= 12:
                body_tasks[cur_k] = {
                    "raw_text": txt,
                    "is_starred": cur_star,
                    "page": cur_page,
                    "work_has_fig": cur_work_fig,
                }
        cur_k = None
        cur_lines = []

    for pn in sorted(pages):
        if pn >= ans_start:
            break
        for raw_ln in pages[pn].splitlines():
            ln = raw_ln.strip()
            if not ln or re.fullmatch(r"\d{1,3}", ln) or re.match(r"^Рис\.\s*\d+", ln):
                continue
            if re.search(r"ЭБС\s+Лань|©\s*АО\s*«?Издательство", ln, re.I):
                continue
            if re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?САМОСТОЯТЕЛЬНЫЕ\s+РАБОТЫ", ln, re.I):
                _flush()
                b_kind, b_var, b_work, b_work_has_fig = "sam", "", "", False
                continue
            if re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?КОНТРОЛЬНЫЕ\s+РАБОТЫ", ln, re.I):
                _flush()
                b_kind, b_var, b_work, b_work_has_fig = "kontr", "", "", False
                continue
            if re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?МАТЕМАТИЧЕСКИЕ\s+ДИКТАНТЫ", ln, re.I):
                _flush()
                b_kind = ""
                continue
            m_kw = re.match(
                r"^(?:#{1,3}\s*)?(?:\*\*)?([СК])[—–\-](\d+)(?:\\?\*)?(?:\s*(\(Рис[^)]*\)))?(?:\*\*)?(?:\s+(?:\*\*)?Вариант\s+(\d+)(?:\*\*)?)?\s*$",
                ln,
                re.I,
            )
            if m_kw:
                _flush()
                b_kind = "sam" if m_kw.group(1) == "С" else "kontr"
                b_work = m_kw.group(2)
                b_work_has_fig = bool(m_kw.group(3))
                if m_kw.group(4):
                    b_var = m_kw.group(4)
                continue
            m_v = re.match(r"^(?:#{1,3}\s*)?(?:\*\*)?ВАРИАНТ\s+(\d+)(?:\*\*)?\s*$", ln, re.I)
            if m_v:
                _flush()
                b_var = m_v.group(1)
                continue
            if b_kind and b_work and b_var:
                m_t = re.match(r"^(?:\*\*)?(\d{1,2}[аб]?)(?:°|(\\?\*)|\^\\circ)?\.(?:\*\*)?\s+(.+)$", ln)
                if m_t:
                    tnum = m_t.group(1)
                    n_int = int(re.match(r"\d+", tnum).group(0))  # type: ignore[union-attr]
                    if n_int <= 10:
                        _flush()
                        cur_k = (b_kind, b_work, b_var, tnum)
                        cur_star = bool(m_t.group(2))
                        cur_page = pn
                        cur_work_fig = b_work_has_fig
                        cur_lines = [m_t.group(3).strip()]
                        continue
                if cur_k is not None and len(cur_lines) < 20:
                    cur_lines.append(ln)
    _flush()

    out: list[dict[str, Any]] = []
    for key, info in body_tasks.items():
        if key not in ans_map:
            continue
        kd, wk, vr, tn = key
        ans_block, ans_page = ans_map[key]
        ex_text = info["raw_text"]
        topic, base_diff = _ZIV_7_TOPIC_META.get((kd, wk), ("Геометрия", 2))
        diff = _compute_textbook_difficulty(base_diff, 7, is_starred=bool(info["is_starred"]))
        prefix = "С" if kd == "sam" else "К"
        sec_ref = f"{prefix}-{wk}. {topic}"
        ex_num_disp = f"{prefix}-{wk}-В{vr}-{tn}"
        work_fig = bool(info["work_has_fig"]) or bool(re.search(r"(?i)\bрис\.\s*\d+", ans_block))

        ex_parent, ex_subs = _split_subitems(ex_text, is_answer=False)
        _, ans_subs = _split_subitems(ans_block, is_answer=True)
        common = [lbl for lbl in ex_subs if lbl in ans_subs]

        if common:
            for lbl in common:
                sub_p = _compose_subitem_prompt(ex_parent, ex_subs[lbl])
                sub_a, sub_hint = _split_answer_hint(ans_subs[lbl])
                if not sub_p or not sub_a:
                    continue
                out.append(
                    make_candidate(
                        candidate_id=f"tb-ziv-7-geom-{kd}-{wk}-v{vr}-{slugify_id(tn)}-{slugify_id(lbl)}",
                        source="textbook_ocr",
                        source_id="ziv-7-geom-gpu-ocr",
                        source_ref=f"{prefix}-{wk} Вар. {vr} № {tn} {lbl}) (стр. {info['page']} / отв. стр. {ans_page})",
                        textbook_id="ziv-7-geom",
                        section_ref=sec_ref,
                        url=None,
                        grade=7,
                        grades=[7],
                        subject="Геометрия",
                        exam=None,
                        topic_hint=topic,
                        difficulty_hint=diff,
                        exercise_number=ex_num_disp,
                        sub_label=lbl,
                        parent_prompt=ex_parent or None,
                        prompt=sub_p,
                        raw_answer=sub_a,
                        hint=sub_hint,
                        has_figure=work_fig or detect_has_figure(sub_p),
                    )
                )
        else:
            if ex_subs and ans_subs:
                continue
            whole_a, whole_hint = _split_answer_hint(ans_block)
            if not whole_a:
                continue
            if re.match(r"(?i)^(?:задача\s+решается\s+)?аналогично\s+задаче|^см\.\s+задачу", whole_a):
                continue
            out.append(
                make_candidate(
                    candidate_id=f"tb-ziv-7-geom-{kd}-{wk}-v{vr}-{slugify_id(tn)}",
                    source="textbook_ocr",
                    source_id="ziv-7-geom-gpu-ocr",
                    source_ref=f"{prefix}-{wk} Вар. {vr} № {tn} (стр. {info['page']} / отв. стр. {ans_page})",
                    textbook_id="ziv-7-geom",
                    section_ref=sec_ref,
                    url=None,
                    grade=7,
                    grades=[7],
                    subject="Геометрия",
                    exam=None,
                    topic_hint=topic,
                    difficulty_hint=diff,
                    exercise_number=ex_num_disp,
                    sub_label=None,
                    parent_prompt=None,
                    prompt=ex_text,
                    raw_answer=whole_a,
                    hint=whole_hint,
                    has_figure=work_fig or detect_has_figure(ex_text),
                )
            )
    return out


# A/B-selected archive OCR slugs where GPU-OCR LaTeX strictly beats native PDF text-layer
# (native PDFs explode vertical fractions/exponents in algebra and stereometry formulas;
# `smirnov-10-11` is kept NATIVE because native beat GPU-OCR 838 vs 465 clean tasks!)
ARCHIVE_OCR_PREFERRED_SLUGS: frozenset[str] = frozenset(
    {
        "makarychev-7",
        "makarychev-8",
        "atanasyan-10-11",
        "nikolsky-7",
        "nikolsky-9",
        "nikolsky-10",
    }
)


def extract_all_textbooks(library_dir: Path) -> list[dict[str, Any]]:
    """Extract candidates from all GPU-OCR, clean native text-layer textbooks, reserve OCR books, and MCCME extra books."""
    tb_dir = library_dir / "01-uchebniki"
    if not tb_dir.is_dir():
        return []
    out: list[dict[str, Any]] = []
    extracted_slugs: set[str] = set()
    spec_map = {s.filename: s for s in TEXTBOOK_SPECS}
    archive_dir = tb_dir / "_archive-ocr"

    # 1. Active `*-gpu-ocr.md` files in `01-uchebniki/` (plus `scans-reserve/` and A/B-preferred archived OCR files)
    for spec in TEXTBOOK_SPECS:
        base_dir = (tb_dir / spec.subdir) if spec.subdir else tb_dir
        p = base_dir / spec.filename
        if not p.is_file() and spec.subdir:
            p = tb_dir / spec.filename
        if not p.is_file() and spec.slug in ARCHIVE_OCR_PREFERRED_SLUGS:
            arch_p = archive_dir / spec.filename
            if arch_p.is_file():
                p = arch_p
        if p.is_file():
            items = extract_textbook_file(p, spec)
            if items:
                out.extend(items)
                extracted_slugs.add(spec.slug)

    # Dedicated parser for Ziv 7 Geometry Didactics in `scans-reserve/`
    ziv_path = tb_dir / "scans-reserve" / "ziv-7-geom-gpu-ocr.md"
    if ziv_path.is_file() and "ziv-7-geom" not in extracted_slugs:
        ziv_items = extract_ziv_7_geom(ziv_path)
        if ziv_items:
            out.extend(ziv_items)
            extracted_slugs.add("ziv-7-geom")

    # Also pick up any additional `*-gpu-ocr.md` in top-level `01-uchebniki/` not in the explicit spec list
    for p in sorted(tb_dir.glob("*-gpu-ocr.md")):
        if p.name not in spec_map:
            slug = re.sub(r"-gpu-ocr$", "", p.stem)
            if slug not in extracted_slugs:
                items = extract_textbook_file(p, None)
                if items:
                    out.extend(items)
                    extracted_slugs.add(slug)

    # 2. Clean native text-layer textbooks (skip any slug already extracted from a preferred GPU-OCR file)
    for tl_spec in TEXT_LAYER_TEXTBOOK_SPECS:
        if tl_spec.slug in extracted_slugs:
            continue
        base_dir = (tb_dir / tl_spec.subdir) if tl_spec.subdir else tb_dir
        p = base_dir / tl_spec.filename
        if p.is_file():
            items = extract_text_layer_textbook_file(p, tl_spec)
            if items:
                out.extend(items)
                extracted_slugs.add(tl_spec.slug)

    # 3. Extra MCCME sources (Prasolov planimetry + Vysotsky 2026 ViS worksheets)
    extra_dir = tb_dir / "extra"
    if extra_dir.is_dir():
        out.extend(extract_prasolov_planimetry(extra_dir / "prasolov-planimetry.md"))
        out.extend(extract_vysotsky_worksheets(extra_dir))

    return out


# ---------------------------------------------------------------------------
# Source 2: sdamgia (new JSONL + legacy sdamgia-t*.md fallback)
# ---------------------------------------------------------------------------

def _infer_sdamgia_exam_from_url(url: str | None) -> str:
    if not url:
        return "egeb"
    low = url.lower()
    for prefix, exam in (
        ("math5-vpr", "vpr5"),
        ("math6-vpr", "vpr6"),
        ("math7-vpr", "vpr7"),
        ("math8-vpr", "vpr8"),
        ("math-oge", "oge"),
        ("mathb-ege", "egeb"),
        ("math-ege", "ege"),
    ):
        if prefix in low:
            return exam
    return "egeb"


_PROOF_AND_COMPUTE_RE = re.compile(r"(?is)(?:\bа\)|\b1\)).{0,400}?докаж.{0,600}?(?:\bб\)|\b2\))")


def _sdamgia_difficulty(exam: str, theme_num: str | None, prompt: str = "") -> int:
    try:
        t = int(theme_num or "0")
    except ValueError:
        t = 0
    if exam in ("vpr5", "vpr6"):
        return 1 if (0 < t <= 5) else 2
    if exam in ("vpr7", "vpr8"):
        return 3 if t >= 12 else 2
    if exam == "egeb":
        return 3 if t >= 19 else 2
    if exam == "oge":
        if t == 25:
            return 5
        if t >= 20:
            return 4
        if 0 < t <= 14:
            return 2
        return 3
    if exam == "ege":
        if t in (18, 19):
            return 5
        if t in (14, 17):
            return 5 if (len(prompt or "") >= 380 and _PROOF_AND_COMPUTE_RE.search(prompt or "")) else 4
        if t >= 13:
            return 4
        if 0 < t <= 7:
            return 2
        return 3
    return 3


def extract_sdamgia_jsonl(path: Path) -> tuple[list[dict[str, Any]], set[tuple[str, str]]]:
    """Extract candidates from `<lib>/sdamgia/<exam>/problems.jsonl`."""
    out: list[dict[str, Any]] = []
    seen_ids: set[tuple[str, str]] = set()
    if not path.is_file():
        return out, seen_ids

    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        exam = str(row.get("exam") or path.parent.name or "egeb").strip()
        pid = str(row.get("problem_id") or "").strip()
        if not pid:
            continue
        seen_ids.add((exam, pid))

        grade_default, subj_default = SDAMGIA_EXAM_META.get(exam, (11, "Подготовка к ЕГЭ"))
        grade = row.get("grade") if isinstance(row.get("grade"), int) else grade_default
        subject = str(row.get("subject") or subj_default).strip()
        theme_num = str(row.get("theme_num") or "").strip() or None
        topic = str(row.get("category_name") or row.get("theme_name") or subject).strip()

        raw_prompt = str(row.get("prompt") or "")
        raw_sol = str(row.get("solution") or "")
        raw_ans = str(row.get("answer") or "")

        prompt_tex, p_needs = convert_sdamgia_text(raw_prompt)
        sol_tex, s_needs = convert_sdamgia_text(raw_sol) if raw_sol else ("", False)
        ans_tex, a_needs = convert_sdamgia_text(raw_ans) if raw_ans else ("", False)

        # Clean boilerplate `Ответ: ...` prefix from raw_answer
        ans_tex = re.sub(r"(?i)^Ответ\s*:\s*", "", ans_tex).strip().rstrip(".")
        if not prompt_tex or not ans_tex:
            continue

        has_fig = bool(row.get("has_figure")) or bool(row.get("figure_urls")) or detect_has_figure(prompt_tex)
        # Also detect non-SVG markdown images embedded in prompt
        if re.search(r"!\[[^\]]*\]\([^)]+\.(?:png|jpg|jpeg|gif|webp)\)", raw_prompt, re.I):
            has_fig = True
        if "/get_file" in raw_prompt:
            has_fig = True

        needs_cleanup = p_needs or a_needs or has_unconverted_verbal_math(prompt_tex) or has_unconverted_verbal_math(ans_tex)
        ref = f"Тип {theme_num} № {pid}" if theme_num else f"№ {pid}"
        out.append(
            make_candidate(
                candidate_id=f"sdamgia-{exam}-{pid}",
                source="sdamgia",
                source_id=f"sdamgia-{exam}",
                source_ref=ref,
                url=row.get("url"),
                grade=grade,
                grades=[grade] if grade is not None else [],
                subject=subject,
                exam=exam,
                topic_hint=topic,
                difficulty_hint=_sdamgia_difficulty(exam, theme_num, prompt_tex),
                exercise_number=pid,
                sub_label=None,
                parent_prompt=None,
                prompt=prompt_tex,
                raw_answer=ans_tex,
                solution=sol_tex or None,
                has_figure=has_fig,
                has_dirty_ocr=detect_has_dirty_ocr(prompt_tex, ans_tex),
                needs_llm_math_cleanup=needs_cleanup,
            )
        )
    return out, seen_ids


def extract_sdamgia_legacy_md(path: Path, seen_ids: set[tuple[str, str]]) -> list[dict[str, Any]]:
    """Extract candidates from legacy `<lib>/**/sdamgia-t*.md` markdown dumps."""
    text = path.read_text(encoding="utf-8", errors="replace")
    # File title `# Т14. Вычисления / Действия с десятичными дробями`
    m_title = re.search(r"(?m)^#\s+(.+)$", text)
    file_topic = m_title.group(1).strip() if m_title else path.stem
    file_topic = re.sub(r"^Т\d+\.\s*", "", file_topic).strip()

    blocks = re.split(r"(?m)^###\s+Задача\s+(\d+)\s*$", text)
    if len(blocks) < 3:
        return []

    out: list[dict[str, Any]] = []
    for i in range(1, len(blocks) - 1, 2):
        pid = blocks[i].strip()
        body = blocks[i + 1]
        m_url = re.search(r"(?m)^Источник:\s*(https?://\S+)", body)
        url = m_url.group(1).strip() if m_url else None
        exam = _infer_sdamgia_exam_from_url(url)
        if (exam, pid) in seen_ids:
            continue
        seen_ids.add((exam, pid))

        grade, subject = SDAMGIA_EXAM_META.get(exam, (11, "Подготовка к ЕГЭ"))
        m_type = re.search(r"Тип\s+(\d+)\s*№", body)
        theme_num = m_type.group(1) if m_type else None

        # Strip URL line
        work = re.sub(r"(?m)^Источник:\s*https?://\S+\s*$", "", body).strip()

        # Split solution (`Решение\n.` or `\nРешение.`)
        sol_match = re.search(r"(?m)^Решение\s*\n?\.\s*", work)
        if sol_match:
            before_sol = work[: sol_match.start()]
            after_sol = work[sol_match.end() :]
        else:
            before_sol = work
            after_sol = ""

        # Extract final `Ответ: ...` from the block (prefer standalone `Ответ: ...` line after solution)
        ans_matches = re.findall(r"(?m)^Ответ:\s*(.+)$", body)
        raw_ans = ans_matches[-1].strip() if ans_matches else ""
        if not raw_ans:
            m_ans2 = re.search(r"Ответ:\s*\n\s*(.+)", body)
            raw_ans = m_ans2.group(1).strip() if m_ans2 else ""
        raw_ans = raw_ans.rstrip(".")

        # Clean boilerplate from prompt (`before_sol`):
        # Sdamgia dumps have header lines: `Тип 14 №\n509586`, `Раздел кодификатора ФИПИ: ...`, `Источник: ...`, `i`
        prompt_lines: list[str] = []
        skip_next = False
        for ln in before_sol.splitlines():
            st = ln.strip()
            if not st:
                continue
            if skip_next:
                skip_next = False
                continue
            if re.match(r"^Тип\s+\d+\s*№", st):
                if st.endswith("№"):
                    skip_next = True
                continue
            if st == pid:
                continue
            if re.match(r"^(?:Раздел кодификатора ФИПИ|Источник|Кодификатор|Спецификация):", st):
                skip_next = True
                continue
            if st == "i":
                continue
            if st.startswith("Вычисления .") or st.startswith("Раздел "):
                continue
            prompt_lines.append(st)
        raw_prompt = "\n".join(prompt_lines).strip()
        # Strip any trailing `Ответ:` if no `Решение` separated them
        raw_prompt = re.sub(r"(?s)\n?Ответ:.*$", "", raw_prompt).strip()

        raw_sol = re.sub(r"(?s)\n?Раздел кодификатора ФИПИ:.*$", "", after_sol).strip()

        # Detect non-SVG images as figures
        has_fig = bool(re.search(r"!\[[^\]]*\]\([^)]+\.(?:png|jpg|jpeg|gif|webp)\)", raw_prompt, re.I))
        if "/get_file" in raw_prompt:
            has_fig = True

        prompt_tex, p_needs = convert_sdamgia_text(raw_prompt)
        sol_tex, _ = convert_sdamgia_text(raw_sol) if raw_sol else ("", False)
        ans_tex, a_needs = convert_sdamgia_text(raw_ans) if raw_ans else ("", False)
        ans_tex = re.sub(r"(?i)^Ответ\s*:\s*", "", ans_tex).strip().rstrip(".")

        if not prompt_tex or not ans_tex:
            continue
        has_fig = has_fig or detect_has_figure(prompt_tex)
        needs_cleanup = p_needs or a_needs or has_unconverted_verbal_math(prompt_tex) or has_unconverted_verbal_math(ans_tex)
        ref = f"Тип {theme_num} № {pid}" if theme_num else f"№ {pid}"

        out.append(
            make_candidate(
                candidate_id=f"sdamgia-{exam}-{pid}",
                source="sdamgia",
                source_id=f"sdamgia-{exam}",
                source_ref=ref,
                url=url,
                grade=grade,
                grades=[grade],
                subject=subject,
                exam=exam,
                topic_hint=file_topic,
                difficulty_hint=_sdamgia_difficulty(exam, theme_num, prompt_tex),
                exercise_number=pid,
                sub_label=None,
                parent_prompt=None,
                prompt=prompt_tex,
                raw_answer=ans_tex,
                solution=sol_tex or None,
                has_figure=has_fig,
                has_dirty_ocr=detect_has_dirty_ocr(prompt_tex, ans_tex),
                needs_llm_math_cleanup=needs_cleanup,
            )
        )
    return out


def extract_all_sdamgia(library_dir: Path) -> list[dict[str, Any]]:
    """Extract candidates from all sdamgia JSONLs (`sdamgia/` + `08-sdamgia-extra/`) and legacy `sdamgia-t*.md` files."""
    out: list[dict[str, Any]] = []
    seen_ids: set[tuple[str, str]] = set()
    for sdamgia_dir in (library_dir / "sdamgia", library_dir / "08-sdamgia-extra"):
        if sdamgia_dir.is_dir():
            for jsonl_path in sorted(sdamgia_dir.glob("*/problems.jsonl")):
                rows, ids = extract_sdamgia_jsonl(jsonl_path)
                for row in rows:
                    key = (str(row.get("exam") or ""), str(row.get("exercise_number") or ""))
                    if key not in seen_ids:
                        out.append(row)
                seen_ids.update(ids)
    # Fallback / supplement from legacy `**/sdamgia-t*.md`
    for md_path in sorted(library_dir.rglob("sdamgia-t*.md")):
        out.extend(extract_sdamgia_legacy_md(md_path, seen_ids))
    return out


# ---------------------------------------------------------------------------
# Source 3: problems.ru (new JSONL + legacy markdown)
# ---------------------------------------------------------------------------

def _normalize_inline_latex(text: str) -> str:
    """Normalize MathJax `\\(...\\)` / `\\[...\\]` delimiters to `$...$` / `$$...$$`, dropping empty delimiters."""
    if not text:
        return ""
    s = re.sub(
        r"\\\((.*?)\\\)",
        lambda m: f"${m.group(1).strip()}$" if m.group(1).strip() else "",
        text,
        flags=re.S,
    )
    s = re.sub(
        r"\\\[(.*?)\\\]",
        lambda m: f"$${m.group(1).strip()}$$" if m.group(1).strip() else "",
        s,
        flags=re.S,
    )
    return s


def _map_problems_ru_subject(section: str, grades: list[int]) -> str:
    low = (section or "").lower()
    if "геометр" in low:
        return "Геометрия"
    if "вероятн" in low or "статист" in low:
        return "Вероятность и статистика"
    if "анализ" in low:
        return "Алгебра и начала математического анализа"
    if grades and max(grades) <= 6:
        return "Математика"
    return "Алгебра"


def _map_difficulty_10_to_5(raw_diff: int | float | str | None) -> int:
    """Calibrated mapping for problems.ru raw difficulty (real dataset clusters at 2..5, with 5+ olympiad)."""
    try:
        d = int(float(str(raw_diff)))
    except (TypeError, ValueError):
        return 3
    if d <= 1:
        return 1
    if d == 2:
        return 2
    if d == 3:
        return 3
    if d == 4:
        return 4
    return 5


def extract_problems_ru_jsonl(path: Path) -> tuple[list[dict[str, Any]], set[str]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    if not path.is_file():
        return out, seen
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        pid = str(row.get("problem_id") or "").strip()
        if not pid or pid in seen:
            continue
        seen.add(pid)
        prompt = _normalize_inline_latex(str(row.get("prompt") or ""))
        answer = _normalize_inline_latex(str(row.get("answer") or ""))
        hint = _normalize_inline_latex(str(row.get("hint") or "")) or None
        solution = _normalize_inline_latex(str(row.get("solution") or "")) or None
        if not prompt or (not answer and not solution):
            continue
        raw_grades = row.get("grades") or []
        grades = sorted({int(g) for g in raw_grades if isinstance(g, int) and 1 <= g <= 11})
        grade = grades[0] if grades else None
        section = str(row.get("section") or "").strip()
        topics = row.get("topics") or []
        topic_hint = str(topics[0] if topics else section or "Математика").strip()
        subject = _map_problems_ru_subject(section or topic_hint, grades)
        has_fig = bool(row.get("has_figure")) or bool(re.search(r"!\[[^\]]*\]\(", prompt)) or detect_has_figure(prompt)

        out.append(
            make_candidate(
                candidate_id=f"problems-ru-{pid}",
                source="problems_ru",
                source_id="problems-ru",
                source_ref=f"Задача {pid}",
                url=row.get("url"),
                grade=grade,
                grades=grades,
                subject=subject,
                exam=None,
                topic_hint=topic_hint,
                difficulty_hint=_map_difficulty_10_to_5(row.get("difficulty_raw")),
                exercise_number=pid,
                sub_label=None,
                parent_prompt=None,
                prompt=prompt,
                raw_answer=answer,
                hint=hint,
                solution=solution,
                has_figure=has_fig,
            )
        )
    return out, seen


def extract_problems_ru_md(path: Path, seen: set[str]) -> list[dict[str, Any]]:
    text = path.read_text(encoding="utf-8", errors="replace")
    m_sec = re.search(r"(?m)^#\s*problems\.ru:\s*(.+)$", text)
    section = m_sec.group(1).strip() if m_sec else path.stem
    blocks = re.split(r"(?m)^##\s+Задача\s+(\d+)\s*$", text)
    if len(blocks) < 3:
        return []

    out: list[dict[str, Any]] = []
    for i in range(1, len(blocks) - 1, 2):
        pid = blocks[i].strip()
        if pid in seen:
            continue
        seen.add(pid)
        body = blocks[i + 1]

        m_topics = re.search(r"(?m)^Темы:\s*(.+)$", body)
        m_grades = re.search(r"(?m)^Классы:\s*(.+)$", body)
        m_diff = re.search(r"(?m)^Сложность:\s*(\d+)", body)
        m_url = re.search(r"(?m)^Ссылка:\s*(https?://\S+)", body)

        topics_str = m_topics.group(1).strip() if m_topics else section
        topic_hint = topics_str.split(";")[0].strip() or section
        grades = sorted({int(x) for x in re.findall(r"\d+", m_grades.group(1)) if 1 <= int(x) <= 11}) if m_grades else []
        grade = grades[0] if grades else None
        diff = _map_difficulty_10_to_5(m_diff.group(1) if m_diff else None)
        url = m_url.group(1).strip() if m_url else None

        # Split ### sections
        sec_map: dict[str, str] = {}
        sec_parts = re.split(r"(?m)^###\s+([^\n]+)\s*$", body)
        for j in range(1, len(sec_parts) - 1, 2):
            sec_map[sec_parts[j].strip().lower()] = sec_parts[j + 1].strip()

        prompt_raw = sec_map.get("условие", "")
        hint_raw = sec_map.get("подсказка", "")
        sol_raw = sec_map.get("решение", "")
        ans_raw = sec_map.get("ответ", "")

        prompt = _normalize_inline_latex(prompt_raw)
        answer = _normalize_inline_latex(ans_raw)
        hint = _normalize_inline_latex(hint_raw) or None
        solution = _normalize_inline_latex(sol_raw) or None
        if not prompt or (not answer and not solution):
            continue

        has_fig = bool(re.search(r"!\[[^\]]*\]\(", prompt_raw)) or detect_has_figure(prompt)
        subject = _map_problems_ru_subject(section, grades)
        out.append(
            make_candidate(
                candidate_id=f"problems-ru-{pid}",
                source="problems_ru",
                source_id="problems-ru",
                source_ref=f"Задача {pid}",
                url=url,
                grade=grade,
                grades=grades,
                subject=subject,
                exam=None,
                topic_hint=topic_hint,
                difficulty_hint=diff,
                exercise_number=pid,
                sub_label=None,
                parent_prompt=None,
                prompt=prompt,
                raw_answer=answer,
                hint=hint,
                solution=solution,
                has_figure=has_fig,
            )
        )
    return out


def extract_all_problems_ru(library_dir: Path) -> list[dict[str, Any]]:
    pr_dir = library_dir / "00-programma-i-karta-tem" / "problems-ru"
    if not pr_dir.is_dir():
        return []
    out, seen = extract_problems_ru_jsonl(pr_dir / "problems.jsonl")
    for md_path in sorted(pr_dir.glob("*.md")):
        if md_path.name.startswith("00-"):
            continue
        out.extend(extract_problems_ru_md(md_path, seen))
    return out


# ---------------------------------------------------------------------------
# Source 4: ptlab_vertical & vasmirnov_didakt
# ---------------------------------------------------------------------------

def _load_index_jsonl(index_path: Path) -> dict[str, dict[str, Any]]:
    meta: dict[str, dict[str, Any]] = {}
    if not index_path.is_file():
        return meta
    for line in index_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        md_path = str(row.get("md_path") or "")
        if md_path:
            meta[Path(md_path).name] = row
        fname = str(row.get("filename") or "")
        if fname:
            meta[Path(fname).stem + ".md"] = row
    return meta


def _extract_numbered_md_tasks(
    md_path: Path,
    *,
    source: str,
    source_id: str,
    subject: str,
    grade: int | None,
    grades: list[int],
    url: str | None,
    default_topic: str,
    default_difficulty: int,
) -> list[dict[str, Any]]:
    """Extract numbered tasks (and answers if present inline or in an `Ответы` section) from a worksheet/didactic markdown."""
    text = md_path.read_text(encoding="utf-8", errors="replace")
    text = _normalize_inline_latex(text)

    # Check if there is a separate `Ответы` section near the end
    ans_split = re.search(r"(?im)^(?:#{1,4}\s*)?(?:\*\*)?Ответы(?:\s+и\s+указания)?(?:\*\*)?\s*:?\s*$", text)
    if ans_split:
        body_text = text[: ans_split.start()]
        ans_section = text[ans_split.end() :]
    else:
        body_text = text
        ans_section = ""

    # Parse answers from `Ответы` section if present (`1. ...`, `1) ...`, `№ 1. ...`)
    ans_map: dict[str, str] = {}
    if ans_section:
        ans_hits = list(re.finditer(r"(?:^|(?<=[\s\n]))(?:\*\*|№\s*)?(\d{1,3}(?:\.\d{1,2})?)[.)](?:\*\*)?\s+", ans_section))
        for i, m in enumerate(ans_hits):
            k = m.group(1)
            nxt = ans_hits[i + 1].start() if i + 1 < len(ans_hits) else len(ans_section)
            val = ans_section[m.end() : nxt].strip().rstrip(";").strip()
            if val and k not in ans_map:
                ans_map[k] = val

    # Walk lines of body_text tracking current heading and extracting numbered tasks
    cur_topic = default_topic
    tasks: list[tuple[str, str, str, str | None]] = []  # (num, prompt, topic, inline_ans)
    task_re = re.compile(
        r"^(?:\*\*)?(?:Задача\s+|№\s*)?(\d{1,3}(?:\.\d{1,2})?)[.)](?:\*\*)?\s+(.+)$",
        re.I,
    )
    cur_num: str | None = None
    cur_lines: list[str] = []
    cur_task_topic = cur_topic

    def _flush() -> None:
        nonlocal cur_num, cur_lines
        if cur_num is None:
            return
        full_t = "\n".join(cur_lines).strip()
        inline_ans: str | None = None
        m_ia = re.search(r"(?i)(?:^|\s)Ответ\s*:\s*(.+)$", full_t, re.S)
        if m_ia:
            inline_ans = m_ia.group(1).strip().rstrip(".")
            full_t = full_t[: m_ia.start()].strip()
        if len(full_t) >= 15:
            tasks.append((cur_num, full_t, cur_task_topic, inline_ans))
        cur_num = None
        cur_lines = []

    for raw_ln in body_text.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if re.match(r"^#{1,4}\s+", ln):
            _flush()
            ht = _clean_topic(ln)
            if ht and not re.match(r"(?i)^страница\s+\d+$", ht):
                cur_topic = ht
            continue
        m_t = task_re.match(ln)
        if m_t:
            num = m_t.group(1)
            rest = m_t.group(2).strip()
            # Guard against dates (`29.10.2018`), years/bib (`2011. – 256 с.`), or short list labels
            if re.match(r"^\d{1,2}\.\d{1,2}\.\d{4}\b", ln):
                continue
            if re.match(r"^(?:–|—|-)\s*\d+\s*с\.", rest):
                continue
            if not ("." not in num and int(num) > 500) and len(rest) >= 8:
                _flush()
                cur_num = num
                cur_task_topic = cur_topic
                cur_lines = [rest]
                continue
        if cur_num is not None and len(cur_lines) < 25:
            cur_lines.append(ln)
    _flush()

    out: list[dict[str, Any]] = []
    stem_slug = slugify_id(md_path.stem)
    seen_nums: dict[str, int] = {}
    for num, prompt, topic, inline_ans in tasks:
        raw_ans = inline_ans or ans_map.get(num, "")
        seen_nums[num] = seen_nums.get(num, 0) + 1
        suffix = f"-{seen_nums[num]}" if seen_nums[num] > 1 else ""
        cid = f"{slugify_id(source)}-{stem_slug}-{slugify_id(num)}{suffix}"
        out.append(
            make_candidate(
                candidate_id=cid,
                source=source,
                source_id=source_id,
                source_ref=f"{md_path.stem} № {num}",
                url=url,
                grade=grade,
                grades=grades,
                subject=subject,
                exam=None,
                topic_hint=topic,
                difficulty_hint=default_difficulty,
                exercise_number=num,
                sub_label=None,
                parent_prompt=None,
                prompt=prompt,
                raw_answer=raw_ans,
            )
        )
    return out


def _infer_grades_from_name(name: str, default: list[int]) -> list[int]:
    m_rng = re.search(r"(10|11)\s*[-–_]\s*(11)", name)
    if m_rng:
        return [10, 11]
    m_single = re.search(r"(?:^|[^0-9])(5|6|7|8|9|10|11)(?:[^0-9]|$)", name)
    if m_single:
        return [int(m_single.group(1))]
    return list(default)


def extract_all_ptlab(library_dir: Path) -> list[dict[str, Any]]:
    base = library_dir / "08-veroyatnost-i-statistika" / "ptlab-vertical"
    md_dir = base / "md"
    if not md_dir.is_dir():
        return []
    index_meta = _load_index_jsonl(base / "index.jsonl")
    out: list[dict[str, Any]] = []
    for md_path in sorted(md_dir.glob("*.md")):
        meta = index_meta.get(md_path.name, {})
        g = meta.get("grade")
        grades = [int(g)] if isinstance(g, int) else _infer_grades_from_name(md_path.stem, [7, 8, 9])
        grade = grades[0] if grades else None
        title = str(meta.get("title") or md_path.stem).strip()
        out.extend(
            _extract_numbered_md_tasks(
                md_path,
                source="ptlab_vertical",
                source_id=f"ptlab-vertical-{slugify_id(md_path.stem)}",
                subject="Вероятность и статистика",
                grade=grade,
                grades=grades,
                url=meta.get("url"),
                default_topic=title,
                default_difficulty=2 if (grade or 8) <= 8 else 3,
            )
        )
    return out


def _parse_vasmirnov_answers(ans_text: str) -> dict[tuple[str, str, str, str, str], str]:
    """Parse Smirnov Didakt `О Т В Е Т Ы` into `{(kind, work, subwork, variant, task_num): answer}`."""
    answers: dict[tuple[str, str, str, str, str], str] = {}
    kind = ""
    work = ""
    subwork = ""
    for raw_ln in ans_text.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if re.match(r"(?i)^Самостоятельные\s+работы", ln):
            kind, work, subwork = "sam", "", ""
            continue
        if re.match(r"(?i)^Контрольные\s+работы", ln):
            kind, work, subwork = "kontr", "", ""
            continue
        if re.match(r"(?i)^(?:Тесты|Ответы\s+к\s+тестам|Оглавление|Содержание)", ln):
            kind, work, subwork = "", "", ""
            continue
        if not kind:
            continue

        m_w = re.match(r"^(?:№\s*)?(\d{1,2})\.?$", ln)
        if m_w:
            work = m_w.group(1)
            subwork = ""
            continue
        m_sw = re.match(r"(?i)^Работа\s*№\s*(\d+)", ln)
        if m_sw:
            subwork = m_sw.group(1)
            continue

        m_var = re.match(r"(?i)^Вариант\s+(\d+)\.?\s*(.+)$", ln)
        if m_var and work:
            variant = m_var.group(1)
            rest = m_var.group(2).strip()
            # Parse `1. ... 2. ... 3. ...` sequentially (monotonic task numbers 1..15)
            hits = []
            last_n = 0
            for m in re.finditer(r"(?:^|(?<=[\s]))(\d{1,2})\*?\.\s+", rest):
                n = int(m.group(1))
                if last_n < n <= 20:
                    hits.append((m.start(), m.end(), str(n)))
                    last_n = n
            for i, (hs, he, n_str) in enumerate(hits):
                nxt = hits[i + 1][0] if i + 1 < len(hits) else len(rest)
                val = rest[he:nxt].strip().rstrip(".").strip()
                if val:
                    answers[(kind, work, subwork, variant, n_str)] = val
    return answers


def _extract_vasmirnov_didakt_md(
    md_path: Path,
    *,
    source_id: str,
    grade: int | None,
    grades: list[int],
    url: str | None,
) -> list[dict[str, Any]]:
    """Extract tasks from Smirnov Didaktika DOCX-converted markdown with exact (section, work, variant, num) answer join."""
    text = _normalize_inline_latex(md_path.read_text(encoding="utf-8", errors="replace"))
    m_ans = re.search(r"(?m)^\s*(?:§\s*\d+\.\s*)?О\s*Т\s*В\s*Е\s*Т\s*Ы\s*$", text)
    if not m_ans:
        # Generic fallback for simple fixtures without spaced `О Т В Е Т Ы`
        return _extract_numbered_md_tasks(
            md_path,
            source="vasmirnov_didakt",
            source_id=source_id,
            subject="Геометрия",
            grade=grade,
            grades=grades,
            url=url,
            default_topic=f"Геометрия {grade} класс" if grade else "Геометрия",
            default_difficulty=2 if (grade or 7) <= 8 else 3,
        )

    body = text[: m_ans.start()]
    ans_map = _parse_vasmirnov_answers(text[m_ans.end() :])
    if not ans_map:
        return []

    # Walk body tracking Самостоятельные работы vs Контрольные работы, work number, subwork, and Вариант
    kind = ""
    work = ""
    subwork = ""
    variant = ""
    topic = f"Геометрия {grade} класс" if grade else "Геометрия"
    tasks: list[tuple[tuple[str, str, str, str, str], str, str]] = []  # (key, prompt, topic)

    cur_key: tuple[str, str, str, str, str] | None = None
    cur_topic = topic
    cur_lines: list[str] = []

    def _flush() -> None:
        nonlocal cur_key, cur_lines
        if cur_key is not None:
            pr = _clean_text("\n".join(cur_lines))
            if len(pr) >= 12 and "…" not in pr:
                tasks.append((cur_key, pr, cur_topic))
            cur_key = None
            cur_lines = []

    for raw_ln in body.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        # Section switches (including spaced uppercase titles like `С А М О С Т О Я Т Е Л Ь Н Ы Е`)
        collapsed = re.sub(r"\s+", "", ln).lower()
        if "самостоятельныеработы" in collapsed and len(ln) < 80:
            _flush()
            kind, work, subwork, variant = "sam", "", "", ""
            continue
        if "контрольныеработы" in collapsed and len(ln) < 80:
            _flush()
            kind, work, subwork, variant = "kontr", "", "", ""
            continue
        if any(k in collapsed for k in ("математическиедиктанты", "тесты", "задачиспрактическим")) and len(ln) < 80:
            _flush()
            kind, work, subwork, variant = "", "", "", ""
            continue

        m_kr = re.match(r"(?i)^Контрольная\s+работа\s*№\s*(\d+)(.*)$", ln)
        if m_kr:
            _flush()
            kind = "kontr"
            work = m_kr.group(1)
            subwork = ""
            variant = ""
            rest_t = _clean_topic(m_kr.group(2))
            topic = rest_t or f"Контрольная работа № {work}"
            continue

        if not kind:
            continue

        if kind == "sam":
            m_sw = re.match(r"(?i)^Работа\s*№\s*(\d+)", ln)
            if m_sw:
                _flush()
                subwork = m_sw.group(1)
                variant = ""
                continue
            # Topic header for work `1. Основные геометрические фигуры` (only when NOT inside a Вариант, or when number is work+1)
            m_w_hdr = re.match(r"^(\d{1,2})\.\s+([А-ЯЁ][^.?]{3,90})$", ln)
            if m_w_hdr and not m_w_hdr.group(2).endswith(("?", ".")):
                wn = int(m_w_hdr.group(1))
                cur_w = int(work) if work.isdigit() else 0
                if not variant or wn == cur_w + 1:
                    _flush()
                    work = str(wn)
                    subwork = ""
                    variant = ""
                    topic = _clean_topic(m_w_hdr.group(2))
                    continue

        m_var = re.match(r"(?i)^Вариант\s+(\d+)\.?$", ln)
        if m_var:
            _flush()
            variant = m_var.group(1)
            continue

        if work and variant:
            m_task = re.match(r"^(\d{1,2})\*?\.\s+(.+)$", ln)
            if m_task:
                tnum = m_task.group(1)
                trest = m_task.group(2).strip()
                k_cand = (kind, work, subwork, variant, tnum)
                if k_cand in ans_map or (len(trest) >= 12):
                    _flush()
                    cur_key = k_cand
                    cur_topic = topic
                    cur_lines = [trest]
                    continue
            if cur_key is not None and len(cur_lines) < 20:
                cur_lines.append(ln)

    _flush()

    out: list[dict[str, Any]] = []
    stem_slug = slugify_id(md_path.stem)
    for k, prompt_text, t_topic in tasks:
        if k not in ans_map:
            continue
        ans_block = ans_map[k]
        kd, wk, sw, vr, tn = k
        ex_parent, ex_subs = _split_subitems(prompt_text, is_answer=False)
        _, ans_subs = _split_subitems(ans_block, is_answer=True)
        common = [lbl for lbl in ex_subs if lbl in ans_subs]
        ref_base = f"{md_path.stem} {'СР' if kd == 'sam' else 'КР'} {wk}" + (f".{sw}" if sw else "") + f" В{vr} № {tn}"
        id_base = f"vasmirnov-{stem_slug}-{kd}-{wk}" + (f"-{sw}" if sw else "") + f"-v{vr}-{tn}"
        diff = 3 if kd == "kontr" else (2 if (grade or 7) <= 8 else 3)

        if common:
            for lbl in common:
                sub_p = _compose_subitem_prompt(ex_parent, ex_subs[lbl])
                out.append(
                    make_candidate(
                        candidate_id=f"{id_base}-{slugify_id(lbl)}",
                        source="vasmirnov_didakt",
                        source_id=source_id,
                        source_ref=f"{ref_base} {lbl})",
                        url=url,
                        grade=grade,
                        grades=grades,
                        subject="Геометрия",
                        exam=None,
                        topic_hint=t_topic,
                        difficulty_hint=diff,
                        exercise_number=tn,
                        sub_label=lbl,
                        parent_prompt=ex_parent or None,
                        prompt=sub_p,
                        raw_answer=ans_subs[lbl],
                    )
                )
        else:
            if ex_subs and ans_subs:
                continue
            out.append(
                make_candidate(
                    candidate_id=id_base,
                    source="vasmirnov_didakt",
                    source_id=source_id,
                    source_ref=ref_base,
                    url=url,
                    grade=grade,
                    grades=grades,
                    subject="Геометрия",
                    exam=None,
                    topic_hint=t_topic,
                    difficulty_hint=diff,
                    exercise_number=tn,
                    sub_label=None,
                    parent_prompt=None,
                    prompt=prompt_text,
                    raw_answer=ans_block,
                )
            )
    return out


def extract_all_vasmirnov(library_dir: Path) -> list[dict[str, Any]]:
    base = library_dir / "07-geometriya" / "smirnov-didakt"
    md_dir = base / "md"
    if not md_dir.is_dir():
        return []
    index_meta = _load_index_jsonl(base / "index.jsonl")
    out: list[dict[str, Any]] = []
    for md_path in sorted(md_dir.glob("*.md")):
        meta = index_meta.get(md_path.name, {})
        raw_grades = meta.get("grades")
        if isinstance(raw_grades, list) and raw_grades:
            grades = sorted({int(x) for x in raw_grades if isinstance(x, int)})
        else:
            grades = _infer_grades_from_name(md_path.stem, [7])
        grade = grades[0] if grades else None
        out.extend(
            _extract_vasmirnov_didakt_md(
                md_path,
                source_id=f"vasmirnov-didakt-{slugify_id(md_path.stem)}",
                grade=grade,
                grades=grades,
                url=meta.get("url"),
            )
        )
    return out


# ---------------------------------------------------------------------------
# Deduplication & Orchestration
# ---------------------------------------------------------------------------

def deduplicate_candidates(candidates: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate by normalized `fingerprint`, preferring records that have a non-empty `raw_answer`."""
    by_fp: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    used_ids: set[str] = set()

    for cand in candidates:
        fp = cand["fingerprint"]
        existing = by_fp.get(fp)
        if existing is None:
            # Ensure unique candidate_id
            cid = cand["candidate_id"]
            if cid in used_ids:
                cid = f"{cid[:70]}-{fp[:8]}"
                cand = {**cand, "candidate_id": cid}
            used_ids.add(cid)
            by_fp[fp] = cand
            order.append(fp)
        else:
            # Upgrade if existing had no answer and new one has an answer
            if not existing.get("raw_answer") and cand.get("raw_answer"):
                cid = cand["candidate_id"]
                if cid in used_ids and cid != existing["candidate_id"]:
                    cid = f"{cid[:70]}-{fp[:8]}"
                    cand = {**cand, "candidate_id": cid}
                used_ids.add(cid)
                by_fp[fp] = cand

    return [by_fp[fp] for fp in order]


def extract_all(
    library_dir: Path,
    sources: set[str] | None = None,
    limit: int | None = None,
) -> list[dict[str, Any]]:
    """Run selected extractors and deduplicate by prompt fingerprint."""
    active = sources or {"textbooks", "sdamgia", "problems_ru", "ptlab", "vasmirnov"}
    raw: list[dict[str, Any]] = []
    if "textbooks" in active or "textbook_ocr" in active:
        raw.extend(extract_all_textbooks(library_dir))
    if "sdamgia" in active:
        raw.extend(extract_all_sdamgia(library_dir))
    if "problems_ru" in active:
        raw.extend(extract_all_problems_ru(library_dir))
    if "ptlab" in active or "ptlab_vertical" in active:
        raw.extend(extract_all_ptlab(library_dir))
    if "vasmirnov" in active or "vasmirnov_didakt" in active:
        raw.extend(extract_all_vasmirnov(library_dir))

    deduped = deduplicate_candidates(raw)
    if limit is not None and limit > 0:
        deduped = deduped[:limit]
    return deduped


def _resolve_library_dir(cli_val: str | None) -> Path:
    if cli_val:
        return Path(cli_val).expanduser().resolve()
    env_val = os.environ.get("ANYMATH_LIBRARY_DIR")
    if env_val:
        return Path(env_val).expanduser().resolve()
    return (ROOT / "library").resolve()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract AnyMath bank candidates into JSONL.")
    parser.add_argument(
        "--library-dir",
        default=None,
        help="Path to library directory (fallback: ANYMATH_LIBRARY_DIR, then ROOT/library).",
    )
    parser.add_argument(
        "--sources",
        default="all",
        help="Comma-separated sources: textbooks,sdamgia,problems_ru,ptlab,vasmirnov or all.",
    )
    parser.add_argument(
        "--out",
        default=None,
        help="Output JSONL path (default: <library-dir>/bank-staging/candidates.jsonl).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Optional cap on total emitted candidates.",
    )
    args = parser.parse_args(argv)

    library_dir = _resolve_library_dir(args.library_dir)
    out_path = Path(args.out).expanduser().resolve() if args.out else (library_dir / "bank-staging" / "candidates.jsonl")

    if args.sources.strip().lower() == "all":
        selected = {"textbooks", "sdamgia", "problems_ru", "ptlab", "vasmirnov"}
    else:
        selected = {s.strip().lower() for s in args.sources.split(",") if s.strip()}

    candidates = extract_all(library_dir, sources=selected, limit=args.limit)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8", newline="\n") as fh:
        for cand in candidates:
            fh.write(json.dumps(cand, ensure_ascii=False) + "\n")

    # Summary to stdout
    by_source: dict[str, int] = {}
    for c in candidates:
        by_source[c["source"]] = by_source.get(c["source"], 0) + 1
    print(f"Extracted {len(candidates)} candidates -> {out_path}")
    for src, cnt in sorted(by_source.items()):
        print(f"  {src}: {cnt}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
