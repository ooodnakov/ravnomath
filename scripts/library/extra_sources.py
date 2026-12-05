"""Проверка и выгрузка дополнительных источников по математике 5-11.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/extra_sources.py
    .venv/Scripts/python.exe scripts/library/extra_sources.py --limit 20

Проверяются resh.edu.ru, mathus.ru, problems.ru, school-collection.edu.ru,
math.ru/lib и foxford.ru/wiki. Для отдающих статический HTML выгружаются
оглавление и тексты в library/00-programma-i-karta-tem/<ресурс>/.
Лимит: не больше 300 страниц на ресурс (для problems.ru — 290 карточек
задач плюс страницы каталога). Формулы-картинки problems.ru сохраняются
рядом в images/.

library/ в .gitignore: это локальная копия чужих материалов.
"""

from __future__ import annotations

import argparse
import re
import sys
import time
from pathlib import Path
from urllib.parse import urljoin

import requests
from bs4 import BeautifulSoup, NavigableString, Tag

from fetch import clean, slug

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "library" / "00-programma-i-karta-tem"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9"}

PAGE_LIMIT = 300
IMAGE_LIMIT = 25
PROBLEMS = "https://problems.ru"
PROBLEMS_CATALOG = f"{PROBLEMS}/view_by_subject_new.php?parent=1302"
MATHUS = "https://mathus.ru"
MATH_RU = "https://math.ru"

RESOURCES = [
    ("resh.edu.ru", "https://resh.edu.ru/"),
    ("mathus.ru", f"{MATHUS}/math/"),
    ("problems.ru", f"{PROBLEMS}/"),
    ("school-collection.edu.ru", "https://school-collection.edu.ru/"),
    ("math.ru/lib", f"{MATH_RU}/lib/"),
    ("foxford.ru/wiki", "https://foxford.ru/wiki/matematika"),
]

IMG_EXT = {
    "image/gif": ".gif",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/svg+xml": ".svg",
    "image/webp": ".webp",
}


