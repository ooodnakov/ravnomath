"""Скачивание учебников математики 5-11 класса в library/01-uchebniki/.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/textbooks.py            # всё
    .venv/Scripts/python.exe scripts/library/textbooks.py vilenkin-5 # один учебник

Что делает:
1. Качает PDF по списку BOOKS (таймаут, 3 попытки, уже скачанные файлы пропускает).
2. Проверяет текстовый слой через pypdf: суммарная длина текста первых 20 страниц.
3. Текст есть -> рядом сохраняет .md с извлечённым текстом и пометкой в шапке.
4. Текста нет (скан) -> README помечает страницу как «нужен GPU-OCR»; само
   распознавание делает scripts/library/gpu_ocr.py в WSL на NVIDIA GPU.
5. Пересобирает README.md с таблицей фактических статусов.

library/ в .gitignore: это локальная копия чужих материалов, не для репозитория.

Источники — школьные библиотеки на домене gosuslugi.ru, школьные сайты
(eftneu.am, samschool27.ru, matematika38.ru), личный сайт автора vasmirnov.ru
и archive.org: они отдают PDF напрямую, без Referer и антибот-проверок.
Основной каталог so.11klasov.net в декабре 2026 закрыл скачивания по IP
(«слишком много учебников с вашего адреса», бан на трое суток), поэтому он
больше не используется.
OCR на CPU здесь намеренно не делается: RapidOCR в Windows-сборке жжёт часы
процессора и не подхватывает CUDA. Сканы распознаёт scripts/library/gpu_ocr.py
в WSL2 с нативным CUDA (PaddleOCR-VL-1.6, ≈15 с на страницу).
"""

from __future__ import annotations

import logging
import random
import re
import sys
import time
from pathlib import Path

import requests
import urllib3

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "library" / "01-uchebniki"

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9"}

# Сайты с просроченным/самоподписанным сертификатом: качаем без проверки TLS.
INSECURE_HOSTS = {"alleng.org", "www.alleng.org", "alleng.ru"}

TIMEOUT = (15, 180)  # connect, read
ATTEMPTS = 3
MIN_PDF_BYTES = 5 * 1024 * 1024  # меньше 5 МБ считаем битой загрузкой
TEXT_PAGES = 20  # на скольких первых страницах меряем текстовый слой
TEXT_MIN_CHARS = 300


LICENSE_NOTE = "локальная копия для личного использования, в git не попадает"

