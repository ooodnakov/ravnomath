"""Batch converter from figure-bearing math tasks into AnyMath MathDiagram DSL, KaTeX, or WebP fallback.

Processes `has_figure: true` candidates from `candidates.jsonl` using a local `llama-server`
vision model (e.g. Qwen4-VL with `"cache_prompt": true` KV-cache reuse across a single tight
DSL system prompt and `-np N` parallel workers) or any OpenAI-compatible `/v1/chat/completions`
vision endpoint.

Every generated `diagram_dsl` spec is gated by the real TypeScript `parseDiagram` parser
(`src/math/diagram.ts` via Bun by default, or `--validate-cmd`), with optional 1-shot
self-repair (`--max-retries 1`) when `parseDiagram` reports an error.

Examples:
    # Dry-run plan (no GPU/network calls):
    python scripts/bank/convert_figures.py --in library/bank-staging/candidates.jsonl \\
        --out library/bank-staging/figures-converted.jsonl --dry-run

    # Against an already-running local llama-server (-np 2):
    python scripts/bank/convert_figures.py --in library/bank-staging/candidates.jsonl \\
        --out library/bank-staging/figures-converted.jsonl \\
        --host http://127.0.0.1:8080 --workers 2 --resume

    # Load model label and llama-server settings from .env.ocr-worker:
    python scripts/bank/convert_figures.py --from-worker-env --start-llama --workers 2 --resume
"""

from __future__ import annotations

import argparse
import base64
from collections import deque
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Callable


def _configure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


_configure_utf8_stdio()

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LIBRARY_DIR = ROOT / "library"
DEFAULT_HOST = os.environ.get("FIGURE_CONVERTER_HOST", "http://127.0.0.1:8080")
DEFAULT_MODEL = "qwen-vl"

VALID_DIAGRAM_KINDS = frozenset({"plot", "geometry", "numberline", "chart"})
VALID_CATEGORIES = frozenset({"diagram_dsl", "formula_katex", "complex_raster"})

EXAM_ROUND_ROBIN_ORDER: tuple[str, ...] = (
    "vpr5",
    "vpr6",
    "vpr7",
    "vpr8",
    "oge",
    "ege",
    "egeb",
)

OGE_PRACTICAL_TYPE_RE = re.compile(
    r"^Тип\s+(?:[1-5]|Д1[89]|Д2[012])(?:\s|№|$)",
    re.IGNORECASE,
)
OGE_PRACTICAL_THEME_NUMS = frozenset(
    {"1", "2", "3", "4", "5", "Д18", "Д19", "Д20", "Д21", "Д22"}
)
LOW_YIELD_PRACTICAL_TOPIC_RE = re.compile(
    r"путешеств|квартир|садов\w*\s+участ|шин[аы]|печк|печь|лист\w*\s+бумаг|"
    r"формат\w*\s+бумаг|осаго|теплиц|зонтик|тариф|террас|план\s+местност|"
    r"задачи\s+на\s+карте|оценка\s+размеров\s+объект",
    re.IGNORECASE,
)
LOW_YIELD_PRACTICAL_PROMPT_RE = re.compile(
    r"на\s+плане\s+изображ[её]н\w*.*(?:участ\w*|домохозяйств|квартир\w*|местност|деревн|дорог)"
    r"|домохозяйств|садов\w*\s+участ\w*|план\w*\s+квартир|план\w*\s+участка|план\w*\s+деревн"
    r"|(?:деревн[еяию]|сел[оаеу]|пос[её]л(?:ок|ке|ка))\s+[А-ЯЁA-Z].{0,240}(?:шоссе|прос[её]л|велосипед|дорог)"
    r"|автомобильн\w*\s+шин|маркировк\w*\s+шин|завод\s+производит.{0,80}шин|диаметр\w*\s+колеса.{0,80}шин"
    r"|общепринят\w*\s+формат\w*\s+лист\w*\s+бумаг|лист\w*\s+бумаг\w*.{0,40}формат\w*\s+a\d|формат\w*\s+a0"
    r"|хозяин\s+дачного\s+участка\s+строит\s+бан|парного\s+отделения|дровян\w*\s+печ|электрическ\w*\s+печ"
    r"|строит\s+теплиц|зонт\w*.{0,80}клинь|страхов\w*\s+полис\w*\s+осаго|горных\s+районах.{0,80}террас",
    re.IGNORECASE | re.DOTALL,
)
LOW_YIELD_MULTI_FIGURE_PROMPT_RE = re.compile(
    r"установите\s+соответствие\s+между\s+(?:график|функци)"
    r"|на\s+каком\s+(?:из\s+)?рисунк"
    r"|на\s+одном\s+из\s+рисунков"
    r"|укажите\s+решение\s+(?:неравенств|систем)"
    r"|графики\s+а\)\s*б\)"
    r"|рисунк\w*\s+1\)\s*2\)"
    r"|изображ[её]н\w*\s+график\w*\s+функц\w*.{0,120}а\)\s*б\)\s*в\)",
    re.IGNORECASE | re.DOTALL,
)
LOW_YIELD_STEREO_OR_PIE_TOPIC_RE = re.compile(
    r"кругов\w*\s+диаграмм|пирамид|призм|конус|цилиндр|\bшар\b|\bкуб\b|"
    r"многогранник|комбинации\s+тел|параллелепипед|фигуры\s+из\s+кубиков|"
    r"круглые\s+тела|стереометр",
    re.IGNORECASE,
)
LOW_YIELD_PHOTO_PUZZLE_RE = re.compile(
    r"см\.\s*фото|из\s+(?:двенадцати|четыр[её]х|нескольких|\d+)\s+спичек|"
    r"составленн\w*\s+из\s+спичек|переложите\s+одну\s+спичку",
    re.IGNORECASE,
)

MAX_VISUAL_SPEC_LEN = 8000
MAX_VISUAL_TEXT_LEN = 300
MAX_IMAGE_BYTES = 20 * 1024 * 1024

EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001F9FF"
    "\U0001FA00-\U0001FAFF"
    "\u2600-\u27BF"
    "\uFE0F\u200D"
    "]",
    re.UNICODE,
)
MARKDOWN_IMAGE_RE = re.compile(r"!\[[^\]]*\]\(([^)\s]+)\)")
PAGE_REF_RE = re.compile(r"(?:стр\.|с\.)\s*(\d+)", re.IGNORECASE)
THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
FENCE_JSON_RE = re.compile(r"```(?:json)?\s*(\{.*\})\s*```", re.IGNORECASE | re.DOTALL)

# Single static system prompt kept byte-identical across all requests so llama-server
# reuses its KV cache via `"cache_prompt": true` across every parallel slot.
SYSTEM_PROMPT = """Ты конвертер школьных математических иллюстраций в декларативный формат MathDiagram DSL для платформы AnyMath.
Верни строго один JSON-объект без пояснений и без markdown-обёрток.

Классифицируй изображение ровно в одну из трёх категорий:
1. "diagram_dsl" — если рисунок можно точно описать одной из четырёх схем MathDiagram DSL:
   - kind="plot" (график функции на координатной плоскости):
     title: Заголовок
     x: -5..5
     y: -4..6
     fn: x^2 - 2x - 3 "Подпись"
     point: (1, -4) "Вершина"
   - kind="geometry" (плоский чертёж, клетки ВПР/ОГЭ/ЕГЭ, треугольники, окружности, векторы; ось Y направлена вниз):
     title: Заголовок
     grid: 1
     point: A 1 1
     point: B 5 1
     point: C 3 4
     polygon: A B C fill
     segment: A B ticks=1 "a"
     segment: A C arrow "v"
     segment: B C dashed
     circle: O 40 dashed "R"
     right-angle: C A B
     angle: A B C "30°"
   - kind="numberline" (числовая прямая, неравенства, точки, лучи):
     title: Заголовок
     range: -5..5
     ticks: -4, -2, 0, 2, 4
     interval: (-inf..2]
     interval: [1..4)
     point: -1 open "A"
     point: 3 closed "B"
   - kind="chart" (столбчатая или линейная диаграмма для статистики и вероятности):
     title: Заголовок
     chart: bar
     x-label: Месяц
     y-label: Осадки, мм
     y-range: 0..20
     values: true
     bar: "Янв", 12
     bar: "Фев", 18
     (для линейной диаграммы: chart: line и строки point: "Пн", 5)

   Формат ответа для "diagram_dsl":
   {"category":"diagram_dsl","visual":{"kind":"plot|geometry|numberline|chart","spec":"...","alt":"Краткое описание рисунка","caption":"Подпись к рисунку"}}

2. "formula_katex" — если на изображении только формула, уравнение, система или текстовая дробь без геометрического чертежа/графика:
   {"category":"formula_katex","extracted_latex":"$...$"}

3. "complex_raster" — если это прикладная карта/план ОГЭ №1-5 (деревни, дороги, участки, квартиры, листы бумаги, шины, печи), сложный 3D-разрез, объёмная стереометрия (призмы/пирамиды/кубы/конусы/шары), фотография, схема с несколькими отдельными рисунками для вариантов ответа (например 3–4 отдельных графика/прямых в одном задании), или иллюстрация, для которой нельзя точно восстановить координаты без искажения условия. НИКОГДА не превращай карты ОГЭ №1-5, стереометрию и наборы из нескольких отдельных рисунков в diagram_dsl.
   {"category":"complex_raster","fallback":"webp","reason":"Краткая причина на русском"}

Строгие правила:
- Русский текст в alt, caption, title и reason без эмодзи и без восклицательных знаков.
- Внутри поля spec пиши ТОЛЬКО допустимые директивы выбранного kind (не пиши alt: внутри spec и не дублируй title:).
- Для plot используй только ключи title/x/y/fn/point и переменную x (+, -, *, /, ^, sqrt, abs, sin, cos, tan, ln, log, exp, pi). Векторы и отрезки на сетке всегда оформляй через kind="geometry" (grid: 1 и segment: A B arrow), НЕ через plot.
- Не раскрывай ответ или искомую формулу в подписях: если нужно найти коэффициенты функции, подписывай fn нейтрально ("y = f(x)"), а длины сторон/углы подписывай только если они явно написаны на исходном рисунке.
- Для geometry все вершины в polygon/segment/angle/right-angle/circle должны быть объявлены через point:.
- Для numberline бесконечности всегда с круглой скобкой: (-inf..a] или [a..+inf), левая граница строго меньше правой.
- Для chart обязательно минимум один элемент bar:/point:/data:.
"""

