"""Выгрузка дополнительных zero-GPU источников по математике 5-11.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/extra_sources.py
    .venv/Scripts/python.exe scripts/library/extra_sources.py --sources problems --limit 500 --per-section 80 --resume
    .venv/Scripts/python.exe scripts/library/extra_sources.py --sources ptlab,vasmirnov --resume

Источники:
- problems: problems.ru (постраничный round-robin обход всех разделов, MathJax + JSONL + Markdown)
- ptlab: ptlab.mccme.ru/vertical (вероятность и статистика 7-10, PDF + PyMuPDF -> Markdown + index.jsonl)
- vasmirnov: vasmirnov.ru (дидактические материалы по геометрии 7-11 в DOCX + OMML -> LaTeX + index.jsonl)
- mathus: mathus.ru (программы 5-11 класса и оглавление)
- mathru: math.ru/lib (каталог книг)
- umschool: umschool.net/library/matematika/ (конспекты с формулами LaTeX/KaTeX -> library/10-umschool/)
- yaklass: yaklass.ru (теория и упражнения 5-11 кл. с MathML/MathJax -> LaTeX в library/11-yaklass/)

library/ в .gitignore: это локальная копия чужих материалов.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import time
from collections import Counter, deque
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from pathlib import Path
from urllib.parse import unquote, urljoin, urlparse

import requests
from bs4 import BeautifulSoup, NavigableString, Tag

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

from docx_omml import extract_docx_to_markdown
from fetch import (
    ROOT,
    CaptchaOrWafError,
    clean,
    detect_captcha_or_waf,
    resolve_library_dir,
    slug,
)

OUT = resolve_library_dir() / "00-programma-i-karta-tem"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9"}

IMAGE_LIMIT = 25
PROBLEMS = "https://problems.ru"
PROBLEMS_CATALOG = f"{PROBLEMS}/view_by_subject_new.php?parent=1302"
PTLAB_URL = "https://ptlab.mccme.ru/vertical"
MATHUS = "https://mathus.ru"
MATH_RU = "https://math.ru"

VASMIRNOV_FILES: list[tuple[str, str, list[int]]] = [
    ("Didakt7.docx", "https://vasmirnov.ru/Didakt7/Didakt7.docx", [7]),
    ("Didakt8.docx", "https://vasmirnov.ru/Didakt8/Didakt8.docx", [8]),
    ("Didakt9.docx", "https://vasmirnov.ru/Didakt9/Didakt9.docx", [9]),
    ("Did_10-11.docx", "https://vasmirnov.ru/Did_10-11.docx", [10, 11]),
]

ALL_SOURCES = ("problems", "ptlab", "vasmirnov", "mathus", "mathru", "umschool", "yaklass")

UMSCHOOL_BASE = "https://umschool.net"
UMSCHOOL_INDEX = f"{UMSCHOOL_BASE}/library/matematika/"

YAKLASS_BASE = "https://www.yaklass.ru"
YAKLASS_SUBJECTS: dict[str, dict] = {
    "veroyatnost-i-statistika": {
        "path": "/p/veroyatnost-i-statistika",
        "label": "Вероятность и статистика",
        "default_grade": None,
    },
    "geometria": {
        "path": "/p/geometria",
        "label": "Геометрия",
        "default_grade": None,
    },
    "ege-matematika": {
        "path": "/p/ege/matematika",
        "label": "ЕГЭ Математика",
        "default_grade": 11,
    },
    "algebra": {
        "path": "/p/algebra",
        "label": "Алгебра",
        "default_grade": None,
    },
    "matematika": {
        "path": "/p/matematika",
        "label": "Математика",
        "default_grade": None,
    },
}
YAKLASS_THIN_SUBJECTS = ("veroyatnost-i-statistika", "geometria", "ege-matematika")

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
    """Потокобезопасная сессия с паузой между запросами, общим 429-cooldown и повторами."""

    def __init__(self, delay: float = 0.3) -> None:
        self.delay = delay
        self.count = 0
        self._lock = threading.Lock()
        self._local = threading.local()
        self._cooldown_until: float = 0.0
        self._sessions: list[requests.Session] = []
        self.session = self._create_session()
        self._local.session = self.session
        self._local.count = 0

    def _create_session(self) -> requests.Session:
        session = requests.Session()
        session.headers.update(HEADERS)
        with self._lock:
            self._sessions.append(session)
        return session

    def _get_session(self) -> requests.Session:
        session = getattr(self._local, "session", None)
        if session is None:
            session = self._create_session()
            self._local.session = session
            self._local.count = 0
        return session

    def _wait_cooldown(self) -> None:
        seen_until = 0.0
        while True:
            with self._lock:
                until = self._cooldown_until
            if until <= seen_until:
                return
            remaining = until - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(remaining)
            seen_until = until

    def _set_cooldown(self, seconds: float) -> None:
        deadline = time.monotonic() + max(0.0, seconds)
        with self._lock:
            if deadline > self._cooldown_until:
                self._cooldown_until = deadline

    def close(self) -> None:
        with self._lock:
            sessions = list(self._sessions)
            self._sessions.clear()
        for session in sessions:
            try:
                session.close()
            except Exception:
                pass

    def request(
        self,
        url: str,
        *,
        method: str = "GET",
        data: dict | None = None,
        tries: int = 4,
        pause: bool = True,
        timeout: int = 45,
    ) -> requests.Response:
        session = self._get_session()
        last: Exception | None = None
        for attempt in range(tries):
            try:
                self._wait_cooldown()
                thread_count = getattr(self._local, "count", 0)
                if pause and (thread_count or attempt):
                    time.sleep(self.delay)
                self._wait_cooldown()
                response = session.request(
                    method, url, data=data, timeout=timeout, allow_redirects=True
                )
                self._local.count = thread_count + 1
                with self._lock:
                    self.count += 1
                if response.status_code == 429:
                    wait_sec = 20.0
                    retry_after = response.headers.get("Retry-After")
                    if retry_after:
                        try:
                            wait_sec = max(wait_sec, float(retry_after))
                        except ValueError:
                            pass
                    last = RuntimeError(f"HTTP 429 ({wait_sec:.0f}s)")
                    self._set_cooldown(wait_sec)
                    print(f"  429 {url}: пауза {wait_sec:.0f} с", file=sys.stderr, flush=True)
                    if attempt + 1 < tries:
                        self._wait_cooldown()
                    continue
                if response.status_code in (500, 502, 503, 504) and attempt + 1 < tries:
                    last = RuntimeError(f"HTTP {response.status_code}")
                    time.sleep(2 * (attempt + 1))
                    continue
                return response
            except Exception as exc:  # сеть, таймаут
                last = exc
                if attempt + 1 < tries:
                    time.sleep(2 * (attempt + 1))
        raise RuntimeError(f"не удалось получить {url}: {last}")

    def get(self, url: str, **kwargs) -> str:
        response = self.request(url, **kwargs)
        html = decode(response)
        gate_reason = detect_captcha_or_waf(
            html, status_code=response.status_code, url=response.url or url
        )
        if gate_reason:
            raise CaptchaOrWafError(gate_reason)
        response.raise_for_status()
        return html

    def get_bytes(self, url: str, *, tries: int = 2, timeout: int = 45) -> tuple[bytes, str]:
        response = self.request(url, tries=tries, timeout=timeout)
        response.raise_for_status()
        return response.content, response.headers.get("content-type", "")


def _display_path(path: Path, lib_dir: Path | None = None) -> str:
    for root in (lib_dir, ROOT):
        if root is None:
            continue
        try:
            return str(path.relative_to(root))
        except ValueError:
            continue
    return str(path)


def _rel_posix(path: Path, lib_dir: Path) -> str:
    try:
        return path.relative_to(lib_dir).as_posix()
    except ValueError:
        return path.as_posix()


def write(path: Path, text: str, lib_dir: Path | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")
    print(f"  -> {_display_path(path, lib_dir)}")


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


def parse_problems_sections(html: str) -> list[tuple[str, str]]:
    soup = BeautifulSoup(html, "lxml")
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


def subject_sections(fetcher: Fetcher) -> list[tuple[str, str]]:
    return parse_problems_sections(fetcher.get(PROBLEMS_CATALOG))


def parse_problems_list_ids(html: str) -> list[str]:
    soup = BeautifulSoup(html, "lxml")
    ids: list[str] = []
    for link in soup.find_all("a", href=True):
        match = re.search(r"view_problem_details_new\.php\?id=(\d+)", link["href"])
        if match and match.group(1) not in ids:
            ids.append(match.group(1))
    return ids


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
        tries=5,
    )
    response.raise_for_status()
    return parse_problems_list_ids(decode(response))


def save_image(
    fetcher: Fetcher,
    src: str,
    img_dir: Path,
    cache: dict[str, str],
    task_id: str,
    *,
    lock: threading.Lock | None = None,
) -> str:
    url = urljoin(f"{PROBLEMS}/", src)
    if lock is not None:
        with lock:
            if url in cache:
                return cache[url]
            if len(cache) >= IMAGE_LIMIT:
                return ""
    else:
        if url in cache:
            return cache[url]
        if len(cache) >= IMAGE_LIMIT:
            return ""
    try:
        data, ctype = fetcher.get_bytes(url, tries=1, timeout=20)
    except Exception as exc:
        print(f"  [warn] картинка {url}: {exc}", file=sys.stderr, flush=True)
        if lock is not None:
            with lock:
                cache.setdefault(url, "")
        else:
            cache[url] = ""
        return ""
    ext = IMG_EXT.get(ctype.split(";")[0].strip(), ".bin")
    img_dir.mkdir(parents=True, exist_ok=True)
    if lock is not None:
        with lock:
            if url in cache:
                return cache[url]
            if len(cache) >= IMAGE_LIMIT:
                return ""
            name = f"{task_id}-{len(cache) + 1}{ext}"
            (img_dir / name).write_bytes(data)
            rel = f"images/{name}"
            cache[url] = rel
            return rel
    name = f"{task_id}-{len(cache) + 1}{ext}"
    (img_dir / name).write_bytes(data)
    rel = f"images/{name}"
    cache[url] = rel
    return rel


def _is_problems_figure_img(img: Tag) -> bool:
    src = (img.get("src") or "").strip()
    if not src:
        return False
    return not src.startswith("/images/")


def _render_problems_nodes(
    nodes: list,
    *,
    fetcher: Fetcher | None = None,
    img_dir: Path | None = None,
    img_cache: dict[str, str] | None = None,
    task_id: str = "",
    download_images: bool = False,
) -> tuple[str, bool]:
    """Извлекает текст раздела problems.ru, сохраняя MathJax $...$ / \\(...\\) и выявляя рисунки."""
    has_figure = False
    chunks: list[str] = []

    def walk(node) -> None:
        nonlocal has_figure
        if isinstance(node, NavigableString):
            chunks.append(str(node))
            return
        if not isinstance(node, Tag):
            return
        name = (node.name or "").lower()
        if name == "script":
            stype = (node.get("type") or "").lower()
            if "math/tex" in stype:
                tex = (node.string or node.get_text() or "").strip()
                if tex:
                    if "display" in stype:
                        chunks.append(f"$${tex}$$")
                    else:
                        chunks.append(f"${tex}$")
            return
        if name in ("style", "noscript", "form"):
            return
        if name == "img":
            src = (node.get("src") or "").strip()
            if _is_problems_figure_img(node):
                has_figure = True
                if download_images and fetcher is not None and img_dir is not None and img_cache is not None:
                    local = save_image(fetcher, src, img_dir, img_cache, task_id)
                    if local:
                        alt = clean(node.get("alt") or "рисунок")
                        chunks.append(f" ![{alt}]({local}) ")
            return
        if name == "br":
            chunks.append("\n")
            return
        if name in ("p", "div", "tr", "li"):
            chunks.append("\n")
            for child in node.children:
                walk(child)
            chunks.append("\n")
            return
        if name == "td" or name == "th":
            for child in node.children:
                walk(child)
            chunks.append(" ")
            return
        if name == "sup":
            inner = clean(node.get_text())
            if inner:
                chunks.append(f"^{{{inner}}}" if len(inner) > 1 else f"^{inner}")
            return
        if name == "sub":
            inner = clean(node.get_text())
            if inner:
                chunks.append(f"_{{{inner}}}" if len(inner) > 1 else f"_{inner}")
            return
        for child in node.children:
            walk(child)

    for item in nodes:
        walk(item)

    raw = "".join(chunks)
    raw = raw.replace("\u00a0", " ").replace("\u2009", " ").replace("\u202f", " ").replace("\u00ad", "")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.splitlines()]
    # Сохраняем абзацы, убирая лишние пустые строки.
    out_lines: list[str] = []
    blank = False
    for line in lines:
        if not line:
            if out_lines and not blank:
                out_lines.append("")
                blank = True
        else:
            out_lines.append(line)
            blank = False
    text = "\n".join(out_lines).strip()
    # HTML-дроби вида <sup>1</sup>/<sub>256</sub> -> 1/256
    text = re.sub(r"\^\{?([A-Za-z0-9]+)\}?\s*[/⁄]\s*_\{?([A-Za-z0-9]+)\}?", r"\1/\2", text)
    return text, has_figure


def _parse_difficulty_raw(raw: str) -> int | None:
    if not raw:
        return None
    m = re.search(r"\d+", raw)
    return int(m.group(0)) if m else None


def parse_problems_detail_html(
    html: str,
    task_id: str,
    *,
    section: str = "",
    fetcher: Fetcher | None = None,
    img_dir: Path | None = None,
    download_images: bool = False,
) -> dict | None:
    """Парсит HTML карточки problems.ru в структурированный словарь JSONL-схемы."""
    soup = BeautifulSoup(html, "lxml")
    full_text = " ".join(soup.get_text(" ", strip=True).split())
    if "не найдена" in full_text.lower() and "Условие" not in full_text:
        return None

    classes_match = re.search(r"Классы?:\s*([\d,\s]+)", full_text)
    grades = (
        [int(value) for value in re.findall(r"\d+", classes_match.group(1))]
        if classes_match
        else []
    )

    topics_match = re.search(r"Тем[аы]?:\s*(.+?)\s*Сложность:", full_text)
    topics = (
        [clean(item) for item in re.findall(r"\[([^\]]+)\]", topics_match.group(1))]
        if topics_match
        else []
    )

    difficulty_match = re.search(r"Сложность:\s*(.+?)\s*Классы?:", full_text)
    difficulty_str = clean(difficulty_match.group(1)) if difficulty_match else ""
    difficulty_raw = _parse_difficulty_raw(difficulty_str)

    img_cache: dict[str, str] = {}
    sections: dict[str, str] = {}
    has_figure = False
    allowed = {"Условие", "Решение", "Указание", "Подсказка", "Ответ"}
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
        body, section_has_fig = _render_problems_nodes(
            nodes,
            fetcher=fetcher,
            img_dir=img_dir,
            img_cache=img_cache,
            task_id=task_id,
            download_images=download_images,
        )
        if title == "Условие" and section_has_fig:
            has_figure = True
        if body:
            if title in ("Подсказка", "Указание"):
                prev = sections.get("Подсказка", "")
                sections["Подсказка"] = f"{prev}\n\n{body}".strip() if prev else body
            else:
                sections[title] = body

    prompt = sections.get("Условие", "").strip()
    if not prompt:
        return None

    return {
        "source": "problems_ru",
        "problem_id": str(task_id),
        "url": f"{PROBLEMS}/view_problem_details_new.php?id={task_id}",
        "section": section,
        "topics": topics,
        "grades": grades,
        "difficulty_raw": difficulty_raw,
        "prompt": prompt,
        "hint": sections.get("Подсказка", ""),
        "solution": sections.get("Решение", ""),
        "answer": sections.get("Ответ", ""),
        "has_figure": has_figure,
    }


def parse_detail(
    fetcher: Fetcher,
    task_id: str,
    img_dir: Path,
    *,
    section: str = "",
    download_images: bool = False,
) -> dict | None:
    html = fetcher.get(f"{PROBLEMS}/view_problem_details_new.php?id={task_id}")
    return parse_problems_detail_html(
        html,
        task_id,
        section=section,
        fetcher=fetcher,
        img_dir=img_dir,
        download_images=download_images,
    )


def problem_markdown(problem: dict) -> str:
    lines = [f"## Задача {problem['problem_id']}", ""]
    if problem.get("topics"):
        lines.append("Темы: " + "; ".join(problem["topics"]))
    if problem.get("grades"):
        lines.append("Классы: " + ", ".join(str(c) for c in problem["grades"]))
    if problem.get("difficulty_raw") is not None:
        lines.append(f"Сложность: {problem['difficulty_raw']}")
    lines += [f"Ссылка: {problem['url']}", ""]
    for heading, key in (
        ("Условие", "prompt"),
        ("Подсказка", "hint"),
        ("Решение", "solution"),
        ("Ответ", "answer"),
    ):
        body = problem.get(key)
        if body:
            lines += [f"### {heading}", "", body, ""]
    return "\n".join(lines)


def _load_problems_jsonl(path: Path) -> dict[str, dict]:
    records: dict[str, dict] = {}
    if not path.exists():
        return records
    with path.open("r", encoding="utf-8") as fp:
        for line in fp:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            pid = str(obj.get("problem_id") or "")
            if pid and pid not in records:
                records[pid] = obj
    return records


def fetch_problems(
    fetcher: Fetcher,
    limit: int = 1000,
    *,
    lib_dir: Path | None = None,
    per_section: int = 100,
    resume: bool = False,
    download_images: bool = False,
    concurrency: int = 1,
) -> dict[str, int]:
    workers = max(1, int(concurrency))
    root_lib = lib_dir or resolve_library_dir()
    base = root_lib / "00-programma-i-karta-tem" / "problems-ru"
    base.mkdir(parents=True, exist_ok=True)
    img_dir = base / "images"
    jsonl_path = base / "problems.jsonl"

    print(f"problems.ru: каталог по темам (concurrency={workers})", flush=True)
    sections = subject_sections(fetcher)
    if not sections:
        print("  [warn] не найдены разделы каталога", file=sys.stderr, flush=True)
        return {"added": 0, "total": 0}

    records_by_id: dict[str, dict] = {}
    section_counts: Counter[str] = Counter()
    if resume and jsonl_path.exists():
        records_by_id = _load_problems_jsonl(jsonl_path)
        for rec in records_by_id.values():
            sec = rec.get("section") or ""
            if sec:
                section_counts[sec] += 1
        # Атомарно перезаписываем чистый дедуплицированный JSONL перед дозаписью.
        tmp_jsonl = base / "problems.jsonl.tmp"
        with tmp_jsonl.open("w", encoding="utf-8") as fp_clean:
            for rec in records_by_id.values():
                fp_clean.write(json.dumps(rec, ensure_ascii=False) + "\n")
        tmp_jsonl.replace(jsonl_path)
        print(f"  resume: загружено {len(records_by_id)} существующих карточек", flush=True)

    state = [
        {
            "parent": parent,
            "name": name,
            "start": 0,
            "queue": deque(),
            "seen_ids": set(),
            "exhausted": False,
        }
        for parent, name in sections
    ]

    state_lock = threading.Lock()
    claimed_ids: set[str] = set(records_by_id.keys())
    section_inflight: Counter[str] = Counter()
    total_inflight = 0
    added = 0
    started_at = time.monotonic()

    def _next_candidate(rr_start: int) -> tuple[str, str, int] | None:
        nonlocal total_inflight
        n = len(state)
        with state_lock:
            ordered = sorted(
                range(n),
                key=lambda i: (
                    section_counts[state[i]["name"]] + section_inflight[state[i]["name"]],
                    (i - rr_start) % n,
                ),
            )
        for idx in ordered:
            st = state[idx]
            sec_name = st["name"]
            if st["exhausted"]:
                continue
            with state_lock:
                if section_counts[sec_name] + section_inflight[sec_name] >= per_section:
                    continue

            while not st["exhausted"]:
                if not st["queue"]:
                    try:
                        page_ids = task_ids(fetcher, st["parent"], start=st["start"])
                    except Exception as exc:
                        print(
                            f"  [warn] problems.ru раздел {sec_name} start={st['start']}: {exc}",
                            file=sys.stderr,
                            flush=True,
                        )
                        st["exhausted"] = True
                        break
                    new_page_ids = [pid for pid in page_ids if pid not in st["seen_ids"]]
                    if not new_page_ids:
                        st["exhausted"] = True
                        break
                    st["seen_ids"].update(new_page_ids)
                    st["start"] += max(20, len(page_ids))
                    with state_lock:
                        fresh = [pid for pid in new_page_ids if pid not in claimed_ids]
                    st["queue"].extend(fresh)
                    if not st["queue"]:
                        continue

                pid = st["queue"].popleft()
                with state_lock:
                    if pid in claimed_ids or pid in records_by_id:
                        continue
                    if len(records_by_id) + total_inflight >= limit:
                        st["queue"].appendleft(pid)
                        return None
                    if section_counts[sec_name] + section_inflight[sec_name] >= per_section:
                        st["queue"].appendleft(pid)
                        break
                    claimed_ids.add(pid)
                    section_inflight[sec_name] += 1
                    total_inflight += 1
                return pid, sec_name, (idx + 1) % n
        return None

    mode = "a" if (resume and jsonl_path.exists()) else "w"
    with jsonl_path.open(mode, encoding="utf-8") as fp:
        def _worker(pid: str, sec_name: str) -> bool:
            nonlocal total_inflight, added
            rec = None
            try:
                rec = parse_detail(
                    fetcher,
                    pid,
                    img_dir,
                    section=sec_name,
                    download_images=download_images,
                )
            except Exception as exc:
                print(f"  [warn] problems.ru задача {pid}: {exc}", file=sys.stderr, flush=True)
            with state_lock:
                section_inflight[sec_name] -= 1
                total_inflight -= 1
                if rec is not None and pid not in records_by_id:
                    records_by_id[pid] = rec
                    section_counts[sec_name] += 1
                    fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    fp.flush()
                    added += 1
                    if added % 50 == 0:
                        elapsed = max(0.001, time.monotonic() - started_at)
                        rate = added / elapsed
                        print(
                            f"  problems.ru: собрано {len(records_by_id)}/{limit} "
                            f"(+{added}, {rate:.2f}/с)",
                            flush=True,
                        )
                    return True
                return False

        rr_index = 0
        in_flight: dict[Future[bool], tuple[str, str]] = {}

        with ThreadPoolExecutor(max_workers=workers) as executor:
            while True:
                while len(in_flight) < workers:
                    with state_lock:
                        if len(records_by_id) + total_inflight >= limit:
                            break
                    candidate = _next_candidate(rr_index)
                    if candidate is None:
                        break
                    pid, sec_name, rr_index = candidate
                    fut = executor.submit(_worker, pid, sec_name)
                    in_flight[fut] = (pid, sec_name)

                if not in_flight:
                    break

                done_futs, _ = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                for fut in done_futs:
                    in_flight.pop(fut, None)
                    try:
                        fut.result()
                    except Exception as exc:
                        print(f"  [warn] problems.ru worker: {exc}", file=sys.stderr, flush=True)

    # Пересобираем Markdown по разделам и сводку по классам из всех сохранённых записей.
    by_section: dict[str, list[dict]] = {name: [] for _, name in sections}
    parent_by_name = {name: parent for parent, name in sections}
    class_counts: dict[int, int] = {}

    for rec in records_by_id.values():
        sec = rec.get("section") or ""
        by_section.setdefault(sec, []).append(rec)
        for grade in rec.get("grades") or []:
            if 5 <= grade <= 11:
                class_counts[grade] = class_counts.get(grade, 0) + 1

    for sec_name, items in by_section.items():
        if not sec_name or not items:
            continue
        parent = parent_by_name.get(sec_name, "1302")
        lines = [
            f"# problems.ru: {sec_name}",
            "",
            f"Источник: {PROBLEMS}/view_by_subject_new.php?parent={parent}",
            "",
            f"Отбор: классы 5–11, сложность 1–10. Сохранено задач: {len(items)}.",
            "",
        ]
        lines += [problem_markdown(rec) for rec in items]
        write(base / f"{slug(sec_name)}.md", "\n".join(lines), root_lib)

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
        f"Всего карточек в JSONL: {len(records_by_id)}.",
    ]
    write(base / "00-klassy.md", "\n".join(classes_lines), root_lib)
    print(f"problems.ru: добавлено={added}, всего в JSONL={len(records_by_id)}")
    return {"added": added, "total": len(records_by_id)}


# ---------------------------------------------------------------- ptlab.mccme.ru


def _infer_ptlab_grade(context_text: str, filename: str, link_text: str) -> int | None:
    haystack = f"{context_text} {link_text}"
    m = re.search(r"(?:уроки|блоки|программы)\s*(7|8|9|10)\s*класс", haystack, re.I)
    if m:
        return int(m.group(1))
    m_fn = re.match(r"^(7|8|9|10)[_-]", filename)
    if m_fn:
        return int(m_fn.group(1))
    m_fn2 = re.search(r"_(7|8|9|10)_kl", filename, re.I)
    if m_fn2:
        return int(m_fn2.group(1))
    return None


def parse_ptlab_links(html: str, base_url: str = PTLAB_URL) -> list[dict]:
    """Собирает все PDF-ссылки со страницы ptlab.mccme.ru/vertical с определением класса и заголовка."""
    soup = BeautifulSoup(html, "lxml")
    content = soup.select_one(".node .content, #content, main") or soup

    items: list[dict] = []
    seen_urls: set[str] = set()
    current_grade: int | None = None
    current_kind = "Урок"

    for el in content.find_all(["h1", "h2", "h3", "h4", "p", "li", "tr"]):
        block_text = clean(el.get_text(" "))
        m_ctx = re.search(r"(Уроки|Блоки)\s+(7|8|9|10)\s+класс", block_text, re.I)
        if m_ctx:
            current_kind = "Блок" if m_ctx.group(1).lower().startswith("блок") else "Урок"
            current_grade = int(m_ctx.group(2))

        for link in el.find_all("a", href=True):
            href = (link.get("href") or "").strip()
            if ".pdf" not in href.lower().split("?")[0]:
                continue
            full_url = urljoin(base_url, href)
            if full_url in seen_urls:
                continue
            seen_urls.add(full_url)

            parsed_path = unquote(urlparse(full_url).path)
            filename = Path(parsed_path).name or "document.pdf"
            raw_text = clean(link.get_text(" "))
            grade = _infer_ptlab_grade(block_text, filename, raw_text)
            if grade is None and current_grade is not None:
                # Числовые ссылки ("52", "53", ...) на следующей строке наследуют текущий класс.
                if re.fullmatch(r"\d+[а-яa-z]*", raw_text, re.I) or filename.startswith(f"{current_grade}_"):
                    grade = current_grade

            if re.fullmatch(r"\d+[а-яa-z]*", raw_text, re.I) and grade is not None:
                title = f"{current_kind} {raw_text} ({grade} класс)"
            elif raw_text:
                title = raw_text
            else:
                title = Path(filename).stem

            items.append(
                {
                    "filename": filename,
                    "url": full_url,
                    "grade": grade,
                    "title": title,
                }
            )
    return items


def _extract_pdf_text_fitz(pdf_path: Path) -> tuple[str, int]:
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz

    with fitz.open(str(pdf_path)) as doc:
        pages = len(doc)
        parts: list[str] = []
        for page in doc:
            txt = page.get_text("text") or ""
            txt = txt.replace("\r\n", "\n").replace("\r", "\n").replace("\u00ad", "")
            txt = txt.replace("\u00a0", " ").replace("\u2009", " ").replace("\u202f", " ")
            txt = re.sub(r"[ \t]+\n", "\n", txt)
            txt = txt.strip()
            if txt:
                parts.append(txt)
    full = "\n\n".join(parts)
    full = re.sub(r"\n{3,}", "\n\n", full).strip()
    return full, pages


def fetch_ptlab(
    fetcher: Fetcher,
    *,
    lib_dir: Path | None = None,
    resume: bool = False,
) -> dict[str, int]:
    root_lib = lib_dir or resolve_library_dir()
    base = root_lib / "08-veroyatnost-i-statistika" / "ptlab-vertical"
    pdfs_dir = base / "pdfs"
    md_dir = base / "md"
    pdfs_dir.mkdir(parents=True, exist_ok=True)
    md_dir.mkdir(parents=True, exist_ok=True)
    index_path = base / "index.jsonl"

    print(f"ptlab: {PTLAB_URL}")
    links = parse_ptlab_links(fetcher.get(PTLAB_URL), PTLAB_URL)
    print(f"  найдено PDF-ссылок: {len(links)}")

    used_names: set[str] = set()
    records: list[dict] = []
    downloaded = 0
    extracted = 0
    failed = 0

    with index_path.open("w", encoding="utf-8") as fp:
        for item in links:
            raw_name = item["filename"]
            safe_name = re.sub(r'[<>:"/\\|?*]+', "_", raw_name)
            stem = Path(safe_name).stem
            suffix = Path(safe_name).suffix or ".pdf"
            candidate = f"{stem}{suffix}"
            counter = 2
            while candidate.lower() in used_names:
                candidate = f"{stem}_{counter}{suffix}"
                counter += 1
            used_names.add(candidate.lower())

            pdf_path = pdfs_dir / candidate
            md_path = md_dir / f"{Path(candidate).stem}.md"

            if not (resume and pdf_path.exists() and pdf_path.stat().st_size > 0):
                try:
                    data, _ = fetcher.get_bytes(item["url"], tries=3, timeout=60)
                    pdf_path.write_bytes(data)
                    downloaded += 1
                except Exception as exc:
                    print(f"  [warn] ptlab download {item['url']}: {exc}", file=sys.stderr)
                    failed += 1
                    continue

            try:
                text, pages = _extract_pdf_text_fitz(pdf_path)
            except Exception as exc:
                print(f"  [warn] ptlab fitz {candidate}: {exc}", file=sys.stderr)
                failed += 1
                continue

            md_body = f"# {item['title']}\n\nИсточник: {item['url']}\n\n{text}\n"
            md_path.write_text(md_body, encoding="utf-8")
            extracted += 1

            rec = {
                "source": "ptlab_vertical",
                "filename": candidate,
                "url": item["url"],
                "grade": item["grade"],
                "title": item["title"],
                "md_path": _rel_posix(md_path, root_lib),
                "pages": pages,
                "chars": len(text),
            }
            records.append(rec)
            fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
            fp.flush()

    print(
        f"ptlab: ссылок={len(links)}, скачано={downloaded}, извлечено={extracted}, ошибок={failed}"
    )
    return {"links": len(links), "downloaded": downloaded, "extracted": extracted, "failed": failed}


# ---------------------------------------------------------------- vasmirnov.ru


def fetch_vasmirnov(
    fetcher: Fetcher,
    *,
    lib_dir: Path | None = None,
    resume: bool = False,
) -> dict[str, int]:
    root_lib = lib_dir or resolve_library_dir()
    base = root_lib / "07-geometriya" / "smirnov-didakt"
    docx_dir = base / "docx"
    md_dir = base / "md"
    docx_dir.mkdir(parents=True, exist_ok=True)
    md_dir.mkdir(parents=True, exist_ok=True)
    index_path = base / "index.jsonl"

    print("vasmirnov: дидактические материалы по геометрии (DOCX + OMML)")
    downloaded = 0
    total_paragraphs = 0
    total_omath = 0
    processed = 0

    with index_path.open("w", encoding="utf-8") as fp:
        for filename, url, grades in VASMIRNOV_FILES:
            docx_path = docx_dir / filename
            if not (resume and docx_path.exists() and docx_path.stat().st_size > 0):
                data, _ = fetcher.get_bytes(url, tries=3, timeout=60)
                docx_path.write_bytes(data)
                downloaded += 1

            markdown, stats = extract_docx_to_markdown(docx_path)
            grades_label = "–".join(str(g) for g in grades)
            md_path = md_dir / f"{Path(filename).stem}.md"
            header = (
                f"# В. А. Смирнов: дидактические материалы по геометрии ({grades_label} класс)\n\n"
                f"Источник: {url}\n\n"
            )
            write(md_path, header + markdown, root_lib)

            rec = {
                "source": "vasmirnov_didakt",
                "filename": filename,
                "url": url,
                "grades": grades,
                "subject": "Геометрия",
                "md_path": _rel_posix(md_path, root_lib),
                "paragraphs": stats["paragraphs"],
                "omath_count": stats["omath_count"],
            }
            fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
            fp.flush()

            processed += 1
            total_paragraphs += stats["paragraphs"]
            total_omath += stats["omath_count"]
            print(
                f"  {filename}: абзацев={stats['paragraphs']}, формул OMML={stats['omath_count']}"
            )

    return {
        "files": processed,
        "downloaded": downloaded,
        "paragraphs": total_paragraphs,
        "omath_count": total_omath,
    }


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


def fetch_mathus(fetcher: Fetcher, *, lib_dir: Path | None = None) -> None:
    root_lib = lib_dir or resolve_library_dir()
    out_dir = root_lib / "00-programma-i-karta-tem"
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
    write(out_dir / "mathus-ru" / "00-oglavlenie.md", "\n".join(lines), root_lib)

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
        write(out_dir / "mathus-ru" / f"programma-{grade}-klass.md", "\n".join(body), root_lib)


# ------------------------------------------------------------------ math.ru/lib


def fetch_math_ru(fetcher: Fetcher, *, lib_dir: Path | None = None) -> None:
    root_lib = lib_dir or resolve_library_dir()
    out_dir = root_lib / "00-programma-i-karta-tem"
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
    write(out_dir / "math-ru-lib" / "00-katalog.md", "\n".join(lines), root_lib)


# ---------------------------------------------- MathML / MathJax / KaTeX -> TeX

_MATHML_OPERATORS: dict[str, str] = {
    "\u2212": "-",
    "\u2013": "-",
    "\u2014": "-",
    "\u22c5": r"\cdot",
    "\u00b7": r"\cdot",
    "\u00d7": r"\times",
    "\u00f7": r"\div",
    "\u2264": r"\le",
    "\u2265": r"\ge",
    "\u2260": r"\ne",
    "\u00b1": r"\pm",
    "\u2213": r"\mp",
    "\u2248": r"\approx",
    "\u2261": r"\equiv",
    "\u221e": r"\infty",
    "\u2220": r"\angle",
    "\u00b0": r"^\circ",
    "\u25b3": r"\triangle",
    "\u2206": r"\Delta",
    "\u22a5": r"\perp",
    "\u2225": r"\parallel",
    "\u2208": r"\in",
    "\u2209": r"\notin",
    "\u2282": r"\subset",
    "\u2286": r"\subseteq",
    "\u222a": r"\cup",
    "\u2229": r"\cap",
    "\u2205": r"\varnothing",
    "\u2192": r"\to",
    "\u21d2": r"\Rightarrow",
    "\u21d4": r"\Leftrightarrow",
    "\u2200": r"\forall",
    "\u2203": r"\exists",
    "\u2211": r"\sum",
    "\u220f": r"\prod",
    "\u222b": r"\int",
    "\u2026": r"\dots",
    "\u22ef": r"\cdots",
    "\u2032": "'",
    "\u2033": "''",
    "\u223c": r"\sim",
    "\u2245": r"\cong",
    "\u221d": r"\propto",
    "{": r"\{",
    "}": r"\}",
}

_MATHML_GREEK: dict[str, str] = {
    "α": r"\alpha",
    "β": r"\beta",
    "γ": r"\gamma",
    "δ": r"\delta",
    "ε": r"\varepsilon",
    "ϵ": r"\epsilon",
    "ζ": r"\zeta",
    "η": r"\eta",
    "θ": r"\theta",
    "ι": r"\iota",
    "κ": r"\kappa",
    "λ": r"\lambda",
    "μ": r"\mu",
    "ν": r"\nu",
    "ξ": r"\xi",
    "π": r"\pi",
    "ρ": r"\rho",
    "σ": r"\sigma",
    "τ": r"\tau",
    "υ": r"\upsilon",
    "φ": r"\varphi",
    "ϕ": r"\phi",
    "χ": r"\chi",
    "ψ": r"\psi",
    "ω": r"\omega",
    "Γ": r"\Gamma",
    "Δ": r"\Delta",
    "Θ": r"\Theta",
    "Λ": r"\Lambda",
    "Ξ": r"\Xi",
    "Π": r"\Pi",
    "Σ": r"\Sigma",
    "Φ": r"\Phi",
    "Ψ": r"\Psi",
    "Ω": r"\Omega",
}

_MATHML_FUNCS: dict[str, str] = {
    "sin": r"\sin",
    "cos": r"\cos",
    "tan": r"\tan",
    "cot": r"\cot",
    "sec": r"\sec",
    "csc": r"\csc",
    "arcsin": r"\arcsin",
    "arccos": r"\arccos",
    "arctan": r"\arctan",
    "sinh": r"\sinh",
    "cosh": r"\cosh",
    "tanh": r"\tanh",
    "log": r"\log",
    "ln": r"\ln",
    "lg": r"\lg",
    "lim": r"\lim",
    "max": r"\max",
    "min": r"\min",
    "exp": r"\exp",
    "det": r"\det",
    "gcd": r"\gcd",
    "mod": r"\bmod",
    "tg": r"\operatorname{tg}",
    "ctg": r"\operatorname{ctg}",
    "arctg": r"\operatorname{arctg}",
    "arcctg": r"\operatorname{arcctg}",
}


def _strip_ns(name: str | None) -> str:
    if not name:
        return ""
    local = name.split(":")[-1].lower()
    return local


def _join_tex_tokens(parts: list[str]) -> str:
    """Склеивает фрагменты LaTeX, вставляя пробел там, где команда может слипнуться с буквой."""
    out: list[str] = []
    for part in parts:
        if not part:
            continue
        if not out:
            out.append(part)
            continue
        prev = out[-1]
        if prev.endswith(" ") or part.startswith(" "):
            out.append(part)
            continue
        # После \command перед буквой обязателен пробел (\cos + x -> \cos x).
        if re.search(r"\\[A-Za-z]+$", prev) and re.match(r"^[A-Za-z]", part):
            out.append(" " + part)
        else:
            out.append(part)
    return re.sub(r"[ \t]{2,}", " ", "".join(out)).strip()


def _wrap_script_base(base: str) -> str:
    b = base.strip()
    if not b:
        return "{}"
    if len(b) == 1 or re.fullmatch(r"\\[A-Za-z]+", b) or re.fullmatch(r"\\operatorname\{[^}]+\}", b):
        return b
    if b.startswith("{") and b.endswith("}"):
        return b
    return "{" + b + "}"


def _wrap_script_arg(arg: str) -> str:
    a = arg.strip()
    if not a:
        return "{}"
    if len(a) == 1 and a.isalnum():
        return a
    return "{" + a + "}"


def _translate_math_token(raw: str, *, is_op: bool = False) -> str:
    token = raw.replace("\u2061", "").replace("\u2062", "").replace("\u200b", "").strip()
    if not token:
        return ""
    if token in _MATHML_OPERATORS:
        return _MATHML_OPERATORS[token]
    if token in _MATHML_GREEK:
        return _MATHML_GREEK[token]
    if not is_op:
        lower = token.lower()
        if lower in _MATHML_FUNCS:
            return _MATHML_FUNCS[lower]
    out_chars: list[str] = []
    for ch in token:
        if ch in _MATHML_GREEK:
            out_chars.append(_MATHML_GREEK[ch] + " ")
        elif ch in _MATHML_OPERATORS and ch not in ("{", "}"):
            out_chars.append(_MATHML_OPERATORS[ch] + " ")
        else:
            out_chars.append(ch)
    res = re.sub(r"\s+", " ", "".join(out_chars)).strip()
    # Кириллические слова внутри <mi> оборачиваем в \text{...}, чтобы KaTeX не терял шрифт.
    if not is_op and len(res) > 1 and re.search(r"[А-Яа-яЁё]", res) and "\\" not in res:
        return rf"\text{{{res}}}"
    return res


def _mathml_children(node: Tag) -> list[Tag]:
    return [child for child in node.children if isinstance(child, Tag)]


def _mathml_table_to_latex(node: Tag, *, cases: bool = False) -> str:
    rows: list[str] = []
    for tr in _mathml_children(node):
        if _strip_ns(tr.name) != "mtr":
            continue
        cells = [mathml_to_latex(td) for td in _mathml_children(tr) if _strip_ns(td.name) == "mtd"]
        if cells:
            rows.append(" & ".join(cells))
    if not rows:
        return ""
    env = "cases" if cases else "matrix"
    return rf"\begin{{{env}}} " + r" \\ ".join(rows) + rf" \end{{{env}}}"


def mathml_to_latex(node: Tag) -> str:
    """Конвертирует узел MathML (<math> и вложенные теги) в KaTeX-совместимый LaTeX."""
    tag = _strip_ns(node.name)
    if tag == "semantics":
        for ann in node.find_all("annotation"):
            enc = (ann.get("encoding") or "").lower()
            if "tex" in enc:
                tex = clean(ann.get_text())
                if tex:
                    return tex
        kids = [c for c in _mathml_children(node) if _strip_ns(c.name) not in ("annotation", "annotation-xml")]
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag in ("annotation", "annotation-xml"):
        return ""

    if tag in ("mi", "mn"):
        return _translate_math_token(node.get_text(), is_op=False)

    if tag == "mo":
        return _translate_math_token(node.get_text(), is_op=True)

    if tag == "mtext":
        txt = clean(node.get_text())
        if not txt:
            return " "
        txt = txt.replace("{", r"\{").replace("}", r"\}")
        return rf"\text{{{txt}}}"

    if tag == "mspace":
        return " "

    if tag == "mfrac":
        kids = _mathml_children(node)
        if len(kids) >= 2:
            return rf"\frac{{{mathml_to_latex(kids[0])}}}{{{mathml_to_latex(kids[1])}}}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "msqrt":
        inner = _join_tex_tokens([mathml_to_latex(c) for c in _mathml_children(node)])
        return rf"\sqrt{{{inner}}}"

    if tag == "mroot":
        kids = _mathml_children(node)
        if len(kids) >= 2:
            base = mathml_to_latex(kids[0])
            idx = mathml_to_latex(kids[1])
            return rf"\sqrt[{idx}]{{{base}}}"
        return rf"\sqrt{{{_join_tex_tokens([mathml_to_latex(c) for c in kids])}}}"

    if tag == "msup":
        kids = _mathml_children(node)
        if len(kids) >= 2:
            return f"{_wrap_script_base(mathml_to_latex(kids[0]))}^{_wrap_script_arg(mathml_to_latex(kids[1]))}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "msub":
        kids = _mathml_children(node)
        if len(kids) >= 2:
            return f"{_wrap_script_base(mathml_to_latex(kids[0]))}_{_wrap_script_arg(mathml_to_latex(kids[1]))}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "msubsup":
        kids = _mathml_children(node)
        if len(kids) >= 3:
            base = _wrap_script_base(mathml_to_latex(kids[0]))
            sub = _wrap_script_arg(mathml_to_latex(kids[1]))
            sup = _wrap_script_arg(mathml_to_latex(kids[2]))
            return f"{base}_{sub}^{sup}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "mover":
        kids = _mathml_children(node)
        if len(kids) >= 2:
            base = mathml_to_latex(kids[0])
            over_raw = kids[1].get_text().strip()
            if over_raw in ("\u2192", "\u20d7"):
                return rf"\vec{{{base}}}"
            if over_raw in ("\u00af", "\u203e", "_", "-", "\u2212", "\u0304"):
                return rf"\overline{{{base}}}"
            if over_raw in ("^", "\u02c6"):
                return rf"\hat{{{base}}}"
            if over_raw in ("~", "\u02dc"):
                return rf"\tilde{{{base}}}"
            over = mathml_to_latex(kids[1])
            return rf"\overset{{{over}}}{{{base}}}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "munder":
        kids = _mathml_children(node)
        if len(kids) >= 2:
            base = mathml_to_latex(kids[0])
            under_raw = kids[1].get_text().strip()
            if under_raw in ("_", "\u0332", "\u203e"):
                return rf"\underline{{{base}}}"
            under = mathml_to_latex(kids[1])
            return rf"\underset{{{under}}}{{{base}}}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "munderover":
        kids = _mathml_children(node)
        if len(kids) >= 3:
            base = mathml_to_latex(kids[0])
            under = mathml_to_latex(kids[1])
            over = mathml_to_latex(kids[2])
            if base in (r"\sum", r"\prod", r"\int", r"\lim"):
                return f"{base}_{{{under}}}^{{{over}}}"
            return rf"\underset{{{under}}}{{\overset{{{over}}}{{{base}}}}}"
        return _join_tex_tokens([mathml_to_latex(c) for c in kids])

    if tag == "mfenced":
        open_ch = node.get("open")
        close_ch = node.get("close")
        open_s = "(" if open_ch is None else open_ch
        close_s = ")" if close_ch is None else close_ch
        seps = node.get("separators")
        sep_s = "," if seps is None else seps.strip()
        kids = _mathml_children(node)
        # Система уравнений: <mfenced open="{" close=""><mtable>...</mtable></mfenced>
        if open_s == "{" and close_s == "" and len(kids) == 1 and _strip_ns(kids[0].name) == "mtable":
            return _mathml_table_to_latex(kids[0], cases=True)
        rendered = [mathml_to_latex(c) for c in kids]
        joined = (f"{sep_s} " if sep_s else " ").join(r for r in rendered if r)
        open_tex = r"\{" if open_s == "{" else (r"\}" if open_s == "}" else open_s)
        close_tex = r"\}" if close_s == "}" else (r"\{" if close_s == "{" else close_s)
        return f"{open_tex}{joined}{close_tex}"

    if tag == "mtable":
        return _mathml_table_to_latex(node, cases=False)

    if tag == "menclose":
        notation = (node.get("notation") or "").lower()
        inner = _join_tex_tokens([mathml_to_latex(c) for c in _mathml_children(node)])
        if "top" in notation:
            return rf"\overline{{{inner}}}"
        if "box" in notation:
            return rf"\boxed{{{inner}}}"
        return inner

    # mrow, math, mstyle, mpadded, mtd, etc.
    kids = _mathml_children(node)
    if not kids:
        return _translate_math_token(node.get_text(), is_op=False)
    # Обработка системы уравнений вида <mo>{</mo><mtable>...</mtable> внутри mrow.
    parts: list[str] = []
    i = 0
    while i < len(kids):
        cur = kids[i]
        if (
            _strip_ns(cur.name) == "mo"
            and cur.get_text().strip() == "{"
            and i + 1 < len(kids)
            and _strip_ns(kids[i + 1].name) == "mtable"
        ):
            parts.append(_mathml_table_to_latex(kids[i + 1], cases=True))
            i += 2
            continue
        parts.append(mathml_to_latex(cur))
        i += 1
    return _join_tex_tokens(parts)


_RE_DISPLAY_BRACKET = re.compile(r"\\\[(.+?)\\\]", re.S)
_RE_INLINE_PAREN = re.compile(r"\\\((.+?)\\\)", re.S)
_RE_DOLLAR_FORMULA = re.compile(r"\$\$(.+?)\$\$|\$([^$\n]+?)\$", re.S)


def normalize_math_delimiters(text: str) -> str:
    """Нормализует MathJax-разделители \\(...\\) и \\[...\\] в стандартные $...$ / $$...$$."""
    if not text:
        return ""

    def _repl_display(m: re.Match[str]) -> str:
        inner = re.sub(r"[ \t]+", " ", m.group(1)).strip()
        return f"\n\n$${inner}$$\n\n" if inner else ""

    def _repl_inline(m: re.Match[str]) -> str:
        inner = re.sub(r"\s+", " ", m.group(1)).strip()
        return f"${inner}$" if inner else ""

    out = _RE_DISPLAY_BRACKET.sub(_repl_display, text)
    out = _RE_INLINE_PAREN.sub(_repl_inline, out)
    return re.sub(r"\n{3,}", "\n\n", out).strip()


def count_latex_formulas(text: str) -> int:
    """Подсчитывает число формул $...$ и $$...$$ в тексте."""
    if not text:
        return 0
    return len(_RE_DOLLAR_FORMULA.findall(text))


def _is_ui_icon_url(src: str) -> bool:
    low = (src or "").strip().lower()
    if not low or low.startswith("data:"):
        return True
    if any(tok in low for tok in ("/icons/", "/icon", "favicon", "logo", "avatar", "sprite", "emoji", "banner")):
        return True
    return False


def _render_rich_html_to_markdown(
    container: Tag,
    *,
    base_url: str,
    strip_selectors: tuple[str, ...] = (),
) -> tuple[str, list[str], int]:
    """Преобразует HTML-контейнер с KaTeX/MathJax/MathML в чистый Markdown с $...$/$$...$$."""
    clone = BeautifulSoup(str(container), "lxml")

    for sel in strip_selectors:
        for bad in clone.select(sel):
            bad.decompose()

    # 1. Скрипты с MathJax (<script type="math/tex">), остальные скрипты удаляем.
    for sc in list(clone.find_all("script")):
        stype = (sc.get("type") or "").lower()
        if "math/tex" in stype:
            tex = clean(sc.string or sc.get_text() or "")
            if tex:
                wrapped = f"\n\n$${tex}$$\n\n" if "display" in stype else f" ${tex}$ "
                sc.replace_with(clone.new_string(wrapped))
            else:
                sc.decompose()
        else:
            sc.decompose()

    for bad in clone.select("style, noscript, iframe, svg.icon, button"):
        bad.decompose()

    # 2. KaTeX (.katex-display / .katex): берём исходный TeX из <annotation encoding="application/x-tex">.
    for kdisp in list(clone.select(".katex-display")):
        ann = kdisp.select_one('annotation[encoding="application/x-tex"], annotation')
        tex = clean(ann.get_text()) if ann else ""
        if not tex:
            m = kdisp.find("math")
            tex = mathml_to_latex(m) if m else clean(kdisp.get_text(" "))
        kdisp.replace_with(clone.new_string(f"\n\n$${tex}$$\n\n" if tex else ""))

    for kinline in list(clone.select(".katex")):
        ann = kinline.select_one('annotation[encoding="application/x-tex"], annotation')
        tex = clean(ann.get_text()) if ann else ""
        if not tex:
            m = kinline.find("math")
            tex = mathml_to_latex(m) if m else clean(kinline.get_text(" "))
        kinline.replace_with(clone.new_string(f"${tex}$" if tex else ""))

    # 3. Оставшиеся MathML-теги <math> -> $...$ или $$...$$.
    for m_tag in list(clone.find_all("math")):
        if m_tag.find_parent("math") is not None:
            continue
        tex = mathml_to_latex(m_tag)
        if not tex:
            m_tag.decompose()
            continue
        is_block = (m_tag.get("display") or "").lower() == "block"
        m_tag.replace_with(clone.new_string(f"\n\n$${tex}$$\n\n" if is_block else f"${tex}$"))

    # 4. Ввод в интерактивных упражнениях (ЯКласс) -> пропуск ___.
    for inp in list(clone.find_all("input")):
        itype = (inp.get("type") or "text").lower()
        if itype in ("hidden", "submit", "button"):
            inp.decompose()
        elif itype in ("radio", "checkbox"):
            inp.replace_with(clone.new_string("- "))
        else:
            inp.replace_with(clone.new_string("___"))

    for sel_el in list(clone.find_all("select")):
        opts = [clean(o.get_text(" ")) for o in sel_el.find_all("option") if clean(o.get_text(" "))]
        sel_el.replace_with(clone.new_string(f"[{' / '.join(opts[:6])}]" if opts else "___"))

    # 5. Надстрочные/подстрочные вне формул.
    for sup in list(clone.find_all("sup")):
        txt = clean(sup.get_text(" "))
        if txt:
            sup.replace_with(clone.new_string(f"^{{{txt}}}" if len(txt) > 1 else f"^{txt}"))
        else:
            sup.decompose()
    for sub in list(clone.find_all("sub")):
        txt = clean(sub.get_text(" "))
        if txt:
            sub.replace_with(clone.new_string(f"_{{{txt}}}" if len(txt) > 1 else f"_{txt}"))
        else:
            sub.decompose()

    # 6. Изображения: фиксируем URL иллюстраций/чертежей.
    image_urls: list[str] = []
    for img in list(clone.find_all("img")):
        src = (img.get("src") or img.get("data-src") or "").strip()
        if not src or _is_ui_icon_url(src):
            img.decompose()
            continue
        if src.startswith("//"):
            full_url = "https:" + src
        else:
            full_url = urljoin(base_url, src)
        if full_url not in image_urls:
            image_urls.append(full_url)
        alt = clean(img.get("alt") or "")
        if alt:
            img.replace_with(clone.new_string(f" [Иллюстрация: {alt}] "))
        else:
            img.decompose()

    # 7. Обход структуры DOM -> Markdown.
    blocks: list[str] = []

    def _inline_text(el: Tag) -> str:
        raw = el.get_text(" ")
        raw = raw.replace("\u00ad", "").replace("\u2009", " ").replace("\u202f", " ").replace("\u00a0", " ")
        return re.sub(r"[ \t]+", " ", raw).strip()

    def _render_table(table: Tag) -> str:
        rows: list[list[str]] = []
        for tr in table.find_all("tr"):
            cells = [_inline_text(td).replace("|", r"\|") for td in tr.find_all(["th", "td"])]
            if any(cells):
                rows.append(cells)
        if not rows:
            return ""
        width = max(len(r) for r in rows)
        norm = [r + [""] * (width - len(r)) for r in rows]
        lines = [
            "| " + " | ".join(norm[0]) + " |",
            "| " + " | ".join(["---"] * width) + " |",
        ]
        for r in norm[1:]:
            lines.append("| " + " | ".join(r) + " |")
        return "\n".join(lines)

    body_root = clone.body or clone

    _BLOCK_TAGS = (
        "div",
        "p",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "ul",
        "ol",
        "table",
        "blockquote",
        "section",
        "article",
        "main",
        "figure",
        "figcaption",
    )

    def walk(node) -> None:
        if isinstance(node, NavigableString):
            txt = clean(str(node))
            if txt:
                blocks.append(txt)
            return
        if not isinstance(node, Tag):
            return
        name = (node.name or "").lower()
        if name in ("h1", "h2", "h3", "h4", "h5", "h6"):
            level = min(6, max(2, int(name[1])))
            txt = _inline_text(node)
            if txt:
                blocks.append("#" * level + " " + txt)
            return
        if name == "table":
            md_tbl = _render_table(node)
            if md_tbl:
                blocks.append(md_tbl)
            return
        if name in ("ul", "ol"):
            list_lines: list[str] = []
            for idx, li in enumerate(node.find_all("li", recursive=False), start=1):
                txt = _inline_text(li)
                if txt:
                    prefix = f"{idx}. " if name == "ol" else "- "
                    list_lines.append(prefix + txt)
            if list_lines:
                blocks.append("\n".join(list_lines))
            return
        if name == "blockquote":
            txt = _inline_text(node)
            if txt:
                blocks.append("> " + txt)
            return
        if name == "p":
            txt = _inline_text(node)
            if txt:
                blocks.append(txt)
            return
        if name in ("div", "section", "article", "main", "figure", "figcaption", "body"):
            has_block_child = any(
                isinstance(c, Tag) and (c.name or "").lower() in _BLOCK_TAGS
                for c in node.children
            )
            if has_block_child:
                for child in node.children:
                    walk(child)
            else:
                txt = _inline_text(node)
                if txt:
                    blocks.append(txt)
            return
        for child in node.children:
            walk(child)

    walk(body_root)
    raw_md = "\n\n".join(b.strip() for b in blocks if b and b.strip())
    md = normalize_math_delimiters(raw_md)
    md = "\n".join(line.rstrip() for line in md.splitlines())
    md = re.sub(r"\n{3,}", "\n\n", md).strip()
    return md, image_urls, count_latex_formulas(md)


# --------------------------------------------------------------- umschool.net


def parse_umschool_index(html: str, base_url: str = UMSCHOOL_INDEX) -> list[dict]:
    """Извлекает список конспектов со страницы umschool.net/library/matematika/."""
    soup = BeautifulSoup(html, "lxml")
    guides: list[dict] = []
    seen_urls: set[str] = set()
    index_path = urlparse(base_url).path.rstrip("/")

    for link in soup.find_all("a", href=True):
        href = (link.get("href") or "").strip()
        if not href:
            continue
        full_url = urljoin(base_url, href)
        parsed = urlparse(full_url)
        clean_path = parsed.path.rstrip("/")
        if not clean_path.startswith(index_path + "/"):
            continue
        rel = clean_path[len(index_path) + 1 :]
        if not rel or "/" in rel or rel.startswith("page"):
            continue
        canonical = f"{parsed.scheme}://{parsed.netloc}{clean_path}/"
        if canonical in seen_urls:
            continue
        seen_urls.add(canonical)
        title = clean(link.get_text(" ")) or rel
        # Попробуем вытащить тег/раздел из родительской карточки, если есть.
        section = ""
        card = link.find_parent(["div", "li", "article"])
        if card is not None:
            tag_el = card.select_one(".post-item__tag, .post__tag, [class*='tag']")
            if tag_el and tag_el is not link:
                section = clean(tag_el.get_text(" "))
        guides.append(
            {
                "slug": slug(rel),
                "url_slug": rel,
                "title": title,
                "section": section,
                "url": canonical,
            }
        )
    return guides


def parse_umschool_article(html: str, url: str) -> dict | None:
    """Парсит страницу конспекта umschool.net/library/matematika/<slug>/ в чистый Markdown."""
    soup = BeautifulSoup(html, "lxml")
    h1 = soup.find("h1")
    title = clean(h1.get_text(" ")) if h1 else ""
    if not title and soup.title:
        title = clean(soup.title.get_text(" "))

    body = None
    for selector in ("article.post__content .post__text", ".post__text", "article.post__content", "main"):
        body = soup.select_one(selector)
        if body is not None:
            break
    if body is None:
        return None

    tags = [
        clean(el.get_text(" "))
        for el in soup.select(".post__tags a, .post__tags span, .post__tags li")
        if clean(el.get_text(" "))
    ]
    if not tags:
        tag_box = soup.select_one(".post__tags")
        if tag_box:
            txt = clean(tag_box.get_text(" "))
            if txt:
                tags = [txt]
    # Убираем дубликаты тегов с сохранением порядка.
    tags = list(dict.fromkeys(tags))

    breadcrumbs = [
        clean(el.get_text(" "))
        for el in soup.select(".breadcrumbs__content a, .breadcrumbs__content span")
        if clean(el.get_text(" "))
    ]

    md_body, image_urls, formula_count = _render_rich_html_to_markdown(
        body,
        base_url=url,
        strip_selectors=(
            "form",
            ".post__navigation",
            ".post__share",
            ".banner",
            ".promo",
            ".cta",
            "[class*='banner']",
            "[class*='promo']",
            "[class*='subscribe']",
            "[class*='widget']",
            "[class*='related']",
        ),
    )
    if not md_body:
        return None

    url_slug = [p for p in urlparse(url).path.split("/") if p][-1] if urlparse(url).path else slug(title)
    file_slug = slug(url_slug)
    return {
        "source": "umschool",
        "slug": file_slug,
        "url_slug": url_slug,
        "title": title or url_slug,
        "url": url,
        "tags": tags,
        "breadcrumbs": breadcrumbs,
        "formula_count": formula_count,
        "chars": len(md_body),
        "has_figure": bool(image_urls),
        "image_urls": image_urls,
        "markdown": md_body,
    }


def _load_jsonl_by_key(path: Path, key: str) -> dict[str, dict]:
    records: dict[str, dict] = {}
    if not path.exists():
        return records
    with path.open("r", encoding="utf-8") as fp:
        for line in fp:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            val = str(obj.get(key) or "")
            if val and val not in records:
                records[val] = obj
    return records


def fetch_umschool(
    fetcher: Fetcher,
    *,
    lib_dir: Path | None = None,
    resume: bool = False,
    limit: int | None = None,
) -> dict[str, int]:
    """Выгружает конспекты umschool.net/library/matematika/ в library/10-umschool/."""
    root_lib = lib_dir or resolve_library_dir()
    base = root_lib / "10-umschool"
    md_dir = base / "md"
    md_dir.mkdir(parents=True, exist_ok=True)
    jsonl_path = base / "guides.jsonl"
    index_json_path = base / "index.json"

    print(f"umschool: {UMSCHOOL_INDEX}", flush=True)
    try:
        index_html = fetcher.get(UMSCHOOL_INDEX)
    except CaptchaOrWafError as exc:
        print(f"  [skip-captcha] umschool index: {exc}", file=sys.stderr, flush=True)
        return {"catalog": 0, "added": 0, "skipped": 0, "total": 0}

    guides = parse_umschool_index(index_html, UMSCHOOL_INDEX)
    if limit is not None and limit > 0:
        guides = guides[:limit]
    print(f"  найдено конспектов: {len(guides)}", flush=True)

    existing_by_url: dict[str, dict] = {}
    if resume and jsonl_path.exists():
        existing_by_url = _load_jsonl_by_key(jsonl_path, "url")
        print(f"  resume: загружено {len(existing_by_url)} конспектов", flush=True)

    added = 0
    skipped = 0
    failed = 0
    captcha_blocked = False

    mode = "a" if (resume and jsonl_path.exists()) else "w"
    with jsonl_path.open(mode, encoding="utf-8") as fp:
        for idx, item in enumerate(guides, start=1):
            url = item["url"]
            if resume and url in existing_by_url:
                skipped += 1
                continue
            try:
                html = fetcher.get(url)
            except CaptchaOrWafError as exc:
                print(f"  [skip-captcha] umschool {url}: {exc}", file=sys.stderr, flush=True)
                captcha_blocked = True
                break
            except Exception as exc:
                print(f"  [warn] umschool {url}: {exc}", file=sys.stderr, flush=True)
                failed += 1
                continue

            rec = parse_umschool_article(html, url)
            if rec is None:
                failed += 1
                continue

            md_path = md_dir / f"{rec['slug']}.md"
            meta_lines = [
                f"# {rec['title']}",
                "",
                f"Источник: {rec['url']}",
            ]
            if rec["tags"]:
                meta_lines.append(f"Разделы: {', '.join(rec['tags'])}")
            meta_lines += ["", rec["markdown"]]
            md_path.write_text("\n".join(meta_lines).rstrip() + "\n", encoding="utf-8")

            rec["md_path"] = _rel_posix(md_path, root_lib)
            existing_by_url[url] = rec
            fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
            fp.flush()
            added += 1
            if added % 20 == 0 or idx == len(guides):
                print(f"  umschool: {idx}/{len(guides)} (+{added}, skip={skipped}, fail={failed})", flush=True)

    # Пересобираем чистый index.json и INDEX.md по всем записям.
    all_records = sorted(existing_by_url.values(), key=lambda r: r.get("slug", ""))
    index_entries = [
        {
            "slug": r["slug"],
            "title": r["title"],
            "url": r["url"],
            "tags": r.get("tags", []),
            "formula_count": r.get("formula_count", 0),
            "chars": r.get("chars", 0),
            "has_figure": r.get("has_figure", False),
            "md_path": r.get("md_path", ""),
        }
        for r in all_records
    ]
    index_json_path.write_text(
        json.dumps(
            {
                "source": "umschool",
                "index_url": UMSCHOOL_INDEX,
                "total_guides": len(index_entries),
                "total_formulas": sum(e["formula_count"] for e in index_entries),
                "captcha_blocked": captcha_blocked,
                "guides": index_entries,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    md_index = [
        "# Умскул Учебник: конспекты по математике",
        "",
        f"Источник: {UMSCHOOL_INDEX}",
        f"Сохранено конспектов: {len(index_entries)}, формул LaTeX: {sum(e['formula_count'] for e in index_entries)}.",
        "",
    ]
    for entry in index_entries:
        tag_str = f" ({', '.join(entry['tags'])})" if entry["tags"] else ""
        md_index.append(
            f"- [{entry['title']}](md/{entry['slug']}.md){tag_str} — {entry['chars']} симв., {entry['formula_count']} формул"
        )
    write(base / "INDEX.md", "\n".join(md_index), root_lib)
    print(f"umschool: каталог={len(guides)}, добавлено={added}, пропущено={skipped}, всего={len(all_records)}")
    return {
        "catalog": len(guides),
        "added": added,
        "skipped": skipped,
        "failed": failed,
        "total": len(all_records),
    }


# ------------------------------------------------------------------ yaklass.ru


def _infer_yaklass_grade(url_path: str, default_grade: int | None = None) -> int | None:
    m = re.search(r"/(\d{1,2})-klass(?:/|$)", url_path)
    if m:
        return int(m.group(1))
    return default_grade


def parse_yaklass_subject_topics(
    html: str,
    subject_key: str,
    *,
    base_url: str = YAKLASS_BASE,
    grades: set[int] | None = None,
) -> list[dict]:
    """Извлекает список тем со страницы предмета ЯКласс (/p/<subject>)."""
    meta = YAKLASS_SUBJECTS[subject_key]
    subject_path = meta["path"].rstrip("/")
    default_grade = meta["default_grade"]
    soup = BeautifulSoup(html, "lxml")

    topics: list[dict] = []
    seen_urls: set[str] = set()
    for link in soup.find_all("a", href=True):
        href = (link.get("href") or "").strip()
        if not href:
            continue
        full_url = urljoin(base_url, href)
        parsed = urlparse(full_url)
        clean_path = parsed.path.rstrip("/")
        if not clean_path.startswith(subject_path + "/"):
            continue
        # Пропускаем прямые ссылки на /re- или /tv- (нам нужны страницы тем).
        if re.search(r"/(?:re|tv)-[0-9a-f-]+$", clean_path, re.I):
            continue
        rel_parts = [p for p in clean_path[len(subject_path) + 1 :].split("/") if p]
        # Для /p/ege/matematika структура: <section>/<topic>, для школьных предметов: <grade>-klass/<chapter>/<topic>.
        if subject_key == "ege-matematika":
            if len(rel_parts) < 2:
                continue
            grade = default_grade
            chapter_slug = rel_parts[0]
            topic_slug = rel_parts[-1]
        else:
            if len(rel_parts) < 3:
                continue
            grade = _infer_yaklass_grade(clean_path, default_grade)
            chapter_slug = rel_parts[1]
            topic_slug = rel_parts[-1]

        if grades is not None and grade is not None and grade not in grades:
            continue
        canonical = f"{parsed.scheme}://{parsed.netloc}{clean_path}"
        if canonical in seen_urls:
            continue
        seen_urls.add(canonical)
        title = clean(link.get_text(" ")) or topic_slug
        topics.append(
            {
                "subject": subject_key,
                "subject_label": meta["label"],
                "grade": grade,
                "chapter_slug": chapter_slug,
                "topic_slug": slug(topic_slug),
                "title": title,
                "url": canonical,
            }
        )
    return topics


def parse_yaklass_topic_items(
    html: str,
    topic_url: str,
    *,
    base_url: str = YAKLASS_BASE,
) -> list[dict]:
    """Разбирает страницу темы ЯКласс: отделяет Теория (TheoryBlock) от Заданий (ExerciseBlock)."""
    soup = BeautifulSoup(html, "lxml")
    items: list[dict] = []
    seen_urls: set[str] = set()

    def _collect(scope: Tag, kind: str) -> None:
        for link in scope.find_all("a", href=True):
            href = (link.get("href") or "").strip()
            if "/re-" not in href:
                continue
            full_url = urljoin(base_url, href)
            parsed = urlparse(full_url)
            canonical = f"{parsed.scheme}://{parsed.netloc}{parsed.path.rstrip('/')}"
            if canonical in seen_urls:
                continue
            seen_urls.add(canonical)
            title = clean(link.get_text(" "))
            if not title:
                continue
            item_id_m = re.search(r"/(re-[0-9a-f-]+)$", parsed.path, re.I)
            items.append(
                {
                    "item_id": item_id_m.group(1) if item_id_m else slug(title),
                    "kind": kind,
                    "title": title,
                    "url": canonical,
                }
            )

    for sec in soup.select("section.TheoryBlock, .topic-block-v2--theory"):
        _collect(sec, "theory")
    for sec in soup.select("section.ExerciseBlock"):
        _collect(sec, "exercise")

    # Запасной вариант, если верстка изменилась и классы секций отсутствуют.
    if not items:
        _collect(soup, "theory")
    return items


def parse_yaklass_item_page(
    html: str,
    url: str,
    *,
    kind: str,
    subject: str,
    grade: int | None,
    topic_title: str,
    item_title: str = "",
) -> dict | None:
    """Парсит страницу теории или упражнения ЯКласс (#taskhtml) с конвертацией MathML/MathJax -> LaTeX."""
    soup = BeautifulSoup(html, "lxml")
    title = item_title
    if not title:
        h1 = soup.select_one("h1, #itemtitle")
        if h1:
            title = clean(h1.get_text(" "))
        elif soup.title:
            title = clean(soup.title.get_text(" ").split("—")[0])

    body = None
    for selector in ("#taskhtml", ".taskhtmlwrapper", "article", "main"):
        body = soup.select_one(selector)
        if body is not None:
            break
    if body is None:
        return None

    md_body, figure_urls, formula_count = _render_rich_html_to_markdown(
        body,
        base_url=url,
        strip_selectors=(
            "form .btn",
            ".task-controls",
            ".solution-lock",
            ".ya-plus-banner",
            "[class*='paywall']",
            "[class*='promo']",
        ),
    )
    if not md_body or len(md_body) < 20:
        return None

    item_id_m = re.search(r"/(re-[0-9a-f-]+)$", urlparse(url).path, re.I)
    item_id = item_id_m.group(1) if item_id_m else slug(title or url)
    return {
        "source": "yaklass",
        "item_id": item_id,
        "kind": kind,
        "subject": subject,
        "grade": grade,
        "topic_title": topic_title,
        "title": title or item_id,
        "url": url,
        "formula_count": formula_count,
        "chars": len(md_body),
        "has_figure": bool(figure_urls),
        "figure_urls": figure_urls,
        "markdown": md_body,
    }


def _parse_yaklass_subjects_arg(raw: str) -> list[str]:
    val = (raw or "thin").strip().lower()
    if val in ("", "thin"):
        return list(YAKLASS_THIN_SUBJECTS)
    if val == "all":
        return list(YAKLASS_SUBJECTS.keys())
    items = [p.strip() for p in val.split(",") if p.strip()]
    unknown = [s for s in items if s not in YAKLASS_SUBJECTS]
    if unknown:
        raise ValueError(
            f"Неизвестные разделы ЯКласс: {', '.join(unknown)}. Доступны: {', '.join(YAKLASS_SUBJECTS.keys())}"
        )
    return items


def _parse_grades_arg(raw: str | None) -> set[int]:
    if not raw or raw.strip().lower() == "all":
        return {5, 6, 7, 8, 9, 10, 11}
    grades: set[int] = set()
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            lo, hi = part.split("-", 1)
            grades.update(range(int(lo), int(hi) + 1))
        else:
            grades.add(int(part))
    return grades


def _write_yaklass_topic_md(
    md_dir: Path,
    topic: dict,
    items: list[dict],
    root_lib: Path,
) -> Path:
    grade_folder = f"{topic['grade']}-klass" if topic.get("grade") else "general"
    out_path = md_dir / topic["subject"] / grade_folder / f"{topic['topic_slug']}.md"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        f"# {topic['title']}",
        "",
        f"Предмет: {topic['subject_label']}",
    ]
    if topic.get("grade") is not None:
        lines.append(f"Класс: {topic['grade']}")
    lines += [f"Источник: {topic['url']}", ""]

    theory_items = [it for it in items if it.get("kind") == "theory"]
    exercise_items = [it for it in items if it.get("kind") != "theory"]
    if theory_items:
        lines += ["## Теория", ""]
        for it in theory_items:
            lines += [f"### {it['title']}", "", f"Источник: {it['url']}", "", it["markdown"], ""]
    if exercise_items:
        lines += ["## Упражнения", ""]
        for it in exercise_items:
            lines += [f"### {it['title']}", "", f"Источник: {it['url']}", "", it["markdown"], ""]
    out_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    return out_path


