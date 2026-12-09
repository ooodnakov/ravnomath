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
from fetch import ROOT, clean, resolve_library_dir, slug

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

ALL_SOURCES = ("problems", "ptlab", "vasmirnov", "mathus", "mathru")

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
        response.raise_for_status()
        return decode(response)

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
        help="источники через запятую или all: problems,ptlab,vasmirnov,mathus,mathru",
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
        "--resume",
        action="store_true",
        default=False,
        help="пропускать уже скачанные задачи и файлы",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.3,
        help="пауза между HTTP-запросами, с (по умолчанию 0.3)",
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
        }

        for name in sources:
            try:
                dispatch[name](fetcher)
            except Exception as exc:  # один источник не должен ронять выгрузку
                print(f"[warn] {name}: {exc}", file=sys.stderr)
    finally:
        fetcher.close()

    print(f"готово, запросов: {fetcher.count}")


if __name__ == "__main__":
    main()
