"""Выгрузка текстов учебных источников в library/.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/fetch.py            # всё
    .venv/Scripts/python.exe scripts/library/fetch.py sdamgia    # один источник
    .venv/Scripts/python.exe scripts/library/fetch.py --list

Источники: interneturok (5-6 класс), sdamgia (каталог + задачи с решениями),
fipi (навигатор, открытый банк, демоверсия/спецификация/кодификатор 2026),
edsoo (федеральная программа 5-9), mathprosto (уроки по темам с формулами-
картинками). ЯКласс и моиуроки.рф пишут только статус: первый отдаёт
редирект-петлю, второй не резолвится.

library/ в .gitignore: это локальная копия чужих материалов, не для репозитория.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
import time
import zipfile
from pathlib import Path
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup, NavigableString
from bs4.element import Comment

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "library"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9"}

SDAMGIA = "https://mathb-ege.sdamgia.ru"
IU = "https://interneturok.ru"
FIPI = "https://fipi.ru"
EDSOO = "https://edsoo.ru"
MP = "https://math-prosto.ru"
# Служебная графика Math-Prosto: иконки, фоны, аватары, картинки комментариев.
MP_SKIP_IMG = (
    "css/",
    "images/info_img_common/",
    "images/forum/",
    "images/donut/",
    "images/authorization/",
    "images/desk_background/",
    "images/tutor/",
)

# Куда класть материалы: ключевые слова в названии темы -> папка.
TOPIC_DIRS = [
    ("02-drobi", r"дроб"),
    ("03-procenty", r"процент"),
    ("04-proporcii", r"пропорц"),
    ("05-uravneniya", r"уравнен"),
    ("06-tekstovye-zadachi", r"текстов|задач[аи] на движение|работу|смес"),
    ("07-geometriya", r"геометр|треугольник|окружност|четырёхуголь|многоугольник|стереометр|планиметр|куб|призм|пирамид|конус|цилиндр|шар"),
    ("08-veroyatnost-i-statistika", r"вероятност|статистик|график|диаграмм"),
]
DEFAULT_DIR = "09-podgotovka-k-ege"


def slug(text: str, limit: int = 80) -> str:
    table = str.maketrans(
        "абвгдеёжзийклмнопрстуфхцчшщъыьэюяАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ",
        "abvgdeejzijklmnoprstufhccss_y_euaABVGDEEJZIJKLMNOPRSTUFHCCSS_Y_EUA",
    )
    out = text.translate(table).lower()
    out = re.sub(r"[^a-z0-9]+", "-", out).strip("-")
    return (out[:limit].rstrip("-")) or "tema"


def clean(text: str) -> str:
    text = text.replace("\u00ad", "").replace("\u2009", " ").replace("\u202f", " ")
    return re.sub(r"[ \t]+", " ", text).strip()


class Fetcher:
    def __init__(self, delay: float = 0.35) -> None:
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.delay = delay
        self.count = 0

    def get(self, url: str, *, binary: bool = False, tries: int = 3):
        last: Exception | None = None
        for attempt in range(tries):
            try:
                if self.count:
                    time.sleep(self.delay)
                response = self.session.get(url, timeout=45)
                self.count += 1
                if response.status_code == 429:
                    print(f"  429 {url}: пауза 20 с", file=sys.stderr)
                    time.sleep(20)
                    continue
                response.raise_for_status()
                return response.content if binary else response.text
            except Exception as exc:  # сеть, таймаут, 5xx
                last = exc
                time.sleep(2 * (attempt + 1))
        raise RuntimeError(f"не удалось получить {url}: {last}")


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")
    print(f"  -> {path.relative_to(ROOT)}")


# ---------------------------------------------------------------- interneturok


def parse_next_data(html: str) -> dict:
    match = re.search(
        r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', html, re.S
    )
    if not match:
        raise RuntimeError("нет __NEXT_DATA__")
    return json.loads(match.group(1))


def fetch_interneturok(fetcher: Fetcher) -> None:
    print("interneturok")
    for grade in (5, 6):
        url = f"{IU}/h/biblioteka/matematika/{grade}-klass"
        data = parse_next_data(fetcher.get(url))
        queries = data["props"]["pageProps"]["dehydratedState"]["queries"]
        topics = next(q for q in queries if q["queryKey"][0] == "topics")
        rows = topics["state"]["data"]

        lines = [
            f"# ИнтернетУрок: математика, {grade} класс",
            "",
            f"Источник: {url}",
            "",
            "На страницах уроков видео и тесты; текстовых конспектов в открытом "
            "доступе нет, поэтому здесь сохранена программа с названиями уроков.",
            "",
        ]
        for topic in rows:
            lines += [f"## {topic['topicNumber']}. {clean(topic['name'])}", ""]
            for lesson in topic.get("lessons", []):
                if not lesson.get("is_active"):
                    continue
                href = (
                    f"{IU}/h/biblioteka/matematika/{grade}-klass/"
                    f"{lesson['lesson_name_url']}/1"
                )
                access = "открыт" if lesson.get("free_access") else "по подписке"
                lines.append(f"- [{clean(lesson['name'])}]({href}) — {access}")
            lines.append("")
        write(OUT / "00-programma-i-karta-tem" / f"interneturok-{grade}-klass.md", "\n".join(lines))


# --------------------------------------------------------------------- sdamgia


def sdamgia_catalog(fetcher: Fetcher) -> list[dict]:
    soup = BeautifulSoup(fetcher.get(f"{SDAMGIA}/prob_catalog"), "lxml")
    themes: list[dict] = []
    for row in soup.select(".cat_category"):
        num = row.find("span", class_="pcat_num")
        if not num or row.find_parent("div", class_="cat_children"):
            continue
        name_el = row.find("b", class_="cat_name")
        if not name_el:
            continue
        num_text = clean(num.get_text())
        for span in name_el.find_all("span"):
            span.decompose()
        theme = {
            "num": num_text,
            "name": clean(name_el.get_text()).strip(" ."),
            "items": [],
        }
        for item in row.select(".cat_children > .cat_category"):
            link = item.find("a", class_="cat_name", href=True)
            if not link:
                continue
            count_el = item.find("div", class_="cat_count")
            theme["items"].append(
                {
                    "id": item.get("data-id"),
                    "name": clean(link.get_text()),
                    "url": urljoin(SDAMGIA + "/", link["href"]),
                    "count": int(clean(count_el.get_text()) or 0) if count_el else 0,
                }
            )
        themes.append(theme)
    return themes


def target_dir(theme_name: str, item_name: str) -> str:
    haystack = f"{theme_name} {item_name}".lower()
    for folder, pattern in TOPIC_DIRS:
        if re.search(pattern, haystack):
            return folder
    return DEFAULT_DIR


def problem_markdown(fetcher: Fetcher, pid: str, images_dir: Path) -> str:
    soup = BeautifulSoup(fetcher.get(f"{SDAMGIA}/problem?id={pid}"), "lxml")
    box = soup.select_one(".prob_maindiv")
    if not box:
        return f"### Задача {pid}\n\n_не удалось разобрать страницу_\n"

    for img in box.find_all("img"):
        src = img.get("src") or ""
        name = ""
        if "/formula/svg/" in src:
            url = urljoin(SDAMGIA + "/", src)
            match = re.search(r"/([0-9a-fA-F]+)\.svg", url)
            if match:
                name = f"{pid}-{match.group(1)}.svg"
        elif src.startswith("/get_file"):
            url = urljoin(SDAMGIA + "/", src)
            name = f"{pid}-{src.split('=')[-1]}.png"
        if not name:
            img.decompose()
            continue
        images_dir.mkdir(parents=True, exist_ok=True)
        try:
            (images_dir / name).write_bytes(fetcher.get(url, binary=True))
        except Exception:
            img.decompose()
            continue
        alt = clean(img.get("alt") or "формула") or "формула"
        alt = alt.replace("[", "(").replace("]", ")")
        img.replace_with(soup.new_string(f"![{alt}](images/{name})"))

    body = clean(box.get_text("\n"))
    body = re.split(r"Аналоги к заданию", body)[0]
    body = re.sub(r"Спрятать решение|Показать решение|Нажмите, чтобы решить задание\.", "", body)
    body = re.sub(r"\n{3,}", "\n\n", body)
    return f"### Задача {pid}\n\nИсточник: {SDAMGIA}/problem?id={pid}\n\n{body}\n"


def fetch_sdamgia(fetcher: Fetcher, per_category: int) -> None:
    print("sdamgia: каталог")
    themes = sdamgia_catalog(fetcher)
    catalog = ["# РЕШУ ЕГЭ, базовая математика: каталог заданий", "", f"Источник: {SDAMGIA}/prob_catalog", ""]
    for theme in themes:
        catalog += [f"## Т{theme['num']}. {theme['name']}", ""]
        for item in theme["items"]:
            catalog.append(f"- {item['name']} — {item['count']} заданий (category_id={item['id']})")
        catalog.append("")
    write(OUT / "09-podgotovka-k-ege" / "sdamgia-katalog.md", "\n".join(catalog))

    for theme in themes:
        for item in theme["items"]:
            folder = target_dir(theme["name"], item["name"])
            path = OUT / folder / f"sdamgia-t{theme['num']}-{slug(item['name'])}.md"
            print(f"sdamgia: {theme['num']}. {item['name']} ({item['count']})")
            soup = BeautifulSoup(fetcher.get(item["url"]), "lxml")
            ids: list[str] = []
            for box in soup.select(".problem_container"):
                link = box.select_one('a[href*="problem?id="]')
                if link:
                    pid = re.search(r"id=(\d+)", link["href"]).group(1)
                    if pid not in ids:
                        ids.append(pid)
            ids = ids[:per_category]
            parts = [
                f"# Т{theme['num']}. {theme['name']} / {item['name']}",
                "",
                f"Источник: {item['url']}",
                "",
                f"Заданий в каталоге: {item['count']}; выгружено: {len(ids)}.",
                "",
            ]
            for pid in ids:
                parts.append(problem_markdown(fetcher, pid, path.parent / "images"))
            write(path, "\n".join(parts))


# ------------------------------------------------------------------------ fipi


def html_to_text(fetcher: Fetcher, url: str) -> str:
    soup = BeautifulSoup(fetcher.get(url), "lxml")
    for tag in soup(["script", "style", "noscript", "svg"]):
        tag.decompose()
    text = soup.get_text("\n")
    text = re.sub(r"\n{3,}", "\n\n", text.replace("\u00ad", ""))
    return text.strip()


def fetch_fipi(fetcher: Fetcher) -> None:
    print("fipi: навигатор и банк")
    base = OUT / "00-programma-i-karta-tem"
    write(
        base / "fipi-navigator-ege.md",
        "# ФИПИ: навигатор подготовки к ЕГЭ\n\nИсточник: "
        f"{FIPI}/navigator-podgotovki/navigator-ege\n\n"
        + html_to_text(fetcher, f"{FIPI}/navigator-podgotovki/navigator-ege"),
    )
    write(
        base / "fipi-otkrytyj-bank-zadanij.md",
        "# ФИПИ: открытый банк заданий ЕГЭ\n\nИсточник: "
        f"{FIPI}/ege/otkrytyy-bank-zadaniy-ege\n\n"
        "Банк — отдельное JavaScript-приложение (ege.fipi.ru/bank), статического текста нет.\n\n"
        + html_to_text(fetcher, f"{FIPI}/ege/otkrytyy-bank-zadaniy-ege"),
    )

    print("fipi: демоверсия 2026 (zip)")
    archive = fetcher.get(f"{FIPI.replace('fipi.ru', 'doc.fipi.ru')}/ege/demoversii-specifikacii-kodifikatory/2026/ma_11_2026.zip", binary=True)
    target = OUT / "09-podgotovka-k-ege" / "fipi-2026"
    target.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        for member in zf.namelist():
            if member.lower().endswith(".pdf"):
                (target / Path(member).name).write_bytes(zf.read(member))
    for pdf in sorted(target.glob("*.pdf")):
        try:
            from pypdf import PdfReader

            text = "\n".join(page.extract_text() or "" for page in PdfReader(str(pdf)).pages)
            write(pdf.with_suffix(".md"), f"# {pdf.name}\n\n" + text)
        except Exception as exc:  # нечитаемый PDF оставляем как есть
            print(f"  ! {pdf.name}: {exc}", file=sys.stderr)


# ----------------------------------------------------------------------- edsoo


def fetch_edsoo(fetcher: Fetcher) -> None:
    print("edsoo: федеральная программа")
    url = f"{EDSOO}/wp-content/uploads/2025/06/05_frp_matematika-5-9-klassy_baza_17062025_itog-na-sajt.pdf"
    target = OUT / "00-programma-i-karta-tem" / "edsoo-frp-matematika-5-9.pdf"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(fetcher.get(url, binary=True))
    from pypdf import PdfReader

    text = "\n".join(page.extract_text() or "" for page in PdfReader(str(target)).pages)
    write(target.with_suffix(".md"), f"# Федеральная рабочая программа, математика 5-9\n\nИсточник: {url}\n\n{text}")


# ------------------------------------------------------------------- mathprosto


def mathprosto_sections(fetcher: Fetcher) -> list[dict]:
    """Разделы и уроки с карты сайта (на главной та же навигация «Темы уроков»)."""
    soup = BeautifulSoup(fetcher.get(f"{MP}/ru/pages/map/map/"), "lxml")
    sections: list[dict] = []
    current: dict | None = None
    for ul in soup.select("ul.kniga"):
        head = ul.find("p")
        if head:
            current = {"name": clean(head.get_text(" ")), "lessons": []}
            sections.append(current)
        if not current:
            continue
        for link in ul.select('a[href*="ru/pages/"]'):
            url = urljoin(MP + "/", link["href"])
            if any(item["url"] == url for item in current["lessons"]):
                continue
            title = clean(link.get("title") or link.get_text(" "))
            if title:
                current["lessons"].append({"title": title, "url": url})
    return [section for section in sections if section["lessons"]]


def mathprosto_slug(url: str) -> str:
    parts = [part for part in urlparse(url).path.split("/") if part]
    return slug("-".join(parts[-2:]))


def mathprosto_dir(section: str, title: str) -> str:
    if re.search(r"\b1[01]\s*класс", section):
        return DEFAULT_DIR
    return target_dir(section, title)


def mathprosto_images(fetcher: Fetcher, soup: BeautifulSoup, body, images_dir: Path, base: str) -> None:
    """Сохранить картинки формул/рисунки из текста и заменить их markdown-ссылками."""
    saved: dict[str, str] = {}
    counter = 0
    for img in list(body.find_all("img")):
        src = (img.get("src") or "").strip()
        if not src:
            img.decompose()
            continue
        url = urljoin(MP + "/", src)
        parsed = urlparse(url)
        rel = parsed.path.lstrip("/")
        if parsed.netloc not in ("math-prosto.ru", "www.math-prosto.ru") or not rel:
            img.decompose()
            continue
        if rel.startswith(MP_SKIP_IMG):
            img.decompose()
            continue
        if url not in saved:
            ext = Path(parsed.path).suffix.lower()
            if ext not in (".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"):
                ext = ".png"
            counter += 1
            name = f"{base}-{counter}{ext}"
            try:
                data = fetcher.get(url, binary=True)
            except Exception:
                img.decompose()
                continue
            images_dir.mkdir(parents=True, exist_ok=True)
            (images_dir / name).write_bytes(data)
            saved[url] = name
        alt = clean(img.get("alt") or "формула") or "формула"
        img.replace_with(soup.new_string(f"![{alt}](images/{saved[url]})"))


MP_INLINE = {"a", "b", "i", "em", "strong", "span", "sup", "sub", "u", "small", "code", "font", "nobr", "img", "br"}


def mathprosto_text(container) -> str:
    blocks: list[str] = []
    pending: list[str] = []

    def flush() -> None:
        text = re.sub(r"\s+", " ", " ".join(pending)).strip()
        if text:
            blocks.append(text)
        pending.clear()

    def inline(el) -> str:
        out: list[str] = []
        for child in el.children:
            if isinstance(child, Comment):
                continue
            if isinstance(child, NavigableString):
                out.append(str(child))
            elif child.name in ("script", "style", "form", "noscript"):
                continue
            else:
                out.append(inline(child))
        return re.sub(r"\s+", " ", "".join(out)).strip()

    def walk(node) -> None:
        for child in node.children:
            if isinstance(child, Comment):
                continue
            if isinstance(child, NavigableString):
                if child.strip():
                    pending.append(str(child).strip())
                continue
            name = child.name
            if name in ("script", "style", "form", "noscript"):
                continue
            if name in MP_INLINE:
                pending.append(inline(child))
                continue
            flush()
            if name in ("h1", "h2", "h3", "h4", "h5"):
                text = inline(child)
                if text:
                    blocks.append("#" * int(name[1]) + " " + text)
            elif name == "p":
                text = inline(child)
                if text:
                    blocks.append(text)
            elif name == "table":
                rows = [
                    [inline(cell) for cell in row.find_all(["td", "th"])]
                    for row in child.find_all("tr")
                ]
                rows = [[cell for cell in row if cell] for row in rows]
                rows = [row for row in rows if row]
                if rows:
                    sep = "/" if "drob" in (child.get("class") or []) else " | "
                    blocks.append(sep.join(sep.join(row) for row in rows))
            elif name in ("ul", "ol"):
                for item in child.find_all("li", recursive=False):
                    text = inline(item)
                    if text:
                        blocks.append("- " + text)
            elif name == "hr":
                blocks.append("---")
            else:
                walk(child)
        flush()

    walk(container)
    text = re.sub(r"\n{3,}", "\n\n", "\n\n".join(blocks)).strip()
    return re.sub(r"\n+-{3,}\s*$", "", text).strip()


def fetch_mathprosto_lesson(fetcher: Fetcher, lesson: dict, folder: Path, base: str) -> None:
    soup = BeautifulSoup(fetcher.get(lesson["url"]), "lxml")
    notebook = soup.select_one("#notebook") or soup
    heading = notebook.find("h1")
    title = clean(heading.get_text(" ")) if heading else lesson["title"]
    body = notebook.select_one("#center") or notebook

    for tag in body.select(
        ".wrapperTopic, .wrapperAnswer, .ssilki_lessons, .onlyForMobile, "
        ".onlyForDesktop, #needRegistration, #lastComment"
    ):
        tag.decompose()
    for tag in body.find_all(["script", "style", "form", "noscript"]):
        tag.decompose()
    for tag in body.find_all("h4"):
        if "комментар" in tag.get_text().lower():
            tag.decompose()
    for tag in body.find_all("p"):
        if tag.get_text().strip().lower().startswith("оставить комментарий"):
            tag.decompose()

    mathprosto_images(fetcher, soup, body, folder / "images", base)
    text = mathprosto_text(body)
    write(folder / f"{base}.md", f"# {title or lesson['title']}\n\nИсточник: {lesson['url']}\n\n{text}")


def fetch_mathprosto(fetcher: Fetcher) -> None:
    print("mathprosto: карта уроков")
    sections = mathprosto_sections(fetcher)
    lines = [
        "# Math-Prosto: программа и карта тем",
        "",
        f"Источник: {MP}/",
        "",
        "Разделы и уроки сайта math-prosto.ru; тексты уроков лежат в папках тем.",
        "",
    ]
    total = 0
    for section in sections:
        lines += [f"## {section['name']}", ""]
        for lesson in section["lessons"]:
            folder = mathprosto_dir(section["name"], lesson["title"])
            base = "mathprosto-" + mathprosto_slug(lesson["url"])
            print(f"mathprosto: {lesson['title']}")
            try:
                fetch_mathprosto_lesson(fetcher, lesson, OUT / folder, base)
            except Exception as exc:  # один урок не должен ронять всю выгрузку
                print(f"  ! {lesson['url']}: {exc}", file=sys.stderr)
                lines.append(f"- {lesson['title']} (не выгружен: {lesson['url']})")
                continue
            lines.append(f"- [{lesson['title']}](../{folder}/{base}.md)")
            total += 1
        lines.append("")
    write(OUT / "00-programma-i-karta-tem" / "mathprosto-programma.md", "\n".join(lines))
    print(f"mathprosto: уроков {total}")


# ------------------------------------------------------------------ недоступные


def fetch_unavailable(fetcher: Fetcher) -> None:
    print("yaklass / моиуроки.рф")
    notes = [
        "# Статус источников, недоступных для выгрузки",
        "",
        "| Источник | Адрес | Что произошло |",
        "|---|---|---|",
        "| ЯКласс | https://www.yaklass.ru/p/matematika | редирект-петля (307 × 50) на запросы без браузерной сессии |",
        "| Библиотека ЦОК | https://моиуроки.рф/ | домен не резолвится с этой машины |",
        "",
        "Оба требуют входа или браузера; материалы доступны только вручную.",
    ]
    write(OUT / "00-programma-i-karta-tem" / "nedostupnye-istochniki.md", "\n".join(notes))


# ----------------------------------------------------------------------- main


def write_index(themes_count: int) -> None:
    write(
        OUT / "INDEX.md",
        f"""# Библиотека учебных материалов по математике

