"""Comprehensive offline unit tests for scripts/bank/convert_figures.py.

Exercises KV-cache payload construction (`"cache_prompt": true`), all 3 output categories
(`diagram_dsl`, `formula_katex`, `complex_raster`), the real TypeScript `parseDiagram`
validation gate via Bun, 1-shot self-repair on invalid DSL specs, `--resume`, `--dry-run`,
parallel `--workers`, and `--from-worker-env` without touching GPU or network.
"""

from __future__ import annotations

import base64
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "bank"))

import convert_figures as cf  # noqa: E402

# Minimal valid 1x1 white PNG
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
)


def _mock_chat_response(content: str) -> dict[str, Any]:
    return {
        "id": "chatcmpl-test",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
    }


def _make_candidate(
    candidate_id: str,
    *,
    prompt: str = "Найдите площадь фигуры на рисунке.",
    has_figure: bool = True,
    image_path: str | None = None,
    source: str = "sdamgia",
    exam: str = "oge",
    exercise_number: str = "1001",
) -> dict[str, Any]:
    rec: dict[str, Any] = {
        "candidate_id": candidate_id,
        "source": source,
        "source_id": f"{source}-{exam}",
        "source_ref": f"№ {exercise_number}",
        "exam": exam,
        "grade": 9,
        "subject": "Математика",
        "topic_hint": "Геометрия",
        "exercise_number": exercise_number,
        "prompt": prompt,
        "has_figure": has_figure,
    }
    if image_path is not None:
        rec["image_path"] = image_path
    return rec


