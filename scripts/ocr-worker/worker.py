"""Pull-worker for AnyMath whole-work handwriting OCR using llama-server + vision GGUF.

Runs on a local GPU PC and pulls queued OCR jobs over outbound HTTPS from an
AnyMath server (`ANYMATH_URL`), requiring zero inbound ports or VPN. Starts
`llama-server` on demand and unloads it after idle timeout so VRAM is freed
between jobs.
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pymupdf
from PIL import Image, ImageOps

DEFAULT_LLAMA_BINS = (
    "llama-server",
    "llama-server.exe",
)
DEFAULT_MODEL = ""
DEFAULT_MMPROJ = ""
DEFAULT_PLE = ""

MAX_IMAGE_EDGE = 2560
PDF_RENDER_DPI = 200
MAX_PDF_PAGES = 25
MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024
DOWNLOAD_CHUNK_BYTES = 64 * 1024
HEARTBEAT_INTERVAL_SEC = 25.0


_LOG_LOCK = threading.Lock()
_LOG_FILE: Path | None = None


def configure_logging(log_path: str) -> None:
    global _LOG_FILE
    if not log_path:
        _LOG_FILE = None
        return
    p = Path(log_path)
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        if p.is_file() and p.stat().st_size > 5 * 1024 * 1024:
            p.unlink(missing_ok=True)
    except Exception:
        pass
    _LOG_FILE = p


def log(msg: str) -> None:
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    with _LOG_LOCK:
        if sys.stdout is not None:
            try:
                print(line, flush=True)
            except Exception:
                pass
        if _LOG_FILE is not None:
            try:
                with _LOG_FILE.open("a", encoding="utf-8", errors="replace") as fh:
                    fh.write(line + "\n")
            except Exception:
                pass


def write_status_file(
    status_path: str,
    *,
    state: str,
    detail: str = "",
    jobs_done: int = 0,
    gpu_free_mb: int | None = None,
    model: str = "",
) -> None:
    if not status_path:
        return
    try:
        p = Path(status_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        payload = {
            "state": state,
            "detail": detail,
            "jobsDone": jobs_done,
            "gpuFreeMb": gpu_free_mb,
            "model": model,
            "pid": os.getpid(),
            "updatedAt": int(time.time()),
        }
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        tmp.replace(p)
    except Exception:
        pass


def query_gpu_memory_mb() -> tuple[int | None, int | None]:
    """Returns (free_mib, total_mib) on GPU 0 via nvidia-smi, or (None, None) if unavailable."""
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=memory.free,memory.total",
                "--format=csv,noheader,nounits",
            ],
            stderr=subprocess.DEVNULL,
            timeout=5,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        first_line = out.strip().splitlines()[0].strip()
        parts = [p.strip() for p in first_line.split(",")]
        free_mb = int(float(parts[0])) if len(parts) >= 1 and parts[0] else None
        total_mb = int(float(parts[1])) if len(parts) >= 2 and parts[1] else None
        return free_mb, total_mb
    except Exception:
        return None, None


def query_gpu_free_mb() -> int | None:
    """Returns free VRAM in MiB on GPU 0 via nvidia-smi, or None if unavailable."""
    free_mb, _total_mb = query_gpu_memory_mb()
    return free_mb


def resolve_llama_bin(explicit: str) -> str:
    explicit = explicit.strip()
    if explicit:
        if Path(explicit).is_file():
            return explicit
        found = shutil.which(explicit)
        if found:
            return found
        return explicit
    for cand in DEFAULT_LLAMA_BINS:
        found = shutil.which(cand)
        if found:
            return found
        if Path(cand).is_file():
            return cand
    return "llama-server"


def interruptible_sleep(stop_event: threading.Event | None, seconds: float, step: float = 0.5) -> bool:
    """Sleeps up to `seconds`, waking early if `stop_event` is set. Returns True if stopped."""
    if seconds <= 0:
        return bool(stop_event and stop_event.is_set())
    if stop_event is None:
        time.sleep(seconds)
        return False
    deadline = time.monotonic() + seconds
    while not stop_event.is_set():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        stop_event.wait(min(step, remaining))
    return True


def http_json(
    url: str,
    *,
    method: str = "POST",
    body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 30.0,
) -> dict[str, Any]:
    hdrs = {"Accept": "application/json", **(headers or {})}
    data: bytes | None = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}


def http_json_with_retry(
    url: str,
    *,
    method: str = "POST",
    body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 30.0,
    attempts: int = 3,
) -> dict[str, Any]:
    retryable_codes = {408, 429, 500, 502, 503, 504}
    last_err: Exception | None = None
    for attempt in range(attempts):
        try:
            return http_json(url, method=method, body=body, headers=headers, timeout=timeout)
        except urllib.error.HTTPError as exc:
            if exc.code not in retryable_codes or attempt + 1 >= attempts:
                raise
            last_err = exc
            delay = 2.0 * (2**attempt)
            log(f"HTTP {exc.code} on {method} {url}; retrying in {delay:.0f}s...")
            time.sleep(delay)
        except Exception as exc:
            if attempt + 1 >= attempts:
                raise
            last_err = exc
            delay = 2.0 * (2**attempt)
            log(f"Network error on {method} {url} ({exc}); retrying in {delay:.0f}s...")
            time.sleep(delay)
    raise RuntimeError(f"Request failed for {url}: {last_err}")


def download_bytes(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
    max_bytes: int = MAX_DOWNLOAD_BYTES,
    stop_event: threading.Event | None = None,
) -> bytes:
    retryable_codes = {408, 429, 500, 502, 503, 504}
    last_err: Exception | None = None
    for attempt in range(3):
        if stop_event is not None and stop_event.is_set():
            raise RuntimeError("OCR worker stopping")
        try:
            req = urllib.request.Request(url, headers=headers or {}, method="GET")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                content_len_hdr = resp.headers.get("Content-Length") if resp.headers else None
                if content_len_hdr:
                    try:
                        parsed_len = int(content_len_hdr)
                    except ValueError:
                        parsed_len = None
                    if parsed_len is not None and parsed_len > max_bytes:
                        raise ValueError(
                            f"Attachment exceeds maximum download size ({parsed_len} > {max_bytes} bytes)"
                        )
                buf = bytearray()
                while True:
                    if stop_event is not None and stop_event.is_set():
                        raise RuntimeError("OCR worker stopping")
                    chunk = resp.read(DOWNLOAD_CHUNK_BYTES)
                    if not chunk:
                        break
                    buf.extend(chunk)
                    if len(buf) > max_bytes:
                        raise ValueError(
                            f"Attachment exceeds maximum download size (>{max_bytes} bytes)"
                        )
                return bytes(buf)
        except ValueError:
            raise
        except urllib.error.HTTPError as exc:
            is_retryable = exc.code in retryable_codes or (500 <= exc.code < 600)
            if not is_retryable:
                raise
            last_err = exc
            if attempt + 1 < 3:
                if interruptible_sleep(stop_event, 1.5 * (attempt + 1)):
                    raise RuntimeError("OCR worker stopping") from exc
        except Exception as exc:
            if stop_event is not None and stop_event.is_set():
                raise RuntimeError("OCR worker stopping") from exc
            last_err = exc
            if attempt + 1 < 3:
                if interruptible_sleep(stop_event, 1.5 * (attempt + 1)):
                    raise RuntimeError("OCR worker stopping") from exc
    raise RuntimeError(f"Download failed for {url}: {last_err}")


def normalize_image_for_vlm(raw_bytes: bytes) -> tuple[bytes, str]:
    with Image.open(io.BytesIO(raw_bytes)) as img:
        transposed = ImageOps.exif_transpose(img)
        rgb = transposed.convert("RGB")
        max_side = max(rgb.width, rgb.height)
        if max_side > MAX_IMAGE_EDGE:
            scale = MAX_IMAGE_EDGE / max_side
            rgb = rgb.resize(
                (max(1, int(rgb.width * scale)), max(1, int(rgb.height * scale))),
                Image.Resampling.LANCZOS,
            )
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=92, subsampling=0, optimize=True)
        return buf.getvalue(), "image/jpeg"


def crop_bbox_for_vlm(
    image_bytes: bytes,
    bbox_2d: list[Any],
    pad_ratio: float = 0.05,
) -> tuple[bytes, str] | None:
    if not isinstance(bbox_2d, list) or len(bbox_2d) != 4:
        return None
    try:
        vals = [float(v) for v in bbox_2d]
    except (TypeError, ValueError):
        return None
    scale = 1000.0 if any(v > 1.001 for v in vals) else 1.0
    x1, x2 = sorted((vals[0] / scale, vals[2] / scale))
    y1, y2 = sorted((vals[1] / scale, vals[3] / scale))
    x1 = max(0.0, min(1.0, x1))
    x2 = max(0.0, min(1.0, x2))
    y1 = max(0.0, min(1.0, y1))
    y2 = max(0.0, min(1.0, y2))
    if (x2 - x1) < 0.02 or (y2 - y1) < 0.02:
        return None

    with Image.open(io.BytesIO(image_bytes)) as img:
        rgb = img.convert("RGB")
        w, h = rgb.width, rgb.height
        px1 = max(0, int((x1 - pad_ratio) * w))
        py1 = max(0, int((y1 - pad_ratio) * h))
        px2 = min(w, int((x2 + pad_ratio) * w))
        py2 = min(h, int((y2 + pad_ratio) * h))
        if (px2 - px1) < 24 or (py2 - py1) < 24:
            return None
        cropped = rgb.crop((px1, py1, px2, py2))
        buf = io.BytesIO()
        cropped.save(buf, format="JPEG", quality=94, subsampling=0, optimize=True)
        return buf.getvalue(), "image/jpeg"


def attachment_to_pages(raw_bytes: bytes, mime_type: str, original_name: str) -> list[tuple[int, bytes, str]]:
    is_pdf = mime_type.lower() == "application/pdf" or original_name.lower().endswith(".pdf")
    if not is_pdf:
        img_bytes, out_mime = normalize_image_for_vlm(raw_bytes)
        return [(0, img_bytes, out_mime)]

    pages: list[tuple[int, bytes, str]] = []
    doc = pymupdf.open(stream=raw_bytes, filetype="pdf")
    try:
        limit = min(doc.page_count, MAX_PDF_PAGES)
        for idx in range(limit):
            page = doc[idx]
            rect = page.rect
            # Cap rendered edge around MAX_IMAGE_EDGE while keeping ~200 DPI readability
            dpi_scale = PDF_RENDER_DPI / 72.0
            max_px = max(rect.width, rect.height) * dpi_scale
            if max_px > MAX_IMAGE_EDGE:
                scale = MAX_IMAGE_EDGE / max(rect.width, rect.height)
            else:
                scale = dpi_scale
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale))
            pages.append((idx, pix.tobytes("png"), "image/png"))
    finally:
        doc.close()
    return pages


def build_ocr_system_prompt(questions: list[dict[str, Any]]) -> str:
    compact_q = []
    for q in questions:
        entry: dict[str, Any] = {
            "id": q.get("id"),
            "number": q.get("displayNumber") or q.get("number") or "",
            "type": q.get("type"),
            "prompt": q.get("prompt"),
        }
        if q.get("options"):
            entry["options"] = q["options"]
        if q.get("left"):
            entry["left"] = q["left"]
        if q.get("right"):
            entry["right"] = q["right"]
        if q.get("parentPrompt"):
            entry["parentPrompt"] = q["parentPrompt"]
        compact_q.append(entry)

    q_json = json.dumps(compact_q, ensure_ascii=False, indent=2)
    return (
        "Ты OCR-парсер школьной тетради по математике.\n"
        "Список заданий домашней работы (БЕЗ правильных ответов):\n"
        f"{q_json}\n\n"
        "Инструкции:\n"
        "1. Найди ВСЕ задания из списка, решения или ответы которых видны на изображении страницы. "
        "Учитывай, что рукописный знак '№1', '№2', '№3' часто похож на '√1', '√2', '√3', "
        "а подпункты могут быть записаны как '1.2а', '2б)', 'б)', '3)'. "
        "Если решение началось на предыдущей странице или без номера — всё равно определи задание по условию, переменным и контексту предыдущих страниц.\n"
        "2. Для КАЖДОГО найденного задания добавь объект в массив items:\n"
        "   - questionId: точный id задания из списка выше\n"
        "   - writtenLabel: как номер написан на листе (например '№1', '2б', или '' если без номера)\n"
        "   - bbox_2d: [x_min, y_min, x_max, y_max] в целых координатах [0, 1000] вокруг ВСЕГО решения этого задания\n"
        "   - solutionMd: ДОСЛОВНАЯ транскрипция решения ученика (русский текст + формулы в LaTeX $...$ или $$...$$). "
        "КРИТИЧНО: НЕ исправляй арифметические, алгебраические или терминологические ошибки ученика "
        "(если написано 7*8=54 — пиши 54; если написано КБШ вместо Коши — пиши КБШ; если пропущен минус — оставь как написано). "
        "Зачёркивания можно помечать через \\cancel{...}. Неразборчивое помечай как (нечитаемо).\n"
        "   - extractedAnswer: финальный ответ ученика, если он явно получен на странице, иначе null. "
        "Формат extractedAnswer зависит от type задания:\n"
        "       * choice: точный текст одного из вариантов options\n"
        "       * multi_choice: выбранные варианты из options через '; ' (например 'Вариант A; Вариант C')\n"
        "       * number: только число (например '12' или '-2.5')\n"
        "       * number_set: все найденные числа через '; ' (например '-2; 3; 5')\n"
        "       * fraction: дробь вида '3/4' или '-5/6'\n"
        "       * interval: числовой промежуток в стандартной записи (например '(-inf; 2] U (5; +inf)' или '[-1; 4)')\n"
        "       * expression: чистое математическое выражение без слова 'Ответ:'\n"
        "       * matching: пары соответствий из left и right через '; ' (например 'А -> 2; Б -> 1; В -> 3')\n"
        "       * open: краткий итоговый ответ если он явно выделен, иначе null\n"
        "   - confidence: 'high' | 'medium' | 'low'\n"
        "   - issues: краткое примечание о неразборчивых местах или обрыве решения (или '')\n"
        "3. Если на странице нет ни одного задания из списка, верни {\"items\": [], \"pageSummary\": \"...\"}.\n"
        "Верни ТОЛЬКО валидный JSON-объект вида {\"items\": [...], \"pageSummary\": \"...\"}."
    )


def build_ocr_user_prompt(
    page_label: str,
    *,
    attachment_hint: str = "",
    previous_pages_context: str = "",
) -> str:
    parts = [f"Перед тобой {page_label} работы ученика."]
    if attachment_hint:
        parts.append(attachment_hint)
    if previous_pages_context:
        parts.append(previous_pages_context)
    parts.append("Распознай все видимые решения и ответы на этом листе строго по заданной JSON-схеме.")
    return "\n".join(parts)


def build_ocr_response_schema(questions: list[dict[str, Any]]) -> dict[str, Any]:
    qids = [str(q["id"]).strip() for q in questions if q.get("id")]
    qid_prop: dict[str, Any] = {"type": "string"}
    if qids:
        qid_prop["enum"] = qids
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "ocr_page_result",
            "strict": True,
            "schema": {
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "questionId": qid_prop,
                                "writtenLabel": {"type": "string"},
                                "bbox_2d": {
                                    "type": "array",
                                    "items": {"type": "integer"},
                                    "minItems": 4,
                                    "maxItems": 4,
                                },
                                "solutionMd": {"type": "string"},
                                "extractedAnswer": {"type": ["string", "null"]},
                                "confidence": {
                                    "type": "string",
                                    "enum": ["high", "medium", "low"],
                                },
                                "issues": {"type": "string"},
                            },
                            "required": [
                                "questionId",
                                "writtenLabel",
                                "bbox_2d",
                                "solutionMd",
                                "extractedAnswer",
                                "confidence",
                                "issues",
                            ],
                            "additionalProperties": False,
                        },
                    },
                    "pageSummary": {"type": "string"},
                },
                "required": ["items", "pageSummary"],
                "additionalProperties": False,
            },
        },
    }


def build_crop_refine_prompt(
    question: dict[str, Any],
    *,
    written_label: str,
    draft_solution_md: str,
    draft_issues: str,
) -> tuple[str, str]:
    q_num = question.get("displayNumber") or question.get("number") or question.get("id") or ""
    q_type = question.get("type") or "open"
    q_prompt = question.get("prompt") or ""
    system_prompt = (
        "Ты OCR-парсер школьной тетради по математике. Тебе дан увеличенный фрагмент (кроп) ОДНОГО задания.\n"
        "Внимательно перепроверь мелкие символы: степени, индексы, знаки минус/плюс, дроби, скобки и итоговый ответ.\n"
        "КРИТИЧНО: НЕ исправляй арифметические, алгебраические или терминологические ошибки ученика "
        "(транскрибируй строго ДОСЛОВНО то, что написано рукой). Зачёркивания помечай через \\cancel{...}. "
        "Если символ действительно неразборчив — помечай (нечитаемо).\n"
        "Верни ТОЛЬКО валидный JSON-объект по схеме."
    )
    user_parts = [
        f"Задание №{q_num} (type={q_type}): {q_prompt}",
    ]
    if question.get("options"):
        user_parts.append(f"Варианты ответа: {json.dumps(question['options'], ensure_ascii=False)}")
    if question.get("left") or question.get("right"):
        user_parts.append(
            f"Левый столбец: {json.dumps(question.get('left', []), ensure_ascii=False)}; "
            f"правый столбец: {json.dumps(question.get('right', []), ensure_ascii=False)}"
        )
    if written_label:
        user_parts.append(f"Пометка номера на листе: {written_label}")
    if draft_issues:
        user_parts.append(f"Проблемы первого прохода: {draft_issues}")
    if draft_solution_md:
        user_parts.append(f"Черновая транскрипция первого прохода (перепроверь по изображению):\n{draft_solution_md[:1500]}")
    user_parts.append("Выполни точную дословную транскрипцию этого фрагмента.")
    return system_prompt, "\n".join(user_parts)


def build_crop_refine_schema() -> dict[str, Any]:
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "ocr_crop_refine_result",
            "strict": True,
            "schema": {
                "type": "object",
                "properties": {
                    "solutionMd": {"type": "string"},
                    "extractedAnswer": {"type": ["string", "null"]},
                    "confidence": {
                        "type": "string",
                        "enum": ["high", "medium", "low"],
                    },
                    "issues": {"type": "string"},
                },
                "required": ["solutionMd", "extractedAnswer", "confidence", "issues"],
                "additionalProperties": False,
            },
        },
    }


def extract_json_object(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(text[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError(f"Model did not return valid JSON object: {text[:300]}")


class LlamaServerManager:
    """Manages an on-demand local llama-server.exe instance or uses an external URL."""

    def __init__(
        self,
        *,
        external_url: str,
        binary: str,
        model: str,
        mmproj: str,
        ple: str,
        port: int,
        ctx_size: int,
        max_tokens: int,
        image_min_tokens: int,
        image_max_tokens: int,
        idle_unload_sec: int,
        n_cpu_moe: int = 0,
        moe_cache_mib: int = 0,
        moe_cache_cpu_share: float | None = None,
        lazy_mode: str = "",
        threads: int = 0,
        mtp_draft_max: int = 0,
        llama_log_file: str = "",
    ) -> None:
        self.external_url = external_url.rstrip("/")
        self.binary = binary
        self.model = model
        self.mmproj = mmproj
        self.ple = ple
        self.port = port
        self.ctx_size = ctx_size
        self.max_tokens = max_tokens
        self.image_min_tokens = image_min_tokens
        self.image_max_tokens = image_max_tokens
        self.idle_unload_sec = idle_unload_sec
        self.n_cpu_moe = max(0, n_cpu_moe)
        self.moe_cache_mib = max(0, moe_cache_mib)
        self.moe_cache_cpu_share = moe_cache_cpu_share
        self.lazy_mode = lazy_mode.strip()
        self.threads = max(0, threads)
        self.mtp_draft_max = max(0, mtp_draft_max)
        self.llama_log_file = llama_log_file.strip()
        self._mtp_disabled = False
        self.proc: subprocess.Popen[bytes] | None = None
        self._log_fh: io.BufferedWriter | None = None
        self.last_used_at: float = 0.0

    @property
    def base_url(self) -> str:
        return self.external_url or f"http://127.0.0.1:{self.port}"

    @property
    def is_running(self) -> bool:
        if self.external_url:
            return True
        return self.proc is not None and self.proc.poll() is None

    def _build_cmd(self, *, use_mtp: bool) -> list[str]:
        cmd = [
            self.binary,
            "-m",
            self.model,
            "-mm",
            self.mmproj,
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "-np",
            "1",
            "-c",
            str(self.ctx_size),
            "-fa",
            "on",
            "-ctk",
            "q8_0",
            "-ctv",
            "q8_0",
            "--image-min-tokens",
            str(self.image_min_tokens),
            "--image-max-tokens",
            str(self.image_max_tokens),
            "--reasoning",
            "off",
        ]
        if self.n_cpu_moe > 0:
            # Explicit -ngl conflicts with -fit on; use LRU MoE offloading instead.
            cmd.extend(["-ngl", "99", "-ncmoe", str(self.n_cpu_moe)])
        else:
            cmd.extend(["-fit", "on"])

        if self.moe_cache_mib > 0:
            cmd.extend(["--moe-cache-mib", str(self.moe_cache_mib)])
            if self.moe_cache_cpu_share is not None:
                cmd.extend(["--moe-cache-cpu-share", f"{self.moe_cache_cpu_share:g}"])

        if self.lazy_mode:
            cmd.extend(["--lazy-mode", self.lazy_mode])

        if self.threads > 0:
            cmd.extend(["-t", str(self.threads), "-tb", str(self.threads)])

        if use_mtp and self.mtp_draft_max > 0:
            cmd.extend(["--spec-type", "draft-mtp", "--spec-draft-n-max", str(self.mtp_draft_max)])

        if self.ple and Path(self.ple).is_file():
            cmd.extend(["--ple", self.ple])

        return cmd

    def _open_llama_log(self, cmd: list[str]) -> io.BufferedWriter | None:
        if not self.llama_log_file:
            return None
        try:
            p = Path(self.llama_log_file)
            p.parent.mkdir(parents=True, exist_ok=True)
            if p.is_file() and p.stat().st_size > 10 * 1024 * 1024:
                p.unlink(missing_ok=True)
            fh = p.open("ab")
            banner = f"\n=== [{time.strftime('%Y-%m-%d %H:%M:%S')}] {' '.join(cmd)} ===\n"
            fh.write(banner.encode("utf-8", errors="replace"))
            fh.flush()
            return fh
        except Exception as exc:
            log(f"Warning: could not open llama-server log {self.llama_log_file}: {exc}")
            return None

    def _read_llama_log_tail(self, max_bytes: int = 2000) -> str:
        if not self.llama_log_file:
            return ""
        try:
            p = Path(self.llama_log_file)
            if not p.is_file():
                return ""
            data = p.read_bytes()
            return data[-max_bytes:].decode("utf-8", errors="replace").strip()
        except Exception:
            return ""

    def _start_once(self, *, use_mtp: bool) -> None:
        cmd = self._build_cmd(use_mtp=use_mtp)
        flags_summary = (
            f"ncmoe={self.n_cpu_moe}, moe_cache={self.moe_cache_mib}MiB"
            if self.n_cpu_moe > 0
            else "fit=on"
        )
        if use_mtp and self.mtp_draft_max > 0:
            flags_summary += f", mtp={self.mtp_draft_max}"
        log(f"Starting llama-server on :{self.port} ({Path(self.model).name}; {flags_summary})...")

        self._log_fh = self._open_llama_log(cmd)
        out_sink: Any = self._log_fh if self._log_fh is not None else subprocess.DEVNULL
        self.proc = subprocess.Popen(
            cmd,
            stdout=out_sink,
            stderr=subprocess.STDOUT if self._log_fh is not None else subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        deadline = time.time() + 180.0
        while time.time() < deadline:
            if self.proc.poll() is not None:
                code = self.proc.returncode
                self.stop()
                tail = self._read_llama_log_tail(600)
                detail = f" ({tail.splitlines()[-1]})" if tail else ""
                raise RuntimeError(f"llama-server exited prematurely with code {code}{detail}")
            try:
                data = http_json(f"{self.base_url}/health", method="GET", timeout=2.0)
                if data.get("status") == "ok":
                    self.last_used_at = time.time()
                    log("llama-server is ready.")
                    return
            except Exception:
                pass
            time.sleep(0.5)
        self.stop()
        raise RuntimeError("Timed out waiting for llama-server /health")

    def ensure_started(self) -> None:
        if self.external_url:
            self.last_used_at = time.time()
            return
        if self.is_running:
            self.last_used_at = time.time()
            return

        if not Path(self.binary).is_file():
            resolved_bin = shutil.which(self.binary)
            if resolved_bin:
                self.binary = resolved_bin
            else:
                raise RuntimeError(f"llama-server binary not found: {self.binary}")
        if not Path(self.model).is_file():
            raise RuntimeError(f"GGUF model not found: {self.model}")
        if not Path(self.mmproj).is_file():
            raise RuntimeError(f"mmproj file not found: {self.mmproj}")

        use_mtp = self.mtp_draft_max > 0 and not self._mtp_disabled
        try:
            self._start_once(use_mtp=use_mtp)
        except RuntimeError as exc:
            if use_mtp:
                log(
                    f"llama-server failed to start with draft-mtp ({exc}); "
                    "retrying without speculative MTP..."
                )
                self._mtp_disabled = True
                self._start_once(use_mtp=False)
                return
            raise

    def maybe_unload_idle(self) -> None:
        if self.external_url or self.idle_unload_sec <= 0 or not self.is_running:
            return
        if time.time() - self.last_used_at >= self.idle_unload_sec:
            log(f"Unloading idle llama-server after {self.idle_unload_sec}s to free VRAM.")
            self.stop()

    def stop(self) -> None:
        if self.proc is not None:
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
        if self._log_fh is not None:
            try:
                self._log_fh.close()
            except Exception:
                pass
            self._log_fh = None

    def infer_chat_json(
        self,
        *,
        image_bytes: bytes,
        mime_type: str,
        system_prompt: str,
        user_prompt: str,
        response_format: dict[str, Any],
        temperature: float = 0.0,
        max_tokens: int | None = None,
    ) -> tuple[dict[str, Any], str, dict[str, Any]]:
        self.ensure_started()
        b64 = base64.b64encode(image_bytes).decode("ascii")
        payload = {
            "model": Path(self.model).stem if self.model else "vlm",
            "temperature": temperature,
            "max_tokens": max_tokens or self.max_tokens,
            "response_format": response_format,
            "messages": [
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_prompt},
                        {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64}"}},
                    ],
                },
            ],
        }
        try:
            resp = http_json(
                f"{self.base_url}/v1/chat/completions",
                method="POST",
                body=payload,
                timeout=240.0,
            )
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 422) and response_format.get("type") == "json_schema":
                err_body = exc.read().decode("utf-8", errors="replace")[:240]
                log(f"json_schema rejected with HTTP {exc.code} ({err_body}); falling back to json_object.")
                payload["response_format"] = {"type": "json_object"}
                resp = http_json(
                    f"{self.base_url}/v1/chat/completions",
                    method="POST",
                    body=payload,
                    timeout=240.0,
                )
            else:
                raise
        self.last_used_at = time.time()
        if not isinstance(resp, dict):
            raise RuntimeError(f"Malformed VLM response: expected JSON object, got {type(resp).__name__}")
        choices = resp.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise RuntimeError(
                f"Malformed VLM response: missing non-empty 'choices' list (keys={sorted(resp.keys())})"
            )
        message = choices[0].get("message")
        if not isinstance(message, dict):
            raise RuntimeError("Malformed VLM response: missing 'message' object in choices[0]")
        content = message.get("content")
        if content is None:
            raw_content = ""
        elif isinstance(content, str):
            raw_content = content
        else:
            raise RuntimeError(f"Malformed VLM response: expected string 'content', got {type(content).__name__}")
        timings = resp.get("timings") if isinstance(resp.get("timings"), dict) else {}
        return extract_json_object(raw_content), raw_content, timings

    def infer_page(
        self,
        image_bytes: bytes,
        mime_type: str,
        *,
        system_prompt: str,
        user_prompt: str,
        response_schema: dict[str, Any],
        temperature: float = 0.0,
    ) -> tuple[dict[str, Any], str, dict[str, Any]]:
        return self.infer_chat_json(
            image_bytes=image_bytes,
            mime_type=mime_type,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            response_format=response_schema,
            temperature=temperature,
            max_tokens=self.max_tokens,
        )

    def infer_crop(
        self,
        image_bytes: bytes,
        mime_type: str,
        *,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.0,
    ) -> tuple[dict[str, Any], str, dict[str, Any]]:
        return self.infer_chat_json(
            image_bytes=image_bytes,
            mime_type=mime_type,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            response_format=build_crop_refine_schema(),
            temperature=temperature,
            max_tokens=min(self.max_tokens, 3072),
        )


def format_previous_pages_context(seen_questions: dict[str, dict[str, Any]]) -> str:
    if not seen_questions:
        return ""
    done_labels: list[str] = []
    open_labels: list[str] = []
    for qid, info in seen_questions.items():
        num = info.get("number") or qid
        has_answer = bool(info.get("hasAnswer"))
        issues = str(info.get("issues") or "").strip()
        if has_answer and not issues:
            done_labels.append(f"№{num}")
        else:
            note = f", примечание: {issues[:80]}" if issues else ""
            open_labels.append(f'№{num} (id="{qid}"{note})')
    lines = ["Контекст предыдущих страниц работы:"]
    if done_labels:
        lines.append(f"- Уже распознаны с ответом: {', '.join(done_labels[:12])}.")
    if open_labels:
        lines.append(
            "- Начаты без итогового ответа или с пометкой об обрыве "
            f"(если на этом листе продолжение без номера — привяжи к нужному id): {'; '.join(open_labels[:8])}."
        )
    return "\n".join(lines)


def _format_timings_suffix(timings: dict[str, Any]) -> str:
    parts: list[str] = []
    prompt_n = timings.get("prompt_n")
    cache_n = timings.get("cache_n")
    pred_n = timings.get("predicted_n")
    pred_tps = timings.get("predicted_per_second")
    if isinstance(cache_n, (int, float)) and cache_n > 0:
        parts.append(f"cache={int(cache_n)}")
    if isinstance(prompt_n, (int, float)):
        parts.append(f"pp={int(prompt_n)}")
    if isinstance(pred_n, (int, float)):
        parts.append(f"tg={int(pred_n)}")
    if isinstance(pred_tps, (int, float)) and pred_tps > 0:
        parts.append(f"{pred_tps:.1f}t/s")
    return f" [{', '.join(parts)}]" if parts else ""


def _parse_int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    return int(raw)


def _parse_optional_float_env(name: str) -> float | None:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return None
    return float(raw)


def _parse_bool_env(name: str, default: bool) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw not in ("0", "false", "no", "off")


def process_job(
    *,
    api_base: str,
    api_headers: dict[str, str],
    worker_id: str,
    model_label: str,
    llama: LlamaServerManager,
    job: dict[str, Any],
    crop_refine: bool = True,
    max_crops_per_page: int = 3,
    stop_event: threading.Event | None = None,
) -> bool:
    job_id = str(job["id"])
    submission_id = str(job["submissionId"])
    questions = job.get("questions") or []
    attachments = job.get("attachments") or []
    started = time.time()

    # Older servers do not include claim fields; only forward what the claim returned.
    raw_claim_token = job.get("claimToken")
    claim_token = raw_claim_token.strip() if isinstance(raw_claim_token, str) else ""
    raw_attempt = job.get("attempt")
    claim_attempt = (
        raw_attempt
        if isinstance(raw_attempt, int) and not isinstance(raw_attempt, bool) and raw_attempt > 0
        else None
    )
    claim_fields: dict[str, Any] = {}
    if claim_token:
        claim_fields["claimToken"] = claim_token
    if claim_attempt is not None:
        claim_fields["attempt"] = claim_attempt

    log(
        f"Job {job_id[:8]} (submission {submission_id[:8]}): "
        f"{len(attachments)} file(s), {len(questions)} question(s)"
    )

    stop_hb = threading.Event()

    def heartbeat_loop() -> None:
        hw_title = str(job.get("homeworkTitle") or "").strip()
        while not stop_hb.wait(HEARTBEAT_INTERVAL_SEC):
            try:
                gpu_free, gpu_total = query_gpu_memory_mb()
                http_json(
                    f"{api_base}/api/worker/ocr/{job_id}/heartbeat",
                    method="POST",
                    headers=api_headers,
                    body={
                        "workerId": worker_id,
                        "model": model_label,
                        "gpuFreeMb": gpu_free,
                        "gpuTotalMb": gpu_total,
                        "submissionId": submission_id,
                        "homeworkTitle": hw_title,
                        **claim_fields,
                    },
                    timeout=10.0,
                )
            except Exception as exc:
                log(f"Heartbeat warning for {job_id[:8]}: {exc}")

    hb_thread = threading.Thread(target=heartbeat_loop, daemon=True)
    hb_thread.start()

    try:
        all_matches: list[dict[str, Any]] = []
        raw_pages: list[dict[str, Any]] = []
        question_by_id = {str(q.get("id") or "").strip(): q for q in questions if q.get("id")}
        system_prompt = build_ocr_system_prompt(questions)
        response_schema = build_ocr_response_schema(questions)
        seen_questions: dict[str, dict[str, Any]] = {}
        pending_crops: list[dict[str, Any]] = []

        total_pages = 0
        succeeded_pages = 0
        failed_pages = 0

        for att_idx, att in enumerate(attachments, 1):
            if stop_event is not None and stop_event.is_set():
                raise RuntimeError("OCR worker stopping")
            att_id = str(att["id"])
            att_qid = str(att.get("questionId") or "").strip()
            download_url = str(att.get("downloadUrl") or "")
            if download_url.startswith("/"):
                download_url = f"{api_base}{download_url}"
            mime_type = str(att.get("mimeType") or "")
            orig_name = str(att.get("originalName") or f"page-{att_idx}")

            attachment_hint = ""
            if att_qid and att_qid in question_by_id:
                q_meta = question_by_id[att_qid]
                q_num = q_meta.get("displayNumber") or q_meta.get("number") or att_qid
                attachment_hint = (
                    f'Подсказка: ученик прикрепил этот файл к заданию id="{att_qid}" (№{q_num}), '
                    "но проверь, нет ли на странице решений и других заданий из списка."
                )

            try:
                raw_bytes = download_bytes(download_url, stop_event=stop_event)
                pages = attachment_to_pages(raw_bytes, mime_type, orig_name)
            except Exception as exc:
                if stop_event is not None and stop_event.is_set():
                    raise RuntimeError("OCR worker stopping") from exc
                failed_pages += 1
                log(f"  attachment {orig_name} failed to load/render: {exc}")
                raw_pages.append(
                    {
                        "attachmentId": att_id,
                        "pageIndex": 0,
                        "text": f"[Ошибка загрузки файла «{orig_name}»: {exc}]",
                        "durationMs": 0,
                    }
                )
                continue

            for page_index, page_bytes, page_mime in pages:
                if stop_event is not None and stop_event.is_set():
                    raise RuntimeError("OCR worker stopping")
                total_pages += 1
                page_label = (
                    f"страница {page_index + 1} файла «{orig_name}» (лист {total_pages})"
                    if len(pages) > 1
                    else f"фото «{orig_name}» (лист {total_pages})"
                )
                prev_ctx = format_previous_pages_context(seen_questions)
                user_prompt = build_ocr_user_prompt(
                    page_label,
                    attachment_hint=attachment_hint,
                    previous_pages_context=prev_ctx,
                )

                t0 = time.time()
                parsed: dict[str, Any] | None = None
                raw_content = ""
                timings: dict[str, Any] = {}
                last_page_err: Exception | None = None
                for attempt in range(2):
                    if stop_event is not None and stop_event.is_set():
                        raise RuntimeError("OCR worker stopping")
                    try:
                        temp = 0.0 if attempt == 0 else 0.1
                        parsed, raw_content, timings = llama.infer_page(
                            page_bytes,
                            page_mime,
                            system_prompt=system_prompt,
                            user_prompt=user_prompt,
                            response_schema=response_schema,
                            temperature=temp,
                        )
                        last_page_err = None
                        break
                    except Exception as exc:
                        last_page_err = exc
                        if stop_event is not None and stop_event.is_set():
                            raise RuntimeError("OCR worker stopping") from exc
                        if attempt == 0:
                            log(
                                f"  page {total_pages} ({orig_name}#{page_index}) attempt 1 failed "
                                f"({exc}); retrying..."
                            )
                            if interruptible_sleep(stop_event, 2.0):
                                raise RuntimeError("OCR worker stopping") from exc

                dt_ms = int((time.time() - t0) * 1000)
                if parsed is None:
                    failed_pages += 1
                    log(f"  page {total_pages} ({orig_name}#{page_index}) failed after retry: {last_page_err}")
                    raw_pages.append(
                        {
                            "attachmentId": att_id,
                            "pageIndex": page_index,
                            "text": f"[Ошибка распознавания страницы: {last_page_err}]",
                            "durationMs": dt_ms,
                        }
                    )
                    continue

                succeeded_pages += 1

                items = parsed.get("items")
                if not isinstance(items, list):
                    items = []
                crops_done = 0
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    qid = str(item.get("questionId") or "").strip()
                    if not qid:
                        continue
                    written_label = str(item.get("writtenLabel") or "").strip()
                    solution_md = str(item.get("solutionMd") or "").strip()
                    extracted_answer = (
                        str(item["extractedAnswer"]).strip()
                        if item.get("extractedAnswer") is not None
                        and str(item["extractedAnswer"]).strip()
                        else None
                    )
                    confidence = str(item.get("confidence") or "medium").strip().lower()
                    if confidence not in ("high", "medium", "low"):
                        confidence = "medium"
                    issues = str(item.get("issues") or "").strip()
                    bbox = item.get("bbox_2d")
                    has_bbox = isinstance(bbox, list) and len(bbox) == 4

                    region: dict[str, Any] = {"attachmentId": att_id, "pageIndex": page_index}
                    if has_bbox:
                        region["bbox_2d"] = bbox
                    match_entry: dict[str, Any] = {
                        "questionId": qid,
                        "writtenLabel": written_label,
                        "solutionMd": solution_md,
                        "extractedAnswer": extracted_answer,
                        "confidence": confidence,
                        "issues": issues,
                        "regions": [region] if "bbox_2d" in region else [],
                    }
                    all_matches.append(match_entry)

                    # P2: Queue low-confidence or illegible fragments for post-scan crop refinement
                    # so slot 0 keeps the main system_prompt KV-cache hot across pages 2..N.
                    if (
                        crop_refine
                        and crops_done < max_crops_per_page
                        and has_bbox
                        and qid in question_by_id
                        and (confidence == "low" or "(нечитаемо)" in solution_md.lower())
                    ):
                        cropped = crop_bbox_for_vlm(page_bytes, bbox)
                        if cropped is not None:
                            pending_crops.append(
                                {
                                    "match": match_entry,
                                    "question": question_by_id[qid],
                                    "crop_bytes": cropped[0],
                                    "crop_mime": cropped[1],
                                }
                            )
                            crops_done += 1

                    q_meta = question_by_id.get(qid) or {}
                    q_num = q_meta.get("displayNumber") or q_meta.get("number") or written_label or qid
                    prev_info = seen_questions.get(qid)
                    seen_questions[qid] = {
                        "number": q_num,
                        "hasAnswer": bool(extracted_answer) or bool(prev_info and prev_info.get("hasAnswer")),
                        "issues": issues,
                    }

                raw_pages.append(
                    {
                        "attachmentId": att_id,
                        "pageIndex": page_index,
                        "text": str(parsed.get("pageSummary") or raw_content[:2000]),
                        "durationMs": dt_ms,
                    }
                )
                log(
                    f"  page {total_pages} ({orig_name}#{page_index}): "
                    f"{len(items)} match(es) in {dt_ms / 1000:.1f}s{_format_timings_suffix(timings)}"
                )

        for crop_task in pending_crops:
            if stop_event is not None and stop_event.is_set():
                raise RuntimeError("OCR worker stopping")
            match_ref = crop_task["match"]
            qid = str(match_ref["questionId"])
            old_conf = str(match_ref["confidence"])
            crop_sys, crop_usr = build_crop_refine_prompt(
                crop_task["question"],
                written_label=str(match_ref["writtenLabel"]),
                draft_solution_md=str(match_ref["solutionMd"]),
                draft_issues=str(match_ref["issues"]),
            )
            try:
                ct0 = time.time()
                refined, _raw_crop, crop_timings = llama.infer_crop(
                    crop_task["crop_bytes"],
                    crop_task["crop_mime"],
                    system_prompt=crop_sys,
                    user_prompt=crop_usr,
                )
                cdt = time.time() - ct0
                ref_sol = str(refined.get("solutionMd") or "").strip()
                ref_ans = (
                    str(refined["extractedAnswer"]).strip()
                    if refined.get("extractedAnswer") is not None
                    and str(refined["extractedAnswer"]).strip()
                    else None
                )
                ref_conf = str(refined.get("confidence") or old_conf).strip().lower()
                if ref_conf not in ("high", "medium", "low"):
                    ref_conf = old_conf
                ref_issues = str(refined.get("issues") or "").strip()
                if ref_sol:
                    log(
                        f"    crop-refine q={qid}: conf {old_conf}->{ref_conf} "
                        f"in {cdt:.1f}s{_format_timings_suffix(crop_timings)}"
                    )
                    match_ref["solutionMd"] = ref_sol
                    if ref_ans is not None or match_ref["extractedAnswer"] is None:
                        match_ref["extractedAnswer"] = ref_ans
                    match_ref["confidence"] = ref_conf
                    match_ref["issues"] = ref_issues
            except Exception as crop_exc:
                if stop_event is not None and stop_event.is_set():
                    raise RuntimeError("OCR worker stopping") from crop_exc
                log(f"    crop-refine skipped for q={qid}: {crop_exc}")

        if succeeded_pages == 0 and total_pages > 0:
            raise RuntimeError(f"All {total_pages} page(s) failed during OCR recognition")
        if succeeded_pages == 0 and failed_pages > 0:
            raise RuntimeError(f"All {failed_pages} attachment(s) failed to load or render")

        duration_ms = int((time.time() - started) * 1000)
        gpu_free_done, gpu_total_done = query_gpu_memory_mb()
        res = http_json_with_retry(
            f"{api_base}/api/worker/ocr/{job_id}/complete",
            method="POST",
            headers=api_headers,
            body={
                "workerId": worker_id,
                "model": model_label,
                "gpuFreeMb": gpu_free_done,
                "gpuTotalMb": gpu_total_done,
                "durationMs": duration_ms,
                "matches": all_matches,
                "rawPages": raw_pages,
                **claim_fields,
            },
            timeout=30.0,
            attempts=3,
        )
        partial_note = f", failedPages={failed_pages}" if failed_pages else ""
        log(
            f"Completed job {job_id[:8]} in {duration_ms / 1000:.1f}s "
            f"(matched={res.get('matchedCount')}{partial_note})"
        )
        return True
    except Exception as exc:
        log(f"Job {job_id[:8]} failed: {exc}")
        try:
            gpu_free_fail, gpu_total_fail = query_gpu_memory_mb()
            http_json_with_retry(
                f"{api_base}/api/worker/ocr/{job_id}/fail",
                method="POST",
                headers=api_headers,
                body={
                    "error": str(exc),
                    "workerId": worker_id,
                    "model": model_label,
                    "gpuFreeMb": gpu_free_fail,
                    "gpuTotalMb": gpu_total_fail,
                    **claim_fields,
                },
                timeout=15.0,
                attempts=2,
            )
        except Exception as fail_exc:
            log(f"Also failed to report error for {job_id[:8]}: {fail_exc}")
        return False
    finally:
        stop_hb.set()
        hb_thread.join(timeout=2.0)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--api-url", default=os.environ.get("ANYMATH_URL", "http://localhost:8095"))
    ap.add_argument("--secret", default=os.environ.get("OCR_WORKER_SECRET", ""))
    ap.add_argument("--worker-id", default=os.environ.get("OCR_WORKER_ID", socket.gethostname()))
    ap.add_argument("--llama-url", default=os.environ.get("LLAMA_URL", ""))
    ap.add_argument("--llama-bin", default=os.environ.get("LLAMA_SERVER_BIN", ""))
    ap.add_argument("--model", default=os.environ.get("OCR_MODEL_PATH", DEFAULT_MODEL))
    ap.add_argument("--mmproj", default=os.environ.get("OCR_MMPROJ_PATH", DEFAULT_MMPROJ))
    ap.add_argument("--ple", default=os.environ.get("OCR_PLE_PATH", DEFAULT_PLE))
    ap.add_argument("--llama-port", type=int, default=_parse_int_env("LLAMA_PORT", 18089))
    ap.add_argument("--ctx-size", type=int, default=_parse_int_env("LLAMA_CTX_SIZE", 16384))
    ap.add_argument("--max-tokens", type=int, default=_parse_int_env("OCR_MAX_TOKENS", 6144))
    ap.add_argument("--image-min-tokens", type=int, default=_parse_int_env("OCR_IMAGE_MIN_TOKENS", 1024))
    ap.add_argument("--image-max-tokens", type=int, default=_parse_int_env("OCR_IMAGE_MAX_TOKENS", 3072))
    ap.add_argument(
        "--n-cpu-moe",
        type=int,
        default=_parse_int_env("OCR_N_CPU_MOE", 0),
        help="Keep MoE weights of the first N layers on CPU (-ngl 99 -ncmoe N; disables -fit on)",
    )
    ap.add_argument(
        "--moe-cache-mib",
        type=int,
        default=_parse_int_env("OCR_MOE_CACHE_MIB", 0),
        help="GPU LRU cache size in MiB for CPU-offloaded MoE experts",
    )
    ap.add_argument(
        "--moe-cache-cpu-share",
        type=float,
        default=_parse_optional_float_env("OCR_MOE_CACHE_CPU_SHARE"),
        help="Fraction [0..1] of MoE cache misses computed on CPU",
    )
    ap.add_argument(
        "--lazy-mode",
        default=os.environ.get("OCR_LAZY_MODE", ""),
        help="llama-server --lazy-mode value (e.g. on, auto, off)",
    )
    ap.add_argument(
        "--threads",
        type=int,
        default=_parse_int_env("OCR_THREADS", 0),
        help="CPU thread count for -t and -tb (0 lets llama-server auto-detect)",
    )
    ap.add_argument(
        "--mtp-draft-max",
        type=int,
        default=_parse_int_env("OCR_MTP_DRAFT_MAX", 0),
        help="Enable built-in draft-mtp speculative decoding with max N tokens (0 disables)",
    )
    ap.add_argument(
        "--crop-refine",
        action=argparse.BooleanOptionalAction,
        default=_parse_bool_env("OCR_CROP_REFINE", True),
        help="Run second-pass crop refinement on low-confidence or illegible items",
    )
    ap.add_argument(
        "--max-crops-per-page",
        type=int,
        default=_parse_int_env("OCR_MAX_CROPS_PER_PAGE", 3),
        help="Maximum second-pass crops per page",
    )
    ap.add_argument(
        "--idle-unload-sec",
        type=int,
        default=_parse_int_env("OCR_IDLE_UNLOAD_SEC", 180),
        help="Unload llama-server after N idle seconds (0 disables auto-unload)",
    )
    ap.add_argument(
        "--min-free-vram-mb",
        type=int,
        default=_parse_int_env("OCR_MIN_FREE_VRAM_MB", 11500),
        help="Skip claiming new jobs when llama-server is unloaded and free VRAM is below this threshold",
    )
    ap.add_argument("--poll-sec", type=float, default=float(os.environ.get("OCR_POLL_INTERVAL_SEC", "4") or "4"))
    ap.add_argument("--status-file", default=os.environ.get("OCR_STATUS_FILE", ""))
    ap.add_argument("--log-file", default=os.environ.get("OCR_LOG_FILE", ""))
    ap.add_argument("--llama-log-file", default=os.environ.get("OCR_LLAMA_LOG_FILE", ""))
    ap.add_argument("--once", action="store_true", help="Claim at most one job and exit")
    args = ap.parse_args()

    configure_logging(args.log_file)

    llama_log_file = args.llama_log_file.strip()
    if not llama_log_file:
        if args.log_file.strip():
            llama_log_file = str(Path(args.log_file.strip()).with_name("llama-server.log"))
        else:
            llama_log_file = str(Path(__file__).resolve().with_name("llama-server.log"))

    api_base = args.api_url.rstrip("/")
    if not args.secret or len(args.secret) < 32:
        log("ERROR: OCR_WORKER_SECRET must be set and at least 32 characters long.")
        raise SystemExit("OCR_WORKER_SECRET must be set and at least 32 characters long.")

    if not args.llama_url and not args.model:
        log("ERROR: OCR_MODEL_PATH (or LLAMA_URL) must be configured in .env.ocr-worker.")
        raise SystemExit("OCR_MODEL_PATH (or LLAMA_URL) must be configured.")

    model_label = os.environ.get("OCR_MODEL_LABEL") or (Path(args.model).stem if args.model else "external-vlm")
    llama = LlamaServerManager(
        external_url=args.llama_url,
        binary=resolve_llama_bin(args.llama_bin),
        model=args.model,
        mmproj=args.mmproj,
        ple=args.ple,
        port=args.llama_port,
        ctx_size=args.ctx_size,
        max_tokens=args.max_tokens,
        image_min_tokens=args.image_min_tokens,
        image_max_tokens=args.image_max_tokens,
        idle_unload_sec=args.idle_unload_sec,
        n_cpu_moe=args.n_cpu_moe,
        moe_cache_mib=args.moe_cache_mib,
        moe_cache_cpu_share=args.moe_cache_cpu_share,
        lazy_mode=args.lazy_mode,
        threads=args.threads,
        mtp_draft_max=args.mtp_draft_max,
        llama_log_file=llama_log_file,
    )

    stop_event = threading.Event()

    def handle_signal(_sig: int, _frame: Any) -> None:
        stop_event.set()
        log("Shutting down OCR worker...")

    signal.signal(signal.SIGINT, handle_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, handle_signal)

    api_headers = {"Authorization": f"Bearer {args.secret}"}
    jobs_done = 0
    log(f"AnyMath OCR pull-worker started -> {api_base} (model={model_label}, worker={args.worker_id})")
    write_status_file(
        args.status_file,
        state="idle",
        detail="Подключён, ждёт задачи",
        jobs_done=jobs_done,
        gpu_free_mb=query_gpu_free_mb(),
        model=model_label,
    )

    try:
        while not stop_event.is_set():
            gpu_free, gpu_total = query_gpu_memory_mb()
            if (
                not llama.is_running
                and gpu_free is not None
                and args.min_free_vram_mb > 0
                and gpu_free < args.min_free_vram_mb
            ):
                log(
                    f"GPU busy ({gpu_free} MiB free < {args.min_free_vram_mb} MiB required); "
                    "waiting before claiming jobs."
                )
                try:
                    http_json(
                        f"{api_base}/api/worker/ocr/ping",
                        method="POST",
                        headers=api_headers,
                        body={
                            "workerId": args.worker_id,
                            "model": model_label,
                            "gpuFreeMb": gpu_free,
                            "gpuTotalMb": gpu_total,
                            "state": "gpu_busy",
                        },
                        timeout=10.0,
                    )
                except Exception:
                    pass
                write_status_file(
                    args.status_file,
                    state="gpu_busy",
                    detail=f"GPU занята ({gpu_free} МБ свободно)",
                    jobs_done=jobs_done,
                    gpu_free_mb=gpu_free,
                    model=model_label,
                )
                if args.once:
                    log("GPU busy (--once); exiting cleanly without claiming jobs.")
                    break
                interruptible_sleep(stop_event, max(args.poll_sec, 10.0))
                continue

            try:
                resp = http_json(
                    f"{api_base}/api/worker/ocr/claim",
                    method="POST",
                    headers=api_headers,
                    body={
                        "workerId": args.worker_id,
                        "model": model_label,
                        "gpuFreeMb": gpu_free,
                        "gpuTotalMb": gpu_total,
                    },
                    timeout=15.0,
                )
                job = resp.get("job")
            except urllib.error.HTTPError as exc:
                body_err = exc.read().decode("utf-8", errors="replace")[:300]
                log(f"Claim HTTP {exc.code}: {body_err}")
                write_status_file(
                    args.status_file,
                    state="error",
                    detail=f"Ошибка сервера HTTP {exc.code}",
                    jobs_done=jobs_done,
                    gpu_free_mb=gpu_free,
                    model=model_label,
                )
                job = None
                interruptible_sleep(stop_event, max(args.poll_sec, 10.0))
                continue
            except Exception as exc:
                log(f"Claim error: {exc}")
                write_status_file(
                    args.status_file,
                    state="error",
                    detail=f"Нет связи с сервером",
                    jobs_done=jobs_done,
                    gpu_free_mb=gpu_free,
                    model=model_label,
                )
                job = None
                interruptible_sleep(stop_event, max(args.poll_sec, 8.0))
                continue

            if job:
                hw_title = str(job.get("homeworkTitle") or "работа").strip()
                write_status_file(
                    args.status_file,
                    state="working",
                    detail=f"Распознаёт: {hw_title}",
                    jobs_done=jobs_done,
                    gpu_free_mb=gpu_free,
                    model=model_label,
                )
                ok = process_job(
                    api_base=api_base,
                    api_headers=api_headers,
                    worker_id=args.worker_id,
                    model_label=model_label,
                    llama=llama,
                    job=job,
                    crop_refine=args.crop_refine,
                    max_crops_per_page=max(0, args.max_crops_per_page),
                    stop_event=stop_event,
                )
                if ok:
                    jobs_done += 1
                    write_status_file(
                        args.status_file,
                        state="idle",
                        detail="Готово, ждёт новые задачи",
                        jobs_done=jobs_done,
                        gpu_free_mb=query_gpu_free_mb(),
                        model=model_label,
                    )
                else:
                    write_status_file(
                        args.status_file,
                        state="error",
                        detail="Ошибка распознавания (см. лог)",
                        jobs_done=jobs_done,
                        gpu_free_mb=query_gpu_free_mb(),
                        model=model_label,
                    )
                if args.once:
                    break
            else:
                llama.maybe_unload_idle()
                write_status_file(
                    args.status_file,
                    state="idle",
                    detail="Онлайн, ждёт задачи" + (" (модель в VRAM)" if llama.is_running else ""),
                    jobs_done=jobs_done,
                    gpu_free_mb=gpu_free,
                    model=model_label,
                )
                if args.once:
                    log("No pending OCR jobs (--once).")
                    break
                interruptible_sleep(stop_event, args.poll_sec)
    finally:
        llama.stop()
        write_status_file(
            args.status_file,
            state="stopped",
            detail="Остановлен",
            jobs_done=jobs_done,
            gpu_free_mb=query_gpu_free_mb(),
            model=model_label,
        )
        log("OCR worker stopped.")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        import traceback

        log(f"FATAL: {exc}\n{traceback.format_exc()}")
        raise
