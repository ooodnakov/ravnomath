"""Скачивание и конвертация учебников математики 5–11 класса в library/01-uchebniki/.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/textbooks.py               # скачать недостающие и собрать .md
    .venv/Scripts/python.exe scripts/library/textbooks.py vilenkin-5    # один учебник
    .venv/Scripts/python.exe scripts/library/textbooks.py --force ...   # пересобрать .md из локальных PDF

Что делает:
1. Качает PDF по списку BOOKS (если указан прямой URL; уже скачанные файлы пропускает).
2. Извлекает текстовый слой через PyMuPDF (`pdf_to_md.py`) с декодированием Adobe Symbol PUA,
   нормализацией векторных стрелок (`Á` / `ArrowsV_Lena_X` / `MT-Extra`), геометрических символов
   (`SymbolMat`, `MathA`, `MathFont1`) и мягких переносов.
3. Текст есть -> рядом сохраняет чистый `.md` с метаданными в шапке.
4. Текста нет (скан) -> README помечает файл как «нужен GPU-OCR»; само распознавание делает
   `scripts/library/gpu_ocr.py` на GPU.
5. Пересобирает `library/01-uchebniki/README.md` с таблицей фактических статусов.

library/ в .gitignore: это локальная копия чужих материалов, не для репозитория.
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

from pdf_to_md import convert_pdf_to_md, extract_pdf_pages_pymupdf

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
MIN_PDF_BYTES = 1 * 1024 * 1024  # нативные векторные PDF бывают 1.5–4 МБ
TEXT_PAGES = 20  # на скольких первых страницах меряем текстовый слой
TEXT_MIN_CHARS = 300


LICENSE_NOTE = "локальная копия для личного использования, в git не попадает"

BOOKS = [
    {
        "slug": "vilenkin-5",
        "file": "vilenkin-5.pdf",
        "author": "Виленкин Н.Я., Жохов В.И., Чесноков А.С. и др.",
        "title": "Математика. 5 класс. Базовый уровень. Учебник. Часть 1",
        "grade": "5 класс",
        "year": "2023",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "merzlyak-5",
        "file": "merzlyak-5.pdf",
        "author": "Мерзляк А.Г., Полонский В.Б., Якир М.С.",
        "title": "Математика. 5 класс. Учебник",
        "grade": "5 класс",
        "year": "2022",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "vilenkin-6",
        "file": "vilenkin-6.pdf",
        "author": "Виленкин Н.Я., Жохов В.И., Чесноков А.С. и др.",
        "title": "Математика. 6 класс. Базовый уровень. Учебник. Часть 1",
        "grade": "6 класс",
        "year": "2024",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "vilenkin-6-part2",
        "file": "vilenkin-6-part2.pdf",
        "author": "Виленкин Н.Я., Жохов В.И., Чесноков А.С. и др.",
        "title": "Математика. 6 класс. Базовый уровень. Учебник. Часть 2",
        "grade": "6 класс",
        "year": "2024",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "makarychev-7",
        "file": "makarychev-7.pdf",
        "author": "Макарычев Ю.Н., Миндюк Н.Г., Нешков К.И., Суворова С.Б. "
        "(под ред. Теляковского С.А.)",
        "title": "Математика. Алгебра. 7 класс. Базовый уровень. Учебник",
        "grade": "7 класс",
        "year": "2024",
        "url": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/netcat_files/231/"
        "3529/1726656499_algebra_7_klass_bazovyj_uroven_izd_16_2024.pdf",
        "page": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/",
    },
    {
        "slug": "nikolsky-7",
        "file": "nikolsky-7.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра. 7 класс. Учебник",
        "grade": "7 класс",
        "year": "2022",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "makarychev-8",
        "file": "makarychev-8.pdf",
        "author": "Макарычев Ю.Н., Миндюк Н.Г., Нешков К.И., Суворова С.Б. "
        "(под ред. Теляковского С.А.)",
        "title": "Математика. Алгебра. 8 класс. Базовый уровень. Учебник",
        "grade": "8 класс",
        "year": "2024",
        "url": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/netcat_files/231/"
        "3529/1726656513_algebra_8_klass_bazovyj_uroven_izd_17_2024.pdf",
        "page": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/",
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
        "slug": "makarychev-9",
        "file": "makarychev-9.pdf",
        "author": "Макарычев Ю.Н., Миндюк Н.Г., Нешков К.И., Суворова С.Б. "
        "(под ред. Теляковского С.А.)",
        "title": "Алгебра. 9 класс. Учебник",
        "grade": "9 класс",
        "year": "2014",
        "url": "https://pu10.edu.yar.ru/uchebniki/algebra_9.pdf",
        "page": "https://pu10.edu.yar.ru/uchebniki/algebra_9.pdf",
    },
    {
        "slug": "nikolsky-9",
        "file": "nikolsky-9.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра. 9 класс. Учебник",
        "grade": "9 класс",
        "year": "2022",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "alimov-10-11",
        "file": "alimov-10-11.pdf",
        "author": "Алимов Ш.А., Колягин Ю.М., Ткачёва М.В., Фёдорова Н.Е., "
        "Шабунин М.И.",
        "title": "Алгебра и начала математического анализа. 10–11 классы. "
        "Базовый и углублённый уровни. Учебник",
        "grade": "10–11 класс",
        "year": "2023",
        "url": "https://bistraya15.gosuslugi.ru/netcat_files/115/3218/"
        "Algebra_10_11.pdf",
        "page": "https://bistraya15.gosuslugi.ru/netcat_files/115/3218/"
        "Algebra_10_11.pdf",
    },
    {
        "slug": "nikolsky-10",
        "file": "nikolsky-10.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра и начала математического анализа. 10 класс. "
        "Базовый и углублённый уровни. Учебник",
        "grade": "10 класс",
        "year": "2022",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "nikolsky-11",
        "file": "nikolsky-11.pdf",
        "author": "Никольский С.М., Потапов М.К., Решетников Н.Н., Шевкин А.В.",
        "title": "Алгебра и начала математического анализа. 11 класс. "
        "Базовый и углублённый уровни. Учебник",
        "grade": "11 класс",
        "year": "2022",
        "url": "",
        "page": "https://prosv.ru/",
    },
    {
        "slug": "atanasyan-7-9",
        "file": "atanasyan-7-9.pdf",
        "author": "Атанасян Л.С., Бутузов В.Ф., Кадомцев С.Б., Позняк Э.Г., "
        "Киселёва Л.С.",
        "title": "Математика. Геометрия. 7–9 классы. Базовый уровень. Учебник",
        "grade": "7–9 класс",
        "year": "2024",
        "url": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/netcat_files/231/"
        "3529/1726656537_geometriya_7_9_klassy_bazovyj_uroven_izd_15_2024.pdf",
        "page": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/",
    },
    {
        "slug": "pogorelov-7-9",
        "file": "pogorelov-7-9.pdf",
        "author": "Погорелов А.В.",
        "title": "Геометрия. 7–9 классы. Учебник",
        "grade": "7–9 класс",
        "year": "2022",
        "url": "https://archive.org/download/79-klassy-pogorelov-a-v-2022/"
        "_79_klassy_pogorelov_a_v_2022.pdf",
        "page": "https://archive.org/details/79-klassy-pogorelov-a-v-2022",
    },
    {
        "slug": "atanasyan-10-11",
        "file": "atanasyan-10-11.pdf",
        "author": "Атанасян Л.С., Бутузов В.Ф., Кадомцев С.Б., Позняк Э.Г., "
        "Киселёва Л.С.",
        "title": "Математика. Геометрия. 10–11 классы. "
        "Базовый и углублённый уровни. Учебник",
        "grade": "10–11 класс",
        "year": "2024",
        "url": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/netcat_files/231/"
        "3529/1726656548_geometriya_10_11_klassy_bazovyj_i_uglublennyj_urovni_2024.pdf",
        "page": "https://sh22-smolensk-r66.gosweb.gosuslugi.ru/",
    },
    {
        "slug": "smirnov-10-11",
        "file": "smirnov-10-11.pdf",
        "author": "Смирнова И.М., Смирнов В.А.",
        "title": "Геометрия. 10–11 классы. Базовый уровень. Учебник",
        "grade": "10–11 класс",
        "year": "2019",
        "url": "https://vasmirnov.ru/",
        "page": "https://vasmirnov.ru/",
    },
    {
        "slug": "tyurin-vysotsky-vis-7-9",
        "file": "tyurin-vysotsky-vis-7-9.pdf",
        "author": "Тюрин Ю.Н., Макаров А.А., Высоцкий И.Р., Ященко И.В.",
        "title": "Теория вероятностей и статистика. 7–9 классы. Учебник",
        "grade": "7–9 класс",
        "year": "2011",
        "url": "https://ptlab.mccme.ru/",
        "page": "https://ptlab.mccme.ru/umk",
    },
    {
        "slug": "vis-10-11-mccme",
        "file": "vis-10-11-mccme.pdf",
        "author": "Тюрин Ю.Н., Макаров А.А., Высоцкий И.Р., Ященко И.В.",
        "title": "Теория вероятностей и статистика. Экспериментальное учебное пособие для 10–11 классов",
        "grade": "10–11 класс",
        "year": "2014",
        "url": "https://ptlab.mccme.ru/",
        "page": "https://ptlab.mccme.ru/umk",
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


def download(s: requests.Session, book: dict, out_dir: Path = OUT) -> Path:
    """Скачивает PDF, если его ещё нет. Возвращает путь к файлу."""
    dest = out_dir / book["file"]
    if dest.exists() and dest.stat().st_size >= MIN_PDF_BYTES and _is_pdf(dest):
        say(f"  {book['file']}: уже есть ({human_size(dest.stat().st_size)}), пропуск")
        return dest

    if not book.get("url"):
        raise RuntimeError(
            f"файл {book['file']} отсутствует локально, а прямой URL не задан"
        )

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
                raise RuntimeError("403 — антибот-проверка отклонила запрос")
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
                raise RuntimeError("файл меньше 1 МБ или не является PDF")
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


def read_pages(
    path: Path,
    limit: int | None = None,
    *,
    slug: str | None = None,
) -> tuple[int, str]:
    """Возвращает (всего страниц, текст первых limit страниц или всех) через PyMuPDF."""
    total, pages = extract_pdf_pages_pymupdf(path, limit=limit, slug=slug)
    return total, "\n".join(pages)


def write_text_md(
    book: dict,
    chars: int,
    total_pages: int,
    text: str,
    out_dir: Path = OUT,
) -> Path:
    md = out_dir / book["file"].replace(".pdf", ".md")
    source_url = book.get("url") or book.get("page") or "локальный файл"
    header = (
        f"# {book['title']}\n\n"
        f"{book['author']} — {book['grade']}, {book['year']}\n\n"
        f"**Текстовый слой: есть.** "
        f"По первым {min(TEXT_PAGES, total_pages)} страницам извлечено {chars} символов "
        f"(всего страниц в PDF: {total_pages}, конвертер: PyMuPDF).\n\n"
        f"Источник: {source_url}\n\n"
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


def process(
    s: requests.Session,
    book: dict,
    *,
    out_dir: Path = OUT,
    force: bool = False,
) -> None:
    say(f"\n== {book['slug']}")
    pdf = download(s, book, out_dir=out_dir)
    md = out_dir / book["file"].replace(".pdf", ".md")
    if md.exists() and not force:
        say(f"  {md.name}: уже разобран, пропуск")
        return

    total_pages, sample = read_pages(pdf, TEXT_PAGES, slug=book["slug"])
    chars = len(sample.strip())
    say(f"  текстовый слой: {chars} символов на {min(TEXT_PAGES, total_pages)} стр.")
    if chars >= TEXT_MIN_CHARS:
        source_url = book.get("url") or book.get("page") or "локальный файл"
        stats = convert_pdf_to_md(
            pdf,
            md,
            title=book["title"],
            author=book["author"],
            grade=book["grade"],
            year=book["year"],
            source_url=source_url,
            slug=book["slug"],
            sample_pages=TEXT_PAGES,
            license_note=LICENSE_NOTE,
        )
        say(
            f"  сохранено: {md.name} "
            f"({stats.pages} стр., {stats.lines} строк, PUA={stats.remaining_pua}, ctrl={stats.remaining_ctrl})"
        )
        return

    say("  текста нет (скан), нужен GPU-OCR (scripts/library/gpu_ocr.py)")


def write_readme(out_dir: Path = OUT) -> None:
    lines = [
        "# Учебники математики 5–11 класса",
        "",
        f"Локальные PDF-копии для подготовки заданий: {LICENSE_NOTE}.",
        "Текстовый слой извлекается через PyMuPDF (`scripts/library/pdf_to_md.py`, "
        "`scripts/library/textbooks.py`) с нормализацией Adobe Symbol PUA, "
        "векторных стрелок и мягких переносов.",
        "У сканов без текстового слоя распознавание выполняет "
        "`scripts/library/gpu_ocr.py`, результат кладётся рядом как `<slug>-gpu-ocr.md`.",
        "",
        "| Файл | Автор / класс | Размер | Текстовый слой | Источник | Лицензия |",
        "|---|---|---|---|---|---|",
    ]
    for book in BOOKS:
        pdf = out_dir / book["file"]
        md = out_dir / book["file"].replace(".pdf", ".md")
        size = human_size(pdf.stat().st_size) if pdf.exists() else "нет файла"
        gpu = out_dir / f"{book['file'].replace('.pdf', '')}-gpu-ocr.md"
        if md.exists():
            status = md_status(md)
        elif gpu.exists():
            pages = len(re.findall(r"^## Страница", gpu.read_text(encoding="utf-8"), re.M))
            status = f"GPU-OCR, страниц {pages}"
        else:
            status = "нужен GPU-OCR"
        author = f"{book['author']} — {book['grade']}, {book['year']}"
        page_url = book.get("page") or ""
        host = page_url.split("/")[2] if page_url.startswith("http") else "локально"
        source_cell = f"[{host}]({page_url})" if page_url.startswith("http") else host
        lines.append(
            f"| `{book['file']}` | {author} | {size} | {status} | "
            f"{source_cell} | {LICENSE_NOTE} |"
        )

    missing = [
        book
        for book in BOOKS
        if not (out_dir / book["file"]).exists()
        or (out_dir / book["file"]).stat().st_size < MIN_PDF_BYTES
    ]
    if missing:
        lines += [
            "",
            "## Не скачано",
            "",
            "Эти книги есть в списке `BOOKS`, но файла нет или он меньше 1 МБ.",
            "",
        ]
        for book in missing:
            lines.append(f"- `{book['file']}` — {book['author']}, {book['grade']}")
    lines += [
        "",
        "## Подкаталоги",
        "",
        "- `extra/` — дополнительные нативные векторные учебники и сборники (Никольский 5/6/8, "
        "Погорелов 10–11, Мордкович 9, Смирнов 10/11, Мерзляк 8 база, Козлов ЭФУ 5/6/8–11, "
        "«Сферы» 5–9, книги МЦНМО, рабочие листки Высоцкого 2026).",
        "- `scans-reserve/` — визуально проверенные резервные PDF-сканы под `gpu_ocr.py` "
        "(`vilenkin-5-part2.pdf`, `merzlyak-6.pdf`, ВиС ФГОС 7–11, Галицкий, Сканави, Зив, Ершова).",
        "- `_archive-ocr/` — архив заменённых сканов и прежних `*-gpu-ocr.md` (для A/B-сравнения).",
        "",
    ]
    (out_dir / "README.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv: list[str]) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001 - консоль может не поддерживать
        pass

    force = False
    out_dir = OUT
    wanted: set[str] = set()
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--force":
            force = True
        elif arg == "--out-dir" and i + 1 < len(argv):
            out_dir = Path(argv[i + 1]).resolve()
            i += 1
        elif arg.startswith("--"):
            say(f"неизвестный флаг: {arg}")
            return 2
        else:
            wanted.add(arg)
        i += 1

    unknown = wanted - {b["slug"] for b in BOOKS}
    if unknown:
        say(f"неизвестные источники: {', '.join(sorted(unknown))}")
        say("доступно: " + ", ".join(b["slug"] for b in BOOKS))
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    s = session()
    for book in BOOKS:
        if wanted and book["slug"] not in wanted:
            continue
        try:
            process(s, book, out_dir=out_dir, force=force)
        except Exception as exc:  # noqa: BLE001 - один учебник не валит остальные
            say(f"  не удалось обработать {book['slug']}: {type(exc).__name__}: {exc}")

    write_readme(out_dir=out_dir)
    say(f"\nготово: {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
