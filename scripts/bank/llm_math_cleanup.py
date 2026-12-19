"""Batch LLM math & KaTeX repair for flagged candidates (`needs_llm_math_cleanup` and `katex_error`).

Reads candidates from `candidates.jsonl` and rejection diagnostics from `rejected.jsonl`,
repairs unambiguous LaTeX/KaTeX syntax defects via a local OpenAI-compatible `llama-server`
endpoint (with `"cache_prompt": true` and `enable_thinking: false`), validates every
repaired field against the real `katex` parser via Bun (`throwOnError: true`), and writes
resumable structured overrides to `library/bank-staging/llm-cleanup-overrides.jsonl`.

Contract consumed by `scripts/bank/normalize.ts`:
    {
      "candidate_id": "...",
      "reason": "needs_llm_math_cleanup" | "katex_error",
      "prompt": "...",
      "raw_answer": "...",
      "solution": "...",
      "hint": null,
      "options": null,
      "katex_valid": true,
      "model": "qwen4-35b-a3b"
    }
"""

from __future__ import annotations

import argparse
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
DEFAULT_HOST = os.environ.get("LLM_CLEANUP_HOST", "http://127.0.0.1:18125")
DEFAULT_MODEL = "qwen4-35b-a3b"

THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
FENCE_JSON_RE = re.compile(r"```(?:json)?\s*(\{.*\})\s*```", re.IGNORECASE | re.DOTALL)
EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001F9FF"
    "\U0001FA00-\U0001FAFF"
    "\u2600-\u27BF"
    "\uFE0F\u200D"
    "]",
    re.UNICODE,
)

# Single static system prompt kept byte-identical across all requests for llama-server KV cache reuse.
SYSTEM_PROMPT = """Ты корректор математического LaTeX/KaTeX в школьных задачах для платформы AnyMath.
Твоя единственная задача — исправить синтаксические ошибки LaTeX/KaTeX и обрывки словесной записи формул, НЕ меняя математический смысл, числа, условие и правильный ответ.
Верни строго один JSON-объект без пояснений и без markdown-обёрток.

Правила исправления:
1. Используй строго `$...$` для строчных формул и `$$...$$` для выключных (НЕ используй `\\(...\\)` и `\\[...\\]`).
2. Исправляй только однозначные синтаксические дефекты:
   - лишние или незакрытые скобки (`\\log_{5} } (4+x)` -> `\\log_{5}(4+x)`, `\\sqrt{160} \\cdot 6,4}` -> `\\sqrt{160 \\cdot 6,4}`);
   - сломанные текстовые индексы (`r_\\textrmпок` -> `r_{\\text{пок}}`, `\\textrm{...}` -> `\\text{...}`);
   - невалидные команды KaTeX (`\\·` -> `\\cdot`, `\\hm` -> удалить, `\\begin{case}` -> `\\begin{cases}`);
   - пропущенные аргументы дробей/корней только когда правильная форма однозначно видна из соседнего решения или условия.
3. Русский текст без эмодзи и без восклицательных знаков `!` вне формул (факториал `$5!$` внутри формулы допустим; внутри `\\text{...}` знак `!` запрещён).
4. Если условие или ответ обрезаны, склеены с другим номером упражнения (например `**. **180. а)}`), или математический смысл невозможно восстановить однозначно без домысливания — НЕ выдумывай, верни:
   {"unfixable": true, "note": "краткая причина на русском"}
5. Если задачу можно точно исправить, верни:
   {"unfixable": false, "prompt": "...", "raw_answer": "...", "solution": "..." или null, "hint": "..." или null, "options": [...] или null}
   Передавай только непустые исправленные/сохранённые поля (если `solution`, `hint` или `options` отсутствовали во входе, верни `null`).
"""