DEFAULT_BUN_VALIDATOR_CODE = (
    "import { parseDiagram } from './shared/math/diagram.ts';"
    "const raw = await new Response(Bun.stdin.stream()).text();"
    "const { kind, spec } = JSON.parse(raw);"
    "const res = parseDiagram(kind, spec);"
    "console.log(JSON.stringify(res.ok ? { ok: true, kind: res.kind } : { ok: false, error: res.error }));"
)

TransportFn = Callable[[str, dict[str, Any], dict[str, str], float], dict[str, Any]]
ValidatorFn = Callable[[str, str], tuple[bool, str | None]]


def _is_svg_bytes(data: bytes, path: Path | None = None) -> bool:
    if path is not None and path.suffix.lower() == ".svg":
        return True
    head = data[:512].lstrip()
    return head.startswith(b"<svg") or (head.startswith(b"<?xml") and b"<svg" in data[:4096].lower())


def _detect_image_mime(data: bytes, path: Path | None = None) -> str:
    if _is_svg_bytes(data, path):
        return "image/svg+xml"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if path is not None:
        ext = path.suffix.lower()
        if ext == ".png":
            return "image/png"
        if ext in (".jpg", ".jpeg"):
            return "image/jpeg"
        if ext == ".webp":
            return "image/webp"
        if ext == ".gif":
            return "image/gif"
    return "image/png"


def normalize_image_for_vision(
    data: bytes,
    path: Path | None = None,
    *,
    target_edge: int = 768,
) -> tuple[bytes, str] | None:
    """Convert raw figure bytes (including SVG, GIF, or transparent PNG/WebP) into RGB PNG/JPEG.

    `llama-server`'s vision projector (`libmtmd`/`stb_image`) rejects `image/svg+xml` and can
    misrender transparent black-ink line drawings without a white background.
    """
    if not data or len(data) > MAX_IMAGE_BYTES:
        return None
    mime = _detect_image_mime(data, path)

    if mime == "image/svg+xml":
        try:
            import pymupdf  # Lazy import so minimal environments still load module

            with pymupdf.open(stream=data, filetype="svg") as doc:
                if doc.page_count < 1:
                    return None
                page = doc[0]
                max_dim = max(float(page.rect.width), float(page.rect.height), 1.0)
                scale = max(1.0, min(4.0, float(target_edge) / max_dim))
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                return pix.tobytes("png"), "image/png"
        except Exception:
            return None

    # Composite transparent PNG / GIF / WebP onto a clean white background when Pillow is installed
    if mime in ("image/png", "image/gif", "image/webp"):
        try:
            from PIL import Image  # type: ignore[import-untyped]

            with Image.open(io.BytesIO(data)) as im:
                needs_convert = (
                    mime in ("image/gif", "image/webp")
                    or im.mode in ("RGBA", "LA", "P")
                    or "transparency" in im.info
                )
                max_side = max(im.size)
                if needs_convert or max_side > 1600:
                    rgba = im.convert("RGBA")
                    bg = Image.new("RGB", rgba.size, (255, 255, 255))
                    bg.paste(rgba, mask=rgba.split()[3])
                    if max_side > 1600:
                        bg.thumbnail((1600, 1600))
                    buf = io.BytesIO()
                    bg.save(buf, format="PNG")
                    return buf.getvalue(), "image/png"
        except Exception:
            pass

    return data, mime


def candidate_id_of(candidate: dict[str, Any]) -> str:
    """Return canonical ID from either `candidates.jsonl` (`candidate_id`) or raw `problems.jsonl`."""
    cid = candidate.get("candidate_id")
    if isinstance(cid, str) and cid.strip():
        return cid.strip()
    pid = candidate.get("problem_id") or candidate.get("exercise_number")
    source = str(candidate.get("source") or "item").strip()
    exam = str(candidate.get("exam") or "").strip()
    if pid is not None and str(pid).strip():
        parts = [p for p in (source, exam, str(pid).strip()) if p]
        return "-".join(parts)
    return ""


def _normalize_completions_url(host: str) -> str:
    base = host.strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/v1"):
        return f"{base}/chat/completions"
    return f"{base}/v1/chat/completions"


def _post_json(
    url: str,
    body: dict[str, Any],
    headers: dict[str, str],
    timeout: float = 180.0,
) -> dict[str, Any]:
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        **headers,
    }
    request = urllib.request.Request(url, data=payload, headers=req_headers, method="POST")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}


def build_vision_payload(
    *,
    model: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 1200,
    temperature: float = 0.0,
) -> dict[str, Any]:
    """Build an OpenAI-compatible vision chat payload with llama-server KV-cache reuse."""
    return {
        "model": model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "cache_prompt": True,
        "chat_template_kwargs": {"enable_thinking": False},
        "messages": messages,
    }


def build_initial_messages(
    candidate: dict[str, Any],
    images: list[tuple[bytes, str]],
) -> list[dict[str, Any]]:
    prompt = str(candidate.get("prompt") or "").strip()
    subject = str(candidate.get("subject") or "").strip()
    topic = str(candidate.get("topic_hint") or "").strip()
    exam = str(candidate.get("exam") or "").strip()
    grade = candidate.get("grade")

    meta_parts: list[str] = []
    if subject:
        meta_parts.append(f"Предмет: {subject}")
    if grade is not None:
        meta_parts.append(f"Класс: {grade}")
    if exam:
        meta_parts.append(f"Экзамен: {exam}")
    if topic:
        meta_parts.append(f"Тема: {topic}")

    user_lines = [
        "Классифицируй изображение к задаче и верни строго JSON по схеме из системной инструкции.",
    ]
    if meta_parts:
        user_lines.append("Метаданные: " + "; ".join(meta_parts) + ".")
    if prompt:
        user_lines.append(f"Условие задачи: {prompt[:1200]}")

    content: list[dict[str, Any]] = [{"type": "text", "text": "\n".join(user_lines)}]
    for img_bytes, mime_type in images:
        b64 = base64.b64encode(img_bytes).decode("ascii")
        content.append(
            {
                "type": "image_url",
                "image_url": {"url": f"data:{mime_type};base64,{b64}"},
            }
        )

    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": content},
    ]


def build_repair_prompt(error_message: str) -> str:
    return (
        f"Парсер MathDiagram (parseDiagram) отклонил предыдущий ответ с ошибкой: {error_message}\n"
        "Исправь синтаксис spec и верни строго исправленный JSON-объект по той же схеме. "
        "Если рисунок на самом деле невозможно точно выразить в MathDiagram DSL, верни "
        '{"category":"complex_raster","fallback":"webp","reason":"..."}.'
    )


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """Extract a JSON object from raw model output (tolerating <think> tags or ```json fences)."""
    if not isinstance(raw_text, str):
        return None
    cleaned = THINK_BLOCK_RE.sub("", raw_text).strip()
    if not cleaned:
        return None

    # 1. Direct JSON parse
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    # 2. Fenced ```json ... ```
    fence_match = FENCE_JSON_RE.search(cleaned)
    if fence_match:
        try:
            parsed = json.loads(fence_match.group(1))
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    # 3. Balanced outermost `{ ... }` scan
    start = cleaned.find("{")
    if start == -1:
        return None
    depth = 0
    in_str = False
    escaped = False
    for idx in range(start, len(cleaned)):
        ch = cleaned[idx]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                candidate = cleaned[start : idx + 1]
                try:
                    parsed = json.loads(candidate)
                    if isinstance(parsed, dict):
                        return parsed
                except json.JSONDecodeError:
                    return None
    return None


