"""Offline unit tests for Qwen4 GPU jobs (`gpu_ocr.py`, `convert_figures.py`, `llm_math_cleanup.py`)."""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
for sub in (REPO_ROOT / "scripts" / "library", REPO_ROOT / "scripts" / "bank"):
    if str(sub) not in sys.path:
        sys.path.insert(0, str(sub))

import convert_figures as cf  # noqa: E402
import gpu_ocr  # noqa: E402
import llm_math_cleanup as lmc  # noqa: E402


class TestGpuOcrQwen4Enhancements(unittest.TestCase):
    def test_dirty_reasons_catches_missing_image_refusal(self) -> None:
        refusal = (
            "I don't see any image attached to your message. Please upload the image "
            "containing the mathematical text you'd like me to recognize."
        )
        self.assertEqual(gpu_ocr.dirty_reasons(refusal), ["refusal"])
        self.assertEqual(gpu_ocr.dirty_reasons("Изображение не прикреплено к запросу."), ["refusal"])
        self.assertEqual(gpu_ocr.dirty_reasons("**666.** Найдите $a_n = 3n^2 - 6$."), [])

    def test_openai_ocr_disables_thinking_strips_think_and_retries_no_image_refusal(self) -> None:
        captured: list[dict[str, Any]] = []
        responses = [
            {"choices": [{"message": {"content": "I don't see any image attached to your message."}}]},
            {
                "choices": [
                    {
                        "message": {
                            "content": "<think>распознаю страницу</think>\n**Пример 2.** $y = ax^2 + n$."
                        }
                    }
                ],
                "timings": {"cache_n": 287, "prompt_n": 2048, "predicted_per_second": 72.5},
            },
        ]

        def fake_post(url: str, body: dict[str, Any], timeout: float = 600.0) -> dict[str, Any]:
            captured.append(body)
            return responses[len(captured) - 1]

        with mock.patch.object(gpu_ocr, "_post_json", side_effect=fake_post):
            text, err, timings = gpu_ocr._ocr_page_openai(
                b"\xff\xd8fake",
                "image/jpeg",
                "qwen4-35b-a3b",
                "http://127.0.0.1:18125",
            )

        self.assertIsNone(err)
        self.assertEqual(text, "**Пример 2.** $y = ax^2 + n$.")
        self.assertEqual(len(captured), 2)
        self.assertEqual(captured[0]["chat_template_kwargs"], {"enable_thinking": False})
        self.assertIsNotNone(timings)
        assert timings is not None
        self.assertEqual(timings.cache_n, 287)

    def test_managed_llama_server_supports_ple_and_alias(self) -> None:
        args = argparse.Namespace(
            llama_bin="/bin/llama-server",
            gguf="/models/qwen4-iq3.gguf",
            ple="/models/qwen4-ngram.gguf",
            alias="qwen4-35b-a3b",
            mmproj="/models/mmproj.gguf",
            port=18125,
            ctx_size=24576,
            image_min_tokens=1024,
            image_max_tokens=2560,
            n_cpu_moe=24,
            moe_cache_mib=2048,
            moe_cache_cpu_share=0.85,
            lazy_mode="on",
            threads=8,
            mtp_draft_max=0,
            no_mtp=True,
            cache_reuse=256,
            slot_prompt_similarity=0.05,
            no_cache_prompt=False,
        )
        cmd = gpu_ocr.ManagedLlamaServer(args, workers=2).build_command()
        self.assertIn("--ple", cmd)
        self.assertEqual(cmd[cmd.index("--ple") + 1], "/models/qwen4-ngram.gguf")
        self.assertIn("--alias", cmd)
        self.assertEqual(cmd[cmd.index("--alias") + 1], "qwen4-35b-a3b")