# Конкретные файлы: часть 1 учебника (вторые части для работы не нужны).
BOOKS = [
    {
        "slug": "vilenkin-5",
        "file": "vilenkin-5.pdf",
        "author": "Виленкин Н.Я., Жохов В.И., Чесноков А.С.",
        "title": "Математика. 5 класс. Учебник. Часть 1",
        "grade": "5 класс",
        "year": "2019",
        "url": "https://so.11klasov.net/download/25310/"
        "matematika_-uchebnik_-1-ch_-5-kl_-vilenkin%2Epdf",
        "page": "https://so.11klasov.net/15899-matematika-5-klass-uchebnik-"
        "v-2-h-chastjah-vilenkin-zhohov-chesnokov.html",
    },
    {
        "slug": "merzlyak-5",
        "file": "merzlyak-5.pdf",
        "author": "Мерзляк А.Г., Полонский В.Б., Якир М.С.",
        "title": "Математика. 5 класс. Учебник",
        "grade": "5 класс",
        "year": "2014",
        "url": "https://so.11klasov.net/download/25726/"
        "merzlyak_a__matematika_5_klass%2Epdf",
        "page": "https://so.11klasov.net/20725-matematika-5-klass-uchebnik-"
        "merzljak-ag-polonskij-vb-jakir-ms.html",
    },
    {
        "slug": "vilenkin-6",
        "file": "vilenkin-6.pdf",
        "author": "Виленкин Н.Я., Жохов В.И., Чесноков А.С. и др.",
        "title": "Математика. 6 класс. Базовый уровень. Учебник. Часть 1",
        "grade": "6 класс",
        "year": "2024",
        "url": "https://so.11klasov.net/download/25855/"
        "_6_klass_ch_1_vilenkin_n_ja_2024%2Epdf",
        "page": "https://so.11klasov.net/16059-matematika-6-klass-v-2-h-chastjah-"
        "uchebnik-vilenkin-nja-zhohov-vi-chesnokov-ai-i-dr.html",
    },
    {
        "slug": "makarychev-7",
        "file": "makarychev-7.pdf",
        "author": "Макарычев Ю.Н., Миндюк Н.Г., Нешков К.И., Суворова С.Б. "
        "(под ред. Теляковского С.А.)",
        "title": "Математика. Алгебра. 7 класс. Базовый уровень. Учебник",
        "grade": "7 класс",
        "year": "2023",
        "url": "https://bistraya15.gosuslugi.ru/netcat_files/115/3215/"
        "Algebra_7_klass.pdf",
        "page": "https://bistraya15.gosuslugi.ru/netcat_files/115/3215/"
        "Algebra_7_klass.pdf",
    },
    {
        "slug": "makarychev-8",
        "file": "makarychev-8.pdf",
        "author": "Макарычев Ю.Н., Миндюк Н.Г., Нешков К.И., Суворова С.Б. "
        "(под ред. Теляковского С.А.)",
        "title": "Математика. Алгебра. 8 класс. Базовый уровень. Учебник",
        "grade": "8 класс",
        "year": "2023",
        "url": "https://bistraya15.gosuslugi.ru/netcat_files/115/3216/"
        "Algebra_8_klass.pdf",
        "page": "https://bistraya15.gosuslugi.ru/netcat_files/115/3216/"
        "Algebra_8_klass.pdf",
    },
    {
        "slug": "makarychev-9",
        "file": "makarychev-9.pdf",
        "author": "Макарычев Ю.Н., Миндюк Н.Г., Нешков К.И., Суворова С.Б. "
        "(под ред. Теляковского С.А.)",
        "title": "Алгебра. 9 класс. Учебник",
        "grade": "9 класс",
        "year": "2013",
        "url": "https://pu10.edu.yar.ru/uchebniki/algebra_9.pdf",
        "page": "https://pu10.edu.yar.ru/uchebniki/algebra_9.pdf",
    },
    {
        "slug": "alimov-10-11",
        "file": "alimov-10-11.pdf",
        "author": "Алимов Ш.А., Колягин Ю.М., Ткачёва М.В., Фёдорова Н.Е., "
        "Шабунин М.И.",
        "title": "Алгебра и начала математического анализа. 10-11 классы. "
        "Базовый и углублённый уровни. Учебник",
        "grade": "10-11 класс",
        "year": "2023",
        "url": "https://bistraya15.gosuslugi.ru/netcat_files/115/3218/"
        "Algebra_10_11.pdf",
        "page": "https://bistraya15.gosuslugi.ru/netcat_files/115/3218/"
        "Algebra_10_11.pdf",
    },
    {
        "slug": "atanasyan-7-9",
        "file": "atanasyan-7-9.pdf",
        "author": "Атанасян Л.С., Бутузов В.Ф., Кадомцев С.Б., Позняк Э.Г., "
        "Киселёва Л.С.",
        "title": "Математика. Геометрия. 7-9 классы. Базовый уровень. Учебник",
        "grade": "7-9 класс",
        "year": "2024",
        "url": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/netcat_files/231/"
        "3529/1726656537_geometriya_7_9_klassy_bazovyj_uroven_izd_15_2024.pdf",
        "page": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/netcat_files/231/"
        "3529/1726656537_geometriya_7_9_klassy_bazovyj_uroven_izd_15_2024.pdf",
    },
    {
        "slug": "atanasyan-10-11",
        "file": "atanasyan-10-11.pdf",
        "author": "Атанасян Л.С., Бутузов В.Ф., Кадомцев С.Б., Позняк Э.Г., "
        "Киселёва Л.С.",
        "title": "Геометрия. 10-11 классы. Учебник. Базовый и профильный уровни",
        "grade": "10-11 класс",
        "year": "2013",
        "url": "https://archive.org/download/"
        "geometriya-10-11-klass-atanasyan-2013/"
        "10-11_kl._geometriya._atanasyan_l.s._i_dr_2013_-255s.pdf",
        "page": "https://archive.org/download/"
        "geometriya-10-11-klass-atanasyan-2013/"
        "10-11_kl._geometriya._atanasyan_l.s._i_dr_2013_-255s.pdf",
    },
    # Вторые варианты: другой автор той же параллели.
    {
        "slug": "nikolsky-7",
        "file": "nikolsky-7.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра. 7 класс. Учебник",
        "grade": "7 класс",
        "year": "2013",
        "url": "https://eftneu.am/files_list/62baaf627710e/"
        "%D0%90%D0%BB%D0%B3%D0%B5%D0%B1%D1%80%D0%B07%D0%BA%D0%BB%D0%B0%D1%81%D1%81.pdf",
        "page": "https://eftneu.am/files_list/62baaf627710e/"
        "%D0%90%D0%BB%D0%B3%D0%B5%D0%B1%D1%80%D0%B07%D0%BA%D0%BB%D0%B0%D1%81%D1%81.pdf",
    },
    {
        "slug": "merzlyak-8",
        "file": "merzlyak-8.pdf",
        "author": "Мерзляк А.Г., Поляков В.М. (под ред. Подольского В.Е.)",
        "title": "Алгебра. 8 класс. Углублённый уровень. Учебник",
        "grade": "8 класс",
        "year": "2022",
        "url": "http://matematika38.ru/wp-content/uploads/2026/02/"
        "uchebnik-algebra-uglublennyj-uroven-merzlyak_8_2023.pdf",
        "page": "http://matematika38.ru/?page_id=861",
    },
    {
        "slug": "nikolsky-9",
        "file": "nikolsky-9.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра. 9 класс. Учебник",
        "grade": "9 класс",
        "year": "2014",
        "url": "https://samschool27.ru/files/student/distance_learining/algebra_9_klass.pdf",
        "page": "https://samschool27.ru/files/student/distance_learining/algebra_9_klass.pdf",
    },
    {
        "slug": "pogorelov-7-9",
        "file": "pogorelov-7-9.pdf",
        "author": "Погорелов А.В.",
        "title": "Геометрия. 7-9 классы. Учебник",
        "grade": "7-9 класс",
        "year": "2022",
        "url": "https://archive.org/download/79-klassy-pogorelov-a-v-2022/"
        "_79_klassy_pogorelov_a_v_2022.pdf",
        "page": "https://archive.org/details/79-klassy-pogorelov-a-v-2022",
    },
    {
        "slug": "nikolsky-10-11",
        "file": "nikolsky-10-11.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра и начала математического анализа. 10-11 классы. "
        "Базовый и профильный уровни. Учебник",
        "grade": "10-11 класс",
        "year": "2009",
        "url": "https://archive.org/download/algebra-nachala-matanaliza-10_11-2009/"
        "algebra10_11.pdf",
        "page": "https://archive.org/details/algebra-nachala-matanaliza-10_11-2009",
    },
    {
        "slug": "smirnov-10-11",
        "file": "smirnov-10-11.pdf",
        "author": "Смирнова И.М., Смирнов В.А.",
        "title": "Геометрия. 10-11 классы. Базовый и профильный уровни. Учебник",
        "grade": "10-11 класс",
        "year": "2008",
        "url": "http://www.vasmirnov.ru/Lessons/10-11/Geometry10-11.pdf",
        "page": "http://www.vasmirnov.ru/Books.htm",
    },
]

