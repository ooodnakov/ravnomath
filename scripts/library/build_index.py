"""Собирает library/INDEX.md по фактическому содержимому папки.

Запуск:
    .venv/Scripts/python.exe scripts/library/build_index.py
    .venv/Scripts/python.exe scripts/library/build_index.py --library-dir C:/path/to/library
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

from fetch import SDAMGIA_EXAM_ORDER, SDAMGIA_EXAMS, resolve_library_dir

OUT = resolve_library_dir()

FOLDERS = [
    ("00-programma-i-karta-tem", "программы 5–11 класса, навигатор ФИПИ, problems.ru, федеральная программа 5–9"),
    ("01-uchebniki", "учебники PDF и извлечённый текст"),
    ("02-drobi", "обыкновенные и десятичные дроби"),
    ("03-procenty", "проценты, сплавы и смеси"),
    ("04-proporcii", "пропорции и отношения"),
    ("05-uravneniya", "линейные, квадратные, показательные, логарифмические"),
    ("06-tekstovye-zadachi", "движение, работа, округление"),
    ("07-geometriya", "планиметрия, стереометрия, дидактические материалы Смирнова"),
    ("08-veroyatnost-i-statistika", "вероятность, статистика, материалы Математической вертикали"),
    ("09-podgotovka-k-ege", "каталог РЕШУ ЕГЭ, демоверсия, спецификация, кодификатор"),
    ("sdamgia", "структурированные выгрузки СДАМ ГИА (ВПР 5–8, ОГЭ, ЕГЭ профиль и база) в JSONL и каталоги"),
]


def _read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    rows: list[dict] = []
    with path.open("r", encoding="utf-8") as fp:
        for line in fp:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return rows


def _summarize_sdamgia(lib_dir: Path) -> tuple[list[tuple[str, str, int, int]], int]:
    rows: list[tuple[str, str, int, int]] = []
    total = 0
    for exam in SDAMGIA_EXAM_ORDER:
        meta = SDAMGIA_EXAMS[exam]
        jsonl = lib_dir / "sdamgia" / exam / "problems.jsonl"
        items = _read_jsonl(jsonl)
        if not items and not (lib_dir / "sdamgia" / exam).exists():
            continue
        with_fig = sum(1 for item in items if item.get("has_figure"))
        rows.append((exam, meta["title"], len(items), with_fig))
        total += len(items)
    return rows, total


def build_index(lib_dir: Path) -> Path:
    md_files = sorted(lib_dir.rglob("*.md"))
    jsonl_files = sorted(lib_dir.rglob("*.jsonl"))

    def count_files(name: str) -> str:
        folder = lib_dir / name
        if not folder.exists():
            return "0"
        if name == "01-uchebniki":
            pdfs = len(list(folder.glob("*.pdf")))
            mds = len(list(folder.glob("*.md")))
            return f"{pdfs} PDF, {mds} MD"
        if name == "sdamgia":
            jl = len(list(folder.rglob("*.jsonl")))
            mds = len(list(folder.rglob("*.md")))
            return f"{jl} JSONL, {mds} MD"
        mds = sum(1 for _ in folder.rglob("*.md"))
        jl = sum(1 for _ in folder.rglob("*.jsonl"))
        return f"{mds} MD, {jl} JSONL" if jl else f"{mds} MD"

    sdamgia_rows, sdamgia_total = _summarize_sdamgia(lib_dir)

    problems_jsonl = lib_dir / "00-programma-i-karta-tem" / "problems-ru" / "problems.jsonl"
    problems_items = _read_jsonl(problems_jsonl)
    problems_figs = sum(1 for item in problems_items if item.get("has_figure"))

    ptlab_dir = lib_dir / "08-veroyatnost-i-statistika" / "ptlab-vertical"
    ptlab_items = _read_jsonl(ptlab_dir / "index.jsonl")
    ptlab_pages = sum(int(item.get("pages") or 0) for item in ptlab_items)
    ptlab_pdfs = len(list((ptlab_dir / "pdfs").glob("*.pdf"))) if (ptlab_dir / "pdfs").exists() else 0

    smirnov_dir = lib_dir / "07-geometriya" / "smirnov-didakt"
    smirnov_items = _read_jsonl(smirnov_dir / "index.jsonl")
    smirnov_paragraphs = sum(int(item.get("paragraphs") or 0) for item in smirnov_items)
    smirnov_omath = sum(int(item.get("omath_count") or 0) for item in smirnov_items)

    textbooks_dir = lib_dir / "01-uchebniki"
    textbook_pdfs = len(list(textbooks_dir.glob("*.pdf"))) if textbooks_dir.exists() else 0
    textbook_ocr = len(list(textbooks_dir.glob("*-gpu-ocr.md"))) if textbooks_dir.exists() else 0

    problems_desc = (
        f"{len(problems_items)} структурированных задач в JSONL (с рисунками: {problems_figs}), разложены по разделам"
        if problems_items
        else "задачи с решениями, разложены по разделам"
    )
    ptlab_desc = (
        f"{len(ptlab_items)} материалов ({ptlab_pdfs} PDF, {ptlab_pages} стр.) в Markdown и index.jsonl"
        if ptlab_items
        else "материалы по вероятности и статистике 7–10 класса"
    )
    smirnov_desc = (
        f"{len(smirnov_items)} DOCX-пособия (7–11 класс), {smirnov_paragraphs} абзацев, {smirnov_omath} формул OMML в LaTeX"
        if smirnov_items
        else "дидактические материалы по геометрии 7–11 класса (DOCX -> Markdown + LaTeX)"
    )
    sdamgia_desc = (
        f"{sdamgia_total} задач по {len(sdamgia_rows)} экзаменам (ВПР 5–8, ОГЭ, ЕГЭ профиль и база) в JSONL"
        if sdamgia_total
        else "тексты задач с решениями и ответами по темам"
    )

    source_notes = [
        (
            "СДАМ ГИА (ВПР 5–8, ОГЭ, ЕГЭ)",
            "sdamgia/<exam>/problems.jsonl, catalog.md",
            sdamgia_desc,
        ),
        (
            "problems.ru",
            "00-programma-i-karta-tem/problems-ru/problems.jsonl",
            problems_desc,
        ),
        (
            "Математическая вертикаль (ptlab.mccme.ru)",
            "08-veroyatnost-i-statistika/ptlab-vertical/",
            ptlab_desc,
        ),
        (
            "Дидактические материалы В. А. Смирнова",
            "07-geometriya/smirnov-didakt/",
            smirnov_desc,
        ),
        (
            "Учебники 5–11",
            "01-uchebniki/",
            f"{textbook_pdfs} PDF, {textbook_ocr} файлов GPU-OCR",
        ),
        (
            "ИнтернетУрок 5–6 класс",
            "interneturok-5-klass.md, interneturok-6-klass.md",
            "программа с названиями уроков; текстовых конспектов в открытом доступе нет",
        ),
        (
            "math-prosto.ru",
            "mathprosto-*.md",
            "конспекты 5–11 класса с формулами-картинками",
        ),
        (
            "100urokov.ru",
            "07-geometriya/100urokov/",
            "геометрия 7–11: уроки планиметрии и стереометрии",
        ),
        (
            "mathus.ru",
            "mathus-ru/",
            "программы 5–11 класса и оглавление олимпиадных материалов",
        ),
        (
            "math.ru/lib",
            "math-ru-lib/00-katalog.md",
            "каталог книг, сами книги в DjVu/PDF не выгружались",
        ),
        (
            "ФИПИ",
            "fipi-*.md, fipi-2026/*",
            "навигатор, открытый банк, демоверсия, спецификация, кодификатор 2026",
        ),
        (
            "Федеральная программа",
            "edsoo-frp-matematika-5-9.md/.pdf",
            "перечень тем и умений 5–9 класса",
        ),
    ]

    lines = [
        "# Библиотека учебных материалов по математике",
        "",
        "Локальная выгрузка материалов по программе 5–11 класса. Папка в `.gitignore`:",
        "чужие тексты в репозиторий не попадают. Пересобрать: `scripts/library/fetch.py`",
        "и `scripts/library/extra_sources.py`, оглавление: `scripts/library/build_index.py`.",
        "",
        "| Папка | Файлов | Содержимое |",
        "|---|---|---|",
    ]
    for name, purpose in FOLDERS:
        lines.append(f"| `{name}` | {count_files(name)} | {purpose} |")

    lines += ["", "## Источники", "", "| Источник | Файлы | Что внутри |", "|---|---|---|"]
    for name, where, what in source_notes:
        lines.append(f"| {name} | {where} | {what} |")

    if sdamgia_rows:
        lines += [
            "",
            "## СДАМ ГИА по экзаменам",
            "",
            "| Экзамен | Описание | Задач в JSONL | С рисунками |",
            "|---|---|---|---|",
        ]
        for exam, title, count, figs in sdamgia_rows:
            lines.append(f"| `{exam}` | {title} | {count} | {figs} |")
        lines.append(f"| **Итого** | Все экзамены | **{sdamgia_total}** | — |")

    if smirnov_items:
        lines += [
            "",
            "## Дидактические материалы В. А. Смирнова (DOCX -> LaTeX)",
            "",
            "| Файл | Классы | Абзацев | Формул OMML | Markdown |",
            "|---|---|---|---|---|",
        ]
        for item in smirnov_items:
            grades_str = "–".join(str(g) for g in (item.get("grades") or []))
            lines.append(
                f"| `{item.get('filename', '')}` | {grades_str} | "
                f"{item.get('paragraphs', 0)} | {item.get('omath_count', 0)} | "
                f"`{item.get('md_path', '')}` |"
            )

    lines += [
        "",
        "## Ограничения",
        "",
        "- ЯКласс и моиуроки.рф без браузерной сессии недоступны: `00-programma-i-karta-tem/nedostupnye-istochniki.md`.",
        "- РЭШ отдаёт 503, school-collection.edu.ru не резолвится, foxford.ru/wiki закрыт Qrator:",
        "  `00-programma-i-karta-tem/istochniki-5-11.md`.",
        "- По каждой подтеме СДАМ ГИА по умолчанию выгружается 5 задач; больше — `fetch.py sdamgia --problems N`.",
    ]

    index_path = lib_dir / "INDEX.md"
    index_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"готово: {index_path}, MD={len(md_files)}, JSONL={len(jsonl_files)}")
    return index_path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--library-dir",
        type=str,
        default=None,
        help="каталог библиотеки (иначе ANYMATH_LIBRARY_DIR или library/)",
    )
    args = parser.parse_args()
    lib_dir = resolve_library_dir(args.library_dir)
    build_index(lib_dir)


if __name__ == "__main__":
    main()
