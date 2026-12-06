"""Выгрузка теории по геометрии 7-11 классов в library/07-geometriya/.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/geometry.py

Источник: 100urokov.ru. У каждой страницы класса -- список уроков, у урока --
статический HTML с текстом, заголовками и формулами-картинками. Скрипт обходит
классы 7-11, сохраняет тексты в library/07-geometriya/100urokov/, картинки -- в
рядом лежащую images/, и собирает оглавление и README с картой тем.

library/ в .gitignore: это локальная копия чужих материалов, не для репозитория.
"""

from __future__ import annotations

import argparse
import datetime as dt
import re
import sys
import time
from pathlib import Path
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup, NavigableString
from bs4.element import Comment

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "library" / "07-geometriya"
SOURCE_DIR = OUT / "100urokov"
IMAGES_DIR = SOURCE_DIR / "images"

BASE = "https://100urokov.ru"
HUB = f"{BASE}/predmety/geometriya"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9"}

GRADES = [
    (7, "7klass-geometriya"),
    (8, "8klass-geometriya"),
    (9, "9klass-geometriya"),
    (10, "10klass-geometriya"),
    (11, "11klass-geometriya"),
]
MAX_PAGES = 300
DELAY = 0.4

# Кандидаты из задания: код ответа фиксируется в README как факт проверки.
CANDIDATES = [
    ("100urokov.ru — геометрия 7–11", HUB),
    ("math-prosto.ru — индекс разделов", "https://math-prosto.ru/ru/pages/"),
    ("matematika.plus", "https://matematika.plus/"),
    ("ege-study.ru — материалы по математике", "https://ege-study.ru/ru/ege/materialy/matematika/"),
    ("РЭШ — геометрия", "https://resh.edu.ru/subject/17/"),
]

SKIP_IMG = (
    "/images/temp/",
    "/images/logo",
    "logo.",
    "icon",
    "avatar",
    "noavatar",
    "/templates/",
    "data:",
)
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"}


class Fetcher:
    def __init__(self, delay: float = DELAY) -> None:
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.delay = delay
        self.count = 0

    def get(self, url: str, *, binary: bool = False, tries: int = 3):
        last: Exception | None = None
        for attempt in range(tries):
            if self.count:
                time.sleep(self.delay)
            try:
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

    def probe(self, url: str) -> str:
        """Короткая проверка доступности: только код ответа, без тела."""
        if self.count:
            time.sleep(self.delay)
        try:
            response = self.session.get(url, timeout=20, stream=True, allow_redirects=True)
            self.count += 1
            code = str(response.status_code)
            response.close()
            return code
        except Exception as exc:
            return f"ошибка: {type(exc).__name__}"


def clean(text: str) -> str:
    text = text.replace("\u00ad", "").replace("\u2009", " ").replace("\u202f", " ")
    return re.sub(r"[ \t]+", " ", text).strip()


def slug(text: str, limit: int = 90) -> str:
    table = str.maketrans(
        "абвгдеёжзийклмнопрстуфхцчшщъыьэюяАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ",
        "abvgdeejzijklmnoprstufhccss_y_euaABVGDEEJZIJKLMNOPRSTUFHCCSS_Y_EUA",
    )
    out = text.translate(table).lower()
    out = re.sub(r"[^a-z0-9]+", "-", out).strip("-")
    return (out[:limit].rstrip("-")) or "tema"


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")
    print(f"  -> {path.relative_to(ROOT)}")


# ---------------------------------------------------------------- разбор страниц


def normalize_lesson(href: str) -> str | None:
    url = urljoin(BASE, href.split("#")[0])
    parsed = urlparse(url)
    if parsed.netloc != "100urokov.ru":
        return None
    path = parsed.path.rstrip("/")
    if not path.startswith("/predmety/"):
        return None
    tail = path.rsplit("/", 1)[-1]
    if not tail or "klass" in tail or path == "/predmety/geometriya":
        return None
    return f"{BASE}{path}/"


