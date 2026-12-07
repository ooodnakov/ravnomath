"""Пакетный GPU-OCR сканов учебников через llama-server / vLLM (параллельно) или Ollama.

Поддерживает два бэкенда:
- `openai` (рекомендуется для скорости): OpenAI-совместимый `/v1/chat/completions`
  (`llama-server -np 4` или vLLM с GLM-OCR / PaddleOCR-VL / Qwen4-VL) и пул потоков
  `ThreadPoolExecutor(max_workers=N)` с упорядоченной и возобновляемой записью страниц.
  Может сам поднять и остановить локальный `llama-server`, если передать `--gguf` и `--mmproj`.
- `ollama` (обратная совместимость): `/api/generate` с `glm-ocr` (по умолчанию при `--host :11434`).

Примеры запуска:
    # Через уже запущенный llama-server / vLLM (4 слота параллельно):
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --pdf makarychev-7.pdf --backend openai --host http://127.0.0.1:8080 --workers 4

    # С автозапуском локального llama-server (-np 2):
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --pdf makarychev-7.pdf --pages 1-20 \
        --llama-bin path/to/llama-server --gguf path/to/model.gguf --mmproj path/to/mmproj.gguf --workers 2

    # Legacy-режим через Ollama:
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --pdf makarychev-7.pdf --pages 1-40
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --all

Пишет `library/01-uchebniki/<slug>-gpu-ocr.md` постранично и возобновляемо:
уже распознанные номера страниц пропускаются, а параллельные ответы сбрасываются
на диск строго в порядке номеров страниц.
"""

from __future__ import annotations

import argparse
import base64
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path
from typing import Any

import pymupdf

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "library" / "01-uchebniki"
OLLAMA_HOST = "http://127.0.0.1:11434"
DPI = 200
PROMPT = (
    "Extract all text from the image. Preserve formulas as LaTeX. "
    "Follow the reading order and output everything."
)
OPENAI_SYSTEM_PROMPT = (
    "Ты детерминированный OCR-движок для личной локальной индексации учебных материалов по математике. "
    "Твоя единственная задача — дословно распознать видимый текст и формулы с изображения в чистый Markdown с LaTeX. "
    "Не пересказывай страницу, не пиши вступлений, резюме или комментариев. Выводи только текст со страницы."
)
OPENAI_USER_PROMPT = (
    "Распознай весь текст и формулы с изображения в Markdown в порядке чтения:\n"
    "- строчные формулы оформляй как $...$, выключные формулы и системы (\\begin{cases}...\\end{cases}) — строго внутри $$...$$;\n"
    "- склеивай переносы слов на стыке строк («выра-\\nжения» → «выражения»);\n"
    "- сохраняй номера заданий и русские буквенные пункты («а)», «б)», «в)», «г)», «д)», «е)»);\n"
    "- таблицы оформляй как обычные Markdown-таблицы (без \\begin{tabular});\n"
    "- пропускай водяные знаки вроде «Скачан с vk.com/...».\n"
    "Выведи только готовый Markdown."
)
OPENAI_RETRY_USER_PROMPT = (
    "Выполни построчное оптическое распознавание символов (OCR) всех текстовых блоков и математических "
    "выражений на этом изображении. Формулы запиши в LaTeX ($...$ / $$...$$), таблицы в Markdown. "
    "Только распознанный текст на русском языке, без комментариев и пересказа."
)
REFUSAL_RE = re.compile(
    r"(?:cannot reproduce|copyrighted material|published educational text|"
    r"brief summary of|i can help you with|cannot provide a verbatim|"
    r"i['’]m sorry,\s*i can['’]t)",
    re.I,
)
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
REPEAT_LOOP_RE = re.compile(r"(.{8,40})\1{4,}")
PAGE_HEADER_RE = re.compile(r"(?m)^## Страница (\d+)\s*$")

# Оглавления с точечными выносками валят модель на длинной генерации:
# она уходит в цикл по точкам и роняет раннер с HTTP 500. Поэтому бюджет
# токенов сначала большой, потом урезается, а совсем безнадёжная страница
# пропускается с пометкой, не обрывая весь прогон.
BUDGETS = (4096, 2000, 1000)


def _post_json(url: str, body: dict[str, Any], timeout: float = 1800.0) -> dict[str, Any]:
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}


