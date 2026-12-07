"""Собирает library/INDEX.md по фактическому содержимому папки.

Запуск: .venv/Scripts/python.exe scripts/library/build_index.py
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "library"

FOLDERS = [
    ("00-programma-i-karta-tem", "программы 5–6 класса, навигатор ФИПИ, федеральная программа 5–9"),
    ("01-uchebniki", "учебники PDF и извлечённый текст"),
    ("02-drobi", "обыкновенные и десятичные дроби"),
    ("03-procenty", "проценты, сплавы и смеси"),
    ("04-proporcii", "пропорции и отношения"),
    ("05-uravneniya", "линейные, квадратные, показательные, логарифмические"),
    ("06-tekstovye-zadachi", "движение, работа, округление"),
    ("07-geometriya", "планиметрия и стереометрия"),
    ("08-veroyatnost-i-statistika", "вероятность, графики и диаграммы"),
    ("09-podgotovka-k-ege", "каталог РЕШУ ЕГЭ, демоверсия, спецификация, кодификатор"),
]

SOURCE_NOTES = [
    ("ИнтернетУрок 5–6 класс", "interneturok-5-klass.md, interneturok-6-klass.md",
     "программа с названиями уроков; текстовых конспектов в открытом доступе нет"),
    ("math-prosto.ru", "mathprosto-*.md",
     "конспекты 5–11 класса с формулами-картинками"),
    ("100urokov.ru", "07-geometriya/100urokov/",
     "геометрия 7–11: 42 урока с формулами-картинками, планиметрия и стереометрия"),
    ("problems.ru", "problems-ru/",
     "142 задачи с решениями, разложены по темам, 87 картинок"),
    ("mathus.ru", "mathus-ru/",
     "программы 5–11 класса и оглавление олимпиадных материалов"),
    ("math.ru/lib", "math-ru-lib/00-katalog.md",
     "каталог книг, сами книги в DjVu/PDF не выгружались"),
    ("Учебники 5–11", "01-uchebniki/",
     "9 PDF: Виленкин 5–6, Мерзляк 5, Макарычев 7–9, Алимов 10–11, Атанасян 7–9 и 10–11"),
    ("РЕШУ ЕГЭ (база)", "sdamgia-*.md",
     "тексты задач с решениями и ответами, разложены по темам"),
    ("ФИПИ", "fipi-*.md, fipi-2026/*",
     "навигатор, открытый банк, демоверсия, спецификация, кодификатор 2026"),
    ("Федеральная программа", "edsoo-frp-matematika-5-9.md/.pdf",
     "перечень тем и умений 5–9 класса"),
]


def main() -> None:
    files = sorted(OUT.rglob("*.md"))

    def count_md(name: str) -> int:
        folder = OUT / name
        return sum(1 for _ in folder.rglob("*.md")) if folder.exists() else 0

    lines = [
        "# Библиотека учебных материалов по математике",
        "",
        "Локальная выгрузка материалов по программе 5–11 класса. Папка в `.gitignore`:",
        "чужие тексты в репозиторий не попадают. Пересобрать: `scripts/library/fetch.py`,",
        "оглавление: `scripts/library/build_index.py`.",
        "",
        "| Папка | Файлов | Содержимое |",
        "|---|---|---|",
    ]
    for name, purpose in FOLDERS:
        if name == "01-uchebniki":
            count = len(list((OUT / name).glob("*.pdf")))
        else:
            count = count_md(name)
        lines.append(f"| `{name}` | {count} | {purpose} |")

    lines += ["", "## Источники", "", "| Источник | Файлы | Что внутри |", "|---|---|---|"]
    for name, where, what in SOURCE_NOTES:
        lines.append(f"| {name} | {where} | {what} |")

    lines += [
        "",
        "## Ограничения",
        "",
        "- ЯКласс и моиуроки.рф без браузерной сессии недоступны: `00-programma-i-karta-tem/nedostupnye-istochniki.md`.",
        "- РЭШ отдаёт 503, school-collection.edu.ru не резолвится, foxford.ru/wiki закрыт Qrator:",
        "  `00-programma-i-karta-tem/istochniki-5-11.md`.",
        "- По каждой подтеме РЕШУ ЕГЭ выгружается 5 задач; больше — `fetch.py sdamgia --problems N`.",
    ]

    (OUT / "INDEX.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"готово: {OUT / 'INDEX.md'}, файлов: {len(files)}")


if __name__ == "__main__":
    main()