def grade_lessons(fetcher: Fetcher, page: str) -> list[dict]:
    """Список уроков класса: URL + подпись вида «Урок 1: ...»."""
    url = f"{BASE}/predmety/{page}"
    soup = BeautifulSoup(fetcher.get(url), "lxml")
    main = soup.select_one("main") or soup
    lessons: dict[str, str] = {}
    order: list[str] = []

    for anchor in main.find_all("a", href=True):
        lesson_url = normalize_lesson(anchor["href"])
        if not lesson_url:
            continue
        label = clean(anchor.get_text(" "))
        if lesson_url not in lessons:
            lessons[lesson_url] = label
            order.append(lesson_url)
        elif label and len(label) > len(lessons[lesson_url]):
            # На странице класса ссылка встречается дважды: пустая обёртка и подпись.
            lessons[lesson_url] = label

    return [{"url": lesson_url, "label": lessons[lesson_url]} for lesson_url in order]


def page_title(main, fallback: str) -> str:
    heading = main.select_one(".sub_title_full h1")
    if heading:
        return clean(heading.get_text(" "))
    headings = main.find_all("h1")
    if headings:
        return clean(headings[-1].get_text(" "))
    return fallback


def remove_noise(container) -> None:
    for tag in container.select(
        "script, style, form, noscript, iframe, .custom, .video, .youtube_2018, "
        ".next_prev, .bottoms, .block_, nav"
    ):
        tag.decompose()
    for tag in container.find_all(["script", "style", "form", "noscript"]):
        tag.decompose()


def cut_questions(container) -> None:
    """После «ВОПРОСЫ И ЗАДАНИЯ» начинаются тесты, их в текст не берём."""
    markers = ("вопросы и задания", "проверка знаний")
    for heading in container.find_all(["h2", "h3", "h4"]):
        text = heading.get_text(" ").lower()
        if any(marker in text for marker in markers):
            node = heading
            while node is not None:
                following = node.next_sibling
                node.extract()
                node = following
            return


def save_images(fetcher: Fetcher, container, page_url: str, base: str) -> int:
    """Скачать картинки формул/чертежей и заменить их markdown-ссылками."""
    saved: dict[str, str] = {}
    count = 0
    for img in list(container.find_all("img")):
        src = (img.get("src") or img.get("data-src") or "").strip()
        if not src:
            img.decompose()
            continue
        url = urljoin(page_url, src)
        if any(marker in url for marker in SKIP_IMG):
            img.decompose()
            continue
        if url not in saved:
            ext = Path(urlparse(url).path).suffix.lower()
            if ext not in IMAGE_EXT:
                ext = ".png"
            count += 1
            name = f"{base}-{count}{ext}"
            target = IMAGES_DIR / name
            if target.exists() and target.stat().st_size > 0:
                saved[url] = name
                img.replace_with(NavigableString(f"![{clean(img.get('alt') or 'рисунок') or 'рисунок'}](images/{name})"))
                continue
            try:
                data = fetcher.get(url, binary=True)
            except Exception as exc:
                print(f"  ! картинка {url}: {exc}", file=sys.stderr)
                img.replace_with(" ")
                continue
            IMAGES_DIR.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            saved[url] = name
        alt = clean(img.get("alt") or "рисунок") or "рисунок"
        img.replace_with(NavigableString(f"![{alt}](images/{saved[url]})"))
    return count


def inline_text(element) -> str:
    parts: list[str] = []
    for child in element.children:
        if isinstance(child, Comment):
            continue
        if isinstance(child, NavigableString):
            parts.append(str(child))
            continue
        name = child.name
        if name in ("script", "style", "form", "noscript"):
            continue
        if name == "br":
            parts.append("\n")
        elif name in ("strong", "b"):
            text = inline_text(child).strip()
            if text:
                parts.append(f" **{text}** ")
        elif name in ("em", "i"):
            text = inline_text(child).strip()
            if text:
                parts.append(f" *{text}* ")
        elif name == "sup":
            parts.append("^" + inline_text(child).strip())
        elif name == "sub":
            parts.append("_" + inline_text(child).strip())
        else:
            parts.append(inline_text(child))
    return "".join(parts)


def tidy(text: str) -> str:
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return text.strip()