class TestConvertFiguresQwen4Enhancements(unittest.TestCase):
    def test_vision_payload_disables_thinking(self) -> None:
        payload = cf.build_vision_payload(model="qwen4-35b-a3b", messages=[{"role": "user", "content": "hi"}])
        self.assertTrue(payload["cache_prompt"])
        self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": False})

    def test_priority_waves_order_high_roi_exams_first(self) -> None:
        cands = [
            {"candidate_id": "vpr5-1", "exam": "vpr5", "source_ref": "Тип 4 № 1"},
            {"candidate_id": "oge-15", "exam": "oge", "source_ref": "Тип 15 № 2"},
            {"candidate_id": "other-1", "source": "problems_ru", "source_ref": "№ 3"},
            {"candidate_id": "oge-23", "exam": "oge", "source_ref": "Тип 23 № 4"},
            {"candidate_id": "ege-1", "exam": "ege", "source_ref": "Тип 1 № 5"},
            {"candidate_id": "ege-8", "exam": "ege", "source_ref": "Тип 8 № 6"},
            {"candidate_id": "egeb-1", "exam": "egeb", "source_ref": "Тип 10 № 7"},
            {"candidate_id": "ege-14", "exam": "ege", "source_ref": "Тип 14 № 8"},
        ]
        self.assertEqual(cf.priority_wave_of(cands[3]), 1)  # OGE #23
        self.assertEqual(cf.priority_wave_of(cands[4]), 1)  # EGE #1
        self.assertEqual(cf.priority_wave_of(cands[5]), 1)  # EGE #8
        self.assertEqual(cf.priority_wave_of(cands[6]), 1)  # EGEB
        self.assertEqual(cf.priority_wave_of(cands[0]), 2)  # VPR5
        self.assertEqual(cf.priority_wave_of(cands[1]), 2)  # OGE #15
        self.assertEqual(cf.priority_wave_of(cands[2]), 3)  # problems_ru
        self.assertEqual(cf.priority_wave_of(cands[7]), 3)  # EGE #14

        ordered = cf.select_priority_candidates(cands)
        ids = [c["candidate_id"] for c in ordered]
        wave1_ids = {"oge-23", "ege-1", "ege-8", "egeb-1"}
        wave2_ids = {"vpr5-1", "oge-15"}
        wave3_ids = {"other-1", "ege-14"}
        self.assertEqual(set(ids[:4]), wave1_ids)
        self.assertEqual(set(ids[4:6]), wave2_ids)
        self.assertEqual(set(ids[6:]), wave3_ids)

    def test_managed_llama_server_supports_ple_and_alias(self) -> None:
        args = argparse.Namespace(
            llama_bin="/bin/llama-server",
            gguf="/models/qwen4-iq3.gguf",
            ple="/models/qwen4-ngram.gguf",
            alias="qwen4-35b-a3b",
            mmproj="/models/mmproj.gguf",
            port=18125,
            ctx_size=24576,
            image_min_tokens=1024,
            image_max_tokens=2560,
            n_cpu_moe=24,
            moe_cache_mib=2048,
            moe_cache_cpu_share=0.85,
            lazy_mode="on",
            threads=8,
            mtp_draft_max=0,
        )
        cmd = cf.ManagedLlamaServer(args, workers=2).build_command()
        self.assertEqual(cmd[cmd.index("--ple") + 1], "/models/qwen4-ngram.gguf")
        self.assertEqual(cmd[cmd.index("--alias") + 1], "qwen4-35b-a3b")