def _ocr_page_ollama(image_bytes: bytes, model: str, host: str) -> tuple[str, str | None]:
    last: Exception | None = None
    b64 = base64.b64encode(image_bytes).decode("ascii")
    url = f"{host.rstrip('/')}/api/generate"
    for budget in BUDGETS:
        body = {
            "model": model,
            "prompt": PROMPT,
            "images": [b64],
            "stream": False,
            "options": {
                "temperature": 0,
                "num_predict": budget,
                "num_ctx": 16384,
                # Оглавления с точечными выносками уходят в цикл по точкам
                # и роняют раннер; штраф за повторы это снимает.
                "repeat_penalty": 1.2,
            },
        }
        for attempt in range(2):
            try:
                data = _post_json(url, body, timeout=1800.0)
                return str(data.get("response") or ""), None
            except Exception as exc:
                last = exc
                time.sleep(2 * (attempt + 1))
    return "", f"{type(last).__name__}: {last}"


def _looks_like_refusal(text: str) -> bool:
    head = text.strip()[:600]
    return bool(head and REFUSAL_RE.search(head))


def _ocr_page_openai(
    image_bytes: bytes,
    mime_type: str,
    model: str,
    host: str,
) -> tuple[str, str | None]:
    last: Exception | None = None
    b64 = base64.b64encode(image_bytes).decode("ascii")
    base = host.rstrip("/")
    url = f"{base}/chat/completions" if base.endswith("/v1") else f"{base}/v1/chat/completions"
    prompts = (
        (OPENAI_USER_PROMPT, 0.0),
        (OPENAI_RETRY_USER_PROMPT, 0.1),
    )
    for budget in BUDGETS:
        for attempt, (user_prompt, temp) in enumerate(prompts):
            body = {
                "model": model,
                "temperature": temp,
                "max_tokens": budget,
                "repeat_penalty": 1.05,
                "messages": [
                    {"role": "system", "content": OPENAI_SYSTEM_PROMPT},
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
                data = _post_json(url, body, timeout=600.0)
                choices = data.get("choices") or []
                content = ""
                if choices and isinstance(choices[0], dict):
                    msg = choices[0].get("message") or {}
                    content = str(msg.get("content") or "")
                if _looks_like_refusal(content):
                    last = RuntimeError("модель вернула отказ/пересказ вместо OCR")
                    continue
                return content, None
            except Exception as exc:
                last = exc
                time.sleep(2 * (attempt + 1))
    return "", f"{type(last).__name__}: {last}"


def ocr_page(
    image_bytes: bytes,
    model: str,
    host: str,
    *,
    backend: str = "ollama",
    mime_type: str = "image/jpeg",
) -> tuple[str, str | None]:
    """Возвращает (текст, ошибка). Ошибка не пустая, если страница не далась."""
    if backend == "openai":
        return _ocr_page_openai(image_bytes, mime_type, model, host)
    return _ocr_page_ollama(image_bytes, model, host)


def tidy(text: str) -> str:
    """Чистит точечные выноски, водяные знаки и мелкие артефакты LaTeX."""
    text = re.sub(r"(?:\.[ \t]*){5,}", " … ", text)
    text = re.sub(r"(?im)^\s*Скачан\s+с\s+vk\.com/\S+\s*$\n?", "", text)
    if "\\begin{gathered}" in text and "\\end{gather}" in text:
        text = text.replace("\\end{gather}", "\\end{gathered}")
    return text


def parse_pages(spec: str, total: int) -> list[int]:
    if not spec:
        return list(range(1, total + 1))
    pages: set[int] = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start, end = part.split("-", 1)
            pages.update(range(int(start), min(int(end), total) + 1))
        else:
            pages.add(int(part))
    return sorted(page for page in pages if 1 <= page <= total)


def existing_pages(path: Path) -> set[int]:
    if not path.exists():
        return set()
    text = path.read_text(encoding="utf-8", errors="replace")
    return {int(m) for m in PAGE_HEADER_RE.findall(text)}


def parse_ocr_markdown(path: Path) -> tuple[str, dict[int, str]]:
    text = path.read_text(encoding="utf-8", errors="replace")
    parts = PAGE_HEADER_RE.split(text)
    header = parts[0]
    pages: dict[int, str] = {}
    for idx in range(1, len(parts), 2):
        page_num = int(parts[idx])
        body = parts[idx + 1].strip() if idx + 1 < len(parts) else ""
        pages[page_num] = body
    return header, pages


def write_ocr_markdown_atomic(path: Path, header: str, pages: dict[int, str]) -> None:
    chunks = [header.rstrip() + "\n\n"]
    for page_num in sorted(pages):
        chunks.append(f"## Страница {page_num}\n\n{pages[page_num].strip()}\n\n")
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text("".join(chunks), encoding="utf-8")
    os.replace(tmp, path)


def dirty_reasons(body: str) -> list[str]:
    reasons: list[str] = []
    stripped = body.strip()
    if "страница не распознана" in stripped:
        reasons.append("failed")
    elif not stripped:
        reasons.append("empty")
    if CJK_RE.search(stripped):
        reasons.append("cjk")
    if REPEAT_LOOP_RE.search(stripped):
        reasons.append("repeat")
    return reasons


def find_dirty_pages(path: Path) -> dict[int, list[str]]:
    if not path.exists():
        return {}
    _, pages = parse_ocr_markdown(path)
    dirty: dict[int, list[str]] = {}
    for page_num in sorted(pages):
        reasons = dirty_reasons(pages[page_num])
        if reasons:
            dirty[page_num] = reasons
    return dirty


def load_worker_env(args: argparse.Namespace, env_path: Path) -> None:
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
    if args.model == "glm-ocr" and values.get("OCR_MODEL_LABEL"):
        args.model = values["OCR_MODEL_LABEL"]
    if args.n_cpu_moe == 0 and values.get("OCR_N_CPU_MOE"):
        args.n_cpu_moe = int(values["OCR_N_CPU_MOE"])
    if args.moe_cache_mib == 0 and values.get("OCR_MOE_CACHE_MIB"):
        # На 16 ГБ GPU с открытым рабочим столом ограничиваем кэш 7168 MiB по умолчанию,
        # чтобы избежать вылета в Shared GPU Memory (можно переопределить --moe-cache-mib).
        args.moe_cache_mib = min(int(values["OCR_MOE_CACHE_MIB"]), 7168)
    if args.moe_cache_cpu_share is None and values.get("OCR_MOE_CACHE_CPU_SHARE"):
        args.moe_cache_cpu_share = float(values["OCR_MOE_CACHE_CPU_SHARE"])
    if not args.lazy_mode and values.get("OCR_LAZY_MODE"):
        args.lazy_mode = values["OCR_LAZY_MODE"]
    if args.threads == 0 and values.get("OCR_THREADS"):
        args.threads = int(values["OCR_THREADS"])
    if args.mtp_draft_max == 0 and values.get("OCR_MTP_DRAFT_MAX"):
        args.mtp_draft_max = int(values["OCR_MTP_DRAFT_MAX"])
    if args.workers == 0:
        args.workers = 1


def render_page_bytes(doc: pymupdf.Document, page_number: int, dpi: int, fmt: str) -> tuple[bytes, str]:
    pix = doc[page_number - 1].get_pixmap(dpi=dpi)
    if fmt == "png":
        return pix.tobytes("png"), "image/png"
    return pix.tobytes("jpeg", jpg_quality=92), "image/jpeg"


class ManagedLlamaServer:
    """Опциональный автозапуск локального llama-server с `-np <workers>` для пакетного OCR."""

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

    def __enter__(self) -> str:
        binary = self._resolve_bin()
        if not Path(self.args.gguf).is_file():
            raise RuntimeError(f"GGUF-модель не найдена: {self.args.gguf}")
        if not self.args.mmproj or not Path(self.args.mmproj).is_file():
            raise RuntimeError(f"mmproj-файл не найден: {self.args.mmproj}")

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
            str(self.args.ctx_size),
            "-fa",
            "on",
            "-ctk",
            "q8_0",
            "-ctv",
            "q8_0",
            "--image-min-tokens",
            str(self.args.image_min_tokens),
            "--image-max-tokens",
            str(self.args.image_max_tokens),
            "--reasoning",
            "off",
        ]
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
        if self.args.mtp_draft_max > 0:
            cmd.extend(["--spec-type", "draft-mtp", "--spec-draft-n-max", str(self.args.mtp_draft_max)])

        print(
            f"Запуск llama-server на :{self.args.port} (-np {self.workers}, "
            f"{Path(self.args.gguf).name})...",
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


def resolve_backend(args: argparse.Namespace) -> tuple[str, int]:
    if args.gguf:
        backend = "openai"
    elif args.backend != "auto":
        backend = args.backend
    else:
        host_l = args.host.lower()
        backend = "openai" if ("/v1" in host_l or ":11434" not in host_l) else "ollama"

    if args.workers > 0:
        workers = args.workers
    else:
        workers = 4 if backend == "openai" else 1
    return backend, max(1, workers)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", action="append", default=[], help="имя PDF в library/01-uchebniki или путь к PDF")
    parser.add_argument("--all", action="store_true", help="все PDF без текстового слоя и без готового OCR (или все с битыми страницами при --fix-dirty)")
    parser.add_argument("--pages", default="", help="1-40 или 20,60")
    parser.add_argument("--out", default="", help="явный путь выходного .md (только для одного --pdf)")
    parser.add_argument("--fix-dirty", action="store_true", help="перераспознать только битые страницы (CJK, зацикливания, пустые/упавшие) in-place")
    parser.add_argument("--dry-run", action="store_true", help="показать план распознавания/исправления без запуска модели")
    parser.add_argument("--from-worker-env", action="store_true", help="подхватить пути и параметры Qwen4/llama-server из .env.ocr-worker")
    parser.add_argument("--worker-env-path", default=str(ROOT / ".env.ocr-worker"), help="путь к .env.ocr-worker")
    parser.add_argument("--backend", choices=("auto", "openai", "ollama"), default="auto")
    parser.add_argument("--model", default="glm-ocr")
    parser.add_argument("--host", default=os.environ.get("BOOK_OCR_HOST", OLLAMA_HOST))
    parser.add_argument("--workers", type=int, default=0, help="параллельных потоков (0 = 4 для openai, 1 для ollama)")
    parser.add_argument("--dpi", type=int, default=DPI)
    parser.add_argument("--format", choices=("jpeg", "png"), default="jpeg")
    # Опциональный автозапуск локального llama-server
    parser.add_argument("--llama-bin", default=os.environ.get("LLAMA_SERVER_BIN", ""))
    parser.add_argument("--gguf", default=os.environ.get("BOOK_OCR_MODEL_PATH", ""))
    parser.add_argument("--mmproj", default=os.environ.get("BOOK_OCR_MMPROJ_PATH", ""))
    parser.add_argument("--port", type=int, default=18092)
    parser.add_argument("--ctx-size", type=int, default=16384)
    parser.add_argument("--image-min-tokens", type=int, default=512)
    parser.add_argument("--image-max-tokens", type=int, default=2048)
    parser.add_argument("--n-cpu-moe", type=int, default=0)
    parser.add_argument("--moe-cache-mib", type=int, default=0)
    parser.add_argument("--moe-cache-cpu-share", type=float, default=None)
    parser.add_argument("--lazy-mode", default="")
    parser.add_argument("--threads", type=int, default=0)
    parser.add_argument("--mtp-draft-max", type=int, default=0)
    args = parser.parse_args()
    if args.from_worker_env:
        load_worker_env(args, Path(args.worker_env_path))

    names = list(args.pdf)
    if args.all:
        names = []
        for pdf in sorted(DEST.glob("*.pdf")):
            if pdf.with_suffix(".md").exists():
                continue
            out = DEST / f"{pdf.stem}-gpu-ocr.md"
            if args.fix_dirty:
                if out.exists() and find_dirty_pages(out):
                    names.append(pdf.name)
                continue
            with pymupdf.open(str(pdf)) as doc:
                total = doc.page_count
            if out.exists() and len(existing_pages(out)) >= total:
                continue
            names.append(pdf.name)
        label = "с битыми страницами" if args.fix_dirty else "без текста или недоделанные"
        print(f"{label}: {', '.join(names) or 'нет'}", flush=True)
    if not names:
        if args.fix_dirty and args.all:
            print("Битых страниц не найдено.", flush=True)
            return
        raise SystemExit("укажите --pdf <файл> или --all")
    if args.out and len(names) > 1:
        raise SystemExit("--out поддерживается только для одного --pdf")

    pdf_paths: list[Path] = []
    for name in names:
        cand = Path(name)
        pdf = cand if cand.is_file() else (DEST / name)
        if not pdf.exists():
            raise SystemExit(f"нет файла {pdf}")
        pdf_paths.append(pdf)

    if args.dry_run:
        total_pages_todo = 0
        for pdf in pdf_paths:
            out = Path(args.out) if args.out else (DEST / f"{pdf.stem}-gpu-ocr.md")
            if args.fix_dirty:
                dirty = find_dirty_pages(out)
                if args.pages:
                    with pymupdf.open(str(pdf)) as doc:
                        allowed = set(parse_pages(args.pages, doc.page_count))
                    dirty = {p: r for p, r in dirty.items() if p in allowed}
                n_cjk = sum(1 for r in dirty.values() if "cjk" in r)
                n_rep = sum(1 for r in dirty.values() if "repeat" in r)
                n_fail = sum(1 for r in dirty.values() if "failed" in r or "empty" in r)
                sample = ", ".join(str(p) for p in list(dirty)[:8])
                if len(dirty) > 8:
                    sample += ", ..."
                print(
                    f"  {pdf.stem:18s} битых={len(dirty):3d} (cjk={n_cjk:2d}, rep={n_rep:2d}, fail={n_fail:2d})  [{sample}]",
                    flush=True,
                )
                total_pages_todo += len(dirty)
            else:
                with pymupdf.open(str(pdf)) as doc:
                    total = doc.page_count
                done = existing_pages(out)
                want = [p for p in parse_pages(args.pages, total) if p not in done]
                print(f"  {pdf.stem:18s} к распознаванию={len(want):3d} из {total}", flush=True)
                total_pages_todo += len(want)
        sec_per_page = 18.5 if args.dpi <= 150 else 22.5
        est_min = total_pages_todo * sec_per_page / 60.0
        print(
            f"Итого: {total_pages_todo} страниц (~{est_min:.0f} мин / {est_min / 60:.1f} ч при {args.dpi} dpi)",
            flush=True,
        )
        return

    backend, workers = resolve_backend(args)
    runner = fix_dirty_book if args.fix_dirty else ocr_book
    if args.gguf:
        model_name = Path(args.gguf).stem if args.model == "glm-ocr" else args.model
        with ManagedLlamaServer(args, workers) as managed_url:
            for pdf in pdf_paths:
                runner(pdf, args, backend="openai", host=managed_url, model=model_name, workers=workers)
    else:
        for pdf in pdf_paths:
            runner(pdf, args, backend=backend, host=args.host, model=args.model, workers=workers)


def fix_dirty_book(
    pdf: Path,
    args: argparse.Namespace,
    *,
    backend: str,
    host: str,
    model: str,
    workers: int,
) -> None:
    slug = pdf.stem
    out = Path(args.out) if args.out else (DEST / f"{slug}-gpu-ocr.md")
    if not out.exists():
        print(f"{slug}: нет файла {out}, пропуск.", flush=True)
        return

    dirty = find_dirty_pages(out)
    doc = pymupdf.open(str(pdf))
    try:
        total = doc.page_count
        if args.pages:
            allowed = set(parse_pages(args.pages, total))
            dirty = {p: r for p, r in dirty.items() if p in allowed}
        want = sorted(p for p in dirty if 1 <= p <= total)
        print(
            f"{slug}: битых страниц {len(want)} из {total} "
            f"(backend={backend}, workers={workers}, {args.format}@{args.dpi}dpi)",
            flush=True,
        )
        if not want:
            return

        bak = out.with_name(out.name + ".bak")
        if not bak.exists():
            shutil.copy2(out, bak)
            print(f"  резервная копия: {bak.name}", flush=True)

        header, pages = parse_ocr_markdown(out)
        started = time.time()
        fixed = 0
        failures: dict[int, str] = {}

        with ThreadPoolExecutor(max_workers=workers) as pool:
            next_submit = 0
            max_in_flight = max(workers * 2, 2)
            in_flight: dict[Future[tuple[str, str | None]], int] = {}
            processed = 0

            while processed < len(want):
                while next_submit < len(want) and len(in_flight) < max_in_flight:
                    page = want[next_submit]
                    next_submit += 1
                    img_bytes, mime = render_page_bytes(doc, page, args.dpi, args.format)
                    fut = pool.submit(
                        ocr_page,
                        img_bytes,
                        model,
                        host,
                        backend=backend,
                        mime_type=mime,
                    )
                    in_flight[fut] = page

                done_futs, _pending = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                for fut in done_futs:
                    page = in_flight.pop(fut)
                    processed += 1
                    try:
                        text, error = fut.result()
                    except Exception as exc:
                        text, error = "", f"{type(exc).__name__}: {exc}"

                    if error or not text.strip():
                        failures[page] = error or "пустой ответ"
                        print(
                            f"  {processed}/{len(want)}  стр. {page}  ОСТАВЛЕН СТАРЫЙ ТЕКСТ ({failures[page]})",
                            flush=True,
                        )
                    else:
                        pages[page] = tidy(text).strip()
                        write_ocr_markdown_atomic(out, header, pages)
                        fixed += 1
                        rate = (time.time() - started) / processed
                        reasons = ",".join(dirty[page])
                        print(
                            f"  {processed}/{len(want)}  стр. {page} ({reasons})  {rate:.2f} с/стр  "
                            f"осталось {(len(want) - processed) * rate / 60:.1f} мин",
                            flush=True,
                        )
    finally:
        doc.close()

    if failures:
        print(f"  не удалось заменить {len(failures)}: {sorted(failures)}", flush=True)
    print(f"готово: {out} (исправлено {fixed}/{len(want)} за {time.time() - started:.1f} с)", flush=True)


def ocr_book(
    pdf: Path,
    args: argparse.Namespace,
    *,
    backend: str,
    host: str,
    model: str,
    workers: int,
) -> None:
    slug = pdf.stem
    out = Path(args.out) if args.out else (DEST / f"{slug}-gpu-ocr.md")
    out.parent.mkdir(parents=True, exist_ok=True)

    doc = pymupdf.open(str(pdf))
    try:
        total = doc.page_count
        done = existing_pages(out)
        want = [page for page in parse_pages(args.pages, total) if page not in done]
        print(
            f"{slug}: страниц {total}, уже есть {len(done)}, к распознаванию {len(want)} "
            f"(backend={backend}, workers={workers}, {args.format}@{args.dpi}dpi)",
            flush=True,
        )
        if not want:
            return

        if not out.exists():
            backend_label = "llama-server / OpenAI API" if backend == "openai" else "Ollama (нативный CUDA)"
            out.write_text(
                f"# {slug}\n\n"
                f"**GPU-OCR.** {model} через {backend_label}, рендер {args.dpi} dpi. "
                f"Страниц в PDF: {total}. Возможны точечные ошибки распознавания.\n\n"
                f"Источник: {pdf.name}\n\n---\n\n",
                encoding="utf-8",
            )

        started = time.time()
        failures: dict[int, str] = {}
        written = 0
        next_submit = 0
        next_write = 0
        max_in_flight = max(workers * 2, 2)
        completed: dict[int, tuple[str, str | None]] = {}
        in_flight: dict[Future[tuple[str, str | None]], int] = {}

        with out.open("a", encoding="utf-8") as fh, ThreadPoolExecutor(max_workers=workers) as pool:
            while next_write < len(want):
                # Рендерим страницы в основном потоке (PyMuPDF не потокобезопасен),
                # удерживая ограниченное окно задач в памяти.
                while next_submit < len(want) and len(in_flight) < max_in_flight:
                    page = want[next_submit]
                    next_submit += 1
                    img_bytes, mime = render_page_bytes(doc, page, args.dpi, args.format)
                    fut = pool.submit(
                        ocr_page,
                        img_bytes,
                        model,
                        host,
                        backend=backend,
                        mime_type=mime,
                    )
                    in_flight[fut] = page

                done_futs, _pending = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                for fut in done_futs:
                    page = in_flight.pop(fut)
                    try:
                        completed[page] = fut.result()
                    except Exception as exc:
                        completed[page] = ("", f"{type(exc).__name__}: {exc}")

                # Сбрасываем на диск строго по порядку номеров страниц, чтобы Ctrl+C
                # не оставлял дырок при возобновлении по `existing_pages(out)`.
                while next_write < len(want) and want[next_write] in completed:
                    page = want[next_write]
                    next_write += 1
                    text, error = completed.pop(page)
                    if error:
                        failures[page] = error
                        body = f"_(страница не распознана: {error})_"
                    else:
                        body = tidy(text).strip()
                    fh.write(f"## Страница {page}\n\n{body}\n\n")
                    fh.flush()
                    written += 1
                    rate = (time.time() - started) / written
                    print(
                        f"  {written}/{len(want)}  стр. {page}  {rate:.2f} с/стр  "
                        f"осталось {(len(want) - written) * rate / 60:.1f} мин",
                        flush=True,
                    )
    finally:
        doc.close()

    if failures:
        print(f"  не распознано {len(failures)}: {sorted(failures)}", flush=True)
    print(f"готово: {out} ({len(want)} страниц за {time.time() - started:.1f} с)", flush=True)


if __name__ == "__main__":
    main()