def content_markdown(container) -> str:
    blocks: list[str] = []

    def add(text: str) -> None:
        text = tidy(text)
        if text:
            blocks.append(text)

    def walk(node) -> None:
        for child in node.children:
            if isinstance(child, Comment):
                continue
            if isinstance(child, NavigableString):
                if child.strip():
                    add(str(child))
                continue
            name = child.name
            if name in ("script", "style", "form", "noscript", "nav"):
                continue
            if name in ("h1", "h2", "h3", "h4", "h5", "h6"):
                text = tidy(inline_text(child))
                if text:
                    blocks.append("#" * int(name[1]) + " " + text)
            elif name == "p":
                add(inline_text(child))
            elif name in ("ul", "ol"):
                for index, item in enumerate(child.find_all("li", recursive=False), 1):
                    text = tidy(inline_text(item))
                    if text:
                        marker = f"{index}." if name == "ol" else "-"
                        blocks.append(f"{marker} {text}")
            elif name == "table":
                rows = []
                for row in child.find_all("tr"):
                    cells = [tidy(inline_text(cell)) for cell in row.find_all(["td", "th"])]
                    cells = [cell for cell in cells if cell]
                    if cells:
                        rows.append(" | ".join(cells))
                if rows:
                    blocks.append("\n".join(rows))
            elif name == "blockquote":
                text = tidy(inline_text(child))
                if text:
                    blocks.append("> " + text.replace("\n", "\n> "))
            elif name == "hr":
                blocks.append("---")
            elif name in ("div", "section", "article", "figure", "span", "a"):
                walk(child)
            else:
                text = tidy(inline_text(child))
                if text:
                    add(text)
        return

    walk(container)
    text = "\n\n".join(blocks)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def fetch_lesson(fetcher: Fetcher, grade: int, lesson: dict) -> dict:
    soup = BeautifulSoup(fetcher.get(lesson["url"]), "lxml")
    main = soup.select_one("main") or soup
    title = page_title(main, lesson["label"])

    container = main.select_one(".wi_771 .desc_static") or main.select_one(".desc_static")
    if container is None:
        container = main
    remove_noise(container)
    cut_questions(container)

    slug_part = urlparse(lesson["url"]).path.rstrip("/").rsplit("/", 1)[-1]
    base = f"{grade}-{slug(slug_part)}"
    image_count = save_images(fetcher, container, lesson["url"], base)
    text = content_markdown(container)

    label = lesson["label"] or title
    body = (
        f"# {grade} класс. {title}\n\n"
        f"Источник: {lesson['url']}\n\n"
        f"{text}"
    )
    path = SOURCE_DIR / f"{base}.md"
    write(path, body)
    return {
        "grade": grade,
        "label": label,
        "title": title,
        "url": lesson["url"],
        "file": path.name,
        "chars": len(text),
        "images": image_count,
    }


# --------------------------------------------------------------------- оглавление


def write_toc(records: list[dict], failures: list[dict]) -> None:
    lines = [
        "# 100urokov.ru: геометрия 7–11",
        "",
        f"Источник: {HUB}",
        "",
        "Оглавление выгрузки. Тексты уроков лежат в этой папке, формулы-картинки — в `images/`.",
        "",
    ]
    for grade, _ in GRADES:
        group = [record for record in records if record["grade"] == grade]
        lines += [f"## {grade} класс", ""]
        if not group:
            lines += ["Уроки не выгружены.", ""]
            continue
        for record in group:
            lines.append(f"- [{record['label']}]({record['file']})")
        lines.append("")

    if failures:
        lines += ["## Не выгружено", ""]
        for failure in failures:
            lines.append(f"- {failure['url']} — {failure['reason']}")
        lines.append("")

    write(SOURCE_DIR / "00-oglavlenie.md", "\n".join(lines))


# -------------------------------------------------------------------------- README


def link_if_exists(filename: str, label: str) -> str | None:
    return f"[{label}]({filename})" if (OUT / filename).exists() else None


def plural(number: int, one: str, few: str, many: str) -> str:
    if number % 10 == 1 and number % 100 != 11:
        return one
    if 2 <= number % 10 <= 4 and not 12 <= number % 100 <= 14:
        return few
    return many