DEFAULT_BUN_KATEX_VALIDATOR_CODE = r"""
import katex from 'katex';

const raw = await new Response(Bun.stdin.stream()).text();
const payload = JSON.parse(raw);

const EMOJI_RE = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/u;
const UNSUPPORTED_DELIM_RE = /\\\(|\\\)|\\\[|\\\]/;
const MATH_TEXT_EXCL_RE = /\\text\s*\{[^}]*![^}]*\}/;

function checkField(fieldName, text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  if (EMOJI_RE.test(text)) return `${fieldName}: содержит эмодзи`;
  if (UNSUPPORTED_DELIM_RE.test(text)) return `${fieldName}: содержит \\(...\\) или \\[...\\] вместо $...$`;

  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < n && text[i + 1] === '$') {
      i += 2;
      continue;
    }
    if (ch === '$') {
      const display = i + 1 < n && text[i + 1] === '$';
      const delim = display ? '$$' : '$';
      const start = i + delim.length;
      let end = -1;
      let pos = start;
      while (pos < n) {
        const hit = text.indexOf(delim, pos);
        if (hit === -1) break;
        let bs = 0;
        for (let k = hit - 1; k >= start && text[k] === '\\'; k -= 1) bs += 1;
        if (bs % 2 === 0) {
          end = hit;
          break;
        }
        pos = hit + 1;
      }
      if (end === -1) {
        return `${fieldName}: незакрытый разделитель ${delim}`;
      }
      const mathBody = text.slice(start, end);
      if (MATH_TEXT_EXCL_RE.test(mathBody)) {
        return `${fieldName}: восклицательный знак внутри \\text{...}`;
      }
      try {
        katex.renderToString(mathBody, {
          trust: false,
          throwOnError: true,
          strict: 'ignore',
          displayMode: display,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return `${fieldName}: KaTeX error: ${msg}`;
      }
      i = end + delim.length;
      continue;
    }
    if (ch === '!') {
      return `${fieldName}: восклицательный знак вне формулы`;
    }
    i += 1;
  }
  return null;
}

if (typeof payload.prompt !== 'string' || !payload.prompt.trim()) {
  console.log(JSON.stringify({ ok: false, error: 'prompt: пустой текст условия' }));
  process.exit(0);
}

for (const key of ['prompt', 'raw_answer', 'solution', 'hint']) {
  const val = payload[key];
  if (val !== null && val !== undefined) {
    if (typeof val !== 'string') {
      console.log(JSON.stringify({ ok: false, error: `${key}: ожидается строка` }));
      process.exit(0);
    }
    const err = checkField(key, val);
    if (err) {
      console.log(JSON.stringify({ ok: false, error: err }));
      process.exit(0);
    }
  }
}

if (payload.options !== null && payload.options !== undefined) {
  if (!Array.isArray(payload.options)) {
    console.log(JSON.stringify({ ok: false, error: 'options: ожидается массив строк' }));
    process.exit(0);
  }
  for (let idx = 0; idx < payload.options.length; idx += 1) {
    const opt = payload.options[idx];
    if (typeof opt !== 'string') {
      console.log(JSON.stringify({ ok: false, error: `options[${idx}]: ожидается строка` }));
      process.exit(0);
    }
    const err = checkField(`options[${idx}]`, opt);
    if (err) {
      console.log(JSON.stringify({ ok: false, error: err }));
      process.exit(0);
    }
  }
}

console.log(JSON.stringify({ ok: true }));
"""

TransportFn = Callable[[str, dict[str, Any], dict[str, str], float], dict[str, Any]]
KatexValidatorFn = Callable[[dict[str, Any]], tuple[bool, str | None]]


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


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """Extract a JSON object from raw model output (tolerating <think> tags or ```json fences)."""
    if not isinstance(raw_text, str):
        return None
    cleaned = THINK_BLOCK_RE.sub("", raw_text).strip()
    if not cleaned:
        return None
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    fence_match = FENCE_JSON_RE.search(cleaned)
    if fence_match:
        try:
            parsed = json.loads(fence_match.group(1))
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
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
                try:
                    parsed = json.loads(cleaned[start : idx + 1])
                    if isinstance(parsed, dict):
                        return parsed
                except json.JSONDecodeError:
                    return None
    return None