class TestLlmMathCleanup(unittest.TestCase):
    def setUp(self) -> None:
        self.validator = lmc.make_katex_validator(cwd=REPO_ROOT)

    def test_real_bun_katex_validator_accepts_clean_and_rejects_broken_latex(self) -> None:
        ok, err = self.validator(
            {
                "prompt": r"Найдите корень уравнения $\log_{5}(4 + x) = 2$ и вычислите $5!$.",
                "raw_answer": "21",
                "solution": r"$$4 + x = 5^2 \iff x = 21.$$",
                "hint": None,
                "options": None,
            }
        )
        self.assertTrue(ok, err)

        ok2, err2 = self.validator(
            {
                "prompt": r"Найдите корень уравнения $\log_{5} } (4 + x) = 2$.",
                "raw_answer": "21",
            }
        )
        self.assertFalse(ok2)
        self.assertIsNotNone(err2)
        assert err2 is not None
        self.assertIn("KaTeX", err2)

        ok3, err3 = self.validator(
            {
                "prompt": "Решите уравнение! $x = 1$",
                "raw_answer": "1",
            }
        )
        self.assertFalse(ok3)
        assert err3 is not None
        self.assertIn("восклицательный", err3)

    def test_repair_single_candidate_self_repair_and_unfixable(self) -> None:
        cand = {
            "candidate_id": "sdamgia-ege-26647",
            "prompt": r"Найдите корень уравнения $\log_{5} } (4 + x) = 2$.",
            "raw_answer": "21",
            "solution": r"$\log_{5}(4 + x) = 2 \iff x = 21$.",
            "hint": None,
            "options": None,
        }
        calls: list[dict[str, Any]] = []

        def fake_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            calls.append(body)
            if len(calls) == 1:
                # First attempt still has stray brace -> real KaTeX rejects it
                content = json.dumps(
                    {
                        "unfixable": False,
                        "prompt": r"Найдите корень уравнения $\log_{5} } (4 + x) = 2$.",
                        "raw_answer": "21",
                        "solution": cand["solution"],
                        "hint": None,
                        "options": None,
                    },
                    ensure_ascii=False,
                )
            else:
                # Second attempt repairs it cleanly
                content = json.dumps(
                    {
                        "unfixable": False,
                        "prompt": r"Найдите корень уравнения $\log_{5}(4 + x) = 2$.",
                        "raw_answer": "21",
                        "solution": cand["solution"],
                        "hint": None,
                        "options": None,
                    },
                    ensure_ascii=False,
                )
            return {"choices": [{"message": {"content": content}}]}

        res = lmc.repair_single_candidate(
            cand,
            reason="needs_llm_math_cleanup",
            error_details=[],
            endpoint_url="http://127.0.0.1:18125/v1/chat/completions",
            model="qwen4-35b-a3b",
            headers={},
            validator=self.validator,
            max_retries=1,
            transport=fake_transport,
        )
        self.assertTrue(res["katex_valid"])
        self.assertFalse(res["unfixable"])
        self.assertEqual(res["attempts"], 2)
        self.assertEqual(res["prompt"], r"Найдите корень уравнения $\log_{5}(4 + x) = 2$.")
        self.assertEqual(calls[0]["chat_template_kwargs"], {"enable_thinking": False})

        # Unfixable candidate
        def unfixable_transport(*_a: Any, **_kw: Any) -> dict[str, Any]:
            return {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {"unfixable": True, "note": "Ответ склеен со следующим номером!"},
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            }

        res2 = lmc.repair_single_candidate(
            cand,
            reason="katex_error",
            error_details=["question.answer: broken"],
            endpoint_url="http://127.0.0.1:18125/v1/chat/completions",
            model="qwen4-35b-a3b",
            headers={},
            validator=self.validator,
            max_retries=1,
            transport=unfixable_transport,
        )
        self.assertFalse(res2["katex_valid"])
        self.assertTrue(res2["unfixable"])
        self.assertNotIn("!", res2.get("note", ""))

    def test_collect_targets_and_resume_batch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            cands_path = tmp_dir / "candidates.jsonl"
            rej_path = tmp_dir / "rejected.jsonl"
            out_path = tmp_dir / "overrides.jsonl"

            cands_path.write_text(
                "\n".join(
                    [
                        json.dumps(
                            {
                                "candidate_id": "c-1",
                                "prompt": r"Найдите $\log_{5} } x = 1$.",
                                "raw_answer": "5",
                                "needs_llm_math_cleanup": True,
                            },
                            ensure_ascii=False,
                        ),
                        json.dumps(
                            {
                                "candidate_id": "c-2",
                                "prompt": r"Вычислите $\sqrt{160} \cdot 6,4}$.",
                                "raw_answer": "32",
                                "needs_llm_math_cleanup": False,
                            },
                            ensure_ascii=False,
                        ),
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            rej_path.write_text(
                "\n".join(
                    [
                        json.dumps(
                            {
                                "candidate_id": "c-1",
                                "reasons": [{"code": "prefilter_needs_llm_math_cleanup", "message": "cleanup"}],
                            }
                        ),
                        json.dumps(
                            {
                                "candidate_id": "c-2",
                                "reasons": [{"code": "katex_error", "field": "question.prompt", "message": "brace"}],
                            }
                        ),
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            targets = lmc.collect_cleanup_targets(cands_path, rej_path)
            self.assertEqual([(c["candidate_id"], r) for c, r, _ in targets], [
                ("c-1", "needs_llm_math_cleanup"),
                ("c-2", "katex_error"),
            ])

            # Pre-seed c-1 in out_path and verify --resume only runs c-2
            out_path.write_text(
                json.dumps({"candidate_id": "c-1", "reason": "needs_llm_math_cleanup", "katex_valid": True}) + "\n",
                encoding="utf-8",
            )

            def fake_transport(*_a: Any, **_kw: Any) -> dict[str, Any]:
                return {
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(
                                    {
                                        "unfixable": False,
                                        "prompt": r"Вычислите $\sqrt{160 \cdot 6,4}$.",
                                        "raw_answer": "32",
                                        "solution": None,
                                        "hint": None,
                                        "options": None,
                                    },
                                    ensure_ascii=False,
                                )
                            }
                        }
                    ]
                }

            summary = lmc.run_cleanup_batch(
                candidates_path=cands_path,
                rejected_path=rej_path,
                out_path=out_path,
                host="http://127.0.0.1:18125",
                model="qwen4-35b-a3b",
                workers=1,
                resume=True,
                transport=fake_transport,
                validator=self.validator,
            )
            self.assertEqual(summary["already_completed"], 1)
            self.assertEqual(summary["planned"], 1)
            self.assertEqual(summary["processed"], 1)
            self.assertEqual(summary["katex_valid"], 1)


if __name__ == "__main__":
    unittest.main()