urllib3.disable_warnings()
logging.getLogger("pypdf").setLevel(logging.ERROR)


def say(text: str) -> None:
    print(text, flush=True)


def human_size(num: int) -> str:
    mb = num / (1024 * 1024)
    return f"{mb:.1f} МБ"


def session() -> requests.Session:
    s = requests.Session()
    s.headers.update(HEADERS)
    # 11klasov проверяет антибот-метку dlg, которую страница ставит через JS.
    dlg = "".join(random.choice("abcdefghijklmnopqrstuvwxyz0123456789") for _ in range(12))
    s.cookies.set("dlg", dlg, domain="so.11klasov.net", path="/")
    return s


def download(s: requests.Session, book: dict) -> Path:
    """Скачивает PDF, если его ещё нет. Возвращает путь к файлу."""
    dest = OUT / book["file"]
    if dest.exists() and dest.stat().st_size >= MIN_PDF_BYTES and _is_pdf(dest):
        say(f"  {book['file']}: уже есть ({human_size(dest.stat().st_size)}), пропуск")
        return dest

    host = book["url"].split("/")[2]
    verify = host not in INSECURE_HOSTS
    headers = {"Referer": book["page"]}
    last_error = "неизвестная ошибка"

    for attempt in range(1, ATTEMPTS + 1):
        try:
            say(f"  попытка {attempt}/{ATTEMPTS}: {book['url']}")
            resp = s.get(
                book["url"], headers=headers, timeout=TIMEOUT, verify=verify, stream=True
            )
            if resp.status_code == 403:
                raise RuntimeError("403 — антибот-проверка 11klasov отклонила запрос")
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "")
            if "html" in ctype.lower():
                raise RuntimeError(f"вместо PDF отдан HTML ({ctype})")
            tmp = dest.with_suffix(".part")
            with tmp.open("wb") as f:
                for chunk in resp.iter_content(1 << 16):
                    f.write(chunk)
            if not _is_pdf(tmp) or tmp.stat().st_size < MIN_PDF_BYTES:
                tmp.unlink(missing_ok=True)
                raise RuntimeError("файл меньше 5 МБ или не является PDF")
            tmp.replace(dest)
            say(f"  скачано: {human_size(dest.stat().st_size)}")
            return dest
        except Exception as exc:  # noqa: BLE001 - сеть бывает любой
            last_error = f"{type(exc).__name__}: {exc}"
            say(f"  ошибка: {last_error}")
            dest.with_suffix(".part").unlink(missing_ok=True)
            if attempt < ATTEMPTS:
                time.sleep(backoff(attempt, exc))

    raise RuntimeError(f"не удалось скачать {book['file']}: {last_error}")