def decode(response: requests.Response) -> str:
    raw = response.content
    for encoding in ("utf-8", "cp1251"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")


class Fetcher:
    """Сессия с паузой между запросами, как в fetch.py."""

    def __init__(self, delay: float = 0.4) -> None:
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.delay = delay
        self.count = 0

    def request(
        self,
        url: str,
        *,
        method: str = "GET",
        data: dict | None = None,
        tries: int = 2,
        pause: bool = True,
        timeout: int = 45,
    ) -> requests.Response:
        last: Exception | None = None
        for attempt in range(tries):
            try:
                if pause and (self.count or attempt):
                    time.sleep(self.delay)
                response = self.session.request(
                    method, url, data=data, timeout=timeout, allow_redirects=True
                )
                self.count += 1
                if response.status_code == 429:
                    print(f"  429 {url}: пауза 20 с", file=sys.stderr)
                    time.sleep(20)
                    continue
                return response
            except Exception as exc:  # сеть, таймаут
                last = exc
                time.sleep(2 * (attempt + 1))
        raise RuntimeError(f"не удалось получить {url}: {last}")

    def get(self, url: str, **kwargs) -> str:
        response = self.request(url, **kwargs)
        response.raise_for_status()
        return decode(response)

    def get_bytes(self, url: str) -> tuple[bytes, str]:
        response = self.request(url, tries=1, timeout=20)
        response.raise_for_status()
        return response.content, response.headers.get("content-type", "")


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")
    print(f"  -> {path.relative_to(ROOT)}")


# ---------------------------------------------------------------- проверка


def probe(fetcher: Fetcher) -> list[dict]:
    rows = []
    for name, url in RESOURCES:
        print(f"[проверка] {name}")
        row = {"name": name, "url": url}
        try:
            response = fetcher.request(url, tries=1, pause=False)
        except Exception as exc:
            row.update(status=0, note=f"сеть: {exc}", text="", title="")
            print(f"  сеть: {exc}")
            rows.append(row)
            continue

        html = decode(response)
        soup = BeautifulSoup(html, "lxml")
        title = clean(soup.title.get_text()) if soup.title else ""
        text = " ".join(soup.get_text(" ", strip=True).split())
        row.update(
            status=response.status_code,
            final=response.url,
            ctype=response.headers.get("content-type", ""),
            title=title,
            text=text,
        )
        print(
            f"  {response.status_code} {response.headers.get('content-type', '')} "
            f"текст={len(text)} символов"
        )
        if title:
            print(f"  заголовок: {title}")
        if text:
            print(f"  начало: {text[:160]}")
        rows.append(row)
    return rows


# ---------------------------------------------------------------- problems.ru


def subject_sections(fetcher: Fetcher) -> list[tuple[str, str]]:
    soup = BeautifulSoup(fetcher.get(PROBLEMS_CATALOG), "lxml")
    sections: list[tuple[str, str]] = []
    seen: set[str] = set()
    for link in soup.find_all("a", href=True):
        match = re.search(r"view_by_subject_new\.php\?parent=(\d+)$", link["href"])
        if not match:
            continue
        name = clean(link.get_text())
        parent = match.group(1)
        if not name or parent in {"1302"} or parent in seen:
            continue
        seen.add(parent)
        sections.append((parent, name))
    return sections


def task_ids(fetcher: Fetcher, parent: str, start: int = 0) -> list[str]:
    response = fetcher.request(
        f"{PROBLEMS}/view_by_subject_new.php?parent={parent}&start={start}",
        method="POST",
        data={
            "difficulty_min": "1",
            "difficulty_max": "10",
            "grade_min": "5",
            "grade_max": "11",
        },
    )
    response.raise_for_status()
    soup = BeautifulSoup(decode(response), "lxml")
    ids: list[str] = []
    for link in soup.find_all("a", href=True):
        match = re.search(r"view_problem_details_new\.php\?id=(\d+)", link["href"])
        if match and match.group(1) not in ids:
            ids.append(match.group(1))
    return ids


def save_image(
    fetcher: Fetcher, src: str, img_dir: Path, cache: dict[str, str], task_id: str
) -> str:
    url = urljoin(f"{PROBLEMS}/", src)
    if url in cache:
        return cache[url]
    if len(cache) >= IMAGE_LIMIT:
        return ""
    try:
        data, ctype = fetcher.get_bytes(url)
    except Exception as exc:
        print(f"  ! картинка {url}: {exc}", file=sys.stderr)
        cache[url] = ""
        return ""
    ext = IMG_EXT.get(ctype.split(";")[0].strip(), ".bin")
    name = f"{task_id}-{len(cache) + 1}{ext}"
    img_dir.mkdir(parents=True, exist_ok=True)
    (img_dir / name).write_bytes(data)
    rel = f"images/{name}"
    cache[url] = rel
    return rel


def nodes_text(
    fetcher: Fetcher,
    nodes: list,
    img_dir: Path,
    cache: dict[str, str],
    task_id: str,
) -> str:
    parts: list[str] = []
    for node in nodes:
        if isinstance(node, NavigableString):
            text = clean(str(node))
            if text:
                parts.append(text)
            continue
        if not isinstance(node, Tag):
            continue
        for img in list(node.find_all("img")):
            src = img.get("src") or ""
            if not src or src.startswith("/images/"):
                img.decompose()
                continue
            local = save_image(fetcher, src, img_dir, cache, task_id)
            alt = clean(img.get("alt") or "рисунок")
            img.replace_with(f" ![{alt}]({local}) " if local else " ")
        text = clean(node.get_text(" ", strip=True))
        if text:
            parts.append(text)
    return "\n\n".join(parts)


def parse_detail(fetcher: Fetcher, task_id: str, img_dir: Path) -> dict | None:
    soup = BeautifulSoup(
        fetcher.get(f"{PROBLEMS}/view_problem_details_new.php?id={task_id}"), "lxml"
    )
    text = " ".join(soup.get_text(" ", strip=True).split())
    if "не найдена" in text:
        return None

    classes_match = re.search(r"Классы?:\s*([\d,\s]+)", text)
    classes = (
        [int(value) for value in re.findall(r"\d+", classes_match.group(1))]
        if classes_match
        else []
    )

    topics_match = re.search(r"Тем[аы]?:\s*(.+?)\s*Сложность:", text)
    topics = (
        [clean(item) for item in re.findall(r"\[([^\]]+)\]", topics_match.group(1))]
        if topics_match
        else []
    )

    difficulty_match = re.search(r"Сложность:\s*(.+?)\s*Классы?:", text)
    difficulty = clean(difficulty_match.group(1)) if difficulty_match else ""

    cache: dict[str, str] = {}
    sections: dict[str, str] = {}
    allowed = {"Условие", "Решение", "Указание", "Ответ"}
    for heading in soup.find_all("h3"):
        title = clean(heading.get_text())
        if title not in allowed:
            continue
        nodes = []
        current = heading.next_sibling
        while current is not None:
            if isinstance(current, Tag) and current.name == "h3":
                break
            nodes.append(current)
            current = current.next_sibling
        body = nodes_text(fetcher, nodes, img_dir, cache, task_id)
        if body:
            sections[title] = body

    if "Условие" not in sections:
        return None
    return {
        "id": task_id,
        "url": f"{PROBLEMS}/view_problem_details_new.php?id={task_id}",
        "classes": classes,
        "topics": topics,
        "difficulty": difficulty,
        "sections": sections,
    }


def problem_markdown(problem: dict) -> str:
    lines = [f"## Задача {problem['id']}", ""]
    if problem["topics"]:
        lines.append("Темы: " + "; ".join(problem["topics"]))
    if problem["classes"]:
        lines.append("Классы: " + ", ".join(str(c) for c in problem["classes"]))
    if problem["difficulty"]:
        lines.append(f"Сложность: {problem['difficulty']}")
    lines += [f"Ссылка: {problem['url']}", ""]
    for title in ("Условие", "Указание", "Решение", "Ответ"):
        body = problem["sections"].get(title)
        if body:
            lines += [f"### {title}", "", body, ""]
    return "\n".join(lines)


def fetch_problems(fetcher: Fetcher, limit: int) -> None:
    print("problems.ru: каталог по темам")
    sections = subject_sections(fetcher)
    if not sections:
        print("  ! не найдены разделы каталога", file=sys.stderr)
        return

    base = OUT / "problems-ru"
    img_dir = base / "images"
    cache: dict[str, dict] = {}
    per_section: list[tuple[str, str, list[str]]] = []
    detail_limit = max(1, min(limit, PAGE_LIMIT - len(sections) - 2))

    for parent, name in sections:
        ids = task_ids(fetcher, parent)
        per_section.append((name, parent, ids))
        print(f"  {name}: {len(ids)} задач в выдаче")

    for name, parent, ids in per_section:
        for task_id in ids:
            if task_id in cache:
                continue
            if len(cache) >= detail_limit:
                break
            problem = parse_detail(fetcher, task_id, img_dir)
            if problem:
                cache[task_id] = problem
        if len(cache) >= detail_limit:
            print(f"  достигнут лимит карточек: {detail_limit}")
            break

    class_counts: dict[int, int] = {}
    for problem in cache.values():
        for grade in problem["classes"]:
            if 5 <= grade <= 11:
                class_counts[grade] = class_counts.get(grade, 0) + 1

    for name, parent, ids in per_section:
        selected = [cache[task_id] for task_id in ids if task_id in cache]
        if not selected:
            continue
        lines = [
            f"# problems.ru: {name}",
            "",
            f"Источник: {PROBLEMS}/view_by_subject_new.php?parent={parent}",
            "",
            "Отбор: классы 5–11, сложность 1–10, первая страница выдачи "
            f"раздела (до 20 задач). Сохранено задач: {len(selected)}. "
            f"Формулы-картинки — в images/.",
            "",
        ]
        lines += [problem_markdown(problem) for problem in selected]
        write(base / f"{slug(name)}.md", "\n".join(lines))

    classes_lines = [
        "# problems.ru: покрытие по классам",
        "",
        "Сколько сохранённых задач помечено каждым классом "
        "(задача может относиться к нескольким классам).",
        "",
        "| Класс | Задач |",
        "|---|---|",
    ]
    for grade in range(5, 12):
        classes_lines.append(f"| {grade} | {class_counts.get(grade, 0)} |")
    classes_lines += [
        "",
        f"Всего карточек: {len(cache)}. Лимит страниц ресурса: {PAGE_LIMIT}.",
    ]
    write(base / "00-klassy.md", "\n".join(classes_lines))
    print(f"  сохранено карточек: {len(cache)}")


# ------------------------------------------------------------------- mathus.ru


def mathus_outline(article: Tag, base_url: str) -> list[str]:
    """Заголовки разделов и ссылки на PDF-листки; таблицы вариантов пропускаем."""
    lines: list[str] = []
    for heading in article.find_all(["h2", "h3"]):
        title = clean(heading.get_text())
        if not title:
            continue
        level = "##" if heading.name == "h2" else "###"
        paragraphs: list[str] = []
        links: list[tuple[str, str]] = []
        current = heading.next_sibling
        while current is not None:
            if isinstance(current, Tag) and current.name in {"h2", "h3"}:
                break
            if isinstance(current, Tag) and current.name != "table":
                text = clean(current.get_text(" ", strip=True))
                if text and current.name == "p":
                    paragraphs.append(text)
                for link in current.find_all("a", href=True):
                    href = link["href"]
                    if href.lower().split("?")[0].endswith(".pdf"):
                        link_text = clean(link.get_text())
                        if link_text:
                            links.append((link_text, urljoin(base_url, href)))
            current = current.next_sibling

        lines += ["", f"{level} {title}", ""]
        lines += paragraphs
        seen: set[tuple[str, str]] = set()
        for link_text, href in links:
            if (link_text, href) in seen:
                continue
            seen.add((link_text, href))
            lines.append(f"- [{link_text}]({href})")
    return lines


def fetch_mathus(fetcher: Fetcher) -> None:
    print("mathus.ru: оглавление")
    url = f"{MATHUS}/math/"
    soup = BeautifulSoup(fetcher.get(url), "lxml")
    article = soup.find("article") or soup
    lines = [
        "# MathUs: оглавление",
        "",
        f"Источник: {url}",
        "",
        "Сайт И. В. Яковлева: программы олимпиадной подготовки и задачники. "
        "Тексты задачников — PDF по ссылкам ниже; в HTML выгружены оглавление "
        "и страницы программ. Таблицы вариантов олимпиад не дублировались.",
    ]
    lines += mathus_outline(article, url)
    write(OUT / "mathus-ru" / "00-oglavlenie.md", "\n".join(lines))

    for grade in range(5, 12):
        page = f"{MATHUS}/z/math{grade}.php"
        soup = BeautifulSoup(fetcher.get(page), "lxml")
        article = soup.find("article") or soup
        body = [
            f"# MathUs: программа олимпиадной подготовки, {grade} класс",
            "",
            f"Источник: {page}",
            "",
            "Разделы программы и PDF-листки с задачами.",
        ]
        body += mathus_outline(article, page)
        write(OUT / "mathus-ru" / f"programma-{grade}-klass.md", "\n".join(body))


# ------------------------------------------------------------------ math.ru/lib


def fetch_math_ru(fetcher: Fetcher) -> None:
    print("math.ru/lib: каталог")
    lines = [
        "# Math.ru: библиотека",
        "",
        f"Источник: {MATH_RU}/lib/",
        "",
        "Каталог книг. Сами книги на сайте — сканы в DjVu/PDF; HTML-текстов "
        "нет, поэтому выгружено только оглавление и описания серий.",
        "",
        "## Серии",
        "",
    ]
    soup = BeautifulSoup(fetcher.get(f"{MATH_RU}/lib/"), "lxml")
    for link in soup.find_all("a", href=True):
        if "/lib/ser/" not in link["href"]:
            continue
        title = clean(link.get_text())
        if title:
            lines.append(f"- [{title}]({urljoin(MATH_RU, link['href'])})")

    lines += ["", "## Категории", ""]
    soup = BeautifulSoup(fetcher.get(f"{MATH_RU}/lib/cat/"), "lxml")
    for link in soup.find_all("a", href=True):
        if re.search(r"/lib/cat/[\w-]+$", link["href"]):
            title = clean(link.get_text())
            if title:
                lines.append(f"- [{title}]({urljoin(MATH_RU, link['href'])})")

    lines += ["", "## Книги на первой странице каталога", ""]
    seen: set[str] = set()
    for link in soup.find_all("a", href=True):
        href = link["href"]
        if "/lib/book/" not in href or href in seen:
            continue
        seen.add(href)
        title = clean(link.get_text())
        if not title:
            continue
        container = link.find_parent(["li", "tr", "div", "p"])
        note = clean(container.get_text(" ", strip=True)) if container else title
        note = re.sub(r"(\s+-\s*)+$", "", note)
        lines.append(f"- [{title}]({urljoin(MATH_RU, href)}) — {note[:200]}")
    write(OUT / "math-ru-lib" / "00-katalog.md", "\n".join(lines))


# ----------------------------------------------------------------------- main


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--limit",
        type=int,
        default=PAGE_LIMIT - 10,
        help="сколько карточек problems.ru скачивать (по умолчанию 290)",
    )
    args = parser.parse_args()

    fetcher = Fetcher()
    probe(fetcher)

    for name, action in (
        ("mathus.ru", fetch_mathus),
        ("problems.ru", lambda f: fetch_problems(f, args.limit)),
        ("math.ru/lib", fetch_math_ru),
    ):
        try:
            action(fetcher)
        except Exception as exc:  # один источник не должен ронять выгрузку
            print(f"! {name}: {exc}", file=sys.stderr)

    print(f"готово, запросов: {fetcher.count}")


if __name__ == "__main__":
    main()
