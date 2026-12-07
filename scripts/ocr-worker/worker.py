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
from PIL import Image

DEFAULT_LLAMA_BINS = (
    "llama-server",
    "llama-server.exe",
)
DEFAULT_MODEL = ""
DEFAULT_MMPROJ = ""
DEFAULT_PLE = ""

MAX_IMAGE_EDGE = 2200
PDF_RENDER_DPI = 200
MAX_PDF_PAGES = 25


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


def query_gpu_free_mb() -> int | None:
    """Returns free VRAM in MiB on GPU 0 via nvidia-smi, or None if unavailable."""
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=memory.free",
                "--format=csv,noheader,nounits",
            ],
            stderr=subprocess.DEVNULL,
            timeout=5,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        first_line = out.strip().splitlines()[0].strip()
        return int(float(first_line))
    except Exception:
        return None


def resolve_llama_bin(explicit: str) -> str:
    if explicit:
        return explicit
    for cand in DEFAULT_LLAMA_BINS:
        found = shutil.which(cand)
        if found:
            return found
        if Path(cand).is_file():
            return cand
    return "llama-server"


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


def download_bytes(url: str, headers: dict[str, str] | None = None, timeout: float = 60.0) -> bytes:
    last_err: Exception | None = None
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers=headers or {}, method="GET")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Download failed for {url}: {last_err}")


def normalize_image_to_png(raw_bytes: bytes) -> bytes:
    with Image.open(io.BytesIO(raw_bytes)) as img:
        rgb = img.convert("RGB")
        max_side = max(rgb.width, rgb.height)
        if max_side > MAX_IMAGE_EDGE:
            scale = MAX_IMAGE_EDGE / max_side
            rgb = rgb.resize(
                (max(1, int(rgb.width * scale)), max(1, int(rgb.height * scale))),
                Image.Resampling.LANCZOS,
            )
        buf = io.BytesIO()
        rgb.save(buf, format="PNG")
        return buf.getvalue()


def attachment_to_pages(raw_bytes: bytes, mime_type: str, original_name: str) -> list[tuple[int, bytes]]:
    is_pdf = mime_type.lower() == "application/pdf" or original_name.lower().endswith(".pdf")
    if not is_pdf:
        return [(0, normalize_image_to_png(raw_bytes))]

    pages: list[tuple[int, bytes]] = []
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
            pages.append((idx, pix.tobytes("png")))
    finally:
        doc.close()
    return pages