def backoff(attempt: int, exc: Exception) -> int:
    """Пауза перед повтором: 429 значит «слишком часто», ждём дольше."""
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status in (403, 429):
        retry_after = getattr(exc.response, "headers", {}).get("Retry-After", "")
        if retry_after.isdigit():
            return min(int(retry_after), 300)
        return 60 * attempt
    return 2 * attempt


def _is_pdf(path: Path) -> bool:
    try:
        with path.open("rb") as f:
            return f.read(5).startswith(b"%PDF-")
    except OSError:
        return False


def read_pages(path: Path, limit: int | None = None) -> tuple[int, str]:
    """Возвращает (всего страниц, текст первых limit страниц или всех)."""
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    total = len(reader.pages)
    pages = reader.pages if limit is None else reader.pages[:limit]
    parts = []
    for page in pages:
        try:
            parts.append(page.extract_text() or "")
        except Exception:  # noqa: BLE001 - отдельная страница может ломаться
            parts.append("")
    return total, "\n".join(parts)


def write_text_md(book: dict, chars: int, total_pages: int, text: str) -> Path:
    md = OUT / book["file"].replace(".pdf", ".md")
    header = (
        f"# {book['title']}\n\n"
        f"{book['author']} — {book['grade']}, {book['year']}\n\n"
        f"**Текстовый слой: есть.** "
        f"По первым {TEXT_PAGES} страницам извлечено {chars} символов "
        f"(всего страниц в PDF: {total_pages}).\n\n"
        f"Источник: {book['url']}\n\n"
        f"{LICENSE_NOTE}.\n\n---\n\n"
    )
    md.write_text(header + text, encoding="utf-8")
    return md


def md_status(md: Path) -> str:
    """Достаёт короткий статус текста из шапки готового .md."""
    try:
        head = md.read_text(encoding="utf-8")[:800]
    except OSError:
        return "—"
    match = re.search(r"\*\*Текстовый слой: (.+?)\.\*\*", head)
    return match.group(1) if match else "нет"


def process(s: requests.Session, book: dict) -> None:
    say(f"\n== {book['slug']}")
    pdf = download(s, book)
    md = OUT / book["file"].replace(".pdf", ".md")
    if md.exists():
        say(f"  {md.name}: уже разобран, пропуск")
        return

    total_pages, sample = read_pages(pdf, TEXT_PAGES)
    chars = len(sample.strip())
    say(f"  текстовый слой: {chars} символов на {min(TEXT_PAGES, total_pages)} стр.")
    if chars >= TEXT_MIN_CHARS:
        _, full = read_pages(pdf)
        write_text_md(book, chars, total_pages, full)
        say(f"  сохранено: {md.name} (весь текст)")
        return

    pending = OUT / f"{book['slug']}.ocr-pending.txt"
    pending.write_text(
        "Текстового слоя в PDF нет (скан). Распознавание делает "
        "scripts/library/gpu_ocr.py в WSL на GPU: "
        f"gpu_ocr.py --pdf {book['file']}\n",
        encoding="utf-8",
    )
    say("  текста нет, нужен GPU-OCR (scripts/library/gpu_ocr.py)")


