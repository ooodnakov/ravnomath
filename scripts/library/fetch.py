"""Выгрузка текстов учебных источников в library/.

Запуск (из корня репозитория):
    .venv/Scripts/python.exe scripts/library/fetch.py            # всё
    .venv/Scripts/python.exe scripts/library/fetch.py sdamgia --exams all --problems 5 --resume
    .venv/Scripts/python.exe scripts/library/fetch.py sdamgia --library-dir ./library --exams oge,ege

Источники: interneturok (5-6 класс), sdamgia (ВПР 5-8, ОГЭ, ЕГЭ профиль и база:
каталоги и задачи в JSONL), fipi (навигатор, открытый банк, демоверсия/спецификация/
кодификатор 2026), edsoo (федеральная программа 5-9), mathprosto (уроки по темам
с формулами-картинками), а также делегирование к umschool и yaklass (extra_sources.py).
Моиуроки.рф пишет только статус (домен не резолвится).

library/ в .gitignore: это локальная копия чужих материалов, не для репозитория.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import threading
import time
import zipfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

import requests
from bs4 import BeautifulSoup, NavigableString, Tag
from bs4.element import Comment

ROOT = Path(__file__).resolve().parents[2]


def _configure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


_configure_utf8_stdio()


def resolve_library_dir(cli_dir: str | Path | None = None) -> Path:
    """Определяет каталог библиотеки: --library-dir -> ANYMATH_LIBRARY_DIR -> ROOT/library."""
    if cli_dir:
        return Path(cli_dir).expanduser().resolve()
    env_dir = os.environ.get("ANYMATH_LIBRARY_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return ROOT / "library"


OUT = resolve_library_dir()
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "ru-RU,ru;q=0.9"}

SDAMGIA = "https://mathb-ege.sdamgia.ru"
SDAMGIA_EXAMS: dict[str, dict] = {
    "vpr5": {
        "base_url": "https://math5-vpr.sdamgia.ru",
        "grade": 5,
        "subject": "Математика",
        "title": "ВПР 5 класс, математика",
    },
    "vpr6": {
        "base_url": "https://math6-vpr.sdamgia.ru",
        "grade": 6,
        "subject": "Математика",
        "title": "ВПР 6 класс, математика",
    },
    "vpr7": {
        "base_url": "https://math7-vpr.sdamgia.ru",
        "grade": 7,
        "subject": "Алгебра",
        "title": "ВПР 7 класс, математика",
    },
    "vpr8": {
        "base_url": "https://math8-vpr.sdamgia.ru",
        "grade": 8,
        "subject": "Алгебра",
        "title": "ВПР 8 класс, математика",
    },
    "oge": {
        "base_url": "https://math-oge.sdamgia.ru",
        "grade": 9,
        "subject": "Подготовка к ОГЭ",
        "title": "ОГЭ, математика",
    },
    "ege": {
        "base_url": "https://math-ege.sdamgia.ru",
        "grade": 11,
        "subject": "Подготовка к ЕГЭ",
        "title": "ЕГЭ, профильная математика",
    },
    "egeb": {
        "base_url": "https://mathb-ege.sdamgia.ru",
        "grade": 11,
        "subject": "Подготовка к ЕГЭ",
        "title": "ЕГЭ, базовая математика",
    },
}
SDAMGIA_EXAM_ORDER = tuple(SDAMGIA_EXAMS.keys())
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
    text = (
        text.replace("\u00ad", "")
        .replace("\u2009", " ")
        .replace("\u202f", " ")
        .replace("\u00a0", " ")
    )
    return re.sub(r"[ \t]+", " ", text).strip()


class CaptchaOrWafError(RuntimeError):
    """Выбрасывается при обнаружении CAPTCHA- или WAF-страницы без попыток обхода."""


_CAPTCHA_TITLE_RE = re.compile(
    r"just a moment|attention required|verify you are human|вы не робот|"
    r"подтвердите,?\s+что\s+вы\s+не\s+робот|проверка\s+браузера|"
    r"ddos-guard|access denied|qrator",
    re.I,
)
_CAPTCHA_MARKER_RE = re.compile(
    r"cf-turnstile|challenges\.cloudflare\.com/turnstile|cdn-cgi/challenge-platform|"
    r"smartcaptcha\.yandexcloud\.net|captcha\.yandex|g-recaptcha|h-captcha|altcha|"
    r"checking your browser before accessing",
    re.I,
)


def detect_captcha_or_waf(html: str, *, status_code: int = 200, url: str = "") -> str | None:
    """Возвращает причину блокировки, если ответ является CAPTCHA/WAF-заглушкой, иначе None.

    Обычные страницы с длинным контентом, на которых капча подключена лишь в форме
    обратной связи (например, edsoo.ru или math100.ru), не считаются блокировкой.
    """
    if status_code in (401, 403) and _CAPTCHA_MARKER_RE.search(html or ""):
        return f"HTTP {status_code} WAF/CAPTCHA ({url})"
    if not html:
        return None
    title_match = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    title_text = clean(title_match.group(1)) if title_match else ""
    if title_text and _CAPTCHA_TITLE_RE.search(title_text):
        return f"CAPTCHA/WAF interstitial title={title_text!r} ({url})"
    # Короткая HTML-заглушка с маркером капчи без основного текста статьи.
    if len(html) < 25000 and _CAPTCHA_MARKER_RE.search(html):
        stripped = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.I | re.S)
        visible = clean(re.sub(r"<[^>]+>", " ", stripped))
        if len(visible) < 600:
            return f"CAPTCHA/WAF gate ({url})"
    return None


class Fetcher:
    def __init__(
        self,
        delay: float = 0.35,
        *,
        backoff_429: float = 20.0,
        max_backoff_429: float = 120.0,
        session_factory=None,
        clock=None,
        sleep_fn=None,
    ) -> None:
        self._session_factory = session_factory or self._default_session_factory
        self._owner_tid = threading.get_ident()
        self.session = self._session_factory()
        self._local = threading.local()
        self._local.session = self.session
        self.delay = delay
        self.backoff_429 = backoff_429
        self.max_backoff_429 = max_backoff_429
        self._clock = clock
        self._sleep_fn = sleep_fn
        self._state_lock = threading.Lock()
        self._cooldown_until = 0.0
        self._consecutive_429 = 0
        self.count = 0

    @staticmethod
    def _default_session_factory() -> requests.Session:
        session = requests.Session()
        session.headers.update(HEADERS)
        return session

    def _get_session(self):
        if threading.get_ident() == self._owner_tid:
            return self.session
        session = getattr(self._local, "session", None)
        if session is None:
            session = self._session_factory()
            self._local.session = session
        return session

    def _now(self) -> float:
        return self._clock() if self._clock is not None else time.monotonic()

    def _sleep(self, seconds: float) -> None:
        if seconds <= 0:
            return
        if self._sleep_fn is not None:
            self._sleep_fn(seconds)
        else:
            time.sleep(seconds)

    @staticmethod
    def _parse_retry_after(value: str | None) -> float:
        if not value:
            return 0.0
        try:
            return max(0.0, min(float(value.strip()), 300.0))
        except ValueError:
            return 0.0

    def _wait_for_cooldown(self) -> bool:
        slept = False
        while True:
            with self._state_lock:
                target = self._cooldown_until
            remaining = target - self._now()
            if remaining <= 0:
                return slept
            self._sleep(remaining)
            slept = True
            if self._now() < target:
                with self._state_lock:
                    if self._cooldown_until <= target:
                        return slept

    def _register_429(self, retry_after_header: str | None) -> float:
        retry_after = self._parse_retry_after(retry_after_header)
        with self._state_lock:
            now = self._now()
            if now >= self._cooldown_until:
                self._consecutive_429 += 1
            base_wait = min(self.backoff_429 * self._consecutive_429, self.max_backoff_429)
            wait_sec = max(base_wait, retry_after)
            target = now + wait_sec
            if target > self._cooldown_until:
                self._cooldown_until = target
            return max(0.0, self._cooldown_until - now)

    def get(self, url: str, *, binary: bool = False, tries: int = 5):
        last: Exception | None = None
        session = self._get_session()
        for attempt in range(tries):
            try:
                slept_cooldown = self._wait_for_cooldown()
                if not slept_cooldown and getattr(self._local, "has_requested", False) and self.delay > 0:
                    self._sleep(self.delay)
                    self._wait_for_cooldown()
                self._local.has_requested = True
                response = session.get(url, timeout=45)
                with self._state_lock:
                    self.count += 1
                if response.status_code == 429:
                    headers = getattr(response, "headers", None) or {}
                    wait_sec = self._register_429(headers.get("Retry-After"))
                    last = RuntimeError(f"HTTP 429 Too Many Requests ({url})")
                    print(f"  429 {url}: общая пауза {wait_sec:.1f} с", file=sys.stderr)
                    continue
                if not binary:
                    gate_reason = detect_captcha_or_waf(
                        response.text, status_code=response.status_code, url=url
                    )
                    if gate_reason:
                        raise CaptchaOrWafError(gate_reason)
                response.raise_for_status()
                with self._state_lock:
                    self._consecutive_429 = 0
                return response.content if binary else response.text
            except CaptchaOrWafError:
                raise
            except Exception as exc:  # сеть, таймаут, 5xx
                last = exc
                if attempt + 1 < tries:
                    self._sleep(min(2 * (attempt + 1), 10))
        raise RuntimeError(f"не удалось получить {url}: {last}")


def _display_path(path: Path, base_dir: Path | None = None) -> str:
    for root in (base_dir, ROOT):
        if root is None:
            continue
        try:
            return str(path.relative_to(root))
        except ValueError:
            continue
    return str(path)


def write(path: Path, text: str, base_dir: Path | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")
    print(f"  -> {_display_path(path, base_dir)}")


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

SDAMGIA_UI_IMG_PREFIXES = ("/img/", "img/", "data:")
SDAMGIA_NOISE_RE = re.compile(
    r"Спрятать решение|Показать решение|Нажмите, чтобы решить задание\.|"
    r"Сообщить об ошибке|Добавить в избранное"
)


def _parse_sdamgia_theme_header(name_el: Tag) -> tuple[str, str]:
    """Извлекает (theme_num, theme_name) из заголовка темы каталога СДАМ ГИА."""
    num_el = name_el.find("span", class_="pcat_num")
    name_copy = BeautifulSoup(str(name_el), "lxml")
    for span in name_copy.find_all("span"):
        span.decompose()
    cleaned_name = clean(name_copy.get_text(" ")).strip(" .")

    if num_el:
        return clean(num_el.get_text()), cleaned_name

    # Убираем возможный префикс теории («Т Задания Д5. ...») перед парсингом номера.
    normalized = re.sub(r"^[ТT]\s+(?=Задания?\b)", "", cleaned_name)
    m_extra = re.match(r"^(?:Задания?\s+)?([А-ЯA-Z]?\d+[^.]*)\.\s*(.+)$", normalized)
    if m_extra:
        return clean(m_extra.group(1)), clean(m_extra.group(2)).strip(" .")
    return "", normalized.strip(" .")


def parse_sdamgia_catalog(html: str, base_url: str) -> list[dict]:
    """Разбирает /prob_catalog для любого экзамена СДАМ ГИА (включая задания Д1..Д38 и листовые темы)."""
    soup = BeautifulSoup(html, "lxml")
    themes: list[dict] = []
    seen_cats: set[str] = set()

    for row in soup.select(".cat_category"):
        if row.find_parent("div", class_="cat_children"):
            continue
        name_el = row.find("b", class_="cat_name")
        if name_el:
            num_text, theme_name = _parse_sdamgia_theme_header(name_el)
            items: list[dict] = []
            for item in row.select(".cat_children > .cat_category"):
                link = item.find("a", class_="cat_name", href=True)
                if not link:
                    continue
                href = link["href"]
                cat_id = str(item.get("data-id") or "").strip()
                if not cat_id:
                    m_cid = re.search(r"category_id=(\d+)", href)
                    cat_id = m_cid.group(1) if m_cid else ""
                if not cat_id or cat_id in seen_cats:
                    continue
                seen_cats.add(cat_id)
                count_el = item.find("div", class_="cat_count")
                count_digits = re.search(r"\d+", clean(count_el.get_text())) if count_el else None
                items.append(
                    {
                        "id": cat_id,
                        "name": clean(link.get_text(" ")),
                        "url": urljoin(base_url.rstrip("/") + "/", href),
                        "count": int(count_digits.group(0)) if count_digits else 0,
                    }
                )
            if items:
                themes.append({"num": num_text, "name": theme_name, "items": items})
                continue

        # Листовая категория верхнего уровня без .cat_children (например, ВПР 5: Д1, Д8, Д9, Д15-Д17).
        leaf_link = row.find("a", class_="cat_name", href=True)
        if not leaf_link or leaf_link.find_parent("div", class_="cat_children"):
            continue
        href = leaf_link["href"]
        cat_id = str(row.get("data-id") or "").strip()
        if not cat_id:
            m_cid = re.search(r"category_id=(\d+)", href)
            cat_id = m_cid.group(1) if m_cid else ""
        if not cat_id or cat_id in seen_cats:
            continue
        seen_cats.add(cat_id)
        num_text, theme_name = _parse_sdamgia_theme_header(leaf_link)
        count_el = row.find("div", class_="cat_count")
        count_digits = re.search(r"\d+", clean(count_el.get_text())) if count_el else None
        themes.append(
            {
                "num": num_text,
                "name": theme_name,
                "items": [
                    {
                        "id": cat_id,
                        "name": theme_name or clean(leaf_link.get_text(" ")),
                        "url": urljoin(base_url.rstrip("/") + "/", href),
                        "count": int(count_digits.group(0)) if count_digits else 0,
                    }
                ],
            }
        )
    return themes


def sdamgia_catalog(fetcher: Fetcher, base_url: str = SDAMGIA) -> list[dict]:
    return parse_sdamgia_catalog(fetcher.get(f"{base_url.rstrip('/')}/prob_catalog"), base_url)


def sdamgia_page_url(category_url: str, page: int) -> str:
    """Формирует URL страницы каталога /test?filter=all&category_id=X&page=N."""
    parsed = urlparse(category_url)
    params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    params.setdefault("filter", "all")
    params["page"] = str(page)
    return urlunparse(parsed._replace(query=urlencode(params)))


def target_dir(theme_name: str, item_name: str) -> str:
    haystack = f"{theme_name} {item_name}".lower()
    for folder, pattern in TOPIC_DIRS:
        if re.search(pattern, haystack):
            return folder
    return DEFAULT_DIR


def _is_sdamgia_formula_img(img: Tag) -> bool:
    classes = [c.lower() for c in (img.get("class") or [])]
    src = (img.get("src") or "").strip()
    return "tex" in classes or "/formula/svg/" in src or "/formula/" in src


def _is_sdamgia_ui_img(img: Tag) -> bool:
    classes = [c.lower() for c in (img.get("class") or [])]
    src = (img.get("src") or "").strip()
    if not src:
        return True
    if any(c in ("briefcase", "icon") for c in classes):
        return True
    lower = src.lower()
    if lower.startswith(SDAMGIA_UI_IMG_PREFIXES) or "/img/" in lower:
        return True
    return False


def _extract_sdamgia_fragment(
    node: Tag,
    *,
    base_url: str,
    pid: str,
    skip_formula_svg: bool,
    record_figures: bool,
    formula_alts: list[str],
    figure_urls: list[str],
    fetcher: Fetcher | None = None,
    images_dir: Path | None = None,
) -> str:
    """Извлекает чистый текст из .pbody/.probtext/.solution/.answer с обработкой формул и рисунков."""
    clone = BeautifulSoup(str(node), "lxml")
    for bad in clone.select("script, style, noscript, .prob_crits"):
        bad.decompose()

    for sup in clone.find_all("sup"):
        txt = clean(sup.get_text(" "))
        if txt:
            sup.replace_with(clone.new_string(f"^{{{txt}}}" if len(txt) > 1 else f"^{txt}"))
        else:
            sup.decompose()
    for sub in clone.find_all("sub"):
        txt = clean(sub.get_text(" "))
        if txt:
            sub.replace_with(clone.new_string(f"_{{{txt}}}" if len(txt) > 1 else f"_{txt}"))
        else:
            sub.decompose()

    for img in list(clone.find_all("img")):
        src = (img.get("src") or "").strip()
        if _is_sdamgia_formula_img(img):
            alt_clean = clean(img.get("alt") or "")
            if alt_clean:
                formula_alts.append(alt_clean)
            if skip_formula_svg or fetcher is None or images_dir is None:
                replacement = f" [[tex: {alt_clean}]] " if alt_clean else " "
                img.replace_with(clone.new_string(replacement))
            else:
                url = urljoin(base_url.rstrip("/") + "/", src)
                match = re.search(r"/([0-9a-fA-F]+)\.svg", url)
                name = f"{pid}-{match.group(1)}.svg" if match else ""
                if name:
                    images_dir.mkdir(parents=True, exist_ok=True)
                    try:
                        (images_dir / name).write_bytes(fetcher.get(url, binary=True))
                        alt_safe = (alt_clean or "формула").replace("[", "(").replace("]", ")")
                        img.replace_with(clone.new_string(f" ![{alt_safe}](images/{name}) "))
                        continue
                    except Exception:
                        pass
                replacement = f" [[tex: {alt_clean}]] " if alt_clean else " "
                img.replace_with(clone.new_string(replacement))
            continue

        if _is_sdamgia_ui_img(img):
            img.decompose()
            continue

        full_url = urljoin(base_url.rstrip("/") + "/", src)
        if record_figures and full_url not in figure_urls:
            figure_urls.append(full_url)
        if not skip_formula_svg and fetcher is not None and images_dir is not None and "/get_file" in src:
            file_id = src.split("=")[-1]
            name = f"{pid}-{file_id}.png"
            images_dir.mkdir(parents=True, exist_ok=True)
            try:
                (images_dir / name).write_bytes(fetcher.get(full_url, binary=True))
                alt_safe = (clean(img.get("alt") or "") or "рисунок").replace("[", "(").replace("]", ")")
                img.replace_with(clone.new_string(f" ![{alt_safe}](images/{name}) "))
                continue
            except Exception:
                pass
        img.decompose()

    chunks: list[str] = []

    def walk(el) -> None:
        if isinstance(el, Comment):
            return
        if isinstance(el, NavigableString):
            chunks.append(str(el))
            return
        if not isinstance(el, Tag):
            return
        name = (el.name or "").lower()
        if name in ("script", "style", "noscript"):
            return
        if name == "br":
            chunks.append("\n")
            return
        if name in ("p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"):
            chunks.append("\n")
            for child in el.children:
                walk(child)
            chunks.append("\n")
            return
        if name in ("td", "th"):
            for child in el.children:
                walk(child)
            chunks.append(" ")
            return
        for child in el.children:
            walk(child)

    walk(clone)
    raw_text = "".join(chunks)
    raw_text = raw_text.replace("\u00ad", "").replace("\u2009", " ").replace("\u202f", " ").replace("\u00a0", " ")
    raw_text = SDAMGIA_NOISE_RE.sub("", raw_text)
    raw_text = re.split(r"Аналоги к заданию", raw_text)[0]
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw_text.splitlines()]
    text = "\n".join(line for line in lines if line)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _extract_problem_id(container: Tag, box: Tag) -> str:
    cid = str(container.get("id") or "")
    m = re.search(r"problem_(\d+)", cid)
    if m:
        return m.group(1)
    for scope in (box, container):
        link = scope.select_one('a[href*="problem?id="]')
        if link:
            m_link = re.search(r"id=(\d+)", link.get("href") or "")
            if m_link:
                return m_link.group(1)
    sol = box.select_one(".solution")
    if sol and sol.get("id"):
        m_sol = re.search(r"sol(\d+)", str(sol.get("id")))
        if m_sol:
            return m_sol.group(1)
    return ""


def _clean_answer_text(raw: str) -> str:
    text = clean(raw)
    text = re.sub(r"^Ответ\s*:\s*", "", text, flags=re.I).strip()
    return text


def _fallback_answer_from_solution(solution_text: str) -> str:
    if not solution_text:
        return ""
    matches = list(re.finditer(r"(?:^|\n|\s)Ответ\s*:\s*(.+)$", solution_text, flags=re.I | re.S))
    if not matches:
        return ""
    tail = matches[-1].group(1).strip()
    first_line = tail.splitlines()[0].strip()
    return first_line.rstrip(".")


def parse_sdamgia_problem_box(
    container: Tag,
    *,
    base_url: str,
    exam: str,
    grade: int,
    subject: str,
    theme_num: str,
    theme_name: str,
    category_id: str,
    category_name: str,
    skip_formula_svg: bool = True,
    fetcher: Fetcher | None = None,
    images_dir: Path | None = None,
    fallback_pid: str = "",
) -> dict | None:
    """Разбирает один .problem_container (или .prob_maindiv) в структурированную запись."""
    box = (
        container.select_one(".prob_maindiv:not([id^='submaindiv'])")
        or container.select_one(".prob_maindiv")
        or container
    )
    pid = _extract_problem_id(container, box) or fallback_pid
    if not pid:
        return None

    formula_alts: list[str] = []
    figure_urls: list[str] = []

    # Собираем условие только из .nobreak (.probtext + .pbody), избегая .prob_crits и .solution.
    nobreak = box.select_one(".nobreak")
    prompt_nodes: list[Tag] = []
    if nobreak is not None:
        for child in nobreak.select(".probtext, .pbody"):
            if child.find_parent(class_="probtext") is not None:
                continue
            if child.find_parent(class_="prob_crits") is not None:
                continue
            prompt_nodes.append(child)
    else:
        for child in box.select(".probtext, .pbody"):
            if child.find_parent(class_="probtext") is not None:
                continue
            if child.find_parent(class_="prob_crits") is not None:
                continue
            if child.find_parent(class_="solution") is not None:
                continue
            prompt_nodes.append(child)

    prompt_parts = [
        _extract_sdamgia_fragment(
            node,
            base_url=base_url,
            pid=pid,
            skip_formula_svg=skip_formula_svg,
            record_figures=True,
            formula_alts=formula_alts,
            figure_urls=figure_urls,
            fetcher=fetcher,
            images_dir=images_dir,
        )
        for node in prompt_nodes
    ]
    prompt = "\n\n".join(part for part in prompt_parts if part).strip()

    ans_node = box.select_one(".answer")
    answer = ""
    if ans_node is not None:
        answer = _clean_answer_text(
            _extract_sdamgia_fragment(
                ans_node,
                base_url=base_url,
                pid=pid,
                skip_formula_svg=skip_formula_svg,
                record_figures=False,
                formula_alts=formula_alts,
                figure_urls=figure_urls,
                fetcher=fetcher,
                images_dir=images_dir,
            )
        )

    sol_node = box.select_one(".solution")
    solution = ""
    if sol_node is not None:
        sol_clone = BeautifulSoup(str(sol_node), "lxml")
        for nested_ans in sol_clone.select(".answer"):
            nested_ans.decompose()
        solution = _extract_sdamgia_fragment(
            sol_clone,
            base_url=base_url,
            pid=pid,
            skip_formula_svg=skip_formula_svg,
            record_figures=False,
            formula_alts=formula_alts,
            figure_urls=figure_urls,
            fetcher=fetcher,
            images_dir=images_dir,
        )
        solution = re.sub(r"^Решение\s*\.?\s*", "", solution, flags=re.I).strip()

    if not answer and solution:
        answer = _fallback_answer_from_solution(solution)

    return {
        "source": "sdamgia",
        "exam": exam,
        "grade": grade,
        "subject": subject,
        "problem_id": pid,
        "url": f"{base_url.rstrip('/')}/problem?id={pid}",
        "theme_num": str(theme_num),
        "theme_name": theme_name,
        "category_id": str(category_id),
        "category_name": category_name,
        "prompt": prompt,
        "solution": solution,
        "answer": answer,
        "has_figure": bool(figure_urls),
        "figure_urls": figure_urls,
        "formula_alts": formula_alts,
    }


def parse_sdamgia_test_page(
    html: str,
    *,
    base_url: str,
    exam: str,
    grade: int,
    subject: str,
    theme_num: str,
    theme_name: str,
    category_id: str,
    category_name: str,
    skip_formula_svg: bool = True,
    fetcher: Fetcher | None = None,
    images_dir: Path | None = None,
) -> list[dict]:
    """Извлекает все задачи со страницы /test?filter=all&category_id=X&page=N."""
    soup = BeautifulSoup(html, "lxml")
    records: list[dict] = []
    for pc in soup.select(".problem_container"):
        rec = parse_sdamgia_problem_box(
            pc,
            base_url=base_url,
            exam=exam,
            grade=grade,
            subject=subject,
            theme_num=theme_num,
            theme_name=theme_name,
            category_id=category_id,
            category_name=category_name,
            skip_formula_svg=skip_formula_svg,
            fetcher=fetcher,
            images_dir=images_dir,
        )
        if rec:
            records.append(rec)
    return records


def _fetch_sdamgia_problem_fallback(
    fetcher: Fetcher,
    *,
    base_url: str,
    exam: str,
    grade: int,
    subject: str,
    theme_num: str,
    theme_name: str,
    category_id: str,
    category_name: str,
    pid: str,
    skip_formula_svg: bool,
    images_dir: Path | None,
) -> dict | None:
    html = fetcher.get(f"{base_url.rstrip('/')}/problem?id={pid}")
    soup = BeautifulSoup(html, "lxml")
    container = soup.select_one(".prob_maindiv") or soup
    rec = parse_sdamgia_problem_box(
        container,
        base_url=base_url,
        exam=exam,
        grade=grade,
        subject=subject,
        theme_num=theme_num,
        theme_name=theme_name,
        category_id=category_id,
        category_name=category_name,
        skip_formula_svg=skip_formula_svg,
        fetcher=fetcher,
        images_dir=images_dir,
        fallback_pid=pid,
    )
    return rec


def _load_existing_jsonl(path: Path) -> tuple[list[dict], set[str], Counter[str]]:
    records: list[dict] = []
    seen_ids: set[str] = set()
    cat_counts: Counter[str] = Counter()
    if not path.exists():
        return records, seen_ids, cat_counts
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
            if not pid or pid in seen_ids:
                continue
            seen_ids.add(pid)
            cat_id = str(obj.get("category_id") or "")
            if cat_id:
                cat_counts[cat_id] += 1
            records.append(obj)
    return records, seen_ids, cat_counts


def _write_jsonl_atomic(path: Path, records: list[dict]) -> None:
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with tmp_path.open("w", encoding="utf-8") as fp:
        for obj in records:
            fp.write(json.dumps(obj, ensure_ascii=False) + "\n")
    os.replace(tmp_path, path)


def sdamgia_category_target(item_count: int, per_category: int) -> int:
    """Целевое число задач на подтему: min(item_count, per_category) при item_count > 0."""
    if item_count > 0:
        return min(item_count, per_category)
    return per_category


def _format_legacy_problem_md(rec: dict) -> str:
    parts = [f"### Задача {rec['problem_id']}", "", f"Источник: {rec['url']}", "", rec["prompt"]]
    if rec.get("solution"):
        parts += ["", "Решение.", "", rec["solution"]]
    if rec.get("answer"):
        parts += ["", f"Ответ: {rec['answer']}"]
    return "\n".join(parts) + "\n"


def _parse_csv_set(raw: str | None) -> set[str] | None:
    if not raw:
        return None
    parts = {part.strip() for part in raw.split(",") if part.strip()}
    return parts or None


def audit_sdamgia_coverage(
    fetcher: Fetcher,
    *,
    out_dir: Path,
    exams: list[str] | None = None,
    sdamgia_subdir: str = "sdamgia",
    extra_subdir: str | None = None,
) -> dict[str, dict]:
    """Сравнивает живые каталоги СДАМ ГИА с локальными JSONL и возвращает отчёт по пробелам."""
    selected = exams or list(SDAMGIA_EXAM_ORDER)
    report: dict[str, dict] = {}
    for exam in selected:
        if exam not in SDAMGIA_EXAMS:
            continue
        meta = SDAMGIA_EXAMS[exam]
        base_url = meta["base_url"]
        themes = sdamgia_catalog(fetcher, base_url)
        existing_pids: set[str] = set()
        cat_counts: Counter[str] = Counter()
        candidate_paths = [out_dir / sdamgia_subdir / exam / "problems.jsonl"]
        if extra_subdir and extra_subdir != sdamgia_subdir:
            candidate_paths.append(out_dir / extra_subdir / exam / "problems.jsonl")
        for jl_path in candidate_paths:
            if not jl_path.exists():
                continue
            recs, _, _ = _load_existing_jsonl(jl_path)
            for rec in recs:
                pid = str(rec.get("problem_id") or "")
                if not pid or pid in existing_pids:
                    continue
                existing_pids.add(pid)
                cid = str(rec.get("category_id") or "")
                if cid:
                    cat_counts[cid] += 1

        total_cats = 0
        covered_cats = 0
        catalog_total = 0
        missing_categories: list[dict] = []
        shortfall_categories: list[dict] = []
        for theme in themes:
            for item in theme["items"]:
                total_cats += 1
                avail = int(item.get("count") or 0)
                have = cat_counts.get(str(item["id"]), 0)
                catalog_total += avail
                if have > 0:
                    covered_cats += 1
                if avail > 0 and have == 0:
                    missing_categories.append(
                        {
                            "theme_num": theme["num"],
                            "theme_name": theme["name"],
                            "category_id": item["id"],
                            "category_name": item["name"],
                            "available": avail,
                        }
                    )
                elif avail > have:
                    shortfall_categories.append(
                        {
                            "theme_num": theme["num"],
                            "theme_name": theme["name"],
                            "category_id": item["id"],
                            "category_name": item["name"],
                            "have": have,
                            "available": avail,
                            "missing": avail - have,
                        }
                    )

        report[exam] = {
            "base_url": base_url,
            "themes": len(themes),
            "catalog_categories": total_cats,
            "covered_categories": covered_cats,
            "catalog_problems": catalog_total,
            "local_problems": len(existing_pids),
            "missing_categories": missing_categories,
            "shortfall_categories": shortfall_categories,
        }
    return report


def fetch_sdamgia_exam(
    fetcher: Fetcher,
    exam: str,
    *,
    out_dir: Path,
    per_category: int = 5,
    skip_formula_svg: bool = True,
    resume: bool = False,
    legacy_md: bool = False,
    concurrency: int = 1,
    sdamgia_subdir: str = "sdamgia",
    categories: set[str] | None = None,
    themes: set[str] | None = None,
    exclude_jsonl_dir: Path | None = None,
) -> dict[str, int]:
    meta = SDAMGIA_EXAMS[exam]
    base_url = meta["base_url"]
    grade = meta["grade"]
    subject = meta["subject"]
    title = meta["title"]

    exam_dir = out_dir / sdamgia_subdir / exam
    exam_dir.mkdir(parents=True, exist_ok=True)
    jsonl_path = exam_dir / "problems.jsonl"
    images_dir = exam_dir / "images"

    print(f"sdamgia/{exam}: каталог ({base_url})", flush=True)
    catalog_themes = sdamgia_catalog(fetcher, base_url)
    catalog_lines = [
        f"# РЕШУ ({title}): каталог заданий",
        "",
        f"Источник: {base_url}/prob_catalog",
        "",
    ]
    tasks: list[tuple[int, dict, dict]] = []
    normalized_theme_filter = {t.strip().upper() for t in themes} if themes else None
    for theme in catalog_themes:
        prefix = f"Т{theme['num']}. " if theme["num"] else ""
        catalog_lines += [f"## {prefix}{theme['name']}", ""]
        theme_num_norm = str(theme["num"] or "").strip().upper()
        for item in theme["items"]:
            catalog_lines.append(
                f"- {item['name']} — {item['count']} заданий (category_id={item['id']})"
            )
            if categories is not None and str(item["id"]) not in categories:
                continue
            if normalized_theme_filter is not None and theme_num_norm not in normalized_theme_filter:
                continue
            tasks.append((len(tasks), theme, item))
        catalog_lines.append("")
    total_subcats = len(tasks)
    write(exam_dir / "catalog.md", "\n".join(catalog_lines), out_dir)
    if exam == "egeb" and legacy_md:
        write(out_dir / "09-podgotovka-k-ege" / "sdamgia-katalog.md", "\n".join(catalog_lines), out_dir)

    existing: list[dict] = []
    seen_ids: set[str] = set()
    cat_counts: Counter[str] = Counter()
    if resume and jsonl_path.exists():
        existing, seen_ids, cat_counts = _load_existing_jsonl(jsonl_path)
        _write_jsonl_atomic(jsonl_path, existing)
        print(f"  resume: загружено {len(seen_ids)} существующих задач", flush=True)

    excluded_count = 0
    if exclude_jsonl_dir is not None:
        base_jsonl = exclude_jsonl_dir / exam / "problems.jsonl"
        if base_jsonl.exists() and base_jsonl.resolve() != jsonl_path.resolve():
            _, base_ids, base_cat_counts = _load_existing_jsonl(base_jsonl)
            for pid in base_ids:
                if pid not in seen_ids:
                    seen_ids.add(pid)
                    excluded_count += 1
            for cid, cnt in base_cat_counts.items():
                cat_counts[cid] += cnt
            print(
                f"  exclude: учтено {excluded_count} уже выгруженных задач из {base_jsonl.parent.name}",
                flush=True,
            )

    seen_by_cat_order: dict[str, int] = {pid: -1 for pid in seen_ids}
    added_by_pid: dict[str, tuple[int, int, dict]] = {}
    mode = "a" if (resume and jsonl_path.exists()) else "w"
    added = 0
    skipped_cats = 0
    done_subcats = 0
    workers = max(1, int(concurrency))
    state_lock = threading.Lock()
    progress_step = 25 if total_subcats >= 25 else 0

    with jsonl_path.open(mode, encoding="utf-8") as fp:
        def process_subcategory(cat_order_idx: int, theme: dict, item: dict) -> None:
            nonlocal added, skipped_cats, done_subcats
            cat_id = str(item["id"])
            item_count = int(item.get("count") or 0)
            target = sdamgia_category_target(item_count, per_category)

            with state_lock:
                existing_in_cat = cat_counts.get(cat_id, 0)
                if (resume or exclude_jsonl_dir is not None) and existing_in_cat >= target:
                    skipped_cats += 1
                    done_subcats += 1
                    if progress_step and (done_subcats % progress_step == 0 or done_subcats == total_subcats):
                        print(
                            f"  [{exam}] {done_subcats}/{total_subcats} подтем "
                            f"(пропущено={skipped_cats}, добавлено={added}, всего={len(seen_ids)})",
                            flush=True,
                        )
                    return

            collected_for_cat: list[dict] = []
            seen_on_cat: set[str] = set()
            page = 1
            max_pages = max(1, target + 2)
            seq_in_cat = 0

            while page <= max_pages:
                with state_lock:
                    cur_cat_count = cat_counts.get(cat_id, 0)
                if len(seen_on_cat) >= target or cur_cat_count >= target:
                    break

                page_url = sdamgia_page_url(item["url"], page)
                try:
                    html = fetcher.get(page_url)
                except Exception as exc:
                    print(f"  [warn] {exam} cat={cat_id} p={page}: {exc}", file=sys.stderr, flush=True)
                    break

                parsed = parse_sdamgia_test_page(
                    html,
                    base_url=base_url,
                    exam=exam,
                    grade=grade,
                    subject=subject,
                    theme_num=theme["num"],
                    theme_name=theme["name"],
                    category_id=cat_id,
                    category_name=item["name"],
                    skip_formula_svg=skip_formula_svg,
                    fetcher=None if skip_formula_svg else fetcher,
                    images_dir=None if skip_formula_svg else images_dir,
                )
                if not parsed:
                    break

                new_on_page = 0
                reached_target = False
                for rec in parsed:
                    pid = rec["problem_id"]
                    if pid in seen_on_cat:
                        continue
                    seen_on_cat.add(pid)
                    new_on_page += 1
                    item_seq = seq_in_cat
                    seq_in_cat += 1

                    with state_lock:
                        prev_owner = seen_by_cat_order.get(pid)
                        should_fetch_or_write = prev_owner is None or cat_order_idx < prev_owner

                    if should_fetch_or_write:
                        if not rec["prompt"]:
                            try:
                                fb = _fetch_sdamgia_problem_fallback(
                                    fetcher,
                                    base_url=base_url,
                                    exam=exam,
                                    grade=grade,
                                    subject=subject,
                                    theme_num=theme["num"],
                                    theme_name=theme["name"],
                                    category_id=cat_id,
                                    category_name=item["name"],
                                    pid=pid,
                                    skip_formula_svg=skip_formula_svg,
                                    images_dir=None if skip_formula_svg else images_dir,
                                )
                                if fb and fb["prompt"]:
                                    rec = fb
                            except Exception as exc:
                                print(f"  [warn] fallback {exam} id={pid}: {exc}", file=sys.stderr, flush=True)

                        if rec["prompt"]:
                            with state_lock:
                                cur_owner = seen_by_cat_order.get(pid)
                                if cur_owner is None:
                                    seen_ids.add(pid)
                                    seen_by_cat_order[pid] = cat_order_idx
                                    cat_counts[cat_id] += 1
                                    collected_for_cat.append(rec)
                                    if workers > 1:
                                        added_by_pid[pid] = (cat_order_idx, item_seq, rec)
                                    fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
                                    fp.flush()
                                    added += 1
                                elif workers > 1 and cat_order_idx < cur_owner:
                                    old_entry = added_by_pid.get(pid)
                                    if old_entry is not None:
                                        old_cat_id = str(old_entry[2].get("category_id") or "")
                                        if old_cat_id:
                                            cat_counts[old_cat_id] = max(0, cat_counts[old_cat_id] - 1)
                                    seen_by_cat_order[pid] = cat_order_idx
                                    cat_counts[cat_id] += 1
                                    collected_for_cat.append(rec)
                                    added_by_pid[pid] = (cat_order_idx, item_seq, rec)

                    with state_lock:
                        cur_cat_count = cat_counts.get(cat_id, 0)
                    if len(seen_on_cat) >= target or cur_cat_count >= target:
                        reached_target = True
                        break

                if reached_target or new_on_page == 0:
                    break
                if item_count > 0 and len(seen_on_cat) >= item_count:
                    break
                page += 1

            if legacy_md and collected_for_cat:
                folder = target_dir(theme["name"], item["name"])
                md_path = out_dir / folder / f"sdamgia-{exam}-t{theme['num']}-{slug(item['name'])}.md"
                if exam == "egeb":
                    md_path = out_dir / folder / f"sdamgia-t{theme['num']}-{slug(item['name'])}.md"
                parts = [
                    f"# Т{theme['num']}. {theme['name']} / {item['name']}",
                    "",
                    f"Источник: {item['url']}",
                    "",
                    f"Заданий в каталоге: {item['count']}; выгружено: {len(collected_for_cat)}.",
                    "",
                ]
                parts += [_format_legacy_problem_md(rec) for rec in collected_for_cat]
                with state_lock:
                    write(md_path, "\n".join(parts), out_dir)

            with state_lock:
                done_subcats += 1
                if progress_step and (done_subcats % progress_step == 0 or done_subcats == total_subcats):
                    print(
                        f"  [{exam}] {done_subcats}/{total_subcats} подтем "
                        f"(пропущено={skipped_cats}, добавлено={added}, всего={len(seen_ids)})",
                        flush=True,
                    )

        if workers == 1:
            for cat_order_idx, theme, item in tasks:
                process_subcategory(cat_order_idx, theme, item)
        else:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures = [
                    pool.submit(process_subcategory, cat_order_idx, theme, item)
                    for cat_order_idx, theme, item in tasks
                ]
                for fut in as_completed(futures):
                    fut.result()

    if workers > 1 and added_by_pid:
        ordered_added = [
            rec for _, _, rec in sorted(added_by_pid.values(), key=lambda entry: (entry[0], entry[1]))
        ]
        _write_jsonl_atomic(jsonl_path, existing + ordered_added)

    total_in_output = len(existing) + added
    print(
        f"sdamgia/{exam}: подтем={total_subcats}, пропущено={skipped_cats}, "
        f"добавлено={added}, всего в JSONL={total_in_output}",
        flush=True,
    )
    return {
        "subcategories": total_subcats,
        "skipped": skipped_cats,
        "added": added,
        "total": total_in_output,
    }


def fetch_sdamgia(
    fetcher: Fetcher,
    per_category: int,
    *,
    out_dir: Path | None = None,
    exams: list[str] | None = None,
    skip_formula_svg: bool = True,
    resume: bool = False,
    legacy_md: bool = False,
    concurrency: int = 1,
    sdamgia_subdir: str = "sdamgia",
    categories: set[str] | None = None,
    themes: set[str] | None = None,
    exclude_jsonl_dir: Path | None = None,
) -> dict[str, dict[str, int]]:
    lib_dir = out_dir or OUT
    selected = exams or list(SDAMGIA_EXAM_ORDER)
    summary: dict[str, dict[str, int]] = {}
    for exam in selected:
        if exam not in SDAMGIA_EXAMS:
            print(f"  [warn] неизвестный экзамен: {exam}", file=sys.stderr)
            continue
        try:
            summary[exam] = fetch_sdamgia_exam(
                fetcher,
                exam,
                out_dir=lib_dir,
                per_category=per_category,
                skip_formula_svg=skip_formula_svg,
                resume=resume,
                legacy_md=legacy_md,
                concurrency=concurrency,
                sdamgia_subdir=sdamgia_subdir,
                categories=categories,
                themes=themes,
                exclude_jsonl_dir=exclude_jsonl_dir,
            )
        except CaptchaOrWafError as exc:
            print(f"  [skip-captcha] sdamgia/{exam}: {exc}", file=sys.stderr)
        except Exception as exc:
            print(f"  [warn] sdamgia/{exam}: {exc}", file=sys.stderr)
    return summary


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
            print(f"  [warn] {pdf.name}: {exc}", file=sys.stderr)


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
                print(f"  [warn] {lesson['url']}: {exc}", file=sys.stderr)
                lines.append(f"- {lesson['title']} (не выгружен: {lesson['url']})")
                continue
            lines.append(f"- [{lesson['title']}](../{folder}/{base}.md)")
            total += 1
        lines.append("")
    write(OUT / "00-programma-i-karta-tem" / "mathprosto-programma.md", "\n".join(lines))
    print(f"mathprosto: уроков {total}")


# ------------------------------------------------------------------ недоступные


def fetch_unavailable(fetcher: Fetcher) -> None:
    print("моиуроки.рф")
    notes = [
        "# Статус источников, недоступных для выгрузки",
        "",
        "| Источник | Адрес | Что произошло |",
        "|---|---|---|",
        "| Библиотека ЦОК | https://моиуроки.рф/ | домен не резолвится с этой машины |",
        "",
        "ЯКласс (`yaklass.ru`) восстановлен и выгружается через `scripts/library/extra_sources.py --sources yaklass`.",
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


def parse_exams_arg(raw: str) -> list[str]:
    val = (raw or "all").strip().lower()
    if val in ("", "all"):
        return list(SDAMGIA_EXAM_ORDER)
    exams = [part.strip() for part in val.split(",") if part.strip()]
    unknown = [e for e in exams if e not in SDAMGIA_EXAMS]
    if unknown:
        raise ValueError(
            f"Неизвестные экзамены: {', '.join(unknown)}. Доступны: {', '.join(SDAMGIA_EXAM_ORDER)}"
        )
    return exams


def main() -> None:
    global OUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "sources",
        nargs="*",
        help="interneturok, sdamgia, fipi, edsoo, mathprosto, umschool, yaklass, notes (по умолчанию базовые)",
    )
    parser.add_argument(
        "--library-dir",
        type=str,
        default=None,
        help="каталог библиотеки (иначе ANYMATH_LIBRARY_DIR или library/)",
    )
    parser.add_argument(
        "--exams",
        type=str,
        default="all",
        help="экзамены СДАМ ГИА через запятую или all: vpr5,vpr6,vpr7,vpr8,oge,ege,egeb",
    )
    parser.add_argument(
        "--sdamgia-subdir",
        type=str,
        default="sdamgia",
        help="подпапка внутри library/ для выгрузки СДАМ ГИА (по умолчанию sdamgia; для дельты: 08-sdamgia-extra)",
    )
    parser.add_argument(
        "--categories",
        type=str,
        default=None,
        help="фильтр по category_id СДАМ ГИА через запятую",
    )
    parser.add_argument(
        "--themes",
        type=str,
        default=None,
        help="фильтр по номерам тем СДАМ ГИА через запятую (например 23,24,25)",
    )
    parser.add_argument(
        "--exclude-existing",
        type=str,
        default=None,
        help="подпапка или путь к базовому sdamgia/ с уже скачанными JSONL для пропуска дублей",
    )
    parser.add_argument(
        "--audit-sdamgia",
        action="store_true",
        default=False,
        help="вывести аудит покрытия живых каталогов СДАМ ГИА против локальных JSONL без скачивания",
    )
    parser.add_argument("--problems", type=int, default=5, help="задач на подтему (по умолчанию 5)")
    parser.add_argument("--delay", type=float, default=0.35, help="пауза между запросами, с")
    parser.add_argument(
        "--concurrency",
        type=int,
        default=1,
        help="число параллельных воркеров по подтемам СДАМ ГИА (по умолчанию 1)",
    )
    parser.add_argument(
        "--skip-formula-svg",
        dest="skip_formula_svg",
        action="store_true",
        default=True,
        help="не скачивать SVG формул СДАМ ГИА, оставлять [[tex: ...]] (по умолчанию)",
    )
    parser.add_argument(
        "--download-formula-svg",
        dest="skip_formula_svg",
        action="store_false",
        help="скачивать SVG формул СДАМ ГИА (устаревший режим)",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        default=False,
        help="пропускать уже выгруженные задачи из существующего JSONL",
    )
    parser.add_argument(
        "--legacy-md",
        action="store_true",
        default=False,
        help="дополнительно писать legacy-файлы sdamgia-t*.md",
    )
    args = parser.parse_args()

    OUT = resolve_library_dir(args.library_dir)
    exams = parse_exams_arg(args.exams)
    categories_filter = _parse_csv_set(args.categories)
    themes_filter = _parse_csv_set(args.themes)
    exclude_dir: Path | None = None
    if args.exclude_existing:
        cand = Path(args.exclude_existing)
        exclude_dir = cand if cand.is_absolute() else (OUT / cand)

    fetcher = Fetcher(args.delay)
    OUT.mkdir(parents=True, exist_ok=True)
    if args.audit_sdamgia:
        extra_sub = args.sdamgia_subdir if args.sdamgia_subdir != "sdamgia" else None
        report = audit_sdamgia_coverage(
            fetcher,
            out_dir=OUT,
            exams=exams,
            sdamgia_subdir="sdamgia",
            extra_subdir=extra_sub,
        )
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return

    wanted = args.sources or ["interneturok", "sdamgia", "fipi", "edsoo", "mathprosto", "notes"]

    if "interneturok" in wanted:
        fetch_interneturok(fetcher)
    if "sdamgia" in wanted:
        fetch_sdamgia(
            fetcher,
            max(1, args.problems),
            out_dir=OUT,
            exams=exams,
            skip_formula_svg=args.skip_formula_svg,
            resume=args.resume,
            legacy_md=args.legacy_md,
            concurrency=max(1, args.concurrency),
            sdamgia_subdir=args.sdamgia_subdir,
            categories=categories_filter,
            themes=themes_filter,
            exclude_jsonl_dir=exclude_dir,
        )
    if "fipi" in wanted:
        fetch_fipi(fetcher)
    if "edsoo" in wanted:
        fetch_edsoo(fetcher)
    if "mathprosto" in wanted:
        fetch_mathprosto(fetcher)
    if "umschool" in wanted or "yaklass" in wanted:
        this_dir = str(Path(__file__).resolve().parent)
        if this_dir not in sys.path:
            sys.path.insert(0, this_dir)
        import extra_sources as _extra

        ex_fetcher = _extra.Fetcher(delay=max(0.0, args.delay))
        try:
            if "umschool" in wanted:
                _extra.fetch_umschool(ex_fetcher, lib_dir=OUT, resume=args.resume)
            if "yaklass" in wanted:
                _extra.fetch_yaklass(ex_fetcher, lib_dir=OUT, resume=args.resume)
        finally:
            ex_fetcher.close()
    if "notes" in wanted:
        fetch_unavailable(fetcher)
    if len(wanted) > 1:
        write_index(len(list(OUT.rglob("sdamgia-t*.md"))))
    print(f"готово, запросов: {fetcher.count}")


if __name__ == "__main__":
    main()
