"""Офлайн unit-тесты для scripts/library/gpu_ocr.py."""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
LIB_SCRIPTS = REPO_ROOT / "scripts" / "library"
if str(LIB_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LIB_SCRIPTS))

import gpu_ocr


def make_server_args(**overrides: object) -> argparse.Namespace:
    defaults: dict[str, object] = {
        "llama_bin": "/opt/llama/llama-server",
        "gguf": "/models/qwen4.gguf",
        "mmproj": "/models/mmproj.gguf",
        "port": 18092,
        "ctx_size": 16384,
        "image_min_tokens": 512,
        "image_max_tokens": 2048,
        "n_cpu_moe": 40,
        "moe_cache_mib": 6144,
        "moe_cache_cpu_share": 0.85,
        "lazy_mode": "on",
        "threads": 8,
        "mtp_draft_max": 2,
        "no_mtp": False,
        "cache_reuse": 256,
        "slot_prompt_similarity": 0.05,
        "no_cache_prompt": False,
        "model": "glm-ocr",
        "workers": 0,
    }
    defaults.update(overrides)
    return argparse.Namespace(**defaults)


class ResolveLibraryDirTests(unittest.TestCase):
    def test_cli_env_and_default_priority(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cli_path = Path(tmp) / "cli-lib"
            env_path = Path(tmp) / "env-lib"
            with mock.patch.dict(os.environ, {"ANYMATH_LIBRARY_DIR": str(env_path)}, clear=False):
                self.assertEqual(gpu_ocr.resolve_library_dir(str(cli_path)), cli_path.resolve())
                self.assertEqual(gpu_ocr.resolve_library_dir(None), env_path.resolve())
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("ANYMATH_LIBRARY_DIR", None)
                self.assertEqual(gpu_ocr.resolve_library_dir(None), gpu_ocr.ROOT / "library")


class OpenAiOcrAndTimingsTests(unittest.TestCase):
    def test_sends_cache_prompt_and_parses_llama_timings(self) -> None:
        captured: list[tuple[str, dict]] = []

        def fake_post(url: str, body: dict, timeout: float = 600.0) -> dict:
            captured.append((url, body))
            return {
                "choices": [{"message": {"content": "Задача 1. Найдите $x^2 + 1$."}}],
                "timings": {
                    "cache_n": 275,
                    "prompt_n": 1820,
                    "predicted_n": 412,
                    "predicted_per_second": 48.6,
                    "prompt_per_second": 310.2,
                },
            }

        with mock.patch.object(gpu_ocr, "_post_json", side_effect=fake_post):
            text, err, timings = gpu_ocr._ocr_page_openai(
                b"\xff\xd8fakejpeg",
                "image/jpeg",
                "Qwen4-35B-A3B",
                "http://127.0.0.1:18092",
            )

        self.assertIsNone(err)
        self.assertEqual(text, "Задача 1. Найдите $x^2 + 1$.")
        self.assertEqual(len(captured), 1)
        url, body = captured[0]
        self.assertEqual(url, "http://127.0.0.1:18092/v1/chat/completions")
        self.assertTrue(body["cache_prompt"])
        # System prompt + user text prefix must appear BEFORE image_url for prefix KV reuse.
        self.assertEqual(body["messages"][0]["role"], "system")
        self.assertEqual(body["messages"][0]["content"], gpu_ocr.OPENAI_SYSTEM_PROMPT)
        user_parts = body["messages"][1]["content"]
        self.assertEqual(user_parts[0]["type"], "text")
        self.assertEqual(user_parts[1]["type"], "image_url")
        self.assertTrue(user_parts[1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))

        self.assertIsNotNone(timings)
        assert timings is not None
        self.assertEqual(timings.cache_n, 275)
        self.assertEqual(timings.prompt_n, 1820)
        self.assertEqual(timings.predicted_n, 412)
        self.assertAlmostEqual(timings.predicted_per_second, 48.6)
        self.assertAlmostEqual(timings.prompt_per_second, 310.2)
        formatted = gpu_ocr.format_timings(timings)
        self.assertIn("cache_n=275", formatted)
        self.assertIn("48.6 tok/s", formatted)

    def test_can_disable_cache_prompt_and_fallback_to_usage_cached_tokens(self) -> None:
        captured_bodies: list[dict] = []

        def fake_post(url: str, body: dict, timeout: float = 600.0) -> dict:
            captured_bodies.append(body)
            return {
                "choices": [{"message": {"content": "Страница 2"}}],
                "usage": {
                    "prompt_tokens": 2100,
                    "completion_tokens": 120,
                    "prompt_tokens_details": {"cached_tokens": 180},
                },
            }

        with mock.patch.object(gpu_ocr, "_post_json", side_effect=fake_post):
            text, err, timings = gpu_ocr._ocr_page_openai(
                b"pngbytes",
                "image/png",
                "Qwen4-35B-A3B",
                "http://127.0.0.1:18092/v1",
                cache_prompt=False,
            )

        self.assertIsNone(err)
        self.assertEqual(text, "Страница 2")
        self.assertFalse(captured_bodies[0]["cache_prompt"])
        self.assertIsNotNone(timings)
        assert timings is not None
        self.assertEqual(timings.cache_n, 180)
        self.assertEqual(timings.prompt_n, 2100)
        self.assertEqual(timings.predicted_n, 120)

    def test_retries_on_refusal_response(self) -> None:
        responses = [
            {"choices": [{"message": {"content": "I'm sorry, I can't reproduce copyrighted material."}}]},
            {
                "choices": [{"message": {"content": "1. Вычислите $2 + 2$."}}],
                "timings": {"cache_n": 275, "prompt_n": 1900, "predicted_per_second": 41.0},
            },
        ]
        with mock.patch.object(gpu_ocr, "_post_json", side_effect=responses) as mocked:
            text, err, timings = gpu_ocr._ocr_page_openai(
                b"img",
                "image/jpeg",
                "Qwen4-35B-A3B",
                "http://127.0.0.1:18092",
            )
        self.assertEqual(mocked.call_count, 2)
        self.assertIsNone(err)
        self.assertEqual(text, "1. Вычислите $2 + 2$.")
        self.assertIsNotNone(timings)
        assert timings is not None
        self.assertEqual(timings.cache_n, 275)


class ManagedLlamaServerCommandTests(unittest.TestCase):
    def _flag_value(self, cmd: list[str], flag: str) -> str:
        idx = cmd.index(flag)
        return cmd[idx + 1]

    def test_np1_enables_mtp_and_cache_flags(self) -> None:
        args = make_server_args(moe_cache_mib=7168, mtp_draft_max=2, cache_reuse=256)
        srv = gpu_ocr.ManagedLlamaServer(args, workers=1)
        cmd = srv.build_command()

        self.assertEqual(self._flag_value(cmd, "-np"), "1")
        self.assertEqual(self._flag_value(cmd, "-c"), "16384")
        self.assertNotIn("--cont-batching", cmd)
        self.assertIn("--cache-prompt", cmd)
        self.assertEqual(self._flag_value(cmd, "--cache-reuse"), "256")
        self.assertEqual(self._flag_value(cmd, "--slot-prompt-similarity"), "0.05")
        self.assertEqual(self._flag_value(cmd, "--moe-cache-mib"), "7168")
        self.assertEqual(self._flag_value(cmd, "--spec-type"), "draft-mtp")
        self.assertEqual(self._flag_value(cmd, "--spec-draft-n-max"), "2")

    def test_np2_enables_cont_batching_and_auto_disables_mtp(self) -> None:
        args = make_server_args(moe_cache_mib=6144, mtp_draft_max=2, ctx_size=8192)
        srv = gpu_ocr.ManagedLlamaServer(args, workers=2)
        cmd = srv.build_command()

        self.assertEqual(self._flag_value(cmd, "-np"), "2")
        self.assertIn("--cont-batching", cmd)
        # Context scales to at least workers * MIN_CTX_PER_SLOT (2 * 6144 = 12288).
        self.assertEqual(self._flag_value(cmd, "-c"), "12288")
        self.assertEqual(self._flag_value(cmd, "--moe-cache-mib"), "6144")
        self.assertNotIn("--spec-type", cmd)
        self.assertNotIn("--spec-draft-n-max", cmd)

    def test_np3_scales_ctx_above_16384(self) -> None:
        args = make_server_args(ctx_size=16384, cache_reuse=0, no_mtp=True)
        srv = gpu_ocr.ManagedLlamaServer(args, workers=3)
        cmd = srv.build_command()

        self.assertEqual(self._flag_value(cmd, "-np"), "3")
        self.assertEqual(self._flag_value(cmd, "-c"), "18432")
        self.assertNotIn("--cache-reuse", cmd)
        self.assertNotIn("--spec-type", cmd)

    def test_no_mtp_disables_mtp_even_on_np1_and_no_cache_prompt(self) -> None:
        args = make_server_args(no_mtp=True, no_cache_prompt=True, n_cpu_moe=0, moe_cache_mib=0)
        srv = gpu_ocr.ManagedLlamaServer(args, workers=1)
        cmd = srv.build_command()

        self.assertNotIn("--spec-type", cmd)
        self.assertIn("--no-cache-prompt", cmd)
        self.assertNotIn("--cache-reuse", cmd)
        self.assertNotIn("--slot-prompt-similarity", cmd)
        self.assertIn("-fit", cmd)
        self.assertNotIn("--moe-cache-mib", cmd)

    def test_load_worker_env_preserves_explicit_workers_and_caps_moe_cache(self) -> None:
        env_text = "\n".join(
            [
                "LLAMA_SERVER_BIN=/bin/llama-server",
                "OCR_MODEL_PATH=/models/qwen4.gguf",
                "OCR_MMPROJ_PATH=/models/mmproj.gguf",
                "OCR_MODEL_LABEL=Qwen4-35B-A3B",
                "OCR_N_CPU_MOE=40",
                "OCR_MOE_CACHE_MIB=8192",
                "OCR_MOE_CACHE_CPU_SHARE=0.85",
                "OCR_LAZY_MODE=on",
                "OCR_THREADS=8",
                "OCR_MTP_DRAFT_MAX=2",
            ]
        )
        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / ".env.ocr-worker"
            env_path.write_text(env_text, encoding="utf-8")

            # Explicit --workers 2 must NOT be clobbered, and MoE cache caps at 6144 MiB.
            args2 = make_server_args(
                llama_bin="",
                gguf="",
                mmproj="",
                n_cpu_moe=0,
                moe_cache_mib=0,
                moe_cache_cpu_share=None,
                lazy_mode="",
                threads=0,
                mtp_draft_max=0,
                workers=2,
            )
            gpu_ocr.load_worker_env(args2, env_path)
            self.assertEqual(args2.workers, 2)
            self.assertEqual(args2.moe_cache_mib, 6144)
            self.assertEqual(args2.model, "Qwen4-35B-A3B")
            self.assertEqual(args2.mtp_draft_max, 2)

            # Default --workers 0 becomes 1 and caps MoE cache at 7168 MiB.
            args1 = make_server_args(
                llama_bin="",
                gguf="",
                mmproj="",
                n_cpu_moe=0,
                moe_cache_mib=0,
                moe_cache_cpu_share=None,
                lazy_mode="",
                threads=0,
                mtp_draft_max=0,
                workers=0,
                no_mtp=True,
            )
            gpu_ocr.load_worker_env(args1, env_path)
            self.assertEqual(args1.workers, 1)
            self.assertEqual(args1.moe_cache_mib, 7168)
            self.assertEqual(args1.mtp_draft_max, 0)

            # Explicit --moe-cache-mib overrides the default cap.
            args3 = make_server_args(
                llama_bin="",
                gguf="",
                mmproj="",
                n_cpu_moe=0,
                moe_cache_mib=5500,
                moe_cache_cpu_share=None,
                lazy_mode="",
                threads=0,
                mtp_draft_max=0,
                workers=3,
            )
            gpu_ocr.load_worker_env(args3, env_path)
            self.assertEqual(args3.workers, 3)
            self.assertEqual(args3.moe_cache_mib, 5500)


class MarkdownAndDirtyDetectionTests(unittest.TestCase):
    def test_parse_and_write_ocr_markdown_atomic_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            md_path = Path(tmp) / "book-gpu-ocr.md"
            header = "# sample-book\n\n**GPU-OCR.** тест\n\n---"
            pages = {
                10: "Страница десять.",
                2: "Страница два с формулой $x^2$.",
                1: "Первая страница.",
            }
            gpu_ocr.write_ocr_markdown_atomic(md_path, header, pages)

            self.assertTrue(md_path.is_file())
            self.assertFalse(md_path.with_name(md_path.name + ".tmp").exists())

            parsed_header, parsed_pages = gpu_ocr.parse_ocr_markdown(md_path)
            self.assertEqual(parsed_header.strip(), header.strip())
            self.assertEqual(list(parsed_pages.keys()), [1, 2, 10])
            self.assertEqual(parsed_pages[2], "Страница два с формулой $x^2$.")

    def test_find_dirty_pages_distinguishes_real_defects_from_tables_and_math(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            md_path = Path(tmp) / "test-gpu-ocr.md"
            valid_table = (
                "| $x$ | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |\n"
                "| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |\n"
                "| $y$ | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |"
            )
            valid_power = "Например:\n$$5 \\cdot 5 \\cdot 5 \\cdot 5 \\cdot 5 \\cdot 5 \\cdot 5 = 5^7.$$"
            runaway_table = "|" + ":---:|" * 25
            pages = {
                1: valid_table,
                2: valid_power,
                3: "_(страница не распознана: timeout)_",
                4: "",
                5: "Тест с иероглифом 数学 внутри текста.",
                6: "Зацикливание " + "повтор фразы " * 8,
                7: "$$\\ldots \\ldots \\ldots \\ldots \\ldots \\ldots$$",
                8: runaway_table,
            }
            gpu_ocr.write_ocr_markdown_atomic(md_path, "# test\n\n---", pages)

            dirty = gpu_ocr.find_dirty_pages(md_path)
            self.assertNotIn(1, dirty)
            self.assertNotIn(2, dirty)
            self.assertEqual(dirty[3], ["failed"])
            self.assertEqual(dirty[4], ["empty"])
            self.assertEqual(dirty[5], ["cjk"])
            self.assertEqual(dirty[6], ["repeat"])
            self.assertEqual(dirty[7], ["repeat"])
            self.assertEqual(dirty[8], ["repeat"])

    def test_tidy_collapses_latex_dots_watermarks_and_gathered(self) -> None:
        raw = (
            "Скачан с vk.com/material100\n"
            "Глава 1 . . . . . . 15\n"
            "$$\\begin{gathered} a_1 = 1 \\\\ \\ldots \\ldots \\ldots \\ldots \\ldots \\\\ a_n = n \\end{gather}$$"
        )
        cleaned = gpu_ocr.tidy(raw)
        self.assertNotIn("vk.com", cleaned)
        self.assertIn("…", cleaned)
        self.assertNotIn("\\ldots \\ldots", cleaned)
        self.assertIn("\\ldots", cleaned)
        self.assertIn("\\end{gathered}", cleaned)
        self.assertEqual(gpu_ocr.dirty_reasons(cleaned), [])


if __name__ == "__main__":
    unittest.main()