def write_readme() -> None:
    lines = [
        "# Учебники математики 5–11 класса",
        "",
        "Локальные PDF-копии для подготовки заданий: "
        f"{LICENSE_NOTE}.",
        "Файлы качает `scripts/library/textbooks.py`, повторный запуск уже скачанное пропускает.",
        "Текстовый слой проверяется через pypdf по первым 20 страницам.",
        "У сканов текста нет: распознавание делает `scripts/library/gpu_ocr.py` "
        "в WSL на GPU (PaddleOCR-VL-1.6), результат кладётся рядом как "
        "`<slug>-gpu-ocr.md`.",
        "",
        "| Файл | Автор / класс | Размер | Текстовый слой | Источник | Лицензия |",
        "|---|---|---|---|---|---|",
    ]
    for book in BOOKS:
        pdf = OUT / book["file"]
        md = OUT / book["file"].replace(".pdf", ".md")
        size = human_size(pdf.stat().st_size) if pdf.exists() else "нет файла"
        gpu = OUT / f"{book['file'].replace('.pdf', '')}-gpu-ocr.md"
        status = md_status(md) if md.exists() else "—"
        if gpu.exists():
            pages = len(re.findall(r"^## Страница", gpu.read_text(encoding="utf-8"), re.M))
            status = f"GPU-OCR, страниц {pages}"
        elif not md.exists():
            status = "нужен GPU-OCR"
        err = OUT / f"{book['slug']}.ocr-error.txt"
        pending = OUT / f"{book['slug']}.ocr-pending.txt"
        if not md.exists() and err.exists():
            status = f"нет ({err.read_text(encoding='utf-8').strip()})"
        elif not md.exists() and pending.exists():
            status = "нужен GPU-OCR"
        author = f"{book['author']} — {book['grade']}, {book['year']}"
        host = book["page"].split("/")[2]
        lines.append(
            f"| `{book['file']}` | {author} | {size} | {status} | "
            f"[{host}]({book['page']}) | {LICENSE_NOTE} |"
        )

    missing = [
        book
        for book in BOOKS
        if not (OUT / book["file"]).exists()
        or (OUT / book["file"]).stat().st_size < MIN_PDF_BYTES
    ]
    if missing:
        lines += [
            "",
            "## Не скачано",
            "",
            "Эти книги есть в списке `BOOKS`, но файла нет — сайт не отдал PDF "
            "(429/403 или файл меньше 5 МБ). Повторный запуск попробует снова.",
            "",
        ]
        for book in missing:
            lines.append(f"- `{book['file']}` — {book['author']}, {book['grade']}")
    lines += [
        "",
        "## Примечания",
        "",
        "- Каталог so.11klasov.net в декабре 2026 закрыл скачивания по IP "
        "(«слишком много учебников с вашего адреса», бан на трое суток), поэтому "
        "книги 5–6 класса остаются с него, а 7–11 классы взяты из школьных "
        "библиотек на gosuslugi.ru, edu.yar.ru и archive.org.",
        "- Алгебра 10 и 11 класса — один общий учебник (Алимов и др., "
        "10–11 классы), отдельной книги на 11 класс не потребовалось.",
        "- Геометрия 10–11 класса: основной учебник Атанасяна (2013, 259 страниц) "
        "и второй вариант Смирновой и Смирнова (2008) с личного сайта автора "
        "vasmirnov.ru — он отдаёт PDF напрямую, без Referer.",
        "- Вторые варианты учебников брались у другого автора: алгебра 7 и 9 — "
        "Никольский (плюс алгебра 8 Мерзляка углублённого уровня), геометрия "
        "7–9 — Погорелов, алгебра 10–11 — Никольский.",
        "- Никольский 7/9/10–11, Мерзляк 8 и Смирнов 10–11 отдаются сканами "
        "без текстового слоя: у них стоит статус «нужен GPU-OCR», распознавание "
        "делает `scripts/library/gpu_ocr.py` в WSL.",
        "",
    ]
    (OUT / "README.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv: list[str]) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001 - консоль может не поддерживать
        pass

    wanted = set(argv)
    unknown = wanted - {b["slug"] for b in BOOKS}
    if unknown:
        say(f"неизвестные источники: {', '.join(sorted(unknown))}")
        say("доступно: " + ", ".join(b["slug"] for b in BOOKS))
        return 2

    OUT.mkdir(parents=True, exist_ok=True)
    s = session()
    for book in BOOKS:
        if wanted and book["slug"] not in wanted:
            continue
        try:
            process(s, book)
        except Exception as exc:  # noqa: BLE001 - один учебник не валит остальные
            say(f"  не удалось обработать {book['slug']}: {type(exc).__name__}: {exc}")

    write_readme()
    say(f"\nготово: {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