def build_ocr_prompt(questions: list[dict[str, Any]], page_label: str) -> str:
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
        if q.get("parentPrompt"):
            entry["parentPrompt"] = q["parentPrompt"]
        compact_q.append(entry)

    q_json = json.dumps(compact_q, ensure_ascii=False, indent=2)
    return (
        f"Ты OCR-парсер школьной тетради по математике. Перед тобой {page_label} работы ученика.\n"
        "Список заданий домашней работы (БЕЗ правильных ответов):\n"
        f"{q_json}\n\n"
        "Инструкции:\n"
        "1. Найди ВСЕ задания из списка, решения или ответы которых видны на этом изображении. "
        "Учитывай, что рукописный знак '№1', '№2', '№3' часто похож на '√1', '√2', '√3', "
        "а подпункты могут быть записаны как '1.2а', '2б)', 'б)', '3)'. "
        "Если решение началось на предыдущей странице или без номера — всё равно определи задание по условию и переменным.\n"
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
        "       * number: только число (например '12' или '-2.5')\n"
        "       * fraction: дробь вида '3/4' или '-5/6'\n"
        "       * choice: точный текст одного из вариантов options\n"
        "       * expression: чистое математическое выражение без слова 'Ответ:'\n"
        "       * open: краткий итоговый ответ если он явно выделен, иначе null\n"
        "   - confidence: 'high' | 'medium' | 'low'\n"
        "   - issues: краткое примечание о неразборчивых местах или обрыве решения (или '')\n"
        "3. Если на странице нет ни одного задания из списка, верни {\"items\": [], \"pageSummary\": \"...\"}.\n"
        "Верни ТОЛЬКО валидный JSON-объект вида {\"items\": [...], \"pageSummary\": \"...\"}."
    )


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
        image_min_tokens: int,
        image_max_tokens: int,
        idle_unload_sec: int,
    ) -> None:
        self.external_url = external_url.rstrip("/")
        self.binary = binary
        self.model = model
        self.mmproj = mmproj
        self.ple = ple
        self.port = port
        self.ctx_size = ctx_size
        self.image_min_tokens = image_min_tokens
        self.image_max_tokens = image_max_tokens
        self.idle_unload_sec = idle_unload_sec
        self.proc: subprocess.Popen[bytes] | None = None
        self.last_used_at: float = 0.0

    @property
    def base_url(self) -> str:
        return self.external_url or f"http://127.0.0.1:{self.port}"

    @property
    def is_running(self) -> bool:
        if self.external_url:
            return True
        return self.proc is not None and self.proc.poll() is None

    def ensure_started(self) -> None:
        if self.external_url:
            self.last_used_at = time.time()
            return
        if self.is_running:
            self.last_used_at = time.time()
            return

        if not Path(self.binary).is_file():
            raise RuntimeError(f"llama-server binary not found: {self.binary}")
        if not Path(self.model).is_file():
            raise RuntimeError(f"GGUF model not found: {self.model}")
        if not Path(self.mmproj).is_file():
            raise RuntimeError(f"mmproj file not found: {self.mmproj}")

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
            "-fit",
            "on",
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
        if self.ple and Path(self.ple).is_file():
            cmd.extend(["--ple", self.ple])

        log(f"Starting llama-server on :{self.port} ({Path(self.model).name})...")
        self.proc = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        deadline = time.time() + 120.0
        while time.time() < deadline:
            if self.proc.poll() is not None:
                code = self.proc.returncode
                self.proc = None
                raise RuntimeError(f"llama-server exited prematurely with code {code}")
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

    def maybe_unload_idle(self) -> None:
        if self.external_url or self.idle_unload_sec <= 0 or not self.is_running:
            return
        if time.time() - self.last_used_at >= self.idle_unload_sec:
            log(f"Unloading idle llama-server after {self.idle_unload_sec}s to free VRAM.")
            self.stop()

    def stop(self) -> None:
        if self.proc is None:
            return
        try:
            self.proc.terminate()
            self.proc.wait(timeout=10)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass
        finally:
            self.proc = None

    def infer_page(self, png_bytes: bytes, prompt: str) -> tuple[dict[str, Any], str]:
        self.ensure_started()
        b64 = base64.b64encode(png_bytes).decode("ascii")
        payload = {
            "model": Path(self.model).stem,
            "temperature": 0.0,
            "max_tokens": 3072,
            "response_format": {"type": "json_object"},
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}},
                        {"type": "text", "text": prompt},
                    ],
                }
            ],
        }
        resp = http_json(
            f"{self.base_url}/v1/chat/completions",
            method="POST",
            body=payload,
            timeout=240.0,
        )
        self.last_used_at = time.time()
        raw_content = resp["choices"][0]["message"]["content"] or ""
        return extract_json_object(raw_content), raw_content


