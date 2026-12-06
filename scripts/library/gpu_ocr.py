"""GPU-OCR сканов учебников через PaddleOCR-VL-1.6 (нужна NVIDIA GPU).

Windows-сборка onnxruntime не подхватывает CUDA, поэтому распознавание живёт в
WSL2 с нативным CUDA: `wsl -d Ubuntu-24.04`. Модель ~1.9 ГБ весов, ~2 ГБ VRAM,
≈15 с на страницу при батче 2 на GPU.

Подготовка окружения в WSL (один раз):
    uv venv ~/ocr-eval/.venv --python 3.12
    uv pip install --python ~/ocr-eval/.venv/bin/python \\
        "transformers>=5.0.0" accelerate pillow torch pymupdf
    # веса: huggingface-cli download PaddlePaddle/PaddleOCR-VL-1.6 \\
    #        --local-dir ~/ocr-eval/models/PaddleOCR-VL-1.6

Запуск (из WSL, для PDF из library/01-uchebniki):
    ~/ocr-eval/.venv/bin/python scripts/library/gpu_ocr.py --pdf makarychev-7.pdf
    ~/ocr-eval/.venv/bin/python scripts/library/gpu_ocr.py --pdf makarychev-7.pdf --pages 1-40

Пишет `library/01-uchebniki/<slug>-gpu-ocr.md` постранично, возобновляемо:
уже распознанные номера страниц пропускаются, поэтому прогон можно прерывать.
"""

from __future__ import annotations

import argparse
import re
import time
from pathlib import Path

import pymupdf
import torch
from PIL import Image
from transformers import AutoModelForImageTextToText, AutoProcessor

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "library" / "01-uchebniki"
MODEL = Path.home() / "ocr-eval" / "models" / "PaddleOCR-VL-1.6"
DPI = 200
MAX_NEW_TOKENS = 3000
REPEAT_LIMIT = 6  # столько одинаковых слов подряд считаем зацикливанием
LAYOUT_TOKEN = re.compile(r"<\|[^|>]*\|>")


def clean_tokens(text: str) -> str:
    """Убирает служебные токены разметки вида <|LOC_190|>."""
    return re.sub(r"[ \t]{2,}", " ", LAYOUT_TOKEN.sub("", text)).strip()


def looks_looped(text: str) -> bool:
    """Ловит вырождение модели в повтор одного слова до лимита токенов."""
    words = re.findall(r"\S+", text)
    run = 1
    for prev, cur in zip(words, words[1:]):
        run = run + 1 if cur == prev else 1
        if run >= REPEAT_LIMIT:
            return True
    return False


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


def transcribe(model, processor, image: Image.Image, penalty: float, ngram: int) -> str:
    message = [
        {
            "role": "user",
            "content": [
                {"type": "image", "image": image},
                {"type": "text", "text": "OCR:"},
            ],
        }
    ]
    prompt = processor.apply_chat_template(message, add_generation_prompt=True, tokenize=False)
    inputs = processor(text=[prompt], images=[image], return_tensors="pt").to("cuda")
    with torch.inference_mode():
        out = model.generate(
            **inputs,
            max_new_tokens=MAX_NEW_TOKENS,
            repetition_penalty=penalty,
            no_repeat_ngram_size=ngram,
        )
    return processor.batch_decode(out[:, inputs["input_ids"].shape[-1] :], skip_special_tokens=True)[0]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", required=True, help="имя PDF в library/01-uchebniki")
    parser.add_argument("--pages", default="", help="1-40 или 20,60")
    parser.add_argument("--batch", type=int, default=2)
    args = parser.parse_args()

    pdf = DEST / args.pdf
    if not pdf.exists():
        raise SystemExit(f"нет файла {pdf}")
    slug = pdf.stem
    out = DEST / f"{slug}-gpu-ocr.md"

    doc = pymupdf.open(str(pdf))
    total = doc.page_count
    done = existing_pages(out)
    want = [page for page in parse_pages(args.pages, total) if page not in done]
    print(f"{slug}: страниц {total}, уже есть {len(done)}, к распознаванию {len(want)}", flush=True)
    if not want:
        return

    model = (
        AutoModelForImageTextToText.from_pretrained(MODEL, dtype=torch.bfloat16).to("cuda").eval()
    )
    processor = AutoProcessor.from_pretrained(MODEL)

    if not out.exists():
        out.write_text(
            f"# {slug}\n\n"
            f"**GPU-OCR.** PaddleOCR-VL-1.6, рендер {DPI} dpi, батч {args.batch}. "
            f"Страниц в PDF: {total}. Возможны точечные ошибки распознавания.\n\n"
            f"Источник: {pdf.name}\n\n---\n\n",
            encoding="utf-8",
        )

    started = time.time()
    processed = 0
    for index in range(0, len(want), args.batch):
        chunk = want[index : index + args.batch]
        results: list[str] = []
        for page in chunk:
            pix = doc[page - 1].get_pixmap(dpi=DPI)
            image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            text = transcribe(model, processor, image, penalty=1.05, ngram=8)
            if looks_looped(text):
                print(f"  ! стр. {page}: цикл, повтор с штрафом", flush=True)
                text = transcribe(model, processor, image, penalty=1.15, ngram=5)
                if looks_looped(text):
                    text = re.split(r"\bwhich\b", text)[0].strip() + (
                        "\n\n_(распознавание оборвано: цикл повторов)_"
                    )
            results.append(clean_tokens(text))

        with out.open("a", encoding="utf-8") as fh:
            for page, text in zip(chunk, results):
                fh.write(f"## Страница {page}\n\n{text}\n\n")

        processed += len(chunk)
        rate = (time.time() - started) / processed
        print(
            f"  {processed}/{len(want)}  стр. {chunk[-1]}  {rate:.1f} с/стр  "
            f"осталось {(len(want) - processed) * rate / 60:.0f} мин",
            flush=True,
        )

    print(f"готово: {out} ({processed} страниц за {time.time() - started:.0f} с)", flush=True)


if __name__ == "__main__":
    main()