class TestConvertFigures(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self.tmp.name)
        self.lib_dir = self.tmp_dir / "library"
        self.img_dir = self.lib_dir / "sdamgia" / "oge" / "images"
        self.img_dir.mkdir(parents=True, exist_ok=True)
        self.real_validator = cf.make_diagram_validator(cwd=ROOT)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _write_png(self, name: str) -> Path:
        path = self.img_dir / name
        path.write_bytes(TINY_PNG)
        return path

    def _write_jsonl(self, path: Path, rows: list[dict[str, Any]]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
            encoding="utf-8",
        )

    def _read_jsonl(self, path: Path) -> list[dict[str, Any]]:
        if not path.is_file():
            return []
        return [
            json.loads(line)
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

    def test_kv_cache_payload_and_three_categories_with_real_parse_diagram(self) -> None:
        img_geo = self._write_png("fig_geo.png")
        img_nl = self._write_png("fig_nl.png")
        img_chart = self._write_png("fig_chart.png")
        img_formula = self._write_png("fig_formula.png")
        img_map = self._write_png("fig_map.png")

        in_path = self.tmp_dir / "candidates.jsonl"
        out_path = self.tmp_dir / "converted.jsonl"
        self._write_jsonl(
            in_path,
            [
                _make_candidate("c-nofig", has_figure=False),
                _make_candidate("c-geo", image_path=str(img_geo), prompt="Найдите площадь треугольника на клетчатой бумаге."),
                _make_candidate("c-nl", image_path=str(img_nl), prompt="Укажите неравенство по числовой прямой."),
                _make_candidate("c-chart", image_path=str(img_chart), prompt="Определите по диаграмме число осадков."),
                _make_candidate("c-formula", image_path=str(img_formula), prompt="Вычислите значение выражения."),
                _make_candidate("c-map", image_path=str(img_map), prompt="На плане изображён участок деревни (ОГЭ №1)."),
            ],
        )

        captured_payloads: list[dict[str, Any]] = []

        responses_by_marker: dict[str, str] = {
            "клетчатой": json.dumps(
                {
                    "category": "diagram_dsl",
                    "visual": {
                        "kind": "geometry",
                        "spec": (
                            "grid: 1\n"
                            "point: A 1 1\n"
                            "point: B 5 1\n"
                            "point: C 3 4\n"
                            "polygon: A B C fill\n"
                            "segment: A B ticks=1"
                        ),
                        "alt": "Треугольник на клетчатой бумаге",
                        "caption": "Рис. 1",
                    },
                },
                ensure_ascii=False,
            ),
            "числовой": json.dumps(
                {
                    "category": "diagram_dsl",
                    "visual": {
                        "kind": "numberline",
                        "spec": "range: -5..5\ninterval: (-inf..2]\npoint: -1 open \"A\"",
                        "alt": "Числовая прямая с лучом",
                    },
                },
                ensure_ascii=False,
            ),
            "диаграмме": json.dumps(
                {
                    "category": "diagram_dsl",
                    "visual": {
                        "kind": "chart",
                        "spec": "chart: bar\nvalues: true\nbar: \"Янв\", 12\nbar: \"Фев\", 18",
                        "alt": "Столбчатая диаграмма осадков",
                        "caption": "Осадки по месяцам",
                    },
                },
                ensure_ascii=False,
            ),
            "выражения": "<think>Это просто формула</think>\n```json\n"
            + json.dumps(
                {"category": "formula_katex", "extracted_latex": r"$\frac{x^2 - 1}{x - 1}$"},
                ensure_ascii=False,
            )
            + "\n```",
            "деревни": json.dumps(
                {
                    "category": "complex_raster",
                    "fallback": "webp",
                    "reason": "План участка ОГЭ №1-5 с дорогами и объектами",
                },
                ensure_ascii=False,
            ),
        }

        def fake_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            self.assertEqual(url, "http://127.0.0.1:8080/v1/chat/completions")
            self.assertIs(body.get("cache_prompt"), True)
            self.assertEqual(body["messages"][0]["role"], "system")
            self.assertEqual(body["messages"][0]["content"], cf.SYSTEM_PROMPT)
            user_content = body["messages"][1]["content"]
            self.assertTrue(
                any(
                    part.get("type") == "image_url"
                    and str(part.get("image_url", {}).get("url", "")).startswith("data:image/png;base64,")
                    for part in user_content
                )
            )
            captured_payloads.append(body)
            user_text = user_content[0]["text"]
            for marker, resp in responses_by_marker.items():
                if marker in user_text:
                    return _mock_chat_response(resp)
            raise AssertionError(f"Unexpected prompt: {user_text}")

        summary = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=1,
            max_retries=1,
            transport=fake_transport,
            validator=self.real_validator,
        )

        self.assertEqual(summary["total_input"], 6)
        self.assertEqual(summary["has_figure"], 5)
        self.assertEqual(summary["processed"], 5)
        self.assertEqual(summary["diagram_dsl_valid"], 3)
        self.assertEqual(summary["diagram_dsl_invalid"], 0)
        self.assertEqual(summary["formula_katex"], 1)
        self.assertEqual(summary["complex_raster"], 1)
        self.assertEqual(len(captured_payloads), 5)

        # Verify byte-identical system prompt across all calls for KV-cache reuse
        system_prompts = {p["messages"][0]["content"] for p in captured_payloads}
        self.assertEqual(len(system_prompts), 1)

        rows = {r["candidate_id"]: r for r in self._read_jsonl(out_path)}
        self.assertNotIn("c-nofig", rows)

        self.assertEqual(rows["c-geo"]["category"], "diagram_dsl")
        self.assertIs(rows["c-geo"]["dsl_valid"], True)
        self.assertEqual(rows["c-geo"]["visual"]["kind"], "geometry")

        self.assertEqual(rows["c-nl"]["category"], "diagram_dsl")
        self.assertIs(rows["c-nl"]["dsl_valid"], True)
        self.assertEqual(rows["c-nl"]["visual"]["kind"], "numberline")

        self.assertEqual(rows["c-chart"]["category"], "diagram_dsl")
        self.assertIs(rows["c-chart"]["dsl_valid"], True)
        self.assertEqual(rows["c-chart"]["visual"]["kind"], "chart")

        self.assertEqual(rows["c-formula"]["category"], "formula_katex")
        self.assertEqual(rows["c-formula"]["extracted_latex"], r"$\frac{x^2 - 1}{x - 1}$")
        self.assertIs(rows["c-formula"]["dsl_valid"], False)

        self.assertEqual(rows["c-map"]["category"], "complex_raster")
        self.assertEqual(rows["c-map"]["fallback"], "webp")
        self.assertIs(rows["c-map"]["dsl_valid"], False)
        self.assertNotIn("visual", rows["c-map"])

    def test_real_parse_diagram_gate_and_one_shot_self_repair(self) -> None:
        img = self._write_png("repair_nl.png")
        cand = _make_candidate("c-repair", image_path=str(img), prompt="Числовая прямая с лучом.")

        calls: list[dict[str, Any]] = []

        def repair_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            calls.append(json.loads(json.dumps(body)))
            if len(calls) == 1:
                # Invalid closed infinity `[-inf..2]` -> real TS parseDiagram rejects it
                return _mock_chat_response(
                    json.dumps(
                        {
                            "category": "diagram_dsl",
                            "visual": {
                                "kind": "numberline",
                                "spec": "range: -5..5\ninterval: [-inf..2]",
                                "alt": "Луч от минус бесконечности до 2",
                            },
                        },
                        ensure_ascii=False,
                    )
                )
            # Second call receives exact parseDiagram error and repairs to `(-inf..2]`
            return _mock_chat_response(
                json.dumps(
                    {
                        "category": "diagram_dsl",
                        "visual": {
                            "kind": "numberline",
                            "spec": "range: -5..5\ninterval: (-inf..2]",
                            "alt": "Луч от минус бесконечности до 2",
                        },
                    },
                    ensure_ascii=False,
                )
            )

        result = cf.convert_single_candidate(
            cand,
            images=[(TINY_PNG, "image/png", str(img))],
            endpoint_url="http://127.0.0.1:8080/v1/chat/completions",
            model="qwen4-vl-test",
            headers={},
            validator=self.real_validator,
            max_retries=1,
            transport=repair_transport,
        )

        self.assertEqual(len(calls), 2)
        self.assertIs(calls[0]["cache_prompt"], True)
        self.assertIs(calls[1]["cache_prompt"], True)
        # Repair turn includes the real parseDiagram error about `-inf`
        repair_msg = calls[1]["messages"][-1]["content"]
        self.assertIn("parseDiagram", repair_msg)
        self.assertIn("-inf", repair_msg)

        self.assertEqual(result["category"], "diagram_dsl")
        self.assertIs(result["dsl_valid"], True)
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(result["visual"]["kind"], "numberline")
        self.assertIn("(-inf..2]", result["visual"]["spec"])

    def test_unrepairable_dsl_is_never_marked_valid(self) -> None:
        img = self._write_png("bad_chart.png")
        cand = _make_candidate("c-bad", image_path=str(img))
        call_count = 0

        def always_broken_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            nonlocal call_count
            call_count += 1
            return _mock_chat_response(
                json.dumps(
                    {
                        "category": "diagram_dsl",
                        "visual": {
                            "kind": "chart",
                            "spec": "chart: pie\nbar: \"А\", 10",
                        },
                    },
                    ensure_ascii=False,
                )
            )

        result = cf.convert_single_candidate(
            cand,
            images=[(TINY_PNG, "image/png", str(img))],
            endpoint_url="http://127.0.0.1:8080/v1/chat/completions",
            model="qwen4-vl-test",
            headers={},
            validator=self.real_validator,
            max_retries=1,
            transport=always_broken_transport,
        )

        self.assertEqual(call_count, 2)
        self.assertEqual(result["category"], "diagram_dsl")
        self.assertIs(result["dsl_valid"], False)
        self.assertEqual(result["fallback"], "webp")
        self.assertNotIn("visual", result)
        self.assertIn("pie", str(result.get("validation_error") or ""))

    def test_dry_run_resume_parallel_workers_and_missing_image(self) -> None:
        img1 = self._write_png("1001_fig.png")
        img2 = self._write_png("1002_fig.png")
        img3 = self._write_png("1003_fig.png")

        in_path = self.tmp_dir / "candidates.jsonl"
        out_path = self.tmp_dir / "converted.jsonl"
        self._write_jsonl(
            in_path,
            [
                _make_candidate("c-1", exercise_number="1001", image_path=str(img1)),
                _make_candidate("c-2", exercise_number="1002", image_path=str(img2)),
                _make_candidate("c-3", exercise_number="1003", image_path=str(img3)),
                _make_candidate("c-missing", exercise_number="9999"),
            ],
        )

        # 1. --dry-run must NOT call transport or create output file
        transport_called = False

        def fail_if_called(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
            nonlocal transport_called
            transport_called = True
            raise AssertionError("Transport must not be called during --dry-run")

        dry_summary = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            dry_run=True,
            transport=fail_if_called,
            validator=self.real_validator,
        )
        self.assertFalse(transport_called)
        self.assertFalse(out_path.exists())
        self.assertTrue(dry_summary["dry_run"])
        self.assertEqual(dry_summary["planned"], 4)
        self.assertEqual(dry_summary["with_images"], 3)
        self.assertEqual(dry_summary["missing_images"], 1)

        # 2. Pre-populate c-1 and run with --resume + --workers 2
        self._write_jsonl(
            out_path,
            [
                {
                    "candidate_id": "c-1",
                    "category": "complex_raster",
                    "fallback": "webp",
                    "dsl_valid": False,
                    "attempts": 1,
                }
            ],
        )

        lock = threading.Lock()
        seen_calls = 0

        def parallel_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            nonlocal seen_calls
            with lock:
                seen_calls += 1
            return _mock_chat_response(
                json.dumps(
                    {
                        "category": "diagram_dsl",
                        "visual": {
                            "kind": "chart",
                            "spec": "chart: line\npoint: \"А\", 2\npoint: \"Б\", 6",
                            "alt": "Линейный график",
                        },
                    },
                    ensure_ascii=False,
                )
            )

        resumed = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=2,
            resume=True,
            transport=parallel_transport,
            validator=self.real_validator,
        )

        self.assertEqual(resumed["skipped_resume"], 1)
        self.assertEqual(resumed["planned"], 3)
        self.assertEqual(resumed["processed"], 3)
        self.assertEqual(resumed["diagram_dsl_valid"], 2)
        self.assertEqual(resumed["complex_raster"], 1)
        # Transport called ONLY for c-2 and c-3 (c-1 skipped by --resume, c-missing has no image)
        self.assertEqual(seen_calls, 2)

        final_rows = self._read_jsonl(out_path)
        self.assertEqual([r["candidate_id"] for r in final_rows], ["c-1", "c-2", "c-3", "c-missing"])
        self.assertEqual(final_rows[-1]["error"], "image_not_found")
        self.assertEqual(final_rows[-1]["fallback"], "webp")

    def test_from_worker_env_loads_model_and_paths_cleanly(self) -> None:
        env_file = self.tmp_dir / ".env.ocr-worker"
        env_file.write_text(
            "\n".join(
                [
                    "# sample worker env",
                    "LLAMA_SERVER_BIN=/opt/llama/llama-server",
                    "OCR_MODEL_PATH=/models/qwen4-vl.gguf",
                    "OCR_MMPROJ_PATH=/models/mmproj.gguf",
                    "OCR_MODEL_LABEL=qwen4-35b-vl",
                    "OCR_N_CPU_MOE=12",
                    "OCR_MOE_CACHE_MIB=9000",
                    "OCR_THREADS=8",
                ]
            ),
            encoding="utf-8",
        )
        parser = cf.build_arg_parser()
        args = parser.parse_args(["--from-worker-env", "--worker-env-path", str(env_file)])
        cf.load_worker_env(args, env_file)

        self.assertEqual(args.llama_bin, "/opt/llama/llama-server")
        self.assertEqual(args.gguf, "/models/qwen4-vl.gguf")
        self.assertEqual(args.mmproj, "/models/mmproj.gguf")
        self.assertEqual(args.model, "qwen4-35b-vl")
        self.assertEqual(args.n_cpu_moe, 12)
        self.assertEqual(args.moe_cache_mib, 6144)  # capped safely for 2 parallel workers on 16GB VRAM
        self.assertEqual(args.threads, 8)

        # Verify ManagedLlamaServer command includes KV-cache reuse flags and cont-batching
        args.mtp_draft_max = 2
        server = cf.ManagedLlamaServer(args, workers=2)
        cmd = server.build_command()
        self.assertIn("--cache-prompt", cmd)
        self.assertIn("--cache-reuse", cmd)
        self.assertIn("--cont-batching", cmd)
        self.assertNotIn("draft-mtp", cmd)  # disabled for multi-worker slots

    def test_svg_rasterization_problem_id_fallback_timings_and_plot_segment_repair(self) -> None:
        # 1. Real SVG bytes rasterize into white-background RGB PNG for llama-server vision
        svg_bytes = (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">'
            b'<line x1="10" y1="70" x2="110" y2="10" stroke="#151b20" stroke-width="2"/>'
            b"</svg>"
        )
        svg_path = self.img_dir / "27664_vec.svg"
        svg_path.write_bytes(svg_bytes)
        norm = cf.normalize_image_for_vision(svg_bytes, svg_path)
        self.assertIsNotNone(norm)
        assert norm is not None
        png_bytes, mime = norm
        self.assertEqual(mime, "image/png")
        self.assertTrue(png_bytes.startswith(b"\x89PNG\r\n\x1a\n"))

        # 2. Raw SDAMGIA problems.jsonl record (problem_id without candidate_id) + SVG + timings
        raw_sdamgia_row = {
            "source": "sdamgia",
            "exam": "ege",
            "problem_id": "27664",
            "theme_num": "2",
            "prompt": "Найдите квадрат длины вектора AB.",
            "has_figure": True,
            "image_path": str(svg_path),
        }
        self.assertEqual(cf.candidate_id_of(raw_sdamgia_row), "sdamgia-ege-27664")

        in_path = self.tmp_dir / "raw_problems.jsonl"
        out_path = self.tmp_dir / "raw_out.jsonl"
        self._write_jsonl(in_path, [raw_sdamgia_row])

        calls = 0

        def plot_then_geometry_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            nonlocal calls
            calls += 1
            if calls == 1:
                # Regression: model erroneously puts `segment:` inside `plot` -> real parseDiagram rejects!
                resp = _mock_chat_response(
                    json.dumps(
                        {
                            "category": "diagram_dsl",
                            "visual": {
                                "kind": "plot",
                                "spec": "x: 0..9\ny: 0..7\npoint: (2, 4) \"A\"\nsegment: (2, 4) (8, 6) arrow",
                                "alt": "Вектор AB",
                            },
                        },
                        ensure_ascii=False,
                    )
                )
                resp["timings"] = {"cache_n": 0, "prompt_n": 1600, "predicted_n": 90, "predicted_per_second": 20.0}
                return resp
            # Attempt 2 repairs into `geometry` with `grid: 1` and `arrow`
            resp = _mock_chat_response(
                json.dumps(
                    {
                        "category": "diagram_dsl",
                        "visual": {
                            "kind": "geometry",
                            "spec": "grid: 1\npoint: A 2 4\npoint: B 8 2\nsegment: A B arrow \"AB\"",
                            "alt": "Вектор AB на клетчатой бумаге",
                        },
                    },
                    ensure_ascii=False,
                )
            )
            resp["timings"] = {"cache_n": 1690, "prompt_n": 110, "predicted_n": 85, "predicted_per_second": 32.5}
            return resp

        summary = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=1,
            max_retries=1,
            transport=plot_then_geometry_transport,
            validator=self.real_validator,
        )
        self.assertEqual(calls, 2)
        self.assertEqual(summary["diagram_dsl_valid"], 1)
        self.assertEqual(summary["kv_cache_hits"], 1)
        self.assertEqual(summary["max_cache_n"], 1690)
        self.assertGreater(summary["avg_tok_per_sec"], 0)

        rows = self._read_jsonl(out_path)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["candidate_id"], "sdamgia-ege-27664")
        self.assertEqual(rows[0]["visual"]["kind"], "geometry")
        self.assertIs(rows[0]["dsl_valid"], True)
        self.assertEqual(rows[0]["attempts"], 2)

    def test_balanced_by_exam_round_robin_and_cli_flags(self) -> None:
        parser = cf.build_arg_parser()
        parsed_args = parser.parse_args(["--balanced-by-exam", "--skip-low-yield", "--limit", "300", "--resume"])
        self.assertTrue(parsed_args.balanced_by_exam)
        self.assertTrue(parsed_args.skip_low_yield)
        self.assertTrue(parsed_args.resume)
        self.assertEqual(parsed_args.limit, 300)

        img = self._write_png("shared_fig.png")
        in_path = self.tmp_dir / "balanced_in.jsonl"
        out_path = self.tmp_dir / "balanced_out.jsonl"

        # Unbalanced JSONL order: all ege first, then oge, then vpr5..vpr8, egeb, and problems_ru
        records: list[dict[str, Any]] = []
        for idx in range(1, 5):
            records.append(
                _make_candidate(f"ege-{idx}", exam="ege", exercise_number=f"10{idx}", image_path=str(img))
            )
        for idx in range(1, 4):
            records.append(
                _make_candidate(f"oge-{idx}", exam="oge", exercise_number=f"20{idx}", image_path=str(img))
            )
        for exam in ("vpr8", "vpr6", "vpr5", "vpr7", "egeb"):
            for idx in range(1, 3):
                records.append(
                    _make_candidate(f"{exam}-{idx}", exam=exam, exercise_number=f"30{idx}", image_path=str(img))
                )
        # Other source (no exam) with local image + a candidate with NO image that must be excluded
        records.append(
            _make_candidate("pr-1", source="problems_ru", exam="", exercise_number="401", image_path=str(img))
        )
        records.append(
            _make_candidate("vpr5-noimg", exam="vpr5", exercise_number="9991")
        )
        self._write_jsonl(in_path, records)

        seen_order: list[str] = []

        def recording_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            return _mock_chat_response(
                json.dumps(
                    {
                        "category": "diagram_dsl",
                        "visual": {
                            "kind": "geometry",
                            "spec": "point: A 0 0\npoint: B 4 0\npoint: C 2 3\npolygon: A B C",
                            "alt": "Треугольник ABC",
                        },
                    },
                    ensure_ascii=False,
                )
            )

        summary = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=1,
            limit=10,
            balanced_by_exam=True,
            transport=recording_transport,
            validator=self.real_validator,
        )

        rows = self._read_jsonl(out_path)
        seen_order = [r["candidate_id"] for r in rows]
        self.assertEqual(summary["planned"], 10)
        self.assertEqual(summary["processed"], 10)
        self.assertEqual(summary["skipped_no_source"], 1)
        self.assertEqual(summary["diagram_dsl_valid"], 10)
        # Round 1 hits vpr5, vpr6, vpr7, vpr8, oge, ege, egeb, other:problems_ru in canonical order;
        # Round 2 wraps around to vpr5, vpr6.
        self.assertEqual(
            seen_order,
            [
                "vpr5-1",
                "vpr6-1",
                "vpr7-1",
                "vpr8-1",
                "oge-1",
                "ege-1",
                "egeb-1",
                "pr-1",
                "vpr5-2",
                "vpr6-2",
            ],
        )
        self.assertEqual(summary["valid_by_kind"].get("geometry"), 10)
        self.assertEqual(summary["valid_by_exam"].get("vpr5"), 2)
        self.assertEqual(summary["valid_by_exam"].get("other:problems_ru"), 1)

    def test_skip_low_yield_filters_maps_multi_grids_dirty_mismatch_and_missing(self) -> None:
        img = self._write_png("clean_fig.png")
        in_path = self.tmp_dir / "low_yield_in.jsonl"
        out_path = self.tmp_dir / "low_yield_out.jsonl"

        keep_geo = _make_candidate(
            "keep-geo",
            exam="oge",
            exercise_number="1501",
            image_path=str(img),
            prompt="В треугольнике ABC угол C равен 90°. Найдите AB.",
        )
        keep_geo["source_ref"] = "Тип 15 № 1501"
        keep_geo["topic_hint"] = "Прямоугольный треугольник"

        keep_url_only = _make_candidate(
            "keep-url",
            exam="vpr6",
            exercise_number="595",
            prompt="Определите по столбчатой диаграмме разницу возрастов.",
        )
        keep_url_only["topic_hint"] = "Анализ столбчатых диаграмм"
        keep_url_only["figure_urls"] = ["https://math6-vpr.sdamgia.ru/get_file?id=90062"]

        skip_oge_map = _make_candidate(
            "skip-oge-village",
            exam="oge",
            exercise_number="408182",
            image_path=str(img),
            prompt="Полина летом отдыхает у дедушки в деревне Ясная. По шоссе они едут в село Майское.",
        )
        skip_oge_map["source_ref"] = "Тип 1 № 408182"
        skip_oge_map["topic_hint"] = "Путешествия"

        skip_tire = _make_candidate(
            "skip-tire",
            exam="oge",
            exercise_number="409001",
            image_path=str(img),
            prompt="Автомобильное колесо и маркировка шин завода.",
        )
        skip_tire["source_ref"] = "Тип 4 № 409001"
        skip_tire["topic_hint"] = "Связь, шины, печки"

        skip_paper = _make_candidate(
            "skip-paper",
            exam="oge",
            exercise_number="409002",
            image_path=str(img),
            prompt="Общепринятые форматы листов бумаги обозначают буквой A и цифрой: A0, A1, A2.",
        )
        skip_paper["source_ref"] = "№ 409002"

        skip_stove = _make_candidate(
            "skip-stove",
            exam="oge",
            exercise_number="409003",
            image_path=str(img),
            prompt="Хозяин дачного участка строит баню с парным отделением и выбирает дровяную печь.",
        )
        skip_stove["source_ref"] = "№ 409003"

        skip_multi_prompt = _make_candidate(
            "skip-multi-prompt",
            exam="vpr8",
            exercise_number="7165",
            image_path=str(img),
            prompt="Установите соответствие между графиками функций и формулами. ГРАФИКИ А) Б) В) Г).",
        )

        skip_multi_urls = _make_candidate(
            "skip-multi-urls",
            exam="oge",
            exercise_number="314567",
            prompt="Выберите правильный вариант ответа.",
        )
        skip_multi_urls["figure_urls"] = [
            "https://math-oge.sdamgia.ru/get_file?id=1",
            "https://math-oge.sdamgia.ru/get_file?id=2",
            "https://math-oge.sdamgia.ru/get_file?id=3",
            "https://math-oge.sdamgia.ru/get_file?id=4",
        ]

        skip_dirty = _make_candidate("skip-dirty", exam="ege", exercise_number="1", image_path=str(img))
        skip_dirty["has_dirty_ocr"] = True

        skip_mismatch = _make_candidate("skip-mismatch", exam="ege", exercise_number="2", image_path=str(img))
        skip_mismatch["sympy_status"] = "mismatch"

        skip_no_img = _make_candidate("skip-no-img", exam="ege", exercise_number="3")

        skip_stereo = _make_candidate("skip-stereo", exam="ege", exercise_number="4", image_path=str(img))
        skip_stereo["topic_hint"] = "Пирамида"

        self._write_jsonl(
            in_path,
            [
                keep_geo,
                keep_url_only,
                skip_oge_map,
                skip_tire,
                skip_paper,
                skip_stove,
                skip_multi_prompt,
                skip_multi_urls,
                skip_dirty,
                skip_mismatch,
                skip_no_img,
                skip_stereo,
            ],
        )

        dry = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            dry_run=True,
            fetch_urls=True,
            balanced_by_exam=True,
            skip_low_yield=True,
            validator=self.real_validator,
        )

        self.assertEqual(dry["has_figure"], 12)
        self.assertEqual(dry["planned"], 2)
        self.assertEqual(dry["with_images"], 2)
        self.assertEqual(dry["missing_images"], 0)
        self.assertEqual(dry["skipped_low_yield"], 10)
        self.assertEqual(dry["planned_by_exam"], {"vpr6": 1, "oge": 1})
        reasons = dry["skipped_low_yield_reasons"]
        self.assertEqual(reasons.get("dirty_ocr"), 1)
        self.assertEqual(reasons.get("sympy_mismatch"), 1)
        self.assertEqual(reasons.get("no_image_source"), 1)
        self.assertEqual(reasons.get("multi_figure_grid"), 2)
        self.assertEqual(reasons.get("stereo_or_pie"), 1)
        self.assertEqual(reasons.get("oge_practical_1_5", 0) + reasons.get("practical_map", 0), 4)

    def test_resume_with_balanced_by_exam_fills_to_total_limit_and_balances_deficits(self) -> None:
        img = self._write_png("resume_bal.png")
        in_path = self.tmp_dir / "resume_in.jsonl"
        out_path = self.tmp_dir / "resume_out.jsonl"

        records: list[dict[str, Any]] = []
        for exam in ("vpr5", "oge", "ege"):
            for idx in range(1, 5):
                records.append(
                    _make_candidate(
                        f"{exam}-{idx}",
                        exam=exam,
                        exercise_number=f"{exam}{idx}",
                        image_path=str(img),
                    )
                )
        self._write_jsonl(in_path, records)

        # Pre-populate --out with 2 already-converted `oge` records (skewed prior state)
        self._write_jsonl(
            out_path,
            [
                {
                    "candidate_id": "oge-1",
                    "source": "sdamgia",
                    "source_id": "sdamgia-oge",
                    "exam": "oge",
                    "category": "diagram_dsl",
                    "dsl_valid": True,
                    "attempts": 1,
                },
                {
                    "candidate_id": "oge-2",
                    "source": "sdamgia",
                    "source_id": "sdamgia-oge",
                    "exam": "oge",
                    "category": "complex_raster",
                    "fallback": "webp",
                    "dsl_valid": False,
                    "attempts": 1,
                },
            ],
        )

        called_ids: list[str] = []

        def fake_transport(
            url: str,
            body: dict[str, Any],
            headers: dict[str, str],
            timeout: float,
        ) -> dict[str, Any]:
            return _mock_chat_response(
                json.dumps(
                    {
                        "category": "diagram_dsl",
                        "visual": {
                            "kind": "numberline",
                            "spec": "range: -5..5\npoint: 1 closed \"A\"",
                            "alt": "Точка на прямой",
                        },
                    },
                    ensure_ascii=False,
                )
            )

        # Resume with --limit 6 and --balanced-by-exam:
        # 2 already in --out (both oge) -> must process exactly 4 more (2 vpr5 + 2 ege) to hit 6 total!
        res1 = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=2,
            limit=6,
            resume=True,
            balanced_by_exam=True,
            skip_low_yield=True,
            transport=fake_transport,
            validator=self.real_validator,
        )

        self.assertEqual(res1["already_completed"], 2)
        self.assertEqual(res1["skipped_resume"], 2)
        self.assertEqual(res1["planned"], 4)
        self.assertEqual(res1["processed"], 4)
        self.assertEqual(res1["total_output_records"], 6)
        self.assertEqual(res1["planned_by_exam"], {"vpr5": 2, "ege": 2})

        rows_after_1 = self._read_jsonl(out_path)
        called_ids = [r["candidate_id"] for r in rows_after_1]
        self.assertEqual(len(called_ids), 6)
        self.assertEqual(len(set(called_ids)), 6)
        self.assertEqual(called_ids, ["oge-1", "oge-2", "vpr5-1", "ege-1", "vpr5-2", "ege-2"])

        # Re-running with the same --limit 6 must do ZERO additional work
        def fail_transport(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
            raise AssertionError("Transport must not be called once --limit is already satisfied")

        res2 = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=2,
            limit=6,
            resume=True,
            balanced_by_exam=True,
            skip_low_yield=True,
            transport=fail_transport,
            validator=self.real_validator,
        )
        self.assertEqual(res2["already_completed"], 6)
        self.assertEqual(res2["planned"], 0)
        self.assertEqual(res2["processed"], 0)
        self.assertEqual(res2["total_output_records"], 6)
        self.assertEqual(len(self._read_jsonl(out_path)), 6)

        # Raising --limit to 9 adds 1 more of each exam (vpr5-3, oge-3, ege-3) for 3/3/3 balance
        res3 = cf.run_batch(
            in_path=in_path,
            out_path=out_path,
            library_dir=self.lib_dir,
            host="http://127.0.0.1:8080",
            model="qwen4-vl-test",
            workers=1,
            limit=9,
            resume=True,
            balanced_by_exam=True,
            skip_low_yield=True,
            transport=fake_transport,
            validator=self.real_validator,
        )
        self.assertEqual(res3["planned"], 3)
        self.assertEqual(res3["processed"], 3)
        self.assertEqual(res3["total_output_records"], 9)
        self.assertEqual(res3["planned_by_exam"], {"vpr5": 1, "oge": 1, "ege": 1})
        final_ids = [r["candidate_id"] for r in self._read_jsonl(out_path)]
        self.assertEqual(
            final_ids,
            ["oge-1", "oge-2", "vpr5-1", "ege-1", "vpr5-2", "ege-2", "vpr5-3", "oge-3", "ege-3"],
        )


if __name__ == "__main__":
    unittest.main()