def _has_prose_exclamation(text: str) -> bool:
    """Check for `!` outside `$...$` / `$$...$$` math segments."""
    in_math: str | None = None
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n and text[i + 1] == "$":
            i += 2
            continue
        if ch == "$":
            delim = "$$" if (i + 1 < n and text[i + 1] == "$") else "$"
            if in_math is None:
                in_math = delim
            elif in_math == delim:
                in_math = None
            i += len(delim)
            continue
        if in_math is None and ch == "!":
            return True
        i += 1
    return False


def check_visual_copy_rules(visual: dict[str, Any]) -> str | None:
    kind = visual.get("kind")
    if not isinstance(kind, str) or kind not in VALID_DIAGRAM_KINDS:
        return f"Некорректный visual.kind: {kind!r} (ожидается plot, geometry, numberline или chart)"
    spec = visual.get("spec")
    if not isinstance(spec, str) or not spec.strip():
        return "Поле visual.spec должно быть непустой строкой"
    if len(spec) > MAX_VISUAL_SPEC_LEN:
        return f"Поле visual.spec превышает {MAX_VISUAL_SPEC_LEN} символов"
    if "!" in spec:
        return "Поле visual.spec не должно содержать восклицательный знак"
    if EMOJI_RE.search(spec):
        return "Поле visual.spec не должно содержать эмодзи"

    for field in ("alt", "caption"):
        val = visual.get(field)
        if val is None:
            continue
        if not isinstance(val, str):
            return f"Поле visual.{field} должно быть строкой"
        if len(val.strip()) > MAX_VISUAL_TEXT_LEN:
            return f"Поле visual.{field} превышает {MAX_VISUAL_TEXT_LEN} символов"
        if EMOJI_RE.search(val):
            return f"Поле visual.{field} не должно содержать эмодзи"
        if _has_prose_exclamation(val):
            return f"Поле visual.{field} не должно содержать восклицательный знак"
    return None


def make_diagram_validator(
    validate_cmd: str | list[str] | None = None,
    *,
    cwd: Path = ROOT,
    timeout: float = 30.0,
) -> ValidatorFn:
    """Create a validator function invoking the real TypeScript `parseDiagram` via Bun (or custom command)."""
    if validate_cmd is None or (isinstance(validate_cmd, str) and not validate_cmd.strip()):
        bun_bin = shutil.which("bun") or shutil.which("bun.exe") or "bun"
        cmd: list[str] = [bun_bin, "-e", DEFAULT_BUN_VALIDATOR_CODE]
    elif isinstance(validate_cmd, str):
        raw_parts = shlex.split(validate_cmd, posix=(os.name != "nt"))
        cmd = [
            p[1:-1] if len(p) >= 2 and p[0] == p[-1] and p[0] in ("'", '"') else p
            for p in raw_parts
        ]
    else:
        cmd = list(validate_cmd)

    def _validate(kind: str, spec: str) -> tuple[bool, str | None]:
        payload = json.dumps({"kind": kind, "spec": spec}, ensure_ascii=False)
        try:
            proc = subprocess.run(
                cmd,
                input=payload,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                cwd=str(cwd),
                timeout=timeout,
                check=False,
            )
        except FileNotFoundError as exc:
            return False, f"Не удалось запустить валидатор ({cmd[0]}): {exc}"
        except subprocess.TimeoutExpired:
            return False, "Таймаут валидатора parseDiagram"

        stdout = (proc.stdout or "").strip()
        stderr = (proc.stderr or "").strip()
        if not stdout:
            return False, stderr or f"Валидатор завершился с кодом {proc.returncode} без вывода"

        last_line = stdout.splitlines()[-1].strip()
        try:
            data = json.loads(last_line)
        except json.JSONDecodeError:
            return False, f"Некорректный JSON от валидатора: {last_line[:160]}"

        if isinstance(data, dict) and data.get("ok") is True:
            return True, None
        err = data.get("error") if isinstance(data, dict) else None
        return False, str(err or stderr or "parseDiagram отклонил схему")

    return _validate


def _resolve_existing_image_path(raw_ref: str, search_roots: list[Path]) -> Path | None:
    ref = raw_ref.strip()
    if not ref or ref.startswith(("http://", "https://", "data:")):
        return None
    p = Path(ref)
    if p.is_absolute() and p.is_file():
        return p
    for root in search_roots:
        cand = root / ref
        if cand.is_file():
            return cand
        # Also try basename inside `images/` subdirectory
        cand_img = root / "images" / p.name
        if cand_img.is_file():
            return cand_img
    return None


_URL_CACHE_LOCK = threading.Lock()
_SDAMGIA_URL_INDEX_LOCK = threading.Lock()
_SDAMGIA_URL_INDEX: dict[tuple[str, str], dict[str, list[str]]] = {}


def _lookup_sdamgia_figure_urls(library_dir: Path, exam: str, exercise_number: str) -> list[str]:
    if not exam or not exercise_number:
        return []
    key = (str(library_dir.resolve()), exam)
    with _SDAMGIA_URL_INDEX_LOCK:
        index = _SDAMGIA_URL_INDEX.get(key)
        if index is None:
            index = {}
            jsonl_path = library_dir / "sdamgia" / exam / "problems.jsonl"
            if jsonl_path.is_file():
                for line in jsonl_path.read_text(encoding="utf-8", errors="replace").splitlines():
                    s = line.strip()
                    if not s:
                        continue
                    try:
                        row = json.loads(s)
                    except json.JSONDecodeError:
                        continue
                    pid = str(row.get("problem_id") or "").strip()
                    urls = row.get("figure_urls")
                    if pid and isinstance(urls, list) and urls:
                        index[pid] = [str(u).strip() for u in urls if isinstance(u, str) and u.strip()]
            _SDAMGIA_URL_INDEX[key] = index
    return list(index.get(exercise_number) or [])


def _download_cached_url(url: str, cache_dir: Path, timeout: float = 15.0) -> tuple[bytes, Path] | None:
    if not url.startswith("https://"):
        return None
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    cache_dir.mkdir(parents=True, exist_ok=True)

    with _URL_CACHE_LOCK:
        for existing in cache_dir.glob(f"{digest}.*"):
            if existing.is_file() and not existing.name.endswith(".tmp"):
                try:
                    raw = existing.read_bytes()
                    if raw:
                        return raw, existing
                except OSError:
                    pass

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; AnyMathFigureConverter/1.0)",
            "Accept": "image/svg+xml,image/png,image/jpeg,image/webp,image/*,*/*;q=0.8",
        },
    )
    raw = b""
    ct = ""
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read(MAX_IMAGE_BYTES + 1)
                ct = (resp.headers.get("Content-Type") or "").lower()
            break
        except Exception:
            if attempt == 0:
                time.sleep(0.5)
                continue
            return None

    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return None

    mime = _detect_image_mime(raw)
    if "svg" in ct or mime == "image/svg+xml":
        ext = ".svg"
    elif "jpeg" in ct or mime == "image/jpeg":
        ext = ".jpg"
    elif "webp" in ct or mime == "image/webp":
        ext = ".webp"
    elif "gif" in ct or mime == "image/gif":
        ext = ".gif"
    else:
        ext = ".png"

    dest = cache_dir / f"{digest}{ext}"
    tmp = cache_dir / f"{digest}.{os.getpid()}.{threading.get_ident()}.tmp"
    try:
        tmp.write_bytes(raw)
        with _URL_CACHE_LOCK:
            if not dest.exists():
                os.replace(tmp, dest)
            else:
                tmp.unlink(missing_ok=True)
    except OSError:
        tmp.unlink(missing_ok=True)
    return raw, dest


def _list_probe_dir_images(
    img_dir: Path,
    probe_cache: dict[Path, list[Path]] | None = None,
) -> list[Path]:
    if probe_cache is not None and img_dir in probe_cache:
        return probe_cache[img_dir]
    if not img_dir.is_dir():
        files: list[Path] = []
    else:
        files = []
        for ext in ("*.png", "*.jpg", "*.jpeg", "*.webp", "*.gif", "*.svg"):
            files.extend(sorted(img_dir.glob(ext)))
    if probe_cache is not None:
        probe_cache[img_dir] = files
    return files