def practice_links(grade: int, title: str) -> list[str]:
    """Практика из уже лежащих в папке файлов; только существующие ссылки."""
    text = title.lower()
    candidates: list[tuple[str, str]] = []

    def add(filename: str, label: str) -> None:
        candidates.append((filename, label))

    if grade <= 8:
        if "что такое геометрия" in text or "основные понятия" in text:
            add(
                "mathprosto-basic-terms-of-geometry-what-is-axiom-theorem-lemma-and-consequence-in-geometry.md",
                "mathprosto: аксиомы и теоремы",
            )
            add(
                "mathprosto-point-straight-segment-point-straight-segment-geometry-7-grade.md",
                "mathprosto: точка, прямая, отрезок",
            )
        if any(word in text for word in ("треуголь", "подоб", "пифагор", "тригонометр")):
            add("sdamgia-t12-treugol-niki-i-ih-elementy.md", "Т12: треугольники")
            add("sdamgia-t9-treugol-nik.md", "Т9: треугольники на решётке")
        if any(word in text for word in ("четырёхуголь", "параллелограмм", "трапец", "площад")):
            add("sdamgia-t12-cetyrehugol-niki-i-ih-elementy.md", "Т12: четырёхугольники")
            add("sdamgia-t10-trapecia.md", "Т10: трапеция")
            add("sdamgia-t12-mnogougol-niki.md", "Т12: многоугольники")
        if any(word in text for word in ("окружност", "круг", "углы в окружности")):
            add("sdamgia-t12-okrujnost.md", "Т12: окружность")
            add("sdamgia-t10-okrujnost.md", "Т10: окружность")
        if "прямоугольник" in text or "квадрат" in text:
            add("sdamgia-t10-pramougol-nik.md", "Т10: прямоугольник")
            add("sdamgia-t10-kvadrat.md", "Т10: квадрат")
    if grade == 9:
        if any(word in text for word in ("тригонометр", "синус", "косинус", "площад")):
            add("sdamgia-t12-treugol-niki-i-ih-elementy.md", "Т12: треугольники")
        if "окружност" in text:
            add("sdamgia-t12-okrujnost.md", "Т12: окружность")
        add("sdamgia-t21-planimetria.md", "Т21: планиметрия")
    if grade >= 10:
        if any(word in text for word in ("многогранник", "призм", "параллелепипед", "куб", "тетраэдр")):
            add("sdamgia-t11-mnogogranniki-rebra-grani.md", "Т11: рёбра и грани")
            add("sdamgia-t11-prizma.md", "Т11: призма")
            add("sdamgia-t11-pramougol-nyj-parallelepiped.md", "Т11: параллелепипед")
        if "пирамид" in text:
            add("sdamgia-t11-piramida.md", "Т11: пирамида")
            add("sdamgia-t13-piramida.md", "Т13: пирамида")
        if any(word in text for word in ("цилиндр", "конус", "шар", "сфер", "вращ")):
            add("sdamgia-t11-kruglye-tela.md", "Т11: круглые тела")
            add("sdamgia-t13-cilindr.md", "Т13: цилиндр")
            add("sdamgia-t13-konus.md", "Т13: конус")
            add("sdamgia-t13-sar.md", "Т13: шар")
        if "объ" in text or "объем" in text:
            add("sdamgia-t11-ob-em-sostavnogo-mnogogrannika.md", "Т11: объём составного тела")
            add("sdamgia-t11-plosad-poverhnosti-sostavnogo-mnogogrannika.md", "Т11: площадь поверхности")

    links: list[str] = []
    seen: set[str] = set()
    for filename, label in candidates:
        if filename in seen:
            continue
        seen.add(filename)
        link = link_if_exists(filename, label)
        if link:
            links.append(link)
        if len(links) == 4:
            break
    if not links:
        fallback = link_if_exists(
            "../00-programma-i-karta-tem/problems-ru/geometria.md",
            "problems.ru: геометрия",
        )
        if fallback:
            links.append(fallback)
    return links