def process_job(
    *,
    api_base: str,
    api_headers: dict[str, str],
    worker_id: str,
    model_label: str,
    llama: LlamaServerManager,
    job: dict[str, Any],
) -> bool:
    job_id = str(job["id"])
    submission_id = str(job["submissionId"])
    questions = job.get("questions") or []
    attachments = job.get("attachments") or []
    started = time.time()

    log(
        f"Job {job_id[:8]} (submission {submission_id[:8]}): "
        f"{len(attachments)} file(s), {len(questions)} question(s)"
    )

    stop_hb = threading.Event()

    def heartbeat_loop() -> None:
        while not stop_hb.wait(25.0):
            try:
                http_json(
                    f"{api_base}/api/worker/ocr/{job_id}/heartbeat",
                    method="POST",
                    headers=api_headers,
                    body={
                        "workerId": worker_id,
                        "model": model_label,
                        "gpuFreeMb": query_gpu_free_mb(),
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

        total_pages = 0
        for att_idx, att in enumerate(attachments, 1):
            att_id = str(att["id"])
            download_url = str(att.get("downloadUrl") or "")
            if download_url.startswith("/"):
                download_url = f"{api_base}{download_url}"
            mime_type = str(att.get("mimeType") or "")
            orig_name = str(att.get("originalName") or f"page-{att_idx}")

            raw_bytes = download_bytes(download_url)
            pages = attachment_to_pages(raw_bytes, mime_type, orig_name)
            for page_index, png_bytes in pages:
                total_pages += 1
                page_label = (
                    f"страница {page_index + 1} файла «{orig_name}» (лист {total_pages})"
                    if len(pages) > 1
                    else f"фото «{orig_name}» (лист {total_pages})"
                )
                prompt = build_ocr_prompt(questions, page_label)
                t0 = time.time()
                parsed, raw_content = llama.infer_page(png_bytes, prompt)
                dt_ms = int((time.time() - t0) * 1000)

                items = parsed.get("items")
                if not isinstance(items, list):
                    items = []
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    qid = str(item.get("questionId") or "").strip()
                    if not qid:
                        continue
                    region: dict[str, Any] = {"attachmentId": att_id, "pageIndex": page_index}
                    if isinstance(item.get("bbox_2d"), list) and len(item["bbox_2d"]) == 4:
                        region["bbox_2d"] = item["bbox_2d"]
                    match_entry: dict[str, Any] = {
                        "questionId": qid,
                        "writtenLabel": str(item.get("writtenLabel") or "").strip(),
                        "solutionMd": str(item.get("solutionMd") or "").strip(),
                        "extractedAnswer": (
                            str(item["extractedAnswer"]).strip()
                            if item.get("extractedAnswer") is not None
                            and str(item.get("extractedAnswer")).strip()
                            else None
                        ),
                        "confidence": str(item.get("confidence") or "medium"),
                        "issues": str(item.get("issues") or "").strip(),
                        "regions": [region] if "bbox_2d" in region else [],
                    }
                    all_matches.append(match_entry)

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
                    f"{len(items)} match(es) in {dt_ms / 1000:.1f}s"
                )

        duration_ms = int((time.time() - started) * 1000)
        res = http_json(
            f"{api_base}/api/worker/ocr/{job_id}/complete",
            method="POST",
            headers=api_headers,
            body={
                "workerId": worker_id,
                "model": model_label,
                "gpuFreeMb": query_gpu_free_mb(),
                "durationMs": duration_ms,
                "matches": all_matches,
                "rawPages": raw_pages,
            },
            timeout=30.0,
        )
        log(
            f"Completed job {job_id[:8]} in {duration_ms / 1000:.1f}s "
            f"(matched={res.get('matchedCount')})"
        )
        return True
    except Exception as exc:
        log(f"Job {job_id[:8]} failed: {exc}")
        try:
            http_json(
                f"{api_base}/api/worker/ocr/{job_id}/fail",
                method="POST",
                headers=api_headers,
                body={"error": str(exc)},
                timeout=15.0,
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
    ap.add_argument("--llama-port", type=int, default=int(os.environ.get("LLAMA_PORT", "18089")))
    ap.add_argument("--ctx-size", type=int, default=int(os.environ.get("LLAMA_CTX_SIZE", "8192")))
    ap.add_argument("--image-min-tokens", type=int, default=1024)
    ap.add_argument("--image-max-tokens", type=int, default=3072)
    ap.add_argument(
        "--idle-unload-sec",
        type=int,
        default=int(os.environ.get("OCR_IDLE_UNLOAD_SEC", "180")),
        help="Unload llama-server after N idle seconds (0 disables auto-unload)",
    )
    ap.add_argument(
        "--min-free-vram-mb",
        type=int,
        default=int(os.environ.get("OCR_MIN_FREE_VRAM_MB", "11500")),
        help="Skip claiming new jobs when llama-server is unloaded and free VRAM is below this threshold",
    )
    ap.add_argument("--poll-sec", type=float, default=float(os.environ.get("OCR_POLL_INTERVAL_SEC", "4")))
    ap.add_argument("--status-file", default=os.environ.get("OCR_STATUS_FILE", ""))
    ap.add_argument("--log-file", default=os.environ.get("OCR_LOG_FILE", ""))
    ap.add_argument("--once", action="store_true", help="Claim at most one job and exit")
    args = ap.parse_args()

    configure_logging(args.log_file)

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
        image_min_tokens=args.image_min_tokens,
        image_max_tokens=args.image_max_tokens,
        idle_unload_sec=args.idle_unload_sec,
    )

    stopping = False

    def handle_signal(_sig: int, _frame: Any) -> None:
        nonlocal stopping
        stopping = True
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
        while not stopping:
            gpu_free = query_gpu_free_mb()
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
                write_status_file(
                    args.status_file,
                    state="gpu_busy",
                    detail=f"GPU занята ({gpu_free} МБ свободно)",
                    jobs_done=jobs_done,
                    gpu_free_mb=gpu_free,
                    model=model_label,
                )
                time.sleep(max(args.poll_sec, 10.0))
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
                time.sleep(max(args.poll_sec, 10.0))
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
                time.sleep(max(args.poll_sec, 8.0))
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
                time.sleep(args.poll_sec)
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
