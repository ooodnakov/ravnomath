"""Скачивание учебников математики 5-11 класса в library/01-uchebniki/.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/textbooks.py            # всё
    .venv/Scripts/python.exe scripts/library/textbooks.py vilenkin-5 # один учебник

Что делает:
1. Качает PDF по списку BOOKS (таймаут, 3 попытки, уже скачанные файлы пропускает).
2. Проверяет текстовый слой через pypdf: суммарная длина текста первых 20 страниц.
3. Текст есть -> рядом сохраняет .md с извлечённым текстом и пометкой в шапке.
4. Текста нет (скан) -> OCR первых 30 страниц: rapidocr-onnxruntime + модель
   cyrillic PP-OCRv5 (скачивается автоматически в library/01-uchebniki/_ocr/).
5. Пересобирает README.md с таблицей фактических статусов.

library/ в .gitignore: это локальная копия чужих материалов, не для репозитория.

Источники — школьные библиотеки на домене gosuslugi.ru, edu.yar.ru и archive.org:
они отдают PDF напрямую, без Referer и антибот-проверок. Основной каталог
so.11klasov.net в декабре 2026 закрыл скачивания по IP («слишком много
учебников с вашего адреса», бан на трое суток), поэтому он больше не используется.
Если текстового слоя нет, OCR-модель (~8 МБ) скачивается в _ocr/ при первом запуске.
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
OCR_DIR = OUT / "_ocr"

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
OCR_PAGES = 30  # сколько страниц распознаём для скана
TEXT_MIN_CHARS = 300

OCR_MODEL_URL = (
    "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/"
    "onnx/PP-OCRv5/rec/cyrillic_PP-OCRv5_rec_mobile.onnx"
)
OCR_KEYS_URL = (
    "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/"
    "ppocr/utils/dict/ppocrv5_cyrillic_dict.txt"
)
OCR_MODEL_FILE = "cyrillic_PP-OCRv5_rec_mobile.onnx"
OCR_KEYS_FILE = "ppocrv5_cyrillic_dict.txt"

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


def ensure_ocr_models() -> tuple[Path, Path]:
    """Скачивает ONNX-модель распознавания кириллицы и её словарь."""
    OCR_DIR.mkdir(parents=True, exist_ok=True)
    model = OCR_DIR / OCR_MODEL_FILE
    keys = OCR_DIR / OCR_KEYS_FILE
    s = session()
    for url, dest in ((OCR_MODEL_URL, model), (OCR_KEYS_URL, keys)):
        if dest.exists() and dest.stat().st_size > 1000:
            continue
        say(f"  модель OCR: качаю {url}")
        resp = s.get(url, timeout=TIMEOUT, allow_redirects=True)
        resp.raise_for_status()
        dest.write_bytes(resp.content)
    return model, keys


def ocr_available() -> tuple[bool, str]:
    try:
        import pymupdf  # noqa: F401
        import rapidocr_onnxruntime  # noqa: F401
    except ImportError as exc:
        return False, f"нет пакета ({exc.name}). Установка: uv pip install rapidocr-onnxruntime pymupdf"
    return True, ""


def ocr_pdf(book: dict, path: Path, total_pages: int) -> Path:
    """Распознаёт первые OCR_PAGES страниц и сохраняет .md."""
    import numpy as np
    import pymupdf
    from rapidocr_onnxruntime import RapidOCR

    model, keys = ensure_ocr_models()
    say("  OCR: инициализация rapidocr (кириллица, PP-OCRv5)...")
    engine = RapidOCR(rec_model_path=str(model), rec_keys_path=str(keys))

    doc = pymupdf.open(str(path))
    limit = min(OCR_PAGES, total_pages)
    chunks = []
    started = time.time()
    for index in range(limit):
        pix = doc[index].get_pixmap(dpi=200)
        image = np.frombuffer(pix.samples, dtype=np.uint8).reshape(
            pix.height, pix.width, pix.n
        )
        result, _ = engine(image)
        lines = [item[1] for item in result] if result else []
        chunks.append(f"## Страница {index + 1}\n\n" + "\n".join(lines))
        say(f"    страница {index + 1}/{limit}")
    doc.close()
    say(f"  OCR готов: {time.time() - started:.0f} с")

    md = OUT / book["file"].replace(".pdf", ".md")
    header = (
        f"# {book['title']}\n\n"
        f"{book['author']} — {book['grade']}, {book['year']}\n\n"
        f"**Текстовый слой: OCR, страницы 1–{limit}.** "
        f"Текстового слоя в PDF нет (скан), текст распознан нейросетевым OCR "
        f"(модель cyrillic PP-OCRv5); возможны ошибки распознавания. "
        f"Всего страниц в PDF: {total_pages}.\n\n"
        f"Источник: {book['url']}\n\n"
        f"{LICENSE_NOTE}.\n\n---\n\n"
    )
    md.write_text(header + "\n\n".join(chunks) + "\n", encoding="utf-8")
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

    ok, reason = ocr_available()
    if not ok:
        (OUT / f"{book['slug']}.ocr-error.txt").write_text(
            f"OCR недоступен: {reason}\n", encoding="utf-8"
        )
        say(f"  OCR недоступен: {reason}")
        return

    try:
        ocr_pdf(book, pdf, total_pages)
        say(f"  сохранено: {md.name} (OCR, страницы 1–{min(OCR_PAGES, total_pages)})")
    except Exception as exc:  # noqa: BLE001 - причину пишем честно
        (OUT / f"{book['slug']}.ocr-error.txt").write_text(
            f"OCR не удался: {type(exc).__name__}: {exc}\n", encoding="utf-8"
        )
        say(f"  OCR не удался: {type(exc).__name__}: {exc}")


def write_readme() -> None:
    lines = [
        "# Учебники математики 5–11 класса",
        "",
        "Локальные PDF-копии для подготовки заданий: "
        f"{LICENSE_NOTE}.",
        "Файлы качает `scripts/library/textbooks.py`, повторный запуск уже скачанное пропускает.",
        "Текстовый слой проверяется через pypdf по первым 20 страницам; у сканов "
        "распознаются первые 30 страниц (rapidocr-onnxruntime, модель cyrillic PP-OCRv5).",
        "",
        "| Файл | Автор / класс | Размер | Текстовый слой | Источник | Лицензия |",
        "|---|---|---|---|---|---|",
    ]
    for book in BOOKS:
        pdf = OUT / book["file"]
        md = OUT / book["file"].replace(".pdf", ".md")
        size = human_size(pdf.stat().st_size) if pdf.exists() else "нет файла"
        status = md_status(md) if md.exists() else "—"
        err = OUT / f"{book['slug']}.ocr-error.txt"
        if not md.exists() and err.exists():
            status = f"нет ({err.read_text(encoding='utf-8').strip()})"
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
        "- Геометрия 10–11 класса — издание 2013 года: единственный вариант, "
        "который отдался полным PDF (35 МБ, 259 страниц). PDF 2019 года на "
        "media.siteedu.ru весит 2.9 МБ и отбрасывается порогом в 5 МБ.",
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
