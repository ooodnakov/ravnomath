"""GPU-OCR сканов учебников через GLM-OCR в Ollama.

Windows-сборка onnxruntime не видит CUDA, а vLLM под CUDA 12 не знает
архитектуру qwen3_5. Ollama 0.40+ работает с нативным CUDA драйвера напрямую
и держит GLM-OCR (1.33B, MIT) на ~3 с/страница на GPU с CUDA.

Запуск (Windows, при работающем `ollama serve`):
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --pdf makarychev-7.pdf
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --pdf makarychev-7.pdf --pages 1-40
    .venv/Scripts/python.exe scripts/library/gpu_ocr.py --all        # все сканы без текста

Модель ставится один раз: `ollama pull glm-ocr`.

Пишет `library/01-uchebniki/<slug>-gpu-ocr.md` постранично и возобновляемо:
уже распознанные номера страниц пропускаются, поэтому прогон можно прерывать.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import time
import urllib.request
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "library" / "01-uchebniki"
HOST = "http://127.0.0.1:11434"
DPI = 200
PROMPT = (
    "Extract all text from the image. Preserve formulas as LaTeX. "
    "Follow the reading order and output everything."
)


# Оглавления с точечными выносками валят модель на длинной генерации:
# она уходит в цикл по точкам и роняет раннер с HTTP 500. Поэтому бюджет
# токенов сначала большой, потом урезается, а совсем безнадёжная страница
# пропускается с пометкой, не обрывая весь прогон.
BUDGETS = (4096, 2000, 1000)


def ocr_page(image_bytes: bytes, model: str, host: str) -> tuple[str, str | None]:
    """Возвращает (текст, ошибка). Ошибка не пустая, если страница не далась."""
    last: Exception | None = None
    for budget in BUDGETS:
        payload = json.dumps(
            {
                "model": model,
                "prompt": PROMPT,
                "images": [base64.b64encode(image_bytes).decode()],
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
        ).encode()
        for attempt in range(2):
            try:
                request = urllib.request.Request(
                    f"{host}/api/generate",
                    data=payload,
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(request, timeout=1800) as response:
                    return json.load(response).get("response", ""), None
            except Exception as exc:  # сеть, таймаут, падение модели
                last = exc
                time.sleep(2 * (attempt + 1))
    return "", f"{type(last).__name__}: {last}"


def tidy(text: str) -> str:
    """Схлопывает точечные выноски оглавлений: «. . . . » -> « … »."""
    return re.sub(r"(?:\.[ \t]*){5,}", " … ", text)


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
    return {int(m) for m in re.findall(r"^## Страница (\d+)$", text, re.M)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", action="append", default=[], help="имя PDF в library/01-uchebniki (можно несколько)")
    parser.add_argument("--all", action="store_true", help="все PDF без текстового слоя и без готового OCR")
    parser.add_argument("--pages", default="", help="1-40 или 20,60")
    parser.add_argument("--model", default="glm-ocr")
    parser.add_argument("--host", default=HOST)
    args = parser.parse_args()

    names = list(args.pdf)
    if args.all:
        names = []
        for pdf in sorted(DEST.glob("*.pdf")):
            if pdf.with_suffix(".md").exists():
                continue
            out = DEST / f"{pdf.stem}-gpu-ocr.md"
            total = pymupdf.open(str(pdf)).page_count
            if out.exists() and len(existing_pages(out)) >= total:
                continue
            names.append(pdf.name)
        print(f"без текста или недоделанные: {', '.join(names) or 'нет'}", flush=True)
    if not names:
        raise SystemExit("укажите --pdf <файл> или --all")

    for name in names:
        pdf = DEST / name
        if not pdf.exists():
            raise SystemExit(f"нет файла {pdf}")
        ocr_book(pdf, args)


def ocr_book(pdf: Path, args) -> None:
    slug = pdf.stem
    out = DEST / f"{slug}-gpu-ocr.md"

    doc = pymupdf.open(str(pdf))
    total = doc.page_count
    done = existing_pages(out)
    want = [page for page in parse_pages(args.pages, total) if page not in done]
    print(f"{slug}: страниц {total}, уже есть {len(done)}, к распознаванию {len(want)}", flush=True)
    if not want:
        return

    if not out.exists():
        out.write_text(
            f"# {slug}\n\n"
            f"**GPU-OCR.** {args.model} через Ollama (нативный CUDA), рендер {DPI} dpi. "
            f"Страниц в PDF: {total}. Возможны точечные ошибки распознавания.\n\n"
            f"Источник: {pdf.name}\n\n---\n\n",
            encoding="utf-8",
        )

    started = time.time()
    failures: dict[int, str] = {}
    with out.open("a", encoding="utf-8") as fh:
        for index, page in enumerate(want, 1):
            pix = doc[page - 1].get_pixmap(dpi=DPI)
            text, error = ocr_page(pix.tobytes("png"), args.model, args.host)
            if error:
                failures[page] = error
                body = f"_(страница не распознана: {error})_"
            else:
                body = tidy(text).strip()
            fh.write(f"## Страница {page}\n\n{body}\n\n")
            fh.flush()
            rate = (time.time() - started) / index
            print(
                f"  {index}/{len(want)}  стр. {page}  {rate:.1f} с/стр  "
                f"осталось {(len(want) - index) * rate / 60:.0f} мин",
                flush=True,
            )

    if failures:
        print(f"  не распознано {len(failures)}: {sorted(failures)}", flush=True)
    print(f"готово: {out} ({len(want)} страниц за {time.time() - started:.0f} с)", flush=True)


if __name__ == "__main__":
    main()