def make_katex_validator(
    validate_cmd: str | list[str] | None = None,
    *,
    cwd: Path = ROOT,
    timeout: float = 30.0,
) -> KatexValidatorFn:
    """Create a validator function checking all math fields against real `katex` via Bun."""
    if validate_cmd is None or (isinstance(validate_cmd, str) and not validate_cmd.strip()):
        bun_bin = shutil.which("bun") or shutil.which("bun.exe") or "bun"
        cmd: list[str] = [bun_bin, "-e", DEFAULT_BUN_KATEX_VALIDATOR_CODE]
    elif isinstance(validate_cmd, str):
        raw_parts = shlex.split(validate_cmd, posix=(os.name != "nt"))
        cmd = [
            p[1:-1] if len(p) >= 2 and p[0] == p[-1] and p[0] in ("'", '"') else p
            for p in raw_parts
        ]
    else:
        cmd = list(validate_cmd)

    def _validate(fields: dict[str, Any]) -> tuple[bool, str | None]:
        payload = json.dumps(fields, ensure_ascii=False)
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
            return False, f"Не удалось запустить валидатор KaTeX ({cmd[0]}): {exc}"
        except subprocess.TimeoutExpired:
            return False, "Таймаут валидатора KaTeX"

        stdout = (proc.stdout or "").strip()
        stderr = (proc.stderr or "").strip()
        if not stdout:
            return False, stderr or f"Валидатор KaTeX завершился с кодом {proc.returncode}"
        last_line = stdout.splitlines()[-1].strip()
        try:
            data = json.loads(last_line)
        except json.JSONDecodeError:
            return False, f"Некорректный JSON от валидатора KaTeX: {last_line[:160]}"
        if isinstance(data, dict) and data.get("ok") is True:
            return True, None
        err = data.get("error") if isinstance(data, dict) else None
        return False, str(err or stderr or "KaTeX отклонил исправление")

    return _validate


def build_cleanup_payload(
    *,
    model: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 2048,
    temperature: float = 0.0,
) -> dict[str, Any]:
    return {
        "model": model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "cache_prompt": True,
        "chat_template_kwargs": {"enable_thinking": False},
        "messages": messages,
    }


def build_cleanup_messages(
    candidate: dict[str, Any],
    *,
    reason: str,
    error_details: list[str] | None = None,
) -> list[dict[str, Any]]:
    input_obj = {
        "candidate_id": candidate.get("candidate_id"),
        "reason": reason,
        "errors": error_details or [],
        "prompt": candidate.get("prompt"),
        "raw_answer": candidate.get("raw_answer"),
        "solution": candidate.get("solution"),
        "hint": candidate.get("hint"),
        "options": candidate.get("options"),
    }
    user_text = (
        "Исправь синтаксические ошибки LaTeX/KaTeX в этой задаче (или верни unfixable: true, "
        "если текст/ответ обрезан или повреждён необратимо).\n"
        + json.dumps(input_obj, ensure_ascii=False, indent=2)
    )
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_text},
    ]


def _extract_choice_content(response: dict[str, Any]) -> str:
    choices = response.get("choices")
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        msg = choices[0].get("message")
        if isinstance(msg, dict) and isinstance(msg.get("content"), str):
            return msg["content"]
    return ""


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