def write_readme(records: list[dict], failures: list[dict], probes: list[tuple[str, str, str]]) -> None:
    today = dt.date.today().isoformat()
    by_grade = {grade: [r for r in records if r["grade"] == grade] for grade, _ in GRADES}

    def rel_link(rel: str, label: str | None = None) -> str | None:
        path = OUT / rel
        if not path.exists():
            return None
        if label is None:
            label = clean(path.read_text(encoding="utf-8").splitlines()[0].lstrip("#"))
        return f"[{label}]({rel})"

    def sdamgia_links(prefixes: set[str]) -> str:
        def topic_number(path: Path) -> int:
            match = re.search(r"-t(\d+)-", path.name)
            return int(match.group(1)) if match else 999

        links = []
        for path in sorted(OUT.glob("sdamgia-t*.md"), key=topic_number):
            if path.name.split("-")[1] in prefixes:
                link = rel_link(path.name)
                if link:
                    links.append(link)
        return ", ".join(links) or "—"

    mathprosto = [
        (
            "mathprosto-basic-terms-of-geometry-what-is-axiom-theorem-lemma-and-consequence-in-geometry.md",
            "mathprosto: аксиомы и теоремы",
        ),
        (
            "mathprosto-point-straight-segment-point-straight-segment-geometry-7-grade.md",
            "mathprosto: точка, прямая, отрезок",
        ),
        ("mathprosto-circle-circle-length-number-pi.md", "mathprosto: длина окружности"),
        ("mathprosto-circle-sphere-volume-of-orb.md", "mathprosto: площадь сферы, объём шара"),
        ("mathprosto-geometric-mean-how-to-find-geometric-mean.md", "mathprosto: среднее геометрическое"),
    ]
    mathprosto_links = ", ".join(
        link for link in (rel_link(name, label) for name, label in mathprosto) if link
    ) or "—"
    planimetry_links = sdamgia_links({"t9", "t10", "t12", "t21"})
    stereometry_links = sdamgia_links({"t11", "t13"})
    problems_link = rel_link("../00-programma-i-karta-tem/problems-ru/geometria.md", "problems.ru: геометрия")

    lines = [
        "# Геометрия 7–11: карта тем и источников",
        "",
        "Собрано скриптом `scripts/library/geometry.py`. Папка `library/` в `.gitignore`:",
        "это локальная копия чужих материалов.",
        "",
        "## Источники теории",
        "",
        "Основной источник — **100urokov.ru**: у каждого класса есть статическая",
        "страница со списком уроков, у урока — текст, заголовки и формулы-картинки.",
        "Скрипт обходит все уроки геометрии 7–11 классов; тесты и видео не сохраняются.",
        "",
        f"Проверка кандидатов {today} (фактический код ответа):",
        "",
        "| Источник | Проверенный адрес | Ответ |",
        "|---|---|---|",
    ]
    for name, url, code in probes:
        lines.append(f"| {name} | <{url}> | {code} |")
    lines += [
        "",
        "100urokov.ru отдаёт полный HTML без браузерной сессии, поэтому выбран он.",
        "math-prosto.ru: индекс `/ru/pages/` отдаёт 404, но уроки доступны по карте",
        "сайта и уже частично лежат в этой папке (`mathprosto-*.md`).",
        "РЭШ (503) и matematika.plus (ошибка соединения) без браузера недоступны.",
        "ege-study.ru отвечает 200, но там нет поурочной структуры 7–11 классов.",
        "",
        "## Уже лежащие материалы",
        "",
        "Файлы, которые были в папке до этой выгрузки:",
        "",
        "| Раздел | Материалы |",
        "|---|---|",
        f"| math-prosto, геометрия 7–11 | {mathprosto_links} |",
        f"| РЕШУ ЕГЭ, планиметрия | {planimetry_links} |",
        f"| РЕШУ ЕГЭ, стереометрия | {stereometry_links} |",
        f"| problems.ru | {problems_link or '—'} |",
        "",
        "## Что закрыто",
        "",
        "| Класс | Теория | Практика | Итог |",
        "|---|---|---|---|",
    ]
    for grade, _ in GRADES:
        group = by_grade[grade]
        if not group:
            lines.append(f"| {grade} | не выгружена | — | не закрыто |")
            continue
        image_total = sum(record["images"] for record in group)
        practice = {
            7: "sdamgia-t9, mathprosto-*",
            8: "sdamgia-t10, sdamgia-t12",
            9: "sdamgia-t21, sdamgia-t12",
            10: "sdamgia-t11, sdamgia-t13",
            11: "sdamgia-t11, sdamgia-t13",
        }[grade]
        lines.append(
            f"| {grade} | {len(group)} {plural(len(group), 'урок', 'урока', 'уроков')}, "
            f"{image_total} {plural(image_total, 'картинка', 'картинки', 'картинок')} | "
            f"{practice} | закрыто |"
        )
    lines += [
        "",
        "Планиметрия 8–9 классов (четырёхугольники, подобие, окружность, теоремы",
        "синусов и косинусов, площади) и стереометрия 10–11 классов (многогранники,",
        "тела вращения, объёмы, векторы и координаты) закрыты текстами 100urokov.ru.",
        "Ниже — поурочная карта; в колонке «Практика» только ссылки на реально",
        "существующие файлы.",
        "",
        "## Карта тем",
        "",
    ]

    for grade, _ in GRADES:
        group = by_grade[grade]
        lines += [f"### {grade} класс", ""]
        lines += ["| Тема | Новый текст | Практика | Статус |", "|---|---|---|---|"]
        for record in group:
            theory = f"[{record['label']}](100urokov/{record['file']})"
            practice = ", ".join(practice_links(grade, record["title"])) or "—"
            lines.append(f"| {record['label']} | {theory} | {practice} | теория закрыта |")
        lines.append("")
        if failures:
            failed = [f for f in failures if f["grade"] == grade]
            if failed:
                lines.append("Не выгружено:")
                lines.append("")
                for failure in failed:
                    lines.append(f"- <{failure['url']}> — {failure['reason']}")
                lines.append("")

    lines += [
        "## Что не закрыто",
        "",
        "- Видео, интерактивные тесты и задания «ВОПРОСЫ И ЗАДАНИЯ» 100urokov.ru не",
        "  выгружались: текст урока обрезан на этом заголовке.",
        "- Профильные задачи ЕГЭ повышенной сложности (задача 14) и доказательные",
        "  задачи: в библиотеке только типовые задачи РЕШУ ЕГЭ и problems.ru.",
        "- Учебники геометрии 7–9 и 10–11 классов лежат в `../01-uchebniki/`",
        "  (`atanasyan-7-9.pdf`, `atanasyan-10-11.pdf`).",
        "- 7 класс покрыт базовым курсом 100urokov.ru (6 уроков), без отдельного",
        "  углублённого разбора задач на построение.",
        "",
        "## Как пересобрать",
        "",
        "```",
        ".venv/Scripts/python.exe scripts/library/geometry.py",
        "```",
        "",
        f"Лимит страниц — {MAX_PAGES}, пауза между запросами — {DELAY:g} с,",
        "User-Agent совпадает с `scripts/library/fetch.py`.",
        "",
    ]

    write(OUT / "README.md", "\n".join(lines))