def inspect_candidate_figure_sources(
    candidate: dict[str, Any],
    *,
    library_dir: Path,
    input_dir: Path | None = None,
    fetch_urls: bool = True,
    probe_cache: dict[Path, list[Path]] | None = None,
) -> dict[str, Any]:
    """Inspect available local image files, remote HTTPS URLs, and optional PDF page without I/O downloads."""
    search_roots: list[Path] = []
    if input_dir is not None:
        search_roots.append(input_dir)
    exam = str(candidate.get("exam") or "").strip()
    source = str(candidate.get("source") or "").strip()
    if source == "sdamgia" and exam:
        search_roots.append(library_dir / "sdamgia" / exam)
    if source == "problems_ru":
        search_roots.append(library_dir / "00-programma-i-karta-tem" / "problems-ru")
    search_roots.append(library_dir)

    refs: list[str] = []
    remote_urls: list[str] = []
    for key in ("image_path", "figure_path"):
        val = candidate.get(key)
        if isinstance(val, str) and val.strip():
            s = val.strip()
            if s.startswith("https://"):
                if s not in remote_urls:
                    remote_urls.append(s)
            else:
                refs.append(s)
    for key in ("figure_paths", "image_paths", "images", "figure_urls"):
        val = candidate.get(key)
        if isinstance(val, list):
            for entry in val:
                if isinstance(entry, str) and entry.strip():
                    s = entry.strip()
                    if s.startswith("https://"):
                        if s not in remote_urls:
                            remote_urls.append(s)
                    else:
                        refs.append(s)

    # Inline markdown image refs inside prompt
    prompt = str(candidate.get("prompt") or "")
    for m in MARKDOWN_IMAGE_RE.finditer(prompt):
        s = m.group(1).strip()
        if s.startswith("https://"):
            if s not in remote_urls:
                remote_urls.append(s)
        else:
            refs.append(s)

    found_paths: list[Path] = []
    seen: set[Path] = set()
    for ref in refs:
        resolved = _resolve_existing_image_path(ref, search_roots)
        if resolved is not None:
            key_path = resolved.resolve()
            if key_path not in seen:
                seen.add(key_path)
                found_paths.append(resolved)

    # Fallback: probe local `<source>/images/*<exercise_number>*` directories
    ex_num = str(candidate.get("exercise_number") or candidate.get("problem_id") or "").strip()
    if not found_paths and ex_num:
        probe_dirs: list[Path] = []
        if source == "sdamgia" and exam:
            probe_dirs.append(library_dir / "sdamgia" / exam / "images")
        elif source == "problems_ru":
            probe_dirs.append(library_dir / "00-programma-i-karta-tem" / "problems-ru" / "images")
        for img_dir in probe_dirs:
            for match in _list_probe_dir_images(img_dir, probe_cache):
                if ex_num in match.stem:
                    key_path = match.resolve()
                    if key_path not in seen:
                        seen.add(key_path)
                        found_paths.append(match)

    # Lookup SDAMGIA `figure_urls` from raw problems.jsonl if candidate lacked them
    if not found_paths and not remote_urls and source == "sdamgia" and exam and ex_num:
        remote_urls = _lookup_sdamgia_figure_urls(library_dir, exam, ex_num)

    # Check optional textbook PDF page presence without opening PyMuPDF
    pdf_page: tuple[Path, int] | None = None
    if not found_paths and not (fetch_urls and remote_urls) and source == "textbook_ocr":
        source_id = str(candidate.get("source_id") or "").strip()
        source_ref = str(candidate.get("source_ref") or "")
        page_m = PAGE_REF_RE.search(source_ref)
        if source_id and page_m:
            slug = re.sub(r"-gpu-ocr$", "", source_id)
            pdf_path = library_dir / "01-uchebniki" / f"{slug}.pdf"
            page_num = int(page_m.group(1))
            if pdf_path.is_file() and page_num >= 1:
                pdf_page = (pdf_path, page_num)

    usable_remote = remote_urls if fetch_urls else []
    has_direct_source = bool(found_paths) or bool(usable_remote)
    direct_count = len(found_paths) if found_paths else len(usable_remote)
    return {
        "local_paths": found_paths,
        "remote_urls": remote_urls,
        "usable_remote_urls": usable_remote,
        "pdf_page": pdf_page,
        "direct_count": direct_count,
        "has_direct_source": has_direct_source,
        "has_any_source": has_direct_source or (pdf_page is not None),
    }


def exam_bucket_of(candidate: dict[str, Any]) -> str:
    """Return canonical exam/source bucket key for balanced round-robin selection."""
    exam = str(candidate.get("exam") or "").strip().lower()
    if exam:
        return exam
    source_id = str(candidate.get("source_id") or "").strip().lower()
    if source_id.startswith("sdamgia-"):
        suffix = source_id.split("sdamgia-", 1)[1].strip()
        if suffix:
            return suffix
    source = str(candidate.get("source") or "").strip().lower()
    if source:
        return f"other:{source}"
    return "other"


def low_yield_reason(
    candidate: dict[str, Any],
    *,
    image_count: int | None = None,
    has_image_source: bool | None = None,
) -> str | None:
    """Return a skip reason if the candidate is low-yield for MathDiagram DSL conversion."""
    if candidate.get("has_dirty_ocr") is True:
        return "dirty_ocr"
    if str(candidate.get("sympy_status") or "").strip().lower() == "mismatch":
        return "sympy_mismatch"
    if has_image_source is False:
        return "no_image_source"
    if image_count is not None and image_count >= 3:
        return "multi_figure_grid"

    exam = str(candidate.get("exam") or "").strip().lower()
    source_ref = str(candidate.get("source_ref") or "").strip()
    theme_num = str(candidate.get("theme_num") or "").strip().upper()
    topic = str(candidate.get("topic_hint") or "").strip()
    prompt = str(candidate.get("prompt") or "").strip()

    if exam == "oge" and (
        OGE_PRACTICAL_TYPE_RE.match(source_ref) or theme_num in OGE_PRACTICAL_THEME_NUMS
    ):
        return "oge_practical_1_5"
    if LOW_YIELD_PRACTICAL_TOPIC_RE.search(topic) or LOW_YIELD_PRACTICAL_PROMPT_RE.search(prompt):
        return "practical_map"
    if LOW_YIELD_MULTI_FIGURE_PROMPT_RE.search(prompt):
        return "multi_figure_grid"
    if LOW_YIELD_STEREO_OR_PIE_TOPIC_RE.search(topic):
        return "stereo_or_pie"
    if LOW_YIELD_PHOTO_PUZZLE_RE.search(prompt):
        return "photo_or_puzzle"
    return None


OGE_PART2_GEOM_RE = re.compile(r"^Тип\s+(?:23|24|25)(?:\s|№|$)", re.IGNORECASE)
EGE_PART1_HIGH_YIELD_RE = re.compile(r"^Тип\s+(?:1|2|3|8|11)(?:\s|№|$)", re.IGNORECASE)


def priority_wave_of(candidate: dict[str, Any]) -> int:
    """Assign conversion priority wave (1 = highest ROI exam tasks, 2 = OGE part 1 & VPR, 3 = rest)."""
    exam = str(candidate.get("exam") or "").strip().lower()
    source_ref = str(candidate.get("source_ref") or "").strip()
    if exam == "oge" and OGE_PART2_GEOM_RE.match(source_ref):
        return 1
    if exam == "ege" and EGE_PART1_HIGH_YIELD_RE.match(source_ref):
        return 1
    if exam == "egeb":
        return 1
    if exam in ("oge", "vpr5", "vpr6", "vpr7", "vpr8"):
        return 2
    return 3


