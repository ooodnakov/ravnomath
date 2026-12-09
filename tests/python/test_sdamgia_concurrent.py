"""Офлайн unit-тесты для конкурентного сбора СДАМ ГИА, порога --resume и 429 cooldown."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
LIB_SCRIPTS = REPO_ROOT / "scripts" / "library"
if str(LIB_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LIB_SCRIPTS))

import fetch


def _make_problem_html(pid: str, prompt: str, answer: str = "42", *, empty_body: bool = False) -> str:
    body_html = "" if empty_body else f'<div class="pbody" id="body{pid}"><p>{prompt}</p></div>'
    return f"""
    <div class="problem_container" id="problem_{pid}">
      <div class="prob_maindiv" id="maindiv{pid}">
        <div class="nobreak">
          <div><a href="/problem?id={pid}">{pid}</a></div>
          {body_html}
        </div>
        <div class="solution" id="sol{pid}"><p>Решение для {pid}.</p></div>
        <div class="answer">Ответ: {answer}</div>
      </div>
    </div>
    """


def _make_page_html(problems: list[tuple[str, str, str, bool]]) -> str:
    blocks = [
        _make_problem_html(pid, prompt, ans, empty_body=empty_body)
        for pid, prompt, ans, empty_body in problems
    ]
    return "<html><body>" + "\n".join(blocks) + "</body></html>"


def _make_fallback_html(pid: str, prompt: str, answer: str = "7") -> str:
    return f"""
    <html><body>
      <div class="prob_maindiv" id="maindiv{pid}">
        <div class="nobreak">
          <div class="pbody" id="body{pid}"><p>{prompt}</p></div>
        </div>
        <div class="solution"><p>Решение fallback {pid}.</p></div>
        <div class="answer">Ответ: {answer}</div>
      </div>
    </body></html>
    """


def _make_catalog_html(themes: list[tuple[str, str, list[tuple[str, str, int]]]]) -> str:
    chunks = ["<html><body>"]
    for t_num, t_name, items in themes:
        chunks.append('<div class="cat_category">')
        chunks.append(f'<b class="cat_name"><span class="pcat_num">{t_num}</span>. {t_name}</b>')
        chunks.append('<div class="cat_children">')
        for cid, cname, count in items:
            chunks.append(
                f'<div class="cat_category" data-id="{cid}">'
                f'<a class="cat_name" href="/test?filter=all&amp;category_id={cid}">{cname}</a>'
                f'<div class="cat_count">{count}</div>'
                f"</div>"
            )
        chunks.append("</div></div>")
    chunks.append("</body></html>")
    return "\n".join(chunks)


class MockHTTPResponse:
    def __init__(self, text: str = "", status_code: int = 200, headers: dict[str, str] | None = None):
        self.text = text
        self.content = text.encode("utf-8")
        self.status_code = status_code
        self.headers = headers or {}

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class ThreadSafeFakeFetcher:
    def __init__(self, routes: dict[str, str], delays: dict[str, float] | None = None):
        self.routes = routes
        self.delays = delays or {}
        self.calls: list[str] = []
        self._lock = threading.Lock()
        self.count = 0

    def get(self, url: str, *, binary: bool = False, **kwargs):
        delay = self.delays.get(url, 0.0)
        if delay > 0:
            time.sleep(delay)
        with self._lock:
            self.calls.append(url)
            self.count += 1
        if url not in self.routes:
            raise RuntimeError(f"404 in ThreadSafeFakeFetcher: {url}")
        val = self.routes[url]
        return val.encode("utf-8") if binary else val


class SdamgiaCategoryTargetTests(unittest.TestCase):
    def test_category_target_respects_item_count_and_per_category(self) -> None:
        self.assertEqual(fetch.sdamgia_category_target(42, 5), 5)
        self.assertEqual(fetch.sdamgia_category_target(42, 200), 42)
        self.assertEqual(fetch.sdamgia_category_target(3, 200), 3)
        self.assertEqual(fetch.sdamgia_category_target(10, 10), 10)
        self.assertEqual(fetch.sdamgia_category_target(0, 200), 200)
        self.assertEqual(fetch.sdamgia_category_target(0, 5), 5)


class SdamgiaResumeScalingTests(unittest.TestCase):
    def test_resume_scales_problems_from_2_to_6_without_duplicates(self) -> None:
        base = "https://math-oge.sdamgia.ru"
        catalog = _make_catalog_html(
            [
                (
                    "1",
                    "Алгебра",
                    [
                        ("101", "Большая подтема", 10),
                        ("102", "Маленькая подтема", 2),
                        ("103", "Подтема без счётчика", 0),
                    ],
                )
            ]
        )
        routes = {
            f"{base}/prob_catalog": catalog,
            # cat 101: 4 pages x 2 problems = 8 available (catalog says 10)
            f"{base}/test?filter=all&category_id=101&page=1": _make_page_html(
                [("1001", "Задача 1001", "1", False), ("1002", "Задача 1002", "2", False)]
            ),
            f"{base}/test?filter=all&category_id=101&page=2": _make_page_html(
                [("1003", "Задача 1003", "3", False), ("1004", "Задача 1004", "4", False)]
            ),
            f"{base}/test?filter=all&category_id=101&page=3": _make_page_html(
                [("1005", "Задача 1005", "5", False), ("1006", "Задача 1006", "6", False)]
            ),
            f"{base}/test?filter=all&category_id=101&page=4": _make_page_html(
                [("1007", "Задача 1007", "7", False), ("1008", "Задача 1008", "8", False)]
            ),
            # cat 102: only 2 problems total (matches catalog count=2)
            f"{base}/test?filter=all&category_id=102&page=1": _make_page_html(
                [("2001", "Задача 2001", "11", False), ("2002", "Задача 2002", "12", False)]
            ),
            # cat 103: count=0 in catalog, 3 pages of 2 problems + empty page 4
            f"{base}/test?filter=all&category_id=103&page=1": _make_page_html(
                [("3001", "Задача 3001", "21", False), ("3002", "Задача 3002", "22", False)]
            ),
            f"{base}/test?filter=all&category_id=103&page=2": _make_page_html(
                [("3003", "Задача 3003", "23", False), ("3004", "Задача 3004", "24", False)]
            ),
            f"{base}/test?filter=all&category_id=103&page=3": _make_page_html(
                [("3005", "Задача 3005", "25", False), ("3006", "Задача 3006", "26", False)]
            ),
            f"{base}/test?filter=all&category_id=103&page=4": "<html><body></body></html>",
        }

        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)

            # Шаг 1: первичная выгрузка --problems 2
            f1 = ThreadSafeFakeFetcher(routes)
            res1 = fetch.fetch_sdamgia_exam(f1, "oge", out_dir=lib_dir, per_category=2, resume=False)
            self.assertEqual(res1["added"], 6)
            self.assertEqual(res1["total"], 6)
            self.assertEqual(res1["skipped"], 0)

            # Шаг 2: масштабирование 2 -> 6 с --resume
            f2 = ThreadSafeFakeFetcher(routes)
            res2 = fetch.fetch_sdamgia_exam(f2, "oge", out_dir=lib_dir, per_category=6, resume=True)
            # cat 102 (count=2, existing=2) должна быть пропущена полностью без запросов
            self.assertEqual(res2["skipped"], 1)
            self.assertEqual(res2["added"], 8)
            self.assertEqual(res2["total"], 14)
            cat102_calls = [u for u in f2.calls if "category_id=102" in u]
            self.assertEqual(cat102_calls, [])
            # cat 101 дошла ровно до page=3 (не запрашивала page=4)
            cat101_calls = [u for u in f2.calls if "category_id=101" in u]
            self.assertEqual(
                cat101_calls,
                [
                    f"{base}/test?filter=all&category_id=101&page=1",
                    f"{base}/test?filter=all&category_id=101&page=2",
                    f"{base}/test?filter=all&category_id=101&page=3",
                ],
            )

            jsonl_path = lib_dir / "sdamgia" / "oge" / "problems.jsonl"
            rows = [json.loads(line) for line in jsonl_path.read_text(encoding="utf-8").splitlines() if line.strip()]
            pids = [r["problem_id"] for r in rows]
            self.assertEqual(len(pids), 14)
            self.assertEqual(len(set(pids)), 14)  # ни одного дубликата
            self.assertEqual(
                set(pids),
                {
                    "1001", "1002", "1003", "1004", "1005", "1006",
                    "2001", "2002",
                    "3001", "3002", "3003", "3004", "3005", "3006",
                },
            )

            # Шаг 3: повторный --resume --problems 6 должен пропустить все 3 подтемы
            f3 = ThreadSafeFakeFetcher(routes)
            res3 = fetch.fetch_sdamgia_exam(f3, "oge", out_dir=lib_dir, per_category=6, resume=True)
            self.assertEqual(res3["skipped"], 3)
            self.assertEqual(res3["added"], 0)
            self.assertEqual(res3["total"], 14)
            self.assertEqual([u for u in f3.calls if "/test?" in u], [])


class SdamgiaConcurrencyTests(unittest.TestCase):
    def _build_fixture(self, base: str) -> tuple[dict[str, str], dict[str, float]]:
        catalog = _make_catalog_html(
            [
                ("1", "Тема 1", [("11", "Подтема 11", 4), ("12", "Подтема 12", 4)]),
                ("2", "Тема 2", [("21", "Подтема 21", 4), ("22", "Подтема 22", 2)]),
                ("3", "Тема 3", [("31", "Подтема 31", 4), ("32", "Подтема 32", 4)]),
            ]
        )
        # Включаем общий problem_id "9000" в cat 11 и cat 21, а также fallback-задачу "1204" без .pbody
        routes = {
            f"{base}/prob_catalog": catalog,
            f"{base}/test?filter=all&category_id=11&page=1": _make_page_html(
                [("1101", "Условие 1101", "1", False), ("9000", "Общая задача 9000", "9", False)]
            ),
            f"{base}/test?filter=all&category_id=11&page=2": _make_page_html(
                [("1103", "Условие 1103", "3", False), ("1104", "Условие 1104", "4", False)]
            ),
            f"{base}/test?filter=all&category_id=12&page=1": _make_page_html(
                [("1201", "Условие 1201", "1", False), ("1202", "Условие 1202", "2", False)]
            ),
            f"{base}/test?filter=all&category_id=12&page=2": _make_page_html(
                [("1203", "Условие 1203", "3", False), ("1204", "", "", True)]
            ),
            f"{base}/problem?id=1204": _make_fallback_html("1204", "Fallback условие 1204", "124"),
            f"{base}/test?filter=all&category_id=21&page=1": _make_page_html(
                [("9000", "Общая задача 9000", "9", False), ("2102", "Условие 2102", "2", False)]
            ),
            f"{base}/test?filter=all&category_id=21&page=2": _make_page_html(
                [("2103", "Условие 2103", "3", False), ("2104", "Условие 2104", "4", False)]
            ),
            f"{base}/test?filter=all&category_id=22&page=1": _make_page_html(
                [("2201", "Условие 2201", "1", False), ("2202", "Условие 2202", "2", False)]
            ),
            f"{base}/test?filter=all&category_id=31&page=1": _make_page_html(
                [("3101", "Условие 3101", "1", False), ("3102", "Условие 3102", "2", False)]
            ),
            f"{base}/test?filter=all&category_id=31&page=2": _make_page_html(
                [("3103", "Условие 3103", "3", False), ("3104", "Условие 3104", "4", False)]
            ),
            f"{base}/test?filter=all&category_id=32&page=1": _make_page_html(
                [("3201", "Условие 3201", "1", False), ("3202", "Условие 3202", "2", False)]
            ),
            f"{base}/test?filter=all&category_id=32&page=2": _make_page_html(
                [("3203", "Условие 3203", "3", False), ("3204", "Условие 3204", "4", False)]
            ),
        }
        # Замедляем ранние подтемы, чтобы воркеры с concurrency=3 гарантированно завершались не по порядку
        delays = {
            f"{base}/test?filter=all&category_id=11&page=1": 0.04,
            f"{base}/test?filter=all&category_id=11&page=2": 0.03,
            f"{base}/test?filter=all&category_id=12&page=1": 0.02,
            f"{base}/test?filter=all&category_id=21&page=1": 0.0,
            f"{base}/test?filter=all&category_id=31&page=1": 0.0,
            f"{base}/test?filter=all&category_id=32&page=1": 0.0,
        }
        return routes, delays

    def test_concurrency_3_produces_deterministic_jsonl_matching_concurrency_1(self) -> None:
        base = "https://math5-vpr.sdamgia.ru"
        routes, delays = self._build_fixture(base)

        created_sessions: list[object] = []
        session_threads: dict[int, set[int]] = {}
        meta_lock = threading.Lock()

        def make_session():
            sess_obj = object()
            sid = id(sess_obj)

            class PerThreadMockSession:
                def get(self_inner, url: str, timeout: int = 45):
                    tid = threading.get_ident()
                    with meta_lock:
                        session_threads.setdefault(sid, set()).add(tid)
                    delay = delays.get(url, 0.0)
                    if delay > 0:
                        time.sleep(delay)
                    if url not in routes:
                        return MockHTTPResponse("", status_code=404)
                    return MockHTTPResponse(routes[url], status_code=200)

            with meta_lock:
                created_sessions.append(sess_obj)
            return PerThreadMockSession()

        with tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            fetcher_seq = fetch.Fetcher(delay=0.0, session_factory=make_session)
            res_seq = fetch.fetch_sdamgia_exam(
                fetcher_seq, "vpr5", out_dir=Path(tmp1), per_category=4, resume=False, concurrency=1
            )

            sessions_before_conc = len(created_sessions)
            fetcher_conc = fetch.Fetcher(delay=0.0, session_factory=make_session)
            res_conc = fetch.fetch_sdamgia_exam(
                fetcher_conc, "vpr5", out_dir=Path(tmp2), per_category=4, resume=False, concurrency=3
            )

            self.assertEqual(res_conc, res_seq)
            self.assertEqual(res_conc["total"], 21)  # 4+4+3(9000 dedup)+2+4+4
            self.assertEqual(res_conc["added"], 21)

            jsonl_seq = (Path(tmp1) / "sdamgia" / "vpr5" / "problems.jsonl").read_text(encoding="utf-8")
            jsonl_conc = (Path(tmp2) / "sdamgia" / "vpr5" / "problems.jsonl").read_text(encoding="utf-8")
            self.assertEqual(jsonl_conc, jsonl_seq)

            rows = [json.loads(line) for line in jsonl_conc.splitlines() if line.strip()]
            pids = [r["problem_id"] for r in rows]
            self.assertEqual(len(pids), len(set(pids)))
            # Общая задача 9000 принадлежит более ранней подтеме 11, как и в concurrency=1
            rec_9000 = next(r for r in rows if r["problem_id"] == "9000")
            self.assertEqual(rec_9000["category_id"], "11")
            # Fallback задача 1204 корректно подтянулась
            rec_1204 = next(r for r in rows if r["problem_id"] == "1204")
            self.assertEqual(rec_1204["answer"], "124")

            # У каждого потока-воркера своя thread-local сессия, ни одна сессия не делилась между потоками
            self.assertGreaterEqual(len(created_sessions) - sessions_before_conc, 2)
            for tids in session_threads.values():
                self.assertEqual(len(tids), 1)

    def test_concurrency_3_resume_scaling_matches_concurrency_1(self) -> None:
        base = "https://math5-vpr.sdamgia.ru"
        routes, delays = self._build_fixture(base)

        with tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            # Последовательный прогон 2 -> 4
            fetch.fetch_sdamgia_exam(
                ThreadSafeFakeFetcher(routes), "vpr5", out_dir=Path(tmp1), per_category=2, resume=False, concurrency=1
            )
            res1 = fetch.fetch_sdamgia_exam(
                ThreadSafeFakeFetcher(routes), "vpr5", out_dir=Path(tmp1), per_category=4, resume=True, concurrency=1
            )

            # Конкурентный прогон 2 -> 4
            fetch.fetch_sdamgia_exam(
                ThreadSafeFakeFetcher(routes, delays), "vpr5", out_dir=Path(tmp2), per_category=2, resume=False, concurrency=3
            )
            res2 = fetch.fetch_sdamgia_exam(
                ThreadSafeFakeFetcher(routes, delays), "vpr5", out_dir=Path(tmp2), per_category=4, resume=True, concurrency=3
            )

            self.assertEqual(res2, res1)
            self.assertEqual(res2["skipped"], 1)  # cat 22 (count=2) пропущена
            rows1 = [
                json.loads(line)
                for line in (Path(tmp1) / "sdamgia" / "vpr5" / "problems.jsonl").read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            rows2 = [
                json.loads(line)
                for line in (Path(tmp2) / "sdamgia" / "vpr5" / "problems.jsonl").read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            self.assertEqual(rows2, rows1)


class Fetcher429BackoffTests(unittest.TestCase):
    def test_429_retry_escalates_respects_retry_after_and_resets_on_success(self) -> None:
        now = [100.0]
        sleeps: list[float] = []

        def fake_clock() -> float:
            return now[0]

        def fake_sleep(sec: float) -> None:
            sleeps.append(sec)
            now[0] += sec

        responses = [
            MockHTTPResponse("rate limited 1", status_code=429),
            MockHTTPResponse("rate limited 2", status_code=429, headers={"Retry-After": "12"}),
            MockHTTPResponse("ok-body", status_code=200),
            MockHTTPResponse("rate limited 3", status_code=429),
            MockHTTPResponse("ok-body-2", status_code=200),
        ]

        class SequenceSession:
            def get(self, url: str, timeout: int = 45):
                return responses.pop(0)

        fetcher = fetch.Fetcher(
            delay=0.0,
            backoff_429=5.0,
            max_backoff_429=30.0,
            session_factory=SequenceSession,
            clock=fake_clock,
            sleep_fn=fake_sleep,
        )

        body1 = fetcher.get("https://example.test/p1", tries=4)
        self.assertEqual(body1, "ok-body")
        # 1-й 429: 5.0с, 2-й 429: max(2*5.0=10.0, Retry-After=12.0) = 12.0с
        self.assertEqual(sleeps, [5.0, 12.0])

        # После 200 счётчик _consecutive_429 сброшен -> следующий 429 снова ждёт базовые 5.0с
        body2 = fetcher.get("https://example.test/p2", tries=3)
        self.assertEqual(body2, "ok-body-2")
        self.assertEqual(sleeps, [5.0, 12.0, 5.0])

    def test_429_exhaustion_raises_clear_error(self) -> None:
        class Always429Session:
            def get(self, url: str, timeout: int = 45):
                return MockHTTPResponse("too many", status_code=429)

        now = [0.0]
        fetcher = fetch.Fetcher(
            delay=0.0,
            backoff_429=1.0,
            session_factory=Always429Session,
            clock=lambda: now[0],
            sleep_fn=lambda s: now.__setitem__(0, now[0] + s),
        )
        with self.assertRaises(RuntimeError) as ctx:
            fetcher.get("https://example.test/fail", tries=3)
        self.assertIn("429", str(ctx.exception))

    def test_shared_429_cooldown_pauses_all_concurrent_workers(self) -> None:
        lock = threading.Lock()
        first_429_done = threading.Event()
        hit_429_at: list[float] = []
        call_times: dict[str, list[float]] = {}
        url_a_attempts = [0]

        def make_session():
            class SharedCooldownSession:
                def get(self, url: str, timeout: int = 45):
                    ts = time.monotonic()
                    with lock:
                        call_times.setdefault(url, []).append(ts)
                        if url.endswith("/a") and url_a_attempts[0] == 0:
                            url_a_attempts[0] += 1
                            hit_429_at.append(ts)
                            first_429_done.set()
                            return MockHTTPResponse("limit", status_code=429)
                    return MockHTTPResponse(f"ok:{url}", status_code=200)

            return SharedCooldownSession()

        cooldown = 0.18
        fetcher = fetch.Fetcher(delay=0.0, backoff_429=cooldown, session_factory=make_session)

        def worker_a() -> str:
            return fetcher.get("https://example.test/a", tries=3)

        def worker_other(path: str) -> str:
            # Ждём, пока worker_a получит 429 и выставит общий cooldown
            first_429_done.wait(timeout=2.0)
            time.sleep(0.03)
            return fetcher.get(f"https://example.test/{path}", tries=3)

        with ThreadPoolExecutor(max_workers=3) as pool:
            fa = pool.submit(worker_a)
            fb = pool.submit(worker_other, "b")
            fc = pool.submit(worker_other, "c")
            self.assertEqual(fa.result(), "ok:https://example.test/a")
            self.assertEqual(fb.result(), "ok:https://example.test/b")
            self.assertEqual(fc.result(), "ok:https://example.test/c")

        self.assertEqual(len(hit_429_at), 1)
        t429 = hit_429_at[0]
        # Повторный запрос worker_a и запросы worker_b/worker_c не должны уйти раньше окончания общего cooldown
        self.assertGreaterEqual(len(call_times["https://example.test/a"]), 2)
        self.assertGreaterEqual(call_times["https://example.test/a"][1] - t429, cooldown - 0.03)
        self.assertGreaterEqual(call_times["https://example.test/b"][0] - t429, cooldown - 0.03)
        self.assertGreaterEqual(call_times["https://example.test/c"][0] - t429, cooldown - 0.03)


if __name__ == "__main__":
    unittest.main()