def repair_single_candidate(
    candidate: dict[str, Any],
    *,
    reason: str,
    error_details: list[str] | None,
    endpoint_url: str,
    model: str,
    headers: dict[str, str],
    validator: KatexValidatorFn,
    max_retries: int = 1,
    timeout: float = 180.0,
    transport: TransportFn = _post_json,
) -> dict[str, Any]:
    """Attempt LLM LaTeX/KaTeX repair for one flagged candidate, gated by real KaTeX."""
    cid = str(candidate.get("candidate_id") or "").strip()
    base: dict[str, Any] = {
        "candidate_id": cid,
        "reason": reason,
        "model": model,
    }
    messages = build_cleanup_messages(candidate, reason=reason, error_details=error_details)
    total_attempts = max(1, 1 + max(0, int(max_retries)))
    last_error: str | None = None
    last_timings: dict[str, Any] | None = None

    for attempt in range(1, total_attempts + 1):
        payload = build_cleanup_payload(model=model, messages=messages)
        try:
            response = transport(endpoint_url, payload, headers, timeout)
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            if attempt < total_attempts:
                continue
            return {
                **base,
                "katex_valid": False,
                "unfixable": False,
                "attempts": attempt,
                "validation_error": last_error,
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
                messages.append(
                    {
                        "role": "user",
                        "content": f"Ошибка формата: {last_error}. Верни строго один JSON-объект.",
                    }
                )
                continue
            return {
                **base,
                "katex_valid": False,
                "unfixable": False,
                "attempts": attempt,
                "validation_error": last_error,
                **timings_extra,
            }

        if parsed.get("unfixable") is True:
            note = str(parsed.get("note") or "").strip()
            if EMOJI_RE.search(note):
                note = EMOJI_RE.sub("", note).strip()
            note = note.replace("!", ".")
            return {
                **base,
                "katex_valid": False,
                "unfixable": True,
                "attempts": attempt,
                **({"note": note} if note else {}),
                **timings_extra,
            }

        # Merge returned fields with original candidate defaults where absent
        fields: dict[str, Any] = {
            "prompt": parsed.get("prompt") if isinstance(parsed.get("prompt"), str) and parsed["prompt"].strip() else candidate.get("prompt"),
            "raw_answer": parsed.get("raw_answer") if isinstance(parsed.get("raw_answer"), str) else candidate.get("raw_answer"),
            "solution": parsed.get("solution") if "solution" in parsed else candidate.get("solution"),
            "hint": parsed.get("hint") if "hint" in parsed else candidate.get("hint"),
            "options": parsed.get("options") if "options" in parsed else candidate.get("options"),
        }
        # Normalize empty strings on optional fields to None
        for opt_key in ("solution", "hint"):
            if isinstance(fields[opt_key], str) and not fields[opt_key].strip():
                fields[opt_key] = None
        if isinstance(fields["options"], list) and len(fields["options"]) == 0:
            fields["options"] = None

        ok, val_err = validator(fields)
        if ok:
            return {
                **base,
                "prompt": fields["prompt"],
                "raw_answer": fields["raw_answer"],
                "solution": fields["solution"],
                "hint": fields["hint"],
                "options": fields["options"],
                "katex_valid": True,
                "unfixable": False,
                "attempts": attempt,
                **timings_extra,
            }

        last_error = val_err or "Валидатор KaTeX отклонил исправление"
        if attempt < total_attempts:
            messages.append({"role": "assistant", "content": raw_content})
            messages.append(
                {
                    "role": "user",
                    "content": (
                        f"Валидатор KaTeX отклонил предыдущий JSON с ошибкой: {last_error}\n"
                        "Исправь ошибку и верни строго JSON-объект (или unfixable: true, если задачу нельзя однозначно восстановить)."
                    ),
                }
            )
            continue

    return {
        **base,
        "katex_valid": False,
        "unfixable": False,
        "attempts": total_attempts,
        "validation_error": last_error or "Валидатор KaTeX отклонил исправление",
        **({"timings": last_timings} if last_timings else {}),
    }


def collect_cleanup_targets(
    candidates_path: Path,
    rejected_path: Path,
) -> list[tuple[dict[str, Any], str, list[str]]]:
    """Collect candidates flagged with `needs_llm_math_cleanup` or `katex_error`."""
    candidates_by_id: dict[str, dict[str, Any]] = {}
    if candidates_path.is_file():
        for line in candidates_path.read_text(encoding="utf-8", errors="replace").splitlines():
            s = line.strip()
            if not s:
                continue
            try:
                obj = json.loads(s)
            except json.JSONDecodeError:
                continue
            cid = str(obj.get("candidate_id") or "").strip()
            if cid:
                candidates_by_id[cid] = obj

    targets: list[tuple[dict[str, Any], str, list[str]]] = []
    seen: set[str] = set()

    # 1. Explicit `needs_llm_math_cleanup` on candidates
    for cid, cand in candidates_by_id.items():
        if cand.get("needs_llm_math_cleanup") is True:
            seen.add(cid)
            targets.append((cand, "needs_llm_math_cleanup", []))

    # 2. `prefilter_needs_llm_math_cleanup` and `katex_error` from rejected.jsonl
    if rejected_path.is_file():
        for line in rejected_path.read_text(encoding="utf-8", errors="replace").splitlines():
            s = line.strip()
            if not s:
                continue
            try:
                rec = json.loads(s)
            except json.JSONDecodeError:
                continue
            cid = str(rec.get("candidate_id") or "").strip()
            if not cid or cid in seen or cid not in candidates_by_id:
                continue
            reasons = rec.get("reasons") or []
            codes = {str(r.get("code") or "") for r in reasons if isinstance(r, dict)}
            if "prefilter_needs_llm_math_cleanup" in codes:
                seen.add(cid)
                details = [
                    str(r.get("message") or r.get("detail") or "")
                    for r in reasons
                    if isinstance(r, dict) and r.get("code") == "prefilter_needs_llm_math_cleanup"
                ]
                targets.append((candidates_by_id[cid], "needs_llm_math_cleanup", details))
            elif "katex_error" in codes:
                seen.add(cid)
                details = [
                    f"{r.get('field', '')}: {r.get('message', '')} [{str(r.get('detail', ''))[:100]}]"
                    for r in reasons
                    if isinstance(r, dict) and r.get("code") == "katex_error"
                ]
                targets.append((candidates_by_id[cid], "katex_error", details))

    return targets


def load_completed_ids(path: Path) -> set[str]:
    done: set[str] = set()
    if not path.is_file():
        return done
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s:
            continue
        try:
            obj = json.loads(s)
        except json.JSONDecodeError:
            continue
        cid = obj.get("candidate_id")
        if isinstance(cid, str) and cid.strip():
            done.add(cid.strip())
    return done


def run_cleanup_batch(
    *,
    candidates_path: Path,
    rejected_path: Path,
    out_path: Path,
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
    validator: KatexValidatorFn | None = None,
) -> dict[str, Any]:
    t_start = time.monotonic()
    all_targets = collect_cleanup_targets(candidates_path, rejected_path)
    completed = load_completed_ids(out_path) if resume else set()
    pending = [t for t in all_targets if str(t[0].get("candidate_id") or "") not in completed]
    if limit > 0:
        pending = pending[:limit]

    by_reason: dict[str, int] = {}
    for _, reason, _ in pending:
        by_reason[reason] = by_reason.get(reason, 0) + 1

    summary: dict[str, Any] = {
        "total_targets": len(all_targets),
        "already_completed": len(completed),
        "planned": len(pending),
        "planned_by_reason": by_reason,
        "processed": 0,
        "katex_valid": 0,
        "valid_by_reason": {},
        "unfixable": 0,
        "failed": 0,
        "self_repair_saves": 0,
        "elapsed_s": 0.0,
        "dry_run": dry_run,
    }
    if dry_run or not pending:
        if not dry_run and not out_path.exists():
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

    active_validator = validator or make_katex_validator(validate_cmd, cwd=ROOT)
    worker_count = max(1, int(workers))
    write_lock = threading.Lock()

    def _run_one(item: tuple[dict[str, Any], str, list[str]]) -> dict[str, Any]:
        cand, reason, details = item
        return repair_single_candidate(
            cand,
            reason=reason,
            error_details=details,
            endpoint_url=endpoint_url,
            model=model,
            headers=headers,
            validator=active_validator,
            max_retries=max_retries,
            timeout=timeout,
            transport=transport,
        )

    def _record(res: dict[str, Any]) -> None:
        summary["processed"] += 1
        reason = str(res.get("reason") or "")
        if res.get("katex_valid") is True:
            summary["katex_valid"] += 1
            summary["valid_by_reason"][reason] = summary["valid_by_reason"].get(reason, 0) + 1
            if int(res.get("attempts") or 1) > 1:
                summary["self_repair_saves"] += 1
        elif res.get("unfixable") is True:
            summary["unfixable"] += 1
        else:
            summary["failed"] += 1

        done_n = summary["processed"]
        if len(pending) >= 10 and (done_n % 10 == 0 or done_n == len(pending)):
            elapsed = max(0.01, time.monotonic() - t_start)
            print(
                f"[cleanup] {done_n}/{len(pending)} | valid={summary['katex_valid']} "
                f"unfixable={summary['unfixable']} failed={summary['failed']} "
                f"repair={summary['self_repair_saves']} | {elapsed / done_n:.2f}s/item",
                file=sys.stderr,
                flush=True,
            )

    with out_path.open(mode, encoding="utf-8", newline="\n") as fh:
        if worker_count == 1 or len(pending) <= 1:
            for item in pending:
                res = _run_one(item)
                fh.write(json.dumps(res, ensure_ascii=False) + "\n")
                fh.flush()
                _record(res)
        else:
            next_write = 0
            buffered: dict[int, dict[str, Any]] = {}
            in_flight: dict[Future[dict[str, Any]], int] = {}
            idx_iter = iter(enumerate(pending))
            max_queued = worker_count * 2

            def _submit(pool: ThreadPoolExecutor) -> bool:
                try:
                    idx, item = next(idx_iter)
                except StopIteration:
                    return False
                in_flight[pool.submit(_run_one, item)] = idx
                return True

            with ThreadPoolExecutor(max_workers=worker_count) as pool:
                while len(in_flight) < max_queued and _submit(pool):
                    pass
                while in_flight:
                    done_futs, _ = wait(in_flight.keys(), return_when=FIRST_COMPLETED)
                    for fut in done_futs:
                        idx = in_flight.pop(fut)
                        buffered[idx] = fut.result()
                        _submit(pool)
                    with write_lock:
                        while next_write in buffered:
                            res = buffered.pop(next_write)
                            fh.write(json.dumps(res, ensure_ascii=False) + "\n")
                            fh.flush()
                            _record(res)
                            next_write += 1

    summary["elapsed_s"] = round(time.monotonic() - t_start, 2)
    return summary


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library-dir", default=str(DEFAULT_LIBRARY_DIR))
    parser.add_argument("--candidates", default="")
    parser.add_argument("--rejected", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--api-key", default=os.environ.get("LLM_CLEANUP_API_KEY", ""))
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--max-retries", type=int, default=1)
    parser.add_argument("--timeout", type=float, default=180.0)
    parser.add_argument("--validate-cmd", default="")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    lib_dir = Path(args.library_dir)
    candidates_path = Path(args.candidates) if args.candidates else (lib_dir / "bank-staging" / "candidates.jsonl")
    rejected_path = Path(args.rejected) if args.rejected else (lib_dir / "bank-staging" / "rejected.jsonl")
    out_path = Path(args.out) if args.out else (lib_dir / "bank-staging" / "llm-cleanup-overrides.jsonl")

    summary = run_cleanup_batch(
        candidates_path=candidates_path,
        rejected_path=rejected_path,
        out_path=out_path,
        host=args.host,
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
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