# --------------------------------------------------------------------------- main


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=MAX_PAGES, help="максимум страниц")
    parser.add_argument("--delay", type=float, default=DELAY, help="пауза между запросами, с")
    args = parser.parse_args()

    fetcher = Fetcher(delay=args.delay)
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)

    print("geometry: проверка кандидатов")
    probes = [(name, url, fetcher.probe(url)) for name, url in CANDIDATES]

    records: list[dict] = []
    failures: list[dict] = []
    for grade, page in GRADES:
        print(f"geometry: {grade} класс — список уроков")
        try:
            lessons = grade_lessons(fetcher, page)
        except Exception as exc:
            print(f"  ! {page}: {exc}", file=sys.stderr)
            failures.append({"grade": grade, "url": f"{BASE}/predmety/{page}", "reason": str(exc)})
            continue

        for lesson in lessons:
            if len(records) >= args.limit:
                print(f"geometry: достигнут лимит {args.limit} страниц")
                break
            print(f"geometry: {grade} — {lesson['label'] or lesson['url']}")
            try:
                records.append(fetch_lesson(fetcher, grade, lesson))
            except Exception as exc:
                print(f"  ! {lesson['url']}: {exc}", file=sys.stderr)
                failures.append({"grade": grade, "url": lesson["url"], "reason": str(exc)})
        if len(records) >= args.limit:
            break

    write_toc(records, failures)
    write_readme(records, failures, probes)
    print(f"готово: текстов {len(records)}, ошибок {len(failures)}, запросов {fetcher.count}")


if __name__ == "__main__":
    main()
