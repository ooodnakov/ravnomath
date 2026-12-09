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
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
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

3. "complex_raster" — если это сложная карта местности/план участка/квартиры (например ОГЭ №1-5), сложный 3D-разрез, фотография или схема, для которой нельзя точно восстановить координаты без искажения условия. НИКОГДА не выдумывай координаты для сложных карт и 3D-рисунков.
   {"category":"complex_raster","fallback":"webp","reason":"Краткая причина на русском"}

Строгие правила:
- Русский текст в alt, caption, title и reason без эмодзи и без восклицательных знаков.
- Для plot используй только переменную x и синтаксис выражений (+, -, *, /, ^, sqrt, abs, sin, cos, tan, ln, log, exp, pi).
- Для geometry все вершины в polygon/segment/angle/right-angle/circle должны быть объявлены через point:.
- Для numberline бесконечности всегда с круглой скобкой: (-inf..a] или [a..+inf), левая граница строго меньше правой.
- Для chart обязательно минимум один элемент bar:/point:/data:.
"""

DEFAULT_BUN_VALIDATOR_CODE = (
    "import { parseDiagram } from './src/math/diagram.ts';"
    "const raw = await new Response(Bun.stdin.stream()).text();"
    "const { kind, spec } = JSON.parse(raw);"
    "const res = parseDiagram(kind, spec);"
    "console.log(JSON.stringify(res.ok ? { ok: true, kind: res.kind } : { ok: false, error: res.error }));"
)

TransportFn = Callable[[str, dict[str, Any], dict[str, str], float], dict[str, Any]]
ValidatorFn = Callable[[str, str], tuple[bool, str | None]]


def _detect_image_mime(data: bytes, path: Path | None = None) -> str:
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


def resolve_candidate_images(
    candidate: dict[str, Any],
    *,
    library_dir: Path,
    input_dir: Path | None = None,
) -> list[tuple[bytes, str, str]]:
    """Resolve local figure image(s) for a candidate record.

    Returns a list of `(image_bytes, mime_type, source_label)` tuples.
    Never performs outbound network fetches.
    """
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
    for key in ("image_path", "figure_path"):
        val = candidate.get(key)
        if isinstance(val, str) and val.strip():
            refs.append(val.strip())
    for key in ("figure_paths", "image_paths", "images", "figure_urls"):
        val = candidate.get(key)
        if isinstance(val, list):
            for entry in val:
                if isinstance(entry, str) and entry.strip():
                    refs.append(entry.strip())

    # Inline markdown image refs inside prompt
    prompt = str(candidate.get("prompt") or "")
    for m in MARKDOWN_IMAGE_RE.finditer(prompt):
        refs.append(m.group(1).strip())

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
    ex_num = str(candidate.get("exercise_number") or "").strip()
    if not found_paths and ex_num:
        probe_dirs: list[Path] = []
        if source == "sdamgia" and exam:
            probe_dirs.append(library_dir / "sdamgia" / exam / "images")
        elif source == "problems_ru":
            probe_dirs.append(library_dir / "00-programma-i-karta-tem" / "problems-ru" / "images")
        for img_dir in probe_dirs:
            if not img_dir.is_dir():
                continue
            for ext in ("*.png", "*.jpg", "*.jpeg", "*.webp", "*.gif"):
                for match in sorted(img_dir.glob(ext)):
                    if ex_num in match.stem:
                        key_path = match.resolve()
                        if key_path not in seen:
                            seen.add(key_path)
                            found_paths.append(match)
                            if len(found_paths) >= 3:
                                break
                if len(found_paths) >= 3:
                    break

    results: list[tuple[bytes, str, str]] = []
    for path in found_paths[:3]:
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        if not raw or len(raw) > MAX_IMAGE_BYTES:
            continue
        mime = _detect_image_mime(raw, path)
        results.append((raw, mime, str(path)))

    # Optional textbook PDF page render when textbook_ocr has page number and PDF exists
    if not results and source == "textbook_ocr":
        source_id = str(candidate.get("source_id") or "").strip()
        source_ref = str(candidate.get("source_ref") or "")
        page_m = PAGE_REF_RE.search(source_ref)
        if source_id and page_m:
            slug = re.sub(r"-gpu-ocr$", "", source_id)
            pdf_path = library_dir / "01-uchebniki" / f"{slug}.pdf"
            page_num = int(page_m.group(1))
            if pdf_path.is_file() and page_num >= 1:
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
        "candidate_id": str(candidate.get("candidate_id") or ""),
        "source": candidate.get("source"),
        "source_id": candidate.get("source_id"),
        "source_ref": candidate.get("source_ref"),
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
            }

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
                }
            return {
                **base_record,
                "category": "formula_katex",
                "extracted_latex": latex,
                "dsl_valid": False,
                "attempts": attempt,
                "image_sources": image_sources,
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


def load_completed_ids(path: Path) -> set[str]:
    done: set[str] = set()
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
                done.add(cid.strip())
    return done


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
    max_retries: int = 1,
    timeout: float = 180.0,
    validate_cmd: str | list[str] | None = None,
    transport: TransportFn = _post_json,
    validator: ValidatorFn | None = None,
) -> dict[str, Any]:
    """Run batch figure conversion and return summary stats."""
    all_records = load_candidates(in_path)
    figure_candidates = [r for r in all_records if bool(r.get("has_figure"))]
    completed_ids = load_completed_ids(out_path) if resume else set()

    pending = [
        r
        for r in figure_candidates
        if str(r.get("candidate_id") or "").strip() not in completed_ids
    ]
    if limit > 0:
        pending = pending[:limit]

    input_dir = in_path.parent
    resolved_list: list[tuple[dict[str, Any], list[tuple[bytes, str, str]]]] = [
        (cand, resolve_candidate_images(cand, library_dir=library_dir, input_dir=input_dir))
        for cand in pending
    ]
    with_images = sum(1 for _, imgs in resolved_list if imgs)
    missing_images = len(resolved_list) - with_images

    summary: dict[str, Any] = {
        "total_input": len(all_records),
        "has_figure": len(figure_candidates),
        "skipped_resume": len(figure_candidates) - len(
            [r for r in figure_candidates if str(r.get("candidate_id") or "").strip() not in completed_ids]
        ),
        "planned": len(resolved_list),
        "with_images": with_images,
        "missing_images": missing_images,
        "processed": 0,
        "diagram_dsl_valid": 0,
        "diagram_dsl_invalid": 0,
        "formula_katex": 0,
        "complex_raster": 0,
        "dry_run": dry_run,
    }

    if dry_run:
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

    def _record_stats(res: dict[str, Any]) -> None:
        summary["processed"] += 1
        cat = res.get("category")
        if cat == "diagram_dsl":
            if res.get("dsl_valid") is True:
                summary["diagram_dsl_valid"] += 1
            else:
                summary["diagram_dsl_invalid"] += 1
        elif cat == "formula_katex":
            summary["formula_katex"] += 1
        else:
            summary["complex_raster"] += 1

    with out_path.open(mode, encoding="utf-8", newline="\n") as fh:
        if worker_count == 1 or len(resolved_list) <= 1:
            for cand, imgs in resolved_list:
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
                fh.write(json.dumps(res, ensure_ascii=False) + "\n")
                fh.flush()
                _record_stats(res)
        else:
            # Ordered flush while maintaining parallel in-flight requests for llama-server `-np N`
            next_write_idx = 0
            buffered: dict[int, dict[str, Any]] = {}
            in_flight: dict[Future[dict[str, Any]], int] = {}
            max_queued = worker_count * 2
            idx_iter = iter(enumerate(resolved_list))

            def _submit_next(pool: ThreadPoolExecutor) -> bool:
                try:
                    idx, (cand, imgs) = next(idx_iter)
                except StopIteration:
                    return False
                fut = pool.submit(
                    convert_single_candidate,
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
                in_flight[fut] = idx
                return True

            with ThreadPoolExecutor(max_workers=worker_count) as pool:
                while len(in_flight) < max_queued and _submit_next(pool):
                    pass

                while in_flight:
                    done_futs, _ = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                    for fut in done_futs:
                        idx = in_flight.pop(fut)
                        buffered[idx] = fut.result()
                        _submit_next(pool)

                    with write_lock:
                        while next_write_idx in buffered:
                            res = buffered.pop(next_write_idx)
                            fh.write(json.dumps(res, ensure_ascii=False) + "\n")
                            fh.flush()
                            _record_stats(res)
                            next_write_idx += 1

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
    parser.add_argument("--dry-run", action="store_true", help="только проверить план и наличие картинок без запросов")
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
