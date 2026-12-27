"""Offline unit tests for OCR pull-worker claimToken/attempt forwarding."""

from __future__ import annotations

import importlib
import sys
import threading
import types
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER_SERVER = REPO_ROOT / "scripts" / "ocr-worker"
if str(WORKER_SERVER) not in sys.path:
    sys.path.insert(0, str(WORKER_SERVER))

# worker.py imports document/vision libraries at module import; these tests never render pages.
if "pymupdf" not in sys.modules:
    try:
        importlib.import_module("pymupdf")
    except ModuleNotFoundError:
        sys.modules["pymupdf"] = types.ModuleType("pymupdf")
try:
    from PIL import Image, ImageOps  # noqa: F401
except ModuleNotFoundError:
    pil = types.ModuleType("PIL")
    pil.Image = types.ModuleType("PIL.Image")
    pil.ImageOps = types.ModuleType("PIL.ImageOps")
    sys.modules["PIL"] = pil
    sys.modules["PIL.Image"] = pil.Image
    sys.modules["PIL.ImageOps"] = pil.ImageOps

import worker  # noqa: E402


class RecordingHTTP:
    def __init__(self, *, heartbeat_event: threading.Event | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.heartbeat_event = heartbeat_event

    def __call__(
        self,
        url: str,
        *,
        method: str = "POST",
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        self.calls.append(
            {
                "url": url,
                "method": method,
                "body": dict(body or {}),
                "headers": headers,
                "timeout": timeout,
            }
        )
        if url.endswith("/heartbeat"):
            if self.heartbeat_event is not None:
                self.heartbeat_event.set()
            return {"ok": True}
        if url.endswith("/complete"):
            return {"matchedCount": 0}
        if url.endswith("/fail"):
            return {"ok": True}
        return {}

    def calls_for(self, endpoint: str) -> list[dict[str, Any]]:
        suffix = f"/{endpoint}"
        return [call for call in self.calls if call["url"].endswith(suffix)]


def make_job(**overrides: Any) -> dict[str, Any]:
    job: dict[str, Any] = {
        "id": "job-12345678-1234-1234-1234-123456789abc",
        "submissionId": "sub-12345678-1234-1234-1234-123456789abc",
        "homeworkTitle": "Контрольная работа",
        "questions": [],
        "attachments": [],
    }
    job.update(overrides)
    return job


class ProcessJobClaimForwardingTests(unittest.TestCase):
    def run_job(
        self,
        job: dict[str, Any],
        *,
        fail_prompt: bool = False,
        heartbeat_event: threading.Event | None = None,
        slow_prompt: bool = False,
    ) -> tuple[bool, RecordingHTTP, list[str]]:
        http_client = RecordingHTTP(heartbeat_event=heartbeat_event)
        logs: list[str] = []

        def capture_log(message: str) -> None:
            logs.append(message)

        patches = [
            mock.patch.object(worker, "http_json", new=http_client),
            mock.patch.object(worker, "query_gpu_memory_mb", return_value=(512, 1024)),
            mock.patch.object(worker, "log", side_effect=capture_log),
        ]
        if fail_prompt:
            patches.append(
                mock.patch.object(
                    worker,
                    "build_ocr_system_prompt",
                    side_effect=RuntimeError("prompt boom"),
                )
            )
        elif slow_prompt:
            assert heartbeat_event is not None

            def wait_for_heartbeat(_questions: list[dict[str, Any]]) -> str:
                if not heartbeat_event.wait(2.0):
                    raise AssertionError("heartbeat was not sent before the prompt completed")
                return "system prompt"

            patches.append(
                mock.patch.object(
                    worker,
                    "build_ocr_system_prompt",
                    side_effect=wait_for_heartbeat,
                )
            )

        for patcher in patches:
            patcher.start()
        try:
            ok = worker.process_job(
                api_base="http://ocr.test",
                api_headers={"Authorization": "Bearer test-secret"},
                worker_id="worker-1",
                model_label="vision-test",
                llama=mock.Mock(),
                job=job,
            )
        finally:
            for patcher in reversed(patches):
                patcher.stop()
        return ok, http_client, logs

    def assert_claim_fields(self, body: dict[str, Any], token: str | None, attempt: int | None) -> None:
        if token is None:
            self.assertNotIn("claimToken", body)
        else:
            self.assertEqual(body.get("claimToken"), token)
        if attempt is None:
            self.assertNotIn("attempt", body)
        else:
            self.assertEqual(body.get("attempt"), attempt)

    def test_complete_forwards_claim_token_and_attempt_without_logging_token(self) -> None:
        token = "claim-token-secret-complete"
        ok, http_client, logs = self.run_job(make_job(claimToken=token, attempt=3))

        self.assertTrue(ok)
        completes = http_client.calls_for("complete")
        self.assertEqual(len(completes), 1)
        self.assert_claim_fields(completes[0]["body"], token, 3)
        self.assertEqual(len(http_client.calls), 1)
        self.assertNotIn(token, "\n".join(logs))

    def test_fail_forwards_claim_token_and_attempt_without_logging_token(self) -> None:
        token = "claim-token-secret-fail"
        ok, http_client, logs = self.run_job(
            make_job(claimToken=token, attempt=2),
            fail_prompt=True,
        )

        self.assertFalse(ok)
        fails = http_client.calls_for("fail")
        self.assertEqual(len(fails), 1)
        self.assert_claim_fields(fails[0]["body"], token, 2)
        self.assertEqual(http_client.calls_for("complete"), [])
        self.assertNotIn(token, "\n".join(logs))

    def test_heartbeat_forwards_claim_token_and_attempt_without_logging_token(self) -> None:
        token = "claim-token-secret-heartbeat"
        heartbeat_event = threading.Event()
        with mock.patch.object(worker, "HEARTBEAT_INTERVAL_SEC", 0.01):
            ok, http_client, logs = self.run_job(
                make_job(claimToken=token, attempt=4),
                heartbeat_event=heartbeat_event,
                slow_prompt=True,
            )

        self.assertTrue(ok)
        heartbeats = http_client.calls_for("heartbeat")
        self.assertGreaterEqual(len(heartbeats), 1)
        for call in heartbeats:
            self.assert_claim_fields(call["body"], token, 4)
        completes = http_client.calls_for("complete")
        self.assertEqual(len(completes), 1)
        self.assert_claim_fields(completes[0]["body"], token, 4)
        self.assertNotIn(token, "\n".join(logs))

    def test_legacy_claim_without_claim_fields_omits_them_from_all_payloads(self) -> None:
        ok, http_client, logs = self.run_job(make_job())
        self.assertTrue(ok)
        self.assert_claim_fields(http_client.calls_for("complete")[0]["body"], None, None)

        ok, http_client, logs = self.run_job(make_job(), fail_prompt=True)
        self.assertFalse(ok)
        self.assert_claim_fields(http_client.calls_for("fail")[0]["body"], None, None)

        heartbeat_event = threading.Event()
        with mock.patch.object(worker, "HEARTBEAT_INTERVAL_SEC", 0.01):
            ok, http_client, logs = self.run_job(
                make_job(),
                heartbeat_event=heartbeat_event,
                slow_prompt=True,
            )
        self.assertTrue(ok)
        heartbeats = http_client.calls_for("heartbeat")
        self.assertGreaterEqual(len(heartbeats), 1)
        for call in heartbeats:
            self.assert_claim_fields(call["body"], None, None)
        self.assert_claim_fields(http_client.calls_for("complete")[0]["body"], None, None)

    def test_partial_claim_fields_are_forwarded_individually(self) -> None:
        cases = [
            ({"claimToken": "", "attempt": 2}, None, 2),
            ({"claimToken": "only-token", "attempt": None}, "only-token", None),
            ({"claimToken": "   ", "attempt": 0}, None, None),
        ]
        for overrides, expected_token, expected_attempt in cases:
            with self.subTest(overrides=overrides):
                ok, http_client, _logs = self.run_job(make_job(**overrides))
                self.assertTrue(ok)
                completes = http_client.calls_for("complete")
                self.assertEqual(len(completes), 1)
                self.assert_claim_fields(completes[0]["body"], expected_token, expected_attempt)


if __name__ == "__main__":
    unittest.main()