def select_priority_candidates(
    candidates: list[dict[str, Any]],
    *,
    limit: int = 0,
    completed_counts_by_bucket: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    """Order candidates by priority wave (1 -> 2 -> 3), round-robin balanced within each wave."""
    waves: dict[int, list[dict[str, Any]]] = {1: [], 2: [], 3: []}
    for cand in candidates:
        waves[priority_wave_of(cand)].append(cand)
    running_counts = dict(completed_counts_by_bucket or {})
    selected: list[dict[str, Any]] = []
    remaining = len(candidates) if limit <= 0 else min(limit, len(candidates))
    for wave_id in (1, 2, 3):
        if remaining <= 0:
            break
        batch = select_balanced_candidates(
            waves[wave_id],
            limit=remaining,
            completed_counts_by_bucket=running_counts,
        )
        for cand in batch:
            bucket = exam_bucket_of(cand)
            running_counts[bucket] = running_counts.get(bucket, 0) + 1
        selected.extend(batch)
        remaining -= len(batch)
    return selected


def select_balanced_candidates(
    candidates: list[dict[str, Any]],
    *,
    limit: int = 0,
    completed_counts_by_bucket: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    """Order candidates round-robin across exams (`vpr5..egeb`, then other sources), balancing existing counts."""
    buckets: dict[str, deque[dict[str, Any]]] = {}
    for cand in candidates:
        bucket = exam_bucket_of(cand)
        if bucket not in buckets:
            buckets[bucket] = deque()
        buckets[bucket].append(cand)

    if not buckets:
        return []

    ordered_keys = [k for k in EXAM_ROUND_ROBIN_ORDER if k in buckets]
    ordered_keys.extend(sorted(k for k in buckets if k not in EXAM_ROUND_ROBIN_ORDER))
    priority = {k: idx for idx, k in enumerate(ordered_keys)}

    counts: dict[str, int] = {
        k: max(0, int((completed_counts_by_bucket or {}).get(k, 0)))
        for k in ordered_keys
    }
    target = len(candidates) if limit <= 0 else min(limit, len(candidates))

    selected: list[dict[str, Any]] = []
    active_keys = [k for k in ordered_keys if buckets[k]]
    while len(selected) < target and active_keys:
        chosen = min(active_keys, key=lambda k: (counts[k], priority[k]))
        selected.append(buckets[chosen].popleft())
        counts[chosen] += 1
        if not buckets[chosen]:
            active_keys.remove(chosen)
    return selected


def resolve_candidate_images(
    candidate: dict[str, Any],
    *,
    library_dir: Path,
    input_dir: Path | None = None,
    fetch_urls: bool = False,
    probe_cache: dict[Path, list[Path]] | None = None,
) -> list[tuple[bytes, str, str]]:
    """Resolve figure image(s) for a candidate record, normalizing SVG/transparent formats to PNG/JPEG.

    Checks local paths first; when `fetch_urls=True`, politely downloads and caches `https://`
    `figure_urls` under `<library-dir>/figure-cache/`.
    """
    info = inspect_candidate_figure_sources(
        candidate,
        library_dir=library_dir,
        input_dir=input_dir,
        fetch_urls=fetch_urls,
        probe_cache=probe_cache,
    )
    found_paths: list[Path] = info["local_paths"]
    usable_remote_urls: list[str] = info["usable_remote_urls"]
    pdf_page: tuple[Path, int] | None = info["pdf_page"]

    results: list[tuple[bytes, str, str]] = []
    for path in found_paths[:4]:
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        norm = normalize_image_for_vision(raw, path)
        if norm is not None:
            results.append((norm[0], norm[1], str(path)))

    # Cached HTTPS figure fetch (SVG rasterized automatically via PyMuPDF)
    if not results and usable_remote_urls and fetch_urls:
        cache_dir = library_dir / "figure-cache"
        for url in usable_remote_urls[:4]:
            dl = _download_cached_url(url, cache_dir)
            if dl is None:
                continue
            raw, cached_path = dl
            norm = normalize_image_for_vision(raw, cached_path)
            if norm is not None:
                results.append((norm[0], norm[1], url))

    # Optional textbook PDF page render when textbook_ocr has page number and PDF exists
    if not results and pdf_page is not None:
        pdf_path, page_num = pdf_page
        try:
            import pymupdf  # Lazy import so offline tests work without pymupdf

            with pymupdf.open(str(pdf_path)) as doc:
                if page_num <= doc.page_count:
                    pix = doc[page_num - 1].get_pixmap(dpi=180)
                    img_bytes = pix.tobytes("jpeg", jpg_quality=90)
                    results.append((img_bytes, "image/jpeg", f"{pdf_path}#page={page_num}"))
        except Exception:
            pass

    return results


def _extract_timings(response: dict[str, Any]) -> dict[str, Any] | None:
    raw = response.get("timings")
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    for k in ("cache_n", "prompt_n", "predicted_n"):
        if isinstance(raw.get(k), (int, float)):
            out[k] = int(raw[k])
    for k in ("prompt_ms", "predicted_ms", "predicted_per_second"):
        if isinstance(raw.get(k), (int, float)):
            out[k] = round(float(raw[k]), 2)
    return out or None


def _extract_choice_content(response: dict[str, Any]) -> str:
    choices = response.get("choices")
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        msg = choices[0].get("message")
        if isinstance(msg, dict):
            content = msg.get("content")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                parts = [
                    str(part.get("text") or "")
                    for part in content
                    if isinstance(part, dict) and part.get("type") == "text"
                ]
                return "\n".join(parts)
    return ""


def convert_single_candidate(
    candidate: dict[str, Any],
    *,
    images: list[tuple[bytes, str, str]],
    endpoint_url: str,
    model: str,
    headers: dict[str, str],
    validator: ValidatorFn,
    max_retries: int = 1,
    timeout: float = 180.0,
    transport: TransportFn = _post_json,
) -> dict[str, Any]:
    """Convert one figure candidate into a validated output record with optional self-repair."""
    base_record: dict[str, Any] = {
        "candidate_id": candidate_id_of(candidate),
        "source": candidate.get("source"),
        "source_id": candidate.get("source_id") or (f"{candidate.get('source')}-{candidate.get('exam')}" if candidate.get("exam") else None),
        "source_ref": candidate.get("source_ref") or (f"Тип {candidate.get('theme_num')} № {candidate.get('problem_id')}" if candidate.get("problem_id") else None),
        **({"exam": str(candidate.get("exam")).strip()} if isinstance(candidate.get("exam"), str) and str(candidate.get("exam")).strip() else {}),
        "model": model,
    }

    if not images:
        return {
            **base_record,
            "category": "complex_raster",
            "fallback": "webp",
            "dsl_valid": False,
            "attempts": 0,
            "reason": "Изображение для задания не найдено локально",
            "error": "image_not_found",
        }

    messages = build_initial_messages(
        candidate,
        [(img_bytes, mime) for img_bytes, mime, _ in images],
    )
    image_sources = [src for _, _, src in images]

    total_attempts = max(1, 1 + max(0, int(max_retries)))
    last_error: str | None = None
    last_raw_visual: dict[str, Any] | None = None
    last_timings: dict[str, Any] | None = None

    for attempt in range(1, total_attempts + 1):
        payload = build_vision_payload(model=model, messages=messages)
        try:
            response = transport(endpoint_url, payload, headers, timeout)
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            if attempt < total_attempts:
                continue
            return {
                **base_record,
                "category": "complex_raster",
                "fallback": "webp",
                "dsl_valid": False,
                "attempts": attempt,
                "image_sources": image_sources,
                "error": last_error,
                **({"timings": last_timings} if last_timings else {}),
            }

        timings = _extract_timings(response)
        if timings:
            last_timings = timings
        timings_extra = {"timings": last_timings} if last_timings else {}

        raw_content = _extract_choice_content(response).strip()
        parsed = extract_json_object(raw_content)
        if parsed is None:
            last_error = "Модель не вернула корректный JSON-объект"
            if attempt < total_attempts:
                messages.append({"role": "assistant", "content": raw_content})
                messages.append({"role": "user", "content": build_repair_prompt(last_error)})
                continue
            return {
                **base_record,
                "category": "complex_raster",
                "fallback": "webp",
                "dsl_valid": False,
                "attempts": attempt,
                "image_sources": image_sources,
                "validation_error": last_error,
                **timings_extra,
            }

        category = str(parsed.get("category") or "").strip().lower()
        if category not in VALID_CATEGORIES:
            last_error = f"Некорректная категория category: {category!r}"
            if attempt < total_attempts:
                messages.append({"role": "assistant", "content": raw_content})
                messages.append({"role": "user", "content": build_repair_prompt(last_error)})
                continue
            return {
                **base_record,
                "category": "complex_raster",
                "fallback": "webp",
                "dsl_valid": False,
                "attempts": attempt,
                "image_sources": image_sources,
                "validation_error": last_error,
                **timings_extra,
            }

        if category == "formula_katex":
            latex = str(parsed.get("extracted_latex") or "").strip()
            if not latex:
                last_error = "Для категории formula_katex нужно непустое поле extracted_latex"
                if attempt < total_attempts:
                    messages.append({"role": "assistant", "content": raw_content})
                    messages.append({"role": "user", "content": build_repair_prompt(last_error)})
                    continue
                return {
                    **base_record,
                    "category": "complex_raster",
                    "fallback": "webp",
                    "dsl_valid": False,
                    "attempts": attempt,
                    "image_sources": image_sources,
                    "validation_error": last_error,
                    **timings_extra,
                }
            return {
                **base_record,
                "category": "formula_katex",
                "extracted_latex": latex,
                "dsl_valid": False,
                "attempts": attempt,
                "image_sources": image_sources,
                **timings_extra,
            }

        if category == "complex_raster":
            reason = str(parsed.get("reason") or "").strip()
            if EMOJI_RE.search(reason):
                reason = EMOJI_RE.sub("", reason).strip()
            reason = reason.replace("!", ".")
            return {
                **base_record,
                "category": "complex_raster",
                "fallback": "webp",
                "dsl_valid": False,
                "attempts": attempt,
                "image_sources": image_sources,
                **({"reason": reason} if reason else {}),
                **timings_extra,
            }

        # category == "diagram_dsl"
        raw_visual = parsed.get("visual")
        if not isinstance(raw_visual, dict):
            last_error = "Для категории diagram_dsl требуется объект visual"
            if attempt < total_attempts:
                messages.append({"role": "assistant", "content": raw_content})
                messages.append({"role": "user", "content": build_repair_prompt(last_error)})
                continue
            return {
                **base_record,
                "category": "diagram_dsl",
                "dsl_valid": False,
                "fallback": "webp",
                "attempts": attempt,
                "image_sources": image_sources,
                "validation_error": last_error,
                **timings_extra,
            }

        last_raw_visual = raw_visual
        copy_err = check_visual_copy_rules(raw_visual)
        if copy_err is not None:
            last_error = copy_err
            if attempt < total_attempts:
                messages.append({"role": "assistant", "content": raw_content})
                messages.append({"role": "user", "content": build_repair_prompt(copy_err)})
                continue
            return {
                **base_record,
                "category": "diagram_dsl",
                "dsl_valid": False,
                "fallback": "webp",
                "attempts": attempt,
                "image_sources": image_sources,
                "validation_error": copy_err,
                "raw_visual": raw_visual,
                **timings_extra,
            }

        kind = str(raw_visual["kind"]).strip()
        spec = str(raw_visual["spec"]).strip()
        ok, parse_err = validator(kind, spec)
        if ok:
            visual_out: dict[str, Any] = {"kind": kind, "spec": spec}
            alt = raw_visual.get("alt")
            if isinstance(alt, str) and alt.strip():
                visual_out["alt"] = alt.strip()
            caption = raw_visual.get("caption")
            if isinstance(caption, str) and caption.strip():
                visual_out["caption"] = caption.strip()
            return {
                **base_record,
                "category": "diagram_dsl",
                "visual": visual_out,
                "dsl_valid": True,
                "attempts": attempt,
                "image_sources": image_sources,
                **timings_extra,
            }

        last_error = parse_err or "parseDiagram отклонил схему"
        if attempt < total_attempts:
            messages.append({"role": "assistant", "content": raw_content})
            messages.append({"role": "user", "content": build_repair_prompt(last_error)})
            continue

    return {
        **base_record,
        "category": "diagram_dsl",
        "dsl_valid": False,
        "fallback": "webp",
        "attempts": total_attempts,
        "image_sources": image_sources,
        "validation_error": last_error or "parseDiagram отклонил схему",
        **({"raw_visual": last_raw_visual} if last_raw_visual is not None else {}),
        **({"timings": last_timings} if last_timings else {}),
    }


def load_worker_env(args: argparse.Namespace, env_path: Path) -> None:
    """Load Qwen4 / llama-server paths and label from `.env.ocr-worker` without hardcoding secrets."""
    if not env_path.is_file():
        raise SystemExit(f"не найден файл настроек воркера: {env_path}")
    values: dict[str, str] = {}
    for raw in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        values[key.strip()] = val.strip().strip('"').strip("'")

    if not args.llama_bin and values.get("LLAMA_SERVER_BIN"):
        args.llama_bin = values["LLAMA_SERVER_BIN"]
    if not args.gguf and values.get("OCR_MODEL_PATH"):
        args.gguf = values["OCR_MODEL_PATH"]
    if not args.mmproj and values.get("OCR_MMPROJ_PATH"):
        args.mmproj = values["OCR_MMPROJ_PATH"]
    if args.model == DEFAULT_MODEL and values.get("OCR_MODEL_LABEL"):
        args.model = values["OCR_MODEL_LABEL"]
    if args.n_cpu_moe == 0 and values.get("OCR_N_CPU_MOE"):
        args.n_cpu_moe = int(values["OCR_N_CPU_MOE"])
    if args.moe_cache_mib == 0 and values.get("OCR_MOE_CACHE_MIB"):
        cap = 7168 if args.workers <= 1 else (6144 if args.workers == 2 else 5120)
        args.moe_cache_mib = min(int(values["OCR_MOE_CACHE_MIB"]), cap)
    if args.moe_cache_cpu_share is None and values.get("OCR_MOE_CACHE_CPU_SHARE"):
        args.moe_cache_cpu_share = float(values["OCR_MOE_CACHE_CPU_SHARE"])
    if not args.lazy_mode and values.get("OCR_LAZY_MODE"):
        args.lazy_mode = values["OCR_LAZY_MODE"]
    if args.threads == 0 and values.get("OCR_THREADS"):
        args.threads = int(values["OCR_THREADS"])
    if args.mtp_draft_max == 0 and values.get("OCR_MTP_DRAFT_MAX"):
        args.mtp_draft_max = int(values["OCR_MTP_DRAFT_MAX"])


class ManagedLlamaServer:
    """Optional auto-managed local `llama-server -np <workers>` context manager."""

    def __init__(self, args: argparse.Namespace, workers: int) -> None:
        self.args = args
        self.workers = max(1, workers)
        self.proc: subprocess.Popen[bytes] | None = None
        self.url = f"http://127.0.0.1:{args.port}"

    def _resolve_bin(self) -> str:
        if self.args.llama_bin:
            return self.args.llama_bin
        for cand in ("llama-server", "llama-server.exe"):
            found = shutil.which(cand)
            if found:
                return found
        raise RuntimeError("Не найден llama-server: укажите --llama-bin или добавьте его в PATH.")

    def build_command(self) -> list[str]:
        binary = self._resolve_bin()
        ctx_size = max(int(self.args.ctx_size), self.workers * 6144)
        cmd = [
            binary,
            "-m",
            self.args.gguf,
            "-mm",
            self.args.mmproj,
            "--host",
            "127.0.0.1",
            "--port",
            str(self.args.port),
            "-np",
            str(self.workers),
            "-c",
            str(ctx_size),
            "-fa",
            "on",
            "-ctk",
            "q8_0",
            "-ctv",
            "q8_0",
            "--cache-prompt",
            "--cache-reuse",
            "256",
            "--slot-prompt-similarity",
            "0.05",
            "--image-min-tokens",
            str(self.args.image_min_tokens),
            "--image-max-tokens",
            str(self.args.image_max_tokens),
            "--reasoning",
            "off",
        ]
        if getattr(self.args, "ple", ""):
            cmd.extend(["--ple", str(self.args.ple)])
        if getattr(self.args, "alias", ""):
            cmd.extend(["--alias", str(self.args.alias)])
        if self.workers > 1:
            cmd.append("--cont-batching")
        if self.args.n_cpu_moe > 0:
            cmd.extend(["-ngl", "99", "-ncmoe", str(self.args.n_cpu_moe)])
        else:
            cmd.extend(["-fit", "on"])
        if self.args.moe_cache_mib > 0:
            cmd.extend(["--moe-cache-mib", str(self.args.moe_cache_mib)])
            if self.args.moe_cache_cpu_share is not None:
                cmd.extend(["--moe-cache-cpu-share", f"{self.args.moe_cache_cpu_share:g}"])
        if self.args.lazy_mode:
            cmd.extend(["--lazy-mode", self.args.lazy_mode])
        if self.args.threads > 0:
            cmd.extend(["-t", str(self.args.threads), "-tb", str(self.args.threads)])
        # Empirical VRAM optimization: disable draft-mtp when running multi-slot parallel workers
        if self.args.mtp_draft_max > 0 and self.workers == 1:
            cmd.extend(["--spec-type", "draft-mtp", "--spec-draft-n-max", str(self.args.mtp_draft_max)])
        return cmd

    def __enter__(self) -> str:
        if not self.args.gguf or not Path(self.args.gguf).is_file():
            raise RuntimeError(f"GGUF-модель не найдена: {self.args.gguf}")
        if not self.args.mmproj or not Path(self.args.mmproj).is_file():
            raise RuntimeError(f"mmproj-файл не найден: {self.args.mmproj}")

        cmd = self.build_command()

        print(
            f"Запуск llama-server на :{self.args.port} (-np {self.workers}, {Path(self.args.gguf).name})...",
            flush=True,
        )
        self.proc = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        deadline = time.time() + 180.0
        while time.time() < deadline:
            if self.proc.poll() is not None:
                code = self.proc.returncode
                self.proc = None
                raise RuntimeError(f"llama-server завершился при старте с кодом {code}")
            try:
                with urllib.request.urlopen(f"{self.url}/health", timeout=2.0) as resp:
                    data = json.loads(resp.read().decode("utf-8", errors="replace"))
                    if data.get("status") == "ok":
                        print("llama-server готов.", flush=True)
                        return self.url
            except Exception:
                pass
            time.sleep(0.5)
        self.stop()
        raise RuntimeError("Таймаут ожидания /health от llama-server")

    def stop(self) -> None:
        if self.proc is None:
            return
        try:
            if self.proc.poll() is None:
                self.proc.terminate()
                self.proc.wait(timeout=10)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass
        finally:
            self.proc = None

    def __exit__(self, *_exc: Any) -> None:
        self.stop()


def load_candidates(path: Path) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    if not path.is_file():
        return records
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            records.append(obj)
    return records


def load_completed_records(path: Path) -> dict[str, dict[str, Any]]:
    done: dict[str, dict[str, Any]] = {}
    if not path.is_file():
        return done
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            cid = obj.get("candidate_id")
            if isinstance(cid, str) and cid.strip():
                done[cid.strip()] = obj
    return done


def load_completed_ids(path: Path) -> set[str]:
    return set(load_completed_records(path).keys())


def run_batch(
    *,
    in_path: Path,
    out_path: Path,
    library_dir: Path,
    host: str,
    model: str,
    api_key: str = "",
    workers: int = 2,
    limit: int = 0,
    resume: bool = False,
    dry_run: bool = False,
    fetch_urls: bool = False,
    balanced_by_exam: bool = False,
    priority_waves: bool = False,
    skip_low_yield: bool = False,
    max_retries: int = 1,
    timeout: float = 180.0,
    validate_cmd: str | list[str] | None = None,
    transport: TransportFn = _post_json,
    validator: ValidatorFn | None = None,
) -> dict[str, Any]:
    """Run batch figure conversion and return summary stats."""
    t_start = time.monotonic()
    all_records = load_candidates(in_path)
    figure_candidates = [r for r in all_records if bool(r.get("has_figure"))]
    completed_records = load_completed_records(out_path) if resume else {}
    completed_ids = set(completed_records.keys())

    input_dir = in_path.parent
    probe_cache: dict[Path, list[Path]] = {}
    id_to_bucket: dict[str, str] = {}
    for rec in figure_candidates:
        cid = candidate_id_of(rec)
        if cid:
            id_to_bucket[cid] = exam_bucket_of(rec)

    not_completed = [
        r
        for r in figure_candidates
        if candidate_id_of(r) not in completed_ids
    ]
    skipped_resume = len(figure_candidates) - len(not_completed)

    skipped_low_yield = 0
    skipped_low_yield_reasons: dict[str, int] = {}
    skipped_no_source = 0
    eligible: list[tuple[dict[str, Any], dict[str, Any]]] = []

    if skip_low_yield or balanced_by_exam or priority_waves:
        for cand in not_completed:
            info = inspect_candidate_figure_sources(
                cand,
                library_dir=library_dir,
                input_dir=input_dir,
                fetch_urls=bool(fetch_urls),
                probe_cache=probe_cache,
            )
            if skip_low_yield:
                reason = low_yield_reason(
                    cand,
                    image_count=int(info["direct_count"]),
                    has_image_source=bool(info["has_direct_source"]),
                )
                if reason is not None:
                    skipped_low_yield += 1
                    skipped_low_yield_reasons[reason] = skipped_low_yield_reasons.get(reason, 0) + 1
                    continue
            elif balanced_by_exam and not info["has_any_source"]:
                skipped_no_source += 1
                continue
            eligible.append((cand, info))
    else:
        for cand in not_completed:
            eligible.append((cand, {}))

    if balanced_by_exam or priority_waves:
        completed_by_bucket: dict[str, int] = {}
        for cid, rec in completed_records.items():
            bucket = id_to_bucket.get(cid) or exam_bucket_of(rec)
            completed_by_bucket[bucket] = completed_by_bucket.get(bucket, 0) + 1

        selector = select_priority_candidates if priority_waves else select_balanced_candidates
        effective_limit = 0
        if limit > 0:
            effective_limit = max(0, limit - len(completed_ids)) if resume else limit
            if effective_limit == 0:
                pending_cands: list[dict[str, Any]] = []
            else:
                pending_cands = selector(
                    [c for c, _ in eligible],
                    limit=effective_limit,
                    completed_counts_by_bucket=completed_by_bucket,
                )
        else:
            pending_cands = selector(
                [c for c, _ in eligible],
                limit=0,
                completed_counts_by_bucket=completed_by_bucket,
            )
        info_by_obj_id = {id(c): info for c, info in eligible}
        pending_pairs = [(c, info_by_obj_id[id(c)]) for c in pending_cands]
    else:
        if limit > 0:
            pending_pairs = eligible[:limit]
        else:
            pending_pairs = eligible

    planned_by_exam: dict[str, int] = {}
    with_images = 0
    missing_images = 0
    for cand, info in pending_pairs:
        bucket = exam_bucket_of(cand)
        planned_by_exam[bucket] = planned_by_exam.get(bucket, 0) + 1
        if not info:
            info = inspect_candidate_figure_sources(
                cand,
                library_dir=library_dir,
                input_dir=input_dir,
                fetch_urls=bool(fetch_urls),
                probe_cache=probe_cache,
            )
        has_src = bool(info["has_direct_source"]) if skip_low_yield else bool(info["has_any_source"])
        if has_src:
            with_images += 1
        else:
            missing_images += 1

    summary: dict[str, Any] = {
        "total_input": len(all_records),
        "has_figure": len(figure_candidates),
        "already_completed": len(completed_ids),
        "skipped_resume": skipped_resume,
        "skipped_low_yield": skipped_low_yield,
        "skipped_low_yield_reasons": skipped_low_yield_reasons,
        "skipped_no_source": skipped_no_source,
        "balanced_by_exam": bool(balanced_by_exam),
        "skip_low_yield": bool(skip_low_yield),
        "planned": len(pending_pairs),
        "planned_by_exam": planned_by_exam,
        "with_images": with_images,
        "missing_images": missing_images,
        "processed": 0,
        "total_output_records": len(completed_ids),
        "diagram_dsl_valid": 0,
        "diagram_dsl_invalid": 0,
        "self_repair_saves": 0,
        "valid_by_kind": {},
        "valid_by_exam": {},
        "formula_katex": 0,
        "complex_raster": 0,
        "kv_cache_hits": 0,
        "max_cache_n": 0,
        "avg_tok_per_sec": 0.0,
        "elapsed_s": 0.0,
        "dry_run": dry_run,
    }

    if dry_run:
        return summary

    if not pending_pairs:
        if not out_path.exists():
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text("", encoding="utf-8")
        summary["elapsed_s"] = round(time.monotonic() - t_start, 2)
        return summary

    out_path.parent.mkdir(parents=True, exist_ok=True)
    mode = "a" if (resume and out_path.exists()) else "w"
    endpoint_url = _normalize_completions_url(host)
    headers: dict[str, str] = {}
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"

    active_validator = validator or make_diagram_validator(validate_cmd, cwd=ROOT)
    worker_count = max(1, int(workers))
    write_lock = threading.Lock()
    tok_speeds: list[float] = []
    allow_fetch = bool(fetch_urls)
    actual_with_images = 0
    actual_missing_images = 0

    def _resolve_and_convert(cand: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        imgs = resolve_candidate_images(
            cand,
            library_dir=library_dir,
            input_dir=input_dir,
            fetch_urls=allow_fetch,
            probe_cache=probe_cache,
        )
        res = convert_single_candidate(
            cand,
            images=imgs,
            endpoint_url=endpoint_url,
            model=model,
            headers=headers,
            validator=active_validator,
            max_retries=max_retries,
            timeout=timeout,
            transport=transport,
        )
        return res, bool(imgs)

    def _record_stats(res: dict[str, Any], had_img: bool, cand: dict[str, Any]) -> None:
        nonlocal actual_with_images, actual_missing_images
        if had_img:
            actual_with_images += 1
        else:
            actual_missing_images += 1
        summary["processed"] += 1
        summary["total_output_records"] = len(completed_ids) + summary["processed"]
        cat = res.get("category")
        if cat == "diagram_dsl":
            if res.get("dsl_valid") is True:
                summary["diagram_dsl_valid"] += 1
                if int(res.get("attempts") or 1) > 1:
                    summary["self_repair_saves"] += 1
                visual = res.get("visual")
                if isinstance(visual, dict):
                    kind = str(visual.get("kind") or "").strip()
                    if kind:
                        summary["valid_by_kind"][kind] = summary["valid_by_kind"].get(kind, 0) + 1
                bucket = exam_bucket_of(cand)
                summary["valid_by_exam"][bucket] = summary["valid_by_exam"].get(bucket, 0) + 1
            else:
                summary["diagram_dsl_invalid"] += 1
        elif cat == "formula_katex":
            summary["formula_katex"] += 1
        else:
            summary["complex_raster"] += 1

        timings = res.get("timings")
        if isinstance(timings, dict):
            cn = int(timings.get("cache_n") or 0)
            if cn > 0:
                summary["kv_cache_hits"] += 1
                if cn > summary["max_cache_n"]:
                    summary["max_cache_n"] = cn
            tps = timings.get("predicted_per_second")
            if isinstance(tps, (int, float)) and tps > 0:
                tok_speeds.append(float(tps))

        done_n = summary["processed"]
        total_n = len(pending_pairs)
        if total_n >= 20 and (done_n % 10 == 0 or done_n == total_n):
            elapsed = max(0.01, time.monotonic() - t_start)
            rate = elapsed / done_n
            print(
                f"[progress] {done_n}/{total_n} (total={summary['total_output_records']}) | "
                f"dsl={summary['diagram_dsl_valid']} repair={summary['self_repair_saves']} "
                f"katex={summary['formula_katex']} raster={summary['complex_raster']} "
                f"invalid={summary['diagram_dsl_invalid']} | kv_hits={summary['kv_cache_hits']} "
                f"| {rate:.2f}s/fig",
                file=sys.stderr,
                flush=True,
            )

    pending_only = [cand for cand, _ in pending_pairs]

    with out_path.open(mode, encoding="utf-8", newline="\n") as fh:
        if worker_count == 1 or len(pending_only) <= 1:
            for cand in pending_only:
                res, had_img = _resolve_and_convert(cand)
                fh.write(json.dumps(res, ensure_ascii=False) + "\n")
                fh.flush()
                _record_stats(res, had_img, cand)
        else:
            # Ordered flush while maintaining parallel in-flight requests for llama-server `-np N`
            next_write_idx = 0
            buffered: dict[int, tuple[dict[str, Any], bool, dict[str, Any]]] = {}
            in_flight: dict[Future[tuple[dict[str, Any], bool]], tuple[int, dict[str, Any]]] = {}
            max_queued = worker_count * 2
            idx_iter = iter(enumerate(pending_only))

            def _submit_next(pool: ThreadPoolExecutor) -> bool:
                try:
                    idx, cand = next(idx_iter)
                except StopIteration:
                    return False
                fut = pool.submit(_resolve_and_convert, cand)
                in_flight[fut] = (idx, cand)
                return True

            with ThreadPoolExecutor(max_workers=worker_count) as pool:
                while len(in_flight) < max_queued and _submit_next(pool):
                    pass

                while in_flight:
                    done_futs, _ = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                    for fut in done_futs:
                        idx, cand = in_flight.pop(fut)
                        res, had_img = fut.result()
                        buffered[idx] = (res, had_img, cand)
                        _submit_next(pool)

                    with write_lock:
                        while next_write_idx in buffered:
                            res, had_img, cand = buffered.pop(next_write_idx)
                            fh.write(json.dumps(res, ensure_ascii=False) + "\n")
                            fh.flush()
                            _record_stats(res, had_img, cand)
                            next_write_idx += 1

    summary["with_images"] = actual_with_images
    summary["missing_images"] = actual_missing_images
    if tok_speeds:
        summary["avg_tok_per_sec"] = round(sum(tok_speeds) / len(tok_speeds), 2)
    summary["elapsed_s"] = round(time.monotonic() - t_start, 2)
    return summary


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--in",
        dest="in_path",
        default="",
        help="входной JSONL кандидатов (по умолчанию <library-dir>/bank-staging/candidates.jsonl)",
    )
    parser.add_argument(
        "--out",
        dest="out_path",
        default="",
        help="выходной JSONL конвертации (по умолчанию <library-dir>/bank-staging/figures-converted.jsonl)",
    )
    parser.add_argument(
        "--library-dir",
        default=str(DEFAULT_LIBRARY_DIR),
        help="каталог локальной библиотеки материалов (по умолчанию library/)",
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_HOST,
        help="OpenAI-совместимый URL llama-server или провайдера (по умолчанию http://127.0.0.1:8080)",
    )
    parser.add_argument(
        "--api-key",
        default=os.environ.get("FIGURE_CONVERTER_API_KEY") or os.environ.get("OPENAI_API_KEY") or "",
        help="опциональный Bearer API ключ для удалённого OpenAI-совместимого эндпоинта",
    )
    parser.add_argument(
        "--from-worker-env",
        action="store_true",
        help="подхватить параметры модели и llama-server из .env.ocr-worker",
    )
    parser.add_argument(
        "--worker-env-path",
        default=str(ROOT / ".env.ocr-worker"),
        help="путь к файлу .env.ocr-worker",
    )
    parser.add_argument(
        "--start-llama",
        action="store_true",
        help="автоматически запустить и остановить локальный llama-server (-np <workers>)",
    )
    parser.add_argument("--model", default=DEFAULT_MODEL, help="имя модели в запросе /v1/chat/completions")
    parser.add_argument("--workers", type=int, default=2, help="число параллельных воркеров (по умолчанию 2)")
    parser.add_argument("--limit", type=int, default=0, help="максимум заданий для обработки (0 = без лимита)")
    parser.add_argument("--resume", action="store_true", help="пропускать candidate_id, уже записанные в --out")
    parser.add_argument(
        "--balanced-by-exam",
        action="store_true",
        help="группировать кандидатов с доступными рисунками по экзаменам (vpr5..egeb, затем прочие) и выбирать в round-robin порядке",
    )
    parser.add_argument(
        "--priority-waves",
        action="store_true",
        help="приоритизировать волны (1: ОГЭ №23-25, ЕГЭ ч.1 #1/#2/#3/#8/#11, ЕГЭ База; 2: ОГЭ ч.1 и ВПР 5-8; 3: остальные)",
    )
    parser.add_argument(
        "--skip-low-yield",
        action="store_true",
        help="пропускать низкоэффективные для MathDiagram DSL задания (ОГЭ №1-5, сетки из 3-4 рисунков, грязный OCR, sympy mismatch, без картинок)",
    )
    parser.add_argument("--dry-run", action="store_true", help="только проверить план и наличие картинок без запросов")
    parser.add_argument(
        "--no-fetch-urls",
        action="store_true",
        help="не скачивать удалённые https:// figure_urls (использовать только локальные файлы/кэш)",
    )
    parser.add_argument(
        "--max-retries",
        type=int,
        default=1,
        help="число попыток самоисправления DSL при ошибке parseDiagram (по умолчанию 1)",
    )
    parser.add_argument(
        "--validate-cmd",
        default="",
        help="команда валидатора stdin/stdout JSON (по умолчанию bun + src/math/diagram.ts parseDiagram)",
    )
    parser.add_argument("--timeout", type=float, default=180.0, help="таймаут HTTP-запроса в секундах")
    # Optional managed llama-server flags (parity with scripts/library/gpu_ocr.py)
    parser.add_argument("--llama-bin", default=os.environ.get("LLAMA_SERVER_BIN", ""))
    parser.add_argument("--gguf", default=os.environ.get("OCR_MODEL_PATH", ""))
    parser.add_argument("--ple", default=os.environ.get("OCR_PLE_PATH", ""))
    parser.add_argument("--alias", default=os.environ.get("OCR_MODEL_ALIAS", ""))
    parser.add_argument("--mmproj", default=os.environ.get("OCR_MMPROJ_PATH", ""))
    parser.add_argument("--port", type=int, default=18093)
    parser.add_argument("--ctx-size", type=int, default=16384)
    parser.add_argument("--image-min-tokens", type=int, default=512)
    parser.add_argument("--image-max-tokens", type=int, default=2048)
    parser.add_argument("--n-cpu-moe", type=int, default=0)
    parser.add_argument("--moe-cache-mib", type=int, default=0)
    parser.add_argument("--moe-cache-cpu-share", type=float, default=None)
    parser.add_argument("--lazy-mode", default="")
    parser.add_argument("--threads", type=int, default=0)
    parser.add_argument("--mtp-draft-max", type=int, default=0)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.from_worker_env:
        load_worker_env(args, Path(args.worker_env_path))

    library_dir = Path(args.library_dir)
    in_path = Path(args.in_path) if args.in_path else (library_dir / "bank-staging" / "candidates.jsonl")
    out_path = Path(args.out_path) if args.out_path else (library_dir / "bank-staging" / "figures-converted.jsonl")

    if not in_path.is_file():
        print(f"Не найден входной файл кандидатов: {in_path}", file=sys.stderr)
        return 1

    def _execute(active_host: str) -> dict[str, Any]:
        return run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=library_dir,
            host=active_host,
            model=args.model,
            api_key=args.api_key,
            workers=args.workers,
            limit=args.limit,
            resume=args.resume,
            dry_run=args.dry_run,
            fetch_urls=not args.no_fetch_urls,
            balanced_by_exam=args.balanced_by_exam,
            priority_waves=args.priority_waves,
            skip_low_yield=args.skip_low_yield,
            max_retries=args.max_retries,
            timeout=args.timeout,
            validate_cmd=args.validate_cmd or None,
        )

    if args.start_llama and not args.dry_run:
        with ManagedLlamaServer(args, max(1, args.workers)) as local_url:
            summary = _execute(local_url)
    else:
        summary = _execute(args.host)

    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
