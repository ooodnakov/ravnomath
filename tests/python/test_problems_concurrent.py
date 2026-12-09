"""Офлайн unit-тесты для многопоточного fetch_problems и потокобезопасного Fetcher."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import time
import unittest
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
LIB_SCRIPTS = REPO_ROOT / "scripts" / "library"
if str(LIB_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LIB_SCRIPTS))

import extra_sources

EXPECTED_JSONL_KEYS = {
    "source",
    "problem_id",
    "url",
    "section",
    "topics",
    "grades",
    "difficulty_raw",
    "prompt",
    "hint",
    "solution",
    "answer",
    "has_figure",
}


def make_detail_html(
    pid: str,
    *,
    grades: str = "7, 8",
    difficulty: str = "3",
    topic: str = "Тестовая тема",
    has_figure: bool = False,
) -> str:
    fig = '<img src="show_document.php?id=999" />' if has_figure else ""
    return f"""
    <html><body>
      <div>Темы: [{topic}] Сложность: {difficulty} Классы: {grades}</div>
      <h3>Условие</h3>
      <p>Условие задачи {pid}: найдите $x + {pid}$.</p>
      {fig}
      <h3>Подсказка</h3>
      <p>Подсказка к {pid}.</p>
      <h3>Решение</h3>
      <p>Решение задачи {pid}.</p>
      <h3>Ответ</h3>
      <p>${pid}$</p>
    </body></html>
    """


def make_list_html(pids: list[str]) -> str:
    return "".join(
        f'<a href="view_problem_details_new.php?id={pid}">Задача {pid}</a>'
        for pid in pids
    )


class FakeResponse:
    def __init__(
        self,
        body: bytes | str,
        status_code: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.content = body if isinstance(body, bytes) else body.encode("utf-8")
        self.status_code = status_code
        self.headers = {"content-type": "text/html; charset=utf-8"}
        if headers:
            self.headers.update(headers)
        self.url = ""

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class ThreadSafeFakeFetcher:
    """Потокобезопасный фейковый Fetcher с замером параллельности."""

    def __init__(
        self,
        get_routes: dict[str, str | Exception],
        post_routes: dict[str, str],
        *,
        detail_delay: float = 0.0,
    ) -> None:
        self.get_routes = get_routes
        self.post_routes = post_routes
        self.detail_delay = detail_delay
        self._lock = threading.Lock()
        self.calls: list[tuple[str, str]] = []
        self.count = 0
        self.active_detail = 0
        self.max_active_detail = 0

    def get(self, url: str, **kwargs) -> str:
        is_detail = "view_problem_details_new.php" in url
        with self._lock:
            self.calls.append(("GET", url))
            self.count += 1
            if is_detail:
                self.active_detail += 1
                if self.active_detail > self.max_active_detail:
                    self.max_active_detail = self.active_detail
        try:
            if is_detail and self.detail_delay > 0:
                time.sleep(self.detail_delay)
            if url not in self.get_routes:
                raise RuntimeError(f"404 in ThreadSafeFakeFetcher: {url}")
            val = self.get_routes[url]
            if isinstance(val, Exception):
                raise val
            return val
        finally:
            if is_detail:
                with self._lock:
                    self.active_detail -= 1

    def request(self, url: str, *, method: str = "GET", data=None, **kwargs) -> FakeResponse:
        with self._lock:
            self.calls.append((method, url))
            self.count += 1
        table = self.post_routes if method.upper() == "POST" else self.get_routes
        if url not in table:
            raise RuntimeError(f"404 in ThreadSafeFakeFetcher ({method}): {url}")
        val = table[url]
        if isinstance(val, Exception):
            raise val
        return FakeResponse(val)


class ProblemsConcurrentTests(unittest.TestCase):
    def test_concurrent_fetch_balanced_deduplicated_and_fault_tolerant(self) -> None:
        sections = [
            ("10", "Алгебра"),
            ("20", "Геометрия"),
            ("30", "Комбинаторика"),
            ("40", "Логика"),
        ]
        catalog_html = "".join(
            f'<a href="view_by_subject_new.php?parent={pid}">{name}</a>'
            for pid, name in sections
        )

        # Общие дубликаты 9001 и 9002 встречаются сразу в нескольких разделах,
        # 9901 вызывает сетевую ошибку, 9902 отдаёт пустое условие.
        section_pages = {
            "10": ["9001", "9901", "1001", "1002", "1003", "1004", "1005", "1006", "1007"],
            "20": ["9002", "9902", "2001", "2002", "2003", "2004", "2005", "2006", "2007"],
            "30": ["9001", "3001", "3002", "3003", "3004", "3005", "3006", "3007"],
            "40": ["9002", "4001", "4002", "4003", "4004", "4005", "4006", "4007"],
        }

        post_routes: dict[str, str] = {}
        get_routes: dict[str, str | Exception] = {
            extra_sources.PROBLEMS_CATALOG: catalog_html,
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=9901": RuntimeError("timeout"),
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=9902": "<html><body><h3>Ответ</h3><p>5</p></body></html>",
        }
        for parent, pids in section_pages.items():
            post_routes[f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent={parent}&start=0"] = make_list_html(pids)
            post_routes[f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent={parent}&start=20"] = ""
            for pid in pids:
                if pid in ("9901", "9902"):
                    continue
                url = f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id={pid}"
                if url not in get_routes:
                    get_routes[url] = make_detail_html(
                        pid,
                        grades="8, 9" if parent in ("10", "20") else "6, 7",
                        has_figure=(parent == "20"),
                    )

        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)
            fake = ThreadSafeFakeFetcher(get_routes, post_routes, detail_delay=0.015)
            res = extra_sources.fetch_problems(
                fake,
                limit=24,
                lib_dir=lib_dir,
                per_section=6,
                resume=False,
                concurrency=4,
            )

            self.assertEqual(res["total"], 24)
            self.assertEqual(res["added"], 24)
            # Реальная параллельность > 1 воркера при concurrency=4
            self.assertGreaterEqual(fake.max_active_detail, 2)

            jsonl_path = lib_dir / "00-programma-i-karta-tem" / "problems-ru" / "problems.jsonl"
            rows = [
                json.loads(line)
                for line in jsonl_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            self.assertEqual(len(rows), 24)

            # Потокобезопасная дедупликация: ни один problem_id не записан и не запрошен дважды
            ids = [r["problem_id"] for r in rows]
            self.assertEqual(len(set(ids)), 24)
            detail_calls = [u for m, u in fake.calls if m == "GET" and "view_problem_details_new.php" in u]
            self.assertEqual(max(Counter(detail_calls).values()), 1)

            # Баланс по разделам: ровно по 6 задач на каждый из 4 разделов
            sec_counts = Counter(r["section"] for r in rows)
            self.assertEqual(
                sec_counts,
                {"Алгебра": 6, "Геометрия": 6, "Комбинаторика": 6, "Логика": 6},
            )

            # Точная схема JSONL и непустые условия
            for rec in rows:
                self.assertEqual(set(rec.keys()), EXPECTED_JSONL_KEYS)
                self.assertEqual(rec["source"], "problems_ru")
                self.assertTrue(rec["prompt"].strip())
                self.assertIsInstance(rec["topics"], list)
                self.assertIsInstance(rec["grades"], list)
                self.assertIsInstance(rec["has_figure"], bool)

            # Проверка пересобранных Markdown-файлов
            base = lib_dir / "00-programma-i-karta-tem" / "problems-ru"
            klassy_md = (base / "00-klassy.md").read_text(encoding="utf-8")
            self.assertIn("Всего карточек в JSONL: 24.", klassy_md)
            for _, sec_name in sections:
                md_path = base / f"{extra_sources.slug(sec_name)}.md"
                self.assertTrue(md_path.exists())
                self.assertIn("Сохранено задач: 6.", md_path.read_text(encoding="utf-8"))

    def test_resume_skips_existing_and_paginates_start_20_40(self) -> None:
        sections = [("88", "Алгебра"), ("193", "Геометрия")]
        catalog_html = "".join(
            f'<a href="view_by_subject_new.php?parent={pid}">{name}</a>'
            for pid, name in sections
        )

        # По 3 полных страницы (start=0, 20, 40) по 20 задач в каждом разделе (всего 120 уникальных задач)
        post_routes: dict[str, str] = {}
        get_routes: dict[str, str | Exception] = {extra_sources.PROBLEMS_CATALOG: catalog_html}
        for sec_idx, (parent, _) in enumerate(sections, start=1):
            base_num = sec_idx * 1000
            for page_idx, start in enumerate((0, 20, 40)):
                page_pids = [str(base_num + start + i + 1) for i in range(20)]
                post_routes[f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent={parent}&start={start}"] = (
                    make_list_html(page_pids)
                )
                for pid in page_pids:
                    get_routes[f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id={pid}"] = (
                        make_detail_html(pid, grades="7, 8", difficulty="2")
                    )
            post_routes[f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent={parent}&start=60"] = ""

        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)
            # Фаза 1: выгружаем 40 задач (по 20 из start=0 каждого раздела)
            fake1 = ThreadSafeFakeFetcher(get_routes, post_routes, detail_delay=0.002)
            res1 = extra_sources.fetch_problems(
                fake1,
                limit=40,
                lib_dir=lib_dir,
                per_section=50,
                resume=False,
                concurrency=4,
            )
            self.assertEqual(res1, {"added": 40, "total": 40})

            jsonl_path = lib_dir / "00-programma-i-karta-tem" / "problems-ru" / "problems.jsonl"
            phase1_rows = [
                json.loads(line)
                for line in jsonl_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            phase1_ids = {r["problem_id"] for r in phase1_rows}
            self.assertEqual(len(phase1_ids), 40)

            # Имитируем оборванную строку после сбоя: --resume должен безопасно её отбросить
            with jsonl_path.open("a", encoding="utf-8") as fp:
                fp.write('{"problem_id": "corrupted_partial')

            # Фаза 2: --resume до 90 задач должен пропустить 40 существующих и пройти start=20 и start=40
            fake2 = ThreadSafeFakeFetcher(get_routes, post_routes, detail_delay=0.002)
            res2 = extra_sources.fetch_problems(
                fake2,
                limit=90,
                lib_dir=lib_dir,
                per_section=50,
                resume=True,
                concurrency=4,
            )
            self.assertEqual(res2, {"added": 50, "total": 90})

            # Ни одна из 40 ранее скачанных задач не должна запрашиваться повторно
            detail_gets_phase2 = [
                u for m, u in fake2.calls if m == "GET" and "view_problem_details_new.php" in u
            ]
            self.assertEqual(len(detail_gets_phase2), 50)
            for existing_id in phase1_ids:
                self.assertNotIn(
                    f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id={existing_id}",
                    detail_gets_phase2,
                )

            # Проверяем, что пагинация прошла через start=0, start=20 и start=40 для обоих разделов
            post_urls = {u for m, u in fake2.calls if m == "POST"}
            for parent, _ in sections:
                for start in (0, 20, 40):
                    self.assertIn(
                        f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent={parent}&start={start}",
                        post_urls,
                    )

            # Итоговый JSONL валиден, без дублей, сбалансирован 45/45 и с точной схемой
            final_rows = [
                json.loads(line)
                for line in jsonl_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            self.assertEqual(len(final_rows), 90)
            self.assertEqual(len({r["problem_id"] for r in final_rows}), 90)
            self.assertEqual(Counter(r["section"] for r in final_rows), {"Алгебра": 45, "Геометрия": 45})
            for rec in final_rows:
                self.assertEqual(set(rec.keys()), EXPECTED_JSONL_KEYS)

    def test_fetcher_thread_local_sessions_and_shared_429_cooldown(self) -> None:
        created_sessions: list[object] = []
        session_by_thread: dict[int, int] = {}
        seen_lock = threading.Lock()
        call_counter = {"n": 0}
        sleeps: list[float] = []

        class MockSession:
            def __init__(self) -> None:
                self.headers: dict[str, str] = {}
                self.closed = False
                with seen_lock:
                    created_sessions.append(self)

            def request(self, method: str, url: str, **kwargs) -> FakeResponse:
                tid = threading.get_ident()
                with seen_lock:
                    prev = session_by_thread.get(tid)
                    if prev is not None:
                        assert prev == id(self), "thread switched Session instance"
                    session_by_thread[tid] = id(self)
                    call_counter["n"] += 1
                    idx = call_counter["n"]
                if "trigger-429" in url and idx == 1:
                    return FakeResponse("rate limited", status_code=429, headers={"Retry-After": "25"})
                if "trigger-503" in url and idx == 1:
                    return FakeResponse("service unavailable", status_code=503)
                return FakeResponse("ok", status_code=200)

            def close(self) -> None:
                self.closed = True

        def fake_sleep(sec: float) -> None:
            with seen_lock:
                sleeps.append(sec)

        with mock.patch.object(extra_sources.requests, "Session", MockSession), mock.patch.object(
            extra_sources.time, "sleep", side_effect=fake_sleep
        ):
            fetcher = extra_sources.Fetcher(delay=0.25)
            try:
                # 1) Проверяем отдельные Session для каждого рабочего потока
                barrier = threading.Barrier(4)

                def hit(i: int) -> str:
                    barrier.wait(timeout=5)
                    r = fetcher.request(f"https://problems.ru/item/{i}")
                    return extra_sources.decode(r)

                with ThreadPoolExecutor(max_workers=4) as pool:
                    results = list(pool.map(hit, range(4)))
                self.assertEqual(results, ["ok"] * 4)
                # 4 рабочих потока имеют 4 разных Session-инстанса
                self.assertEqual(len(set(session_by_thread.values())), 4)

                # 2) Проверяем общий 429 cooldown между потоками
                call_counter["n"] = 0
                sleeps.clear()
                resp = fetcher.request("https://problems.ru/trigger-429", tries=2, pause=False)
                self.assertEqual(resp.status_code, 200)
                self.assertTrue(any(s >= 20.0 for s in sleeps), f"expected 429 cooldown sleep, got {sleeps}")

                # Другой поток также обязан дождаться активного cooldown
                sleeps.clear()
                fetcher._set_cooldown(15.0)
                with ThreadPoolExecutor(max_workers=1) as pool:
                    fut = pool.submit(fetcher.request, "https://problems.ru/after-429", pause=False)
                    self.assertEqual(fut.result().status_code, 200)
                self.assertTrue(any(s >= 10.0 for s in sleeps), f"worker did not respect shared cooldown: {sleeps}")

                # 3) Проверяем ретрай при временном 503
                call_counter["n"] = 0
                fetcher._cooldown_until = 0.0
                resp503 = fetcher.request("https://problems.ru/trigger-503", tries=3, pause=False)
                self.assertEqual(resp503.status_code, 200)
            finally:
                fetcher.close()

            self.assertTrue(all(getattr(s, "closed", False) for s in created_sessions))

    def test_cli_parses_and_forwards_concurrency(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            argv = [
                "extra_sources.py",
                "--library-dir",
                tmp,
                "--sources",
                "problems",
                "--limit",
                "3000",
                "--per-section",
                "500",
                "--concurrency",
                "4",
                "--delay",
                "0.25",
                "--resume",
            ]
            with mock.patch.object(sys, "argv", argv), mock.patch.object(
                extra_sources, "fetch_problems", return_value={"added": 0, "total": 0}
            ) as mock_fetch:
                extra_sources.main()

            mock_fetch.assert_called_once()
            args, kwargs = mock_fetch.call_args
            self.assertEqual(args[1], 3000)
            self.assertEqual(kwargs["per_section"], 500)
            self.assertEqual(kwargs["concurrency"], 4)
            self.assertTrue(kwargs["resume"])
            self.assertEqual(kwargs["lib_dir"], Path(tmp).resolve())


if __name__ == "__main__":
    unittest.main()