Локальная выгрузка источников, перечисленных в плане подготовки.
Папка в `.gitignore`: это чужие материалы, в репозиторий не попадают.

| Папка | Что внутри |
|---|---|
| `00-programma-i-karta-tem` | программы ИнтернетУрока (5, 6 класс), навигатор ФИПИ, федеральная программа 5–9 |
| `02-drobi` … `08-veroyatnost-i-statistika` | задачи РЕШУ ЕГЭ, разложенные по темам |
| `09-podgotovka-k-ege` | каталог РЕШУ ЕГЭ, демоверсия и кодификатор ФИПИ 2026 |

## Что выгружено

- **РЕШУ ЕГЭ**: {themes_count} типов заданий базового уровня, у каждого подтемы — тексты задач с решениями и ответами.
- **ИнтернетУрок**: программа 5 и 6 класса с названиями уроков; конспектов в открытом доступе нет, только видео.
- **ФИПИ**: навигатор подготовки, открытый банк (ссылка и описание), демоверсия, спецификация, кодификатор 2026.
- **Федеральная программа 5–9**: PDF и извлечённый текст.

## Ограничения

- По каждой подтеме РЕШУ ЕГЭ выгружено 5 задач (первая страница каталога). Больше — `--problems N`.
- ЯКласс и моиуроки.рф без браузерной сессии недоступны, см. `00-programma-i-karta-tem/nedostupnye-istochniki.md`.
- Формулы РЕШУ ЕГЭ, свёрстанные картинками, лежат рядом в `images/`.
""",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="*", help="interneturok, sdamgia, fipi, edsoo, mathprosto, notes (по умолчанию все)")
    parser.add_argument("--problems", type=int, default=5, help="задач на подтему (по умолчанию 5)")
    parser.add_argument("--delay", type=float, default=0.35, help="пауза между запросами, с")
    args = parser.parse_args()

    fetcher = Fetcher(args.delay)
    OUT.mkdir(parents=True, exist_ok=True)
    wanted = args.sources or ["interneturok", "sdamgia", "fipi", "edsoo", "mathprosto", "notes"]

    if "interneturok" in wanted:
        fetch_interneturok(fetcher)
    if "sdamgia" in wanted:
        fetch_sdamgia(fetcher, max(1, args.problems))
    if "fipi" in wanted:
        fetch_fipi(fetcher)
    if "edsoo" in wanted:
        fetch_edsoo(fetcher)
    if "mathprosto" in wanted:
        fetch_mathprosto(fetcher)
    if "notes" in wanted:
        fetch_unavailable(fetcher)
    if len(wanted) > 1:
        write_index(len(list((OUT).rglob("sdamgia-t*.md"))))
    print(f"готово, запросов: {fetcher.count}")


if __name__ == "__main__":
    main()