def fetch_yaklass(
    fetcher: Fetcher,
    *,
    lib_dir: Path | None = None,
    subjects: list[str] | None = None,
    grades: set[int] | None = None,
    include_exercises: bool = True,
    max_exercises_per_topic: int = 3,
    limit_topics: int | None = None,
    resume: bool = False,
) -> dict[str, int]:
    """Выгружает теорию и упражнения ЯКласс (5-11 кл.) с конвертацией MathML/MathJax -> LaTeX в library/11-yaklass/."""
    root_lib = lib_dir or resolve_library_dir()
    base = root_lib / "11-yaklass"
    md_dir = base / "md"
    md_dir.mkdir(parents=True, exist_ok=True)
    jsonl_path = base / "items.jsonl"
    state_path = base / "fetched_topics.json"
    index_json_path = base / "index.json"

    selected_subjects = subjects or list(YAKLASS_THIN_SUBJECTS)
    allowed_grades = grades if grades is not None else {5, 6, 7, 8, 9, 10, 11}

    existing_by_url: dict[str, dict] = {}
    done_topics: set[str] = set()
    if resume:
        if jsonl_path.exists():
            existing_by_url = _load_jsonl_by_key(jsonl_path, "url")
        if state_path.exists():
            try:
                done_topics = set(json.loads(state_path.read_text(encoding="utf-8")))
            except Exception:
                done_topics = set()
        print(
            f"yaklass resume: загружено {len(existing_by_url)} элементов, {len(done_topics)} завершённых тем",
            flush=True,
        )

    all_topics: list[dict] = []
    captcha_blocked = False
    for subj in selected_subjects:
        if subj not in YAKLASS_SUBJECTS:
            print(f"  [warn] неизвестный предмет ЯКласс: {subj}", file=sys.stderr)
            continue
        subj_url = f"{YAKLASS_BASE}{YAKLASS_SUBJECTS[subj]['path']}"
        print(f"yaklass/{subj}: {subj_url}", flush=True)
        try:
            subj_html = fetcher.get(subj_url)
        except CaptchaOrWafError as exc:
            print(f"  [skip-captcha] yaklass/{subj}: {exc}", file=sys.stderr, flush=True)
            captcha_blocked = True
            break
        except Exception as exc:
            print(f"  [warn] yaklass/{subj}: {exc}", file=sys.stderr, flush=True)
            continue
        topics = parse_yaklass_subject_topics(subj_html, subj, base_url=YAKLASS_BASE, grades=allowed_grades)
        print(f"  найдено тем ({subj}): {len(topics)}", flush=True)
        all_topics.extend(topics)

    if limit_topics is not None and limit_topics > 0:
        all_topics = all_topics[:limit_topics]

    added = 0
    skipped_topics = 0
    failed = 0
    topic_records_map: dict[str, list[dict]] = {}
    for rec in existing_by_url.values():
        turl = str(rec.get("topic_url") or "")
        if turl:
            topic_records_map.setdefault(turl, []).append(rec)

    mode = "a" if (resume and jsonl_path.exists()) else "w"
    with jsonl_path.open(mode, encoding="utf-8") as fp:
        for t_idx, topic in enumerate(all_topics, start=1):
            if captcha_blocked:
                break
            turl = topic["url"]
            if resume and turl in done_topics:
                skipped_topics += 1
                continue
            try:
                topic_html = fetcher.get(turl)
            except CaptchaOrWafError as exc:
                print(f"  [skip-captcha] yaklass topic {turl}: {exc}", file=sys.stderr, flush=True)
                captcha_blocked = True
                break
            except Exception as exc:
                print(f"  [warn] yaklass topic {turl}: {exc}", file=sys.stderr, flush=True)
                failed += 1
                continue

            raw_items = parse_yaklass_topic_items(topic_html, turl, base_url=YAKLASS_BASE)
            theory_list = [it for it in raw_items if it["kind"] == "theory"]
            exercise_list = [it for it in raw_items if it["kind"] == "exercise"]
            if include_exercises and max_exercises_per_topic > 0:
                chosen = theory_list + exercise_list[:max_exercises_per_topic]
            else:
                chosen = theory_list

            topic_items: list[dict] = list(topic_records_map.get(turl, []))
            topic_seen_urls = {r["url"] for r in topic_items}
            topic_complete = True

            for item in chosen:
                iurl = item["url"]
                if iurl in existing_by_url:
                    if iurl not in topic_seen_urls:
                        topic_items.append(existing_by_url[iurl])
                        topic_seen_urls.add(iurl)
                    continue
                try:
                    item_html = fetcher.get(iurl)
                except CaptchaOrWafError as exc:
                    print(f"  [skip-captcha] yaklass item {iurl}: {exc}", file=sys.stderr, flush=True)
                    captcha_blocked = True
                    topic_complete = False
                    break
                except Exception as exc:
                    print(f"  [warn] yaklass item {iurl}: {exc}", file=sys.stderr, flush=True)
                    failed += 1
                    continue

                rec = parse_yaklass_item_page(
                    item_html,
                    iurl,
                    kind=item["kind"],
                    subject=topic["subject"],
                    grade=topic["grade"],
                    topic_title=topic["title"],
                    item_title=item["title"],
                )
                if rec is None:
                    continue
                rec["topic_url"] = turl
                rec["topic_slug"] = topic["topic_slug"]
                existing_by_url[iurl] = rec
                topic_items.append(rec)
                topic_seen_urls.add(iurl)
                fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
                fp.flush()
                added += 1

            if topic_items:
                md_path = _write_yaklass_topic_md(md_dir, topic, topic_items, root_lib)
                rel_md = _rel_posix(md_path, root_lib)
                for r in topic_items:
                    r["md_path"] = rel_md
                topic_records_map[turl] = topic_items

            if topic_complete:
                done_topics.add(turl)
                if t_idx % 10 == 0 or t_idx == len(all_topics):
                    state_path.write_text(
                        json.dumps(sorted(done_topics), ensure_ascii=False, indent=2) + "\n",
                        encoding="utf-8",
                    )
                    print(
                        f"  yaklass: тема {t_idx}/{len(all_topics)} (+{added} эл., "
                        f"пропущено тем={skipped_topics}, всего эл.={len(existing_by_url)})",
                        flush=True,
                    )

    state_path.write_text(
        json.dumps(sorted(done_topics), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    all_items = list(existing_by_url.values())
    by_subject: Counter[str] = Counter(r.get("subject", "") for r in all_items)
    by_kind: Counter[str] = Counter(r.get("kind", "") for r in all_items)
    total_formulas = sum(int(r.get("formula_count") or 0) for r in all_items)

    index_json_path.write_text(
        json.dumps(
            {
                "source": "yaklass",
                "subjects": selected_subjects,
                "grades": sorted(allowed_grades),
                "topics_discovered": len(all_topics),
                "topics_completed": len(done_topics),
                "total_items": len(all_items),
                "by_kind": dict(by_kind),
                "by_subject": dict(by_subject),
                "total_formulas": total_formulas,
                "captcha_blocked": captcha_blocked,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    md_index = [
        "# ЯКласс: теория и упражнения по математике (5–11 классы)",
        "",
        f"Разделы: {', '.join(selected_subjects)}.",
        f"Элементов: {len(all_items)} (теория: {by_kind.get('theory', 0)}, упражнения: {by_kind.get('exercise', 0)}), "
        f"формул LaTeX: {total_formulas}.",
        "",
        "| Раздел | Элементов |",
        "|---|---|",
    ]
    for subj_k, cnt in sorted(by_subject.items()):
        md_index.append(f"| {subj_k} | {cnt} |")
    write(base / "INDEX.md", "\n".join(md_index), root_lib)
    print(
        f"yaklass: тем={len(all_topics)}, добавлено={added}, "
        f"всего элементов={len(all_items)} (теория={by_kind.get('theory', 0)}, "
        f"упражнения={by_kind.get('exercise', 0)}), формул={total_formulas}"
    )
    return {
        "topics": len(all_topics),
        "added": added,
        "skipped_topics": skipped_topics,
        "failed": failed,
        "total": len(all_items),
        "theory": by_kind.get("theory", 0),
        "exercises": by_kind.get("exercise", 0),
        "formulas": total_formulas,
    }


# ----------------------------------------------------------------------- main


def parse_sources_arg(raw: str) -> list[str]:
    val = (raw or "all").strip().lower()
    if val in ("", "all"):
        return list(ALL_SOURCES)
    items = [part.strip() for part in val.split(",") if part.strip()]
    unknown = [s for s in items if s not in ALL_SOURCES]
    if unknown:
        raise ValueError(
            f"Неизвестные источники: {', '.join(unknown)}. Доступны: {', '.join(ALL_SOURCES)}"
        )
    return items


def main() -> None:
    global OUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--library-dir",
        type=str,
        default=None,
        help="каталог библиотеки (иначе ANYMATH_LIBRARY_DIR или library/)",
    )
    parser.add_argument(
        "--sources",
        type=str,
        default="all",
        help="источники через запятую или all: problems,ptlab,vasmirnov,mathus,mathru,umschool,yaklass",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=1000,
        help="максимум карточек problems.ru (по умолчанию 1000)",
    )
    parser.add_argument(
        "--per-section",
        type=int,
        default=100,
        help="максимум карточек problems.ru на один раздел (по умолчанию 100)",
    )
    parser.add_argument(
        "--umschool-limit",
        type=int,
        default=None,
        help="ограничение числа конспектов umschool.net (по умолчанию все)",
    )
    parser.add_argument(
        "--yaklass-subjects",
        type=str,
        default="thin",
        help="разделы ЯКласс: thin (ВиС, геометрия, ЕГЭ), all или список через запятую",
    )
    parser.add_argument(
        "--yaklass-grades",
        type=str,
        default="5-11",
        help="классы ЯКласс (например 5-11 или 7,8,9,10,11)",
    )
    parser.add_argument(
        "--yaklass-max-exercises",
        type=int,
        default=3,
        help="максимум упражнений на одну тему ЯКласс (0 — только теория, по умолчанию 3)",
    )
    parser.add_argument(
        "--yaklass-limit-topics",
        type=int,
        default=None,
        help="ограничение числа тем ЯКласс (по умолчанию без ограничения)",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        default=False,
        help="пропускать уже скачанные задачи и файлы",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.35,
        help="пауза между HTTP-запросами, с (по умолчанию 0.35)",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=1,
        help="число потоков загрузки карточек problems.ru (по умолчанию 1)",
    )
    parser.add_argument(
        "--download-images",
        action="store_true",
        default=False,
        help="скачивать изображения problems.ru в images/",
    )
    parser.add_argument(
        "--probe",
        action="store_true",
        default=False,
        help="выполнить проверку доступности всех сайтов перед выгрузкой",
    )
    args = parser.parse_args()

    lib_dir = resolve_library_dir(args.library_dir)
    OUT = lib_dir / "00-programma-i-karta-tem"
    sources = parse_sources_arg(args.sources)
    yaklass_subjects = _parse_yaklass_subjects_arg(args.yaklass_subjects)
    yaklass_grades = _parse_grades_arg(args.yaklass_grades)

    fetcher = Fetcher(delay=max(0.0, args.delay))
    try:
        if args.probe:
            probe(fetcher)

        dispatch = {
            "problems": lambda f: fetch_problems(
                f,
                max(1, args.limit),
                lib_dir=lib_dir,
                per_section=max(1, args.per_section),
                resume=args.resume,
                download_images=args.download_images,
                concurrency=max(1, args.concurrency),
            ),
            "ptlab": lambda f: fetch_ptlab(f, lib_dir=lib_dir, resume=args.resume),
            "vasmirnov": lambda f: fetch_vasmirnov(f, lib_dir=lib_dir, resume=args.resume),
            "mathus": lambda f: fetch_mathus(f, lib_dir=lib_dir),
            "mathru": lambda f: fetch_math_ru(f, lib_dir=lib_dir),
            "umschool": lambda f: fetch_umschool(
                f,
                lib_dir=lib_dir,
                resume=args.resume,
                limit=args.umschool_limit,
            ),
            "yaklass": lambda f: fetch_yaklass(
                f,
                lib_dir=lib_dir,
                subjects=yaklass_subjects,
                grades=yaklass_grades,
                include_exercises=args.yaklass_max_exercises > 0,
                max_exercises_per_topic=max(0, args.yaklass_max_exercises),
                limit_topics=args.yaklass_limit_topics,
                resume=args.resume,
            ),
        }

        for name in sources:
            try:
                dispatch[name](fetcher)
            except CaptchaOrWafError as exc:
                print(f"[skip-captcha] {name}: {exc}", file=sys.stderr)
            except Exception as exc:  # один источник не должен ронять выгрузку
                print(f"[warn] {name}: {exc}", file=sys.stderr)
    finally:
        fetcher.close()

    print(f"готово, запросов: {fetcher.count}")


if __name__ == "__main__":
    main()
