"""Офлайн unit-тесты для zero-GPU скраперов (fetch.py, extra_sources.py, docx_omml.py, build_index.py)."""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

try:
    import pymupdf as fitz
except ImportError:
    import fitz
from lxml import etree

REPO_ROOT = Path(__file__).resolve().parents[2]
LIB_SCRIPTS = REPO_ROOT / "scripts" / "library"
if str(LIB_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LIB_SCRIPTS))

import build_index
import docx_omml
import extra_sources
import fetch


class FakeResponse:
    def __init__(self, body: bytes | str, status_code: int = 200, content_type: str = "text/html; charset=utf-8"):
        self.content = body if isinstance(body, bytes) else body.encode("utf-8")
        self.status_code = status_code
        self.headers = {"content-type": content_type}
        self.url = ""

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class FakeFetcher:
    def __init__(self, routes: dict[str, str | bytes], post_routes: dict[str, str] | None = None):
        self.routes = routes
        self.post_routes = post_routes or {}
        self.calls: list[tuple[str, str]] = []
        self.count = 0

    def get(self, url: str, *, binary: bool = False, **kwargs):
        self.calls.append(("GET", url))
        self.count += 1
        if url not in self.routes:
            raise RuntimeError(f"404 in FakeFetcher: {url}")
        val = self.routes[url]
        if binary:
            return val if isinstance(val, bytes) else val.encode("utf-8")
        return val.decode("utf-8") if isinstance(val, bytes) else val

    def get_bytes(self, url: str, **kwargs) -> tuple[bytes, str]:
        data = self.get(url, binary=True)
        return data, "application/octet-stream"

    def request(self, url: str, *, method: str = "GET", data=None, **kwargs) -> FakeResponse:
        self.calls.append((method, url))
        self.count += 1
        table = self.post_routes if method.upper() == "POST" else self.routes
        if url not in table:
            raise RuntimeError(f"404 in FakeFetcher ({method}): {url}")
        return FakeResponse(table[url])


def make_docx_bytes(body_xml: str) -> bytes:
    doc_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <w:body>
    {body_xml}
  </w:body>
</w:document>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))
    return buf.getvalue()


def make_pdf_bytes(text: str) -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


class ResolveLibraryDirTests(unittest.TestCase):
    def test_cli_env_and_default_priority(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cli_path = Path(tmp) / "cli-lib"
            env_path = Path(tmp) / "env-lib"
            with mock.patch.dict(os.environ, {"ANYMATH_LIBRARY_DIR": str(env_path)}, clear=False):
                self.assertEqual(fetch.resolve_library_dir(str(cli_path)), cli_path.resolve())
                self.assertEqual(fetch.resolve_library_dir(None), env_path.resolve())
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("ANYMATH_LIBRARY_DIR", None)
                self.assertEqual(fetch.resolve_library_dir(None), fetch.ROOT / "library")


class SdamgiaTests(unittest.TestCase):
    CATALOG_HTML = """
    <html><body>
      <div class="cat_category">
        <b class="cat_name"><span class="pcat_num">6</span>. Числа и вычисления</b>
        <div class="cat_children">
          <div class="cat_category" data-id="135">
            <a class="cat_name" href="/test?filter=all&amp;category_id=135">Обыкновенные дроби</a>
            <div class="cat_count">42</div>
          </div>
        </div>
      </div>
      <div class="cat_category">
        <b class="cat_name">Задания Д1. Анализ диаграмм и таблиц</b>
        <div class="cat_children">
          <div class="cat_category" data-id="4">
            <a class="cat_name" href="/test?filter=all&amp;category_id=4">Диаграммы</a>
            <div class="cat_count">10</div>
          </div>
        </div>
      </div>
    </body></html>
    """

    PAGE1_HTML = """
    <html><body>
      <div class="problem_container" id="problem_408182">
        <div class="prob_maindiv" id="maindiv408182">
          <div class="nobreak">
            <div><a href="/problem?id=408182">408182</a><img class="briefcase" src="/img/briefcase--plus.png"/></div>
            <div class="pbody" id="body408182">
              <p>Най\u00adди\u00adте зна\u00adче\u00adние вы\u00adра\u00adже\u00adния
                <img class="tex" src="https://ege.sdamgia.ru/formula/svg/ab/abcdef01.svg"
                     alt="дробь: чис\u00adли\u00adтель: 3, зна\u00adме\u00adна\u00adтель: 4 конец дроби плюс 0,25"/>.</p>
            </div>
          </div>
          <div class="solution" id="sol408182">
            <p>Решение. Выполним сложение: 0,75 + 0,25 = 1.</p>
          </div>
          <div class="answer">Ответ: 1</div>
          <div class="prob_crits"><div class="pbody">Критерии оценивания: 2 балла</div></div>
        </div>
      </div>
      <div class="problem_container" id="problem_408183">
        <div class="prob_maindiv" id="maindiv408183">
          <div class="nobreak">
            <div><a href="/problem?id=408183">408183</a></div>
            <div class="probtext"><p>Полина едет по деревне. <img src="/get_file?id=43115"/></p></div>
            <div class="pbody" id="body408183"><p>Определите цифры на плане.</p></div>
          </div>
          <div class="solution" id="sol408183"><p>Решение. По схеме получаем 213. Ответ: 213.</p></div>
        </div>
        <div class="prob_maindiv" id="submaindiv999999">
          <div class="nobreak"><div class="pbody">Подзадача 2 из 5</div></div>
        </div>
      </div>
    </body></html>
    """

    PAGE2_HTML = """
    <html><body>
      <div class="problem_container" id="problem_408184">
        <div class="prob_maindiv" id="maindiv408184">
          <div class="nobreak">
            <div><a href="/problem?id=408184">408184</a></div>
            <div class="pbody" id="body408184"><p>Вычислите 10<sup>2</sup> + 5.</p></div>
          </div>
          <div class="solution" id="sol408184"><p>Решение. 100 + 5 = 105.</p></div>
          <div class="answer">Ответ: 105</div>
        </div>
      </div>
      <div class="problem_container" id="problem_408185">
        <div class="prob_maindiv" id="maindiv408185">
          <div class="nobreak"><div><a href="/problem?id=408185">408185</a></div></div>
        </div>
      </div>
    </body></html>
    """

    FALLBACK_408185_HTML = """
    <html><body>
      <div class="prob_maindiv" id="maindiv408185">
        <div class="nobreak">
          <div class="pbody" id="body408185"><p>Решите уравнение 2x = 14.</p></div>
        </div>
        <div class="solution"><p>Решение. x = 7.</p></div>
        <div class="answer">Ответ: 7</div>
      </div>
    </body></html>
    """

    def test_all_seven_exams_configured(self) -> None:
        self.assertEqual(
            set(fetch.SDAMGIA_EXAMS.keys()),
            {"vpr5", "vpr6", "vpr7", "vpr8", "oge", "ege", "egeb"},
        )
        self.assertEqual(fetch.SDAMGIA_EXAMS["vpr5"]["grade"], 5)
        self.assertEqual(fetch.SDAMGIA_EXAMS["vpr7"]["subject"], "Алгебра")
        self.assertEqual(fetch.SDAMGIA_EXAMS["oge"]["grade"], 9)
        self.assertEqual(fetch.SDAMGIA_EXAMS["ege"]["base_url"], "https://math-ege.sdamgia.ru")
        self.assertEqual(fetch.parse_exams_arg("vpr5,oge"), ["vpr5", "oge"])
        self.assertEqual(len(fetch.parse_exams_arg("all")), 7)

    def test_catalog_parses_regular_and_extra_d_themes(self) -> None:
        themes = fetch.parse_sdamgia_catalog(self.CATALOG_HTML, "https://math-oge.sdamgia.ru")
        self.assertEqual(len(themes), 2)
        self.assertEqual(themes[0]["num"], "6")
        self.assertEqual(themes[0]["name"], "Числа и вычисления")
        self.assertEqual(themes[0]["items"][0]["id"], "135")
        self.assertEqual(themes[1]["num"], "Д1")
        self.assertEqual(themes[1]["items"][0]["id"], "4")

    def test_parse_test_page_formulas_figures_and_schema(self) -> None:
        records = fetch.parse_sdamgia_test_page(
            self.PAGE1_HTML,
            base_url="https://math-oge.sdamgia.ru",
            exam="oge",
            grade=9,
            subject="Подготовка к ОГЭ",
            theme_num="6",
            theme_name="Числа и вычисления",
            category_id="135",
            category_name="Обыкновенные дроби",
            skip_formula_svg=True,
        )
        self.assertEqual(len(records), 2)

        r1 = records[0]
        self.assertEqual(r1["problem_id"], "408182")
        self.assertEqual(r1["url"], "https://math-oge.sdamgia.ru/problem?id=408182")
        self.assertIn("[[tex: дробь: числитель: 3, знаменатель: 4 конец дроби плюс 0,25]]", r1["prompt"])
        self.assertNotIn("\u00ad", r1["prompt"])
        self.assertNotIn("Критерии оценивания", r1["prompt"])
        self.assertEqual(r1["answer"], "1")
        self.assertFalse(r1["has_figure"])
        self.assertEqual(r1["figure_urls"], [])
        self.assertEqual(len(r1["formula_alts"]), 1)

        r2 = records[1]
        self.assertEqual(r2["problem_id"], "408183")
        self.assertTrue(r2["has_figure"])
        self.assertEqual(r2["figure_urls"], ["https://math-oge.sdamgia.ru/get_file?id=43115"])
        self.assertIn("Полина едет по деревне.", r2["prompt"])
        self.assertIn("Определите цифры на плане.", r2["prompt"])
        self.assertNotIn("Подзадача 2 из 5", r2["prompt"])
        # Fallback ответ из решения, когда нет .answer
        self.assertEqual(r2["answer"], "213")

    def test_pagination_fallback_and_resume(self) -> None:
        base = "https://math-oge.sdamgia.ru"
        single_cat_catalog = """
        <div class="cat_category">
          <b class="cat_name"><span class="pcat_num">6</span>. Числа</b>
          <div class="cat_children">
            <div class="cat_category" data-id="135">
              <a class="cat_name" href="/test?filter=all&amp;category_id=135">Дроби</a>
              <div class="cat_count">10</div>
            </div>
          </div>
        </div>
        """
        routes = {
            f"{base}/prob_catalog": single_cat_catalog,
            f"{base}/test?filter=all&category_id=135&page=1": self.PAGE1_HTML,
            f"{base}/test?filter=all&category_id=135&page=2": self.PAGE2_HTML,
            f"{base}/problem?id=408185": self.FALLBACK_408185_HTML,
        }
        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)
            fake = FakeFetcher(routes)
            res = fetch.fetch_sdamgia_exam(
                fake, "oge", out_dir=lib_dir, per_category=4, skip_formula_svg=True, resume=False
            )
            self.assertEqual(res["total"], 4)
            self.assertEqual(res["added"], 4)
            # Должен был сходить в fallback только для 408185 (у которого не было .pbody)
            fallback_calls = [u for _, u in fake.calls if "/problem?id=" in u]
            self.assertEqual(fallback_calls, [f"{base}/problem?id=408185"])

            jsonl_path = lib_dir / "sdamgia" / "oge" / "problems.jsonl"
            lines = [json.loads(line) for line in jsonl_path.read_text(encoding="utf-8").splitlines() if line.strip()]
            self.assertEqual([x["problem_id"] for x in lines], ["408182", "408183", "408184", "408185"])
            self.assertIn("10^2", lines[2]["prompt"])
            self.assertEqual(lines[3]["answer"], "7")

            expected_keys = {
                "source", "exam", "grade", "subject", "problem_id", "url",
                "theme_num", "theme_name", "category_id", "category_name",
                "prompt", "solution", "answer", "has_figure", "figure_urls", "formula_alts",
            }
            for obj in lines:
                self.assertEqual(set(obj.keys()), expected_keys)

            # Повторный запуск с --resume и повреждённой последней строкой не должен делать лишних запросов к test-страницам
            with jsonl_path.open("a", encoding="utf-8") as fp:
                fp.write('{"broken": ')
            fake2 = FakeFetcher(routes)
            res2 = fetch.fetch_sdamgia_exam(
                fake2, "oge", out_dir=lib_dir, per_category=4, skip_formula_svg=True, resume=True
            )
            self.assertEqual(res2["added"], 0)
            self.assertEqual(res2["total"], 4)
            self.assertEqual(len([u for _, u in fake2.calls if "/test?" in u]), 0)


class ProblemsRuTests(unittest.TestCase):
    DETAIL_MATHJAX_HTML = """
    <html><body>
      <div>Темы: [Алгебра / Уравнения] [Квадратные уравнения] Сложность: 3+ Классы: 8, 9</div>
      <h3>Условие</h3>
      <p>Решите уравнение $x^2 - 5x + 6 = 0$ и найдите \\(x_1 + x_2\\).</p>
      <img src="/images/icon_info.gif" />
      <h3>Подсказка</h3>
      <p>Примените теорему Виета.</p>
      <h3>Решение</h3>
      <p>Корни равны $2$ и $3$, их сумма равна $5$.</p>
      <h3>Ответ</h3>
      <p>$5$</p>
    </body></html>
    """

    DETAIL_FIGURE_HTML = """
    <html><body>
      <div>Тема: [Геометрия] Сложность: ? Классы: 7</div>
      <h3>Условие</h3>
      <p>Найдите площадь фигуры на рисунке.</p>
      <img src="show_document.php?id=1554093" />
      <h3>Указание</h3>
      <p>Разбейте на треугольники.</p>
      <h3>Решение</h3>
      <p>Площадь равна <sup>1</sup>/<sub>256</sub>.</p>
      <h3>Ответ</h3>
      <p><sup>1</sup>/<sub>256</sub></p>
    </body></html>
    """

    def test_parse_detail_preserves_mathjax_and_detects_figures(self) -> None:
        r1 = extra_sources.parse_problems_detail_html(
            self.DETAIL_MATHJAX_HTML, "87944", section="Алгебра и арифметика"
        )
        assert r1 is not None
        self.assertEqual(r1["source"], "problems_ru")
        self.assertEqual(r1["problem_id"], "87944")
        self.assertEqual(r1["grades"], [8, 9])
        self.assertEqual(r1["difficulty_raw"], 3)
        self.assertEqual(r1["topics"], ["Алгебра / Уравнения", "Квадратные уравнения"])
        self.assertIn("$x^2 - 5x + 6 = 0$", r1["prompt"])
        self.assertIn(r"\(x_1 + x_2\)", r1["prompt"])
        self.assertEqual(r1["hint"], "Примените теорему Виета.")
        self.assertEqual(r1["answer"], "$5$")
        self.assertFalse(r1["has_figure"])

        r2 = extra_sources.parse_problems_detail_html(
            self.DETAIL_FIGURE_HTML, "107726", section="Геометрия"
        )
        assert r2 is not None
        self.assertTrue(r2["has_figure"])
        self.assertIsNone(r2["difficulty_raw"])
        self.assertEqual(r2["hint"], "Разбейте на треугольники.")
        self.assertEqual(r2["answer"], "1/256")
        self.assertIn("1/256", r2["solution"])

    def test_round_robin_pagination_and_resume(self) -> None:
        catalog_html = """
        <a href="view_by_subject_new.php?parent=88">Алгебра</a>
        <a href="view_by_subject_new.php?parent=193">Геометрия</a>
        """
        post_routes = {
            f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent=88&start=0": (
                '<a href="view_problem_details_new.php?id=101">1</a>'
                '<a href="view_problem_details_new.php?id=102">2</a>'
            ),
            f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent=88&start=20": (
                '<a href="view_problem_details_new.php?id=103">3</a>'
            ),
            f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent=193&start=0": (
                '<a href="view_problem_details_new.php?id=201">1</a>'
                '<a href="view_problem_details_new.php?id=202">2</a>'
            ),
            f"{extra_sources.PROBLEMS}/view_by_subject_new.php?parent=193&start=20": "",
        }
        get_routes = {
            extra_sources.PROBLEMS_CATALOG: catalog_html,
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=101": self.DETAIL_MATHJAX_HTML,
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=102": self.DETAIL_MATHJAX_HTML,
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=103": self.DETAIL_MATHJAX_HTML,
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=201": self.DETAIL_FIGURE_HTML,
            f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=202": self.DETAIL_FIGURE_HTML,
        }
        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)
            fake = FakeFetcher(get_routes, post_routes)
            res = extra_sources.fetch_problems(fake, limit=4, lib_dir=lib_dir, per_section=3, resume=False)
            self.assertEqual(res["total"], 4)

            jsonl = lib_dir / "00-programma-i-karta-tem" / "problems-ru" / "problems.jsonl"
            rows = [json.loads(line) for line in jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
            # Round-robin чередует разделы: 101 (Алгебра), 201 (Геометрия), 102 (Алгебра), 202 (Геометрия)
            self.assertEqual([r["problem_id"] for r in rows], ["101", "201", "102", "202"])

            # Resume с лимитом 5 должен добрать только 103 со второй страницы (start=20), не перезагружая 101/102/201/202
            fake2 = FakeFetcher(get_routes, post_routes)
            res2 = extra_sources.fetch_problems(fake2, limit=5, lib_dir=lib_dir, per_section=3, resume=True)
            self.assertEqual(res2["added"], 1)
            self.assertEqual(res2["total"], 5)
            detail_gets = [u for m, u in fake2.calls if m == "GET" and "view_problem_details" in u]
            self.assertEqual(detail_gets, [f"{extra_sources.PROBLEMS}/view_problem_details_new.php?id=103"])


class PtlabTests(unittest.TestCase):
    PTLAB_HTML = """
    <html><body><div id="content">
      <p>Учебник <a href="/sites/ptlab.mccme.ru/files/glava_i.pdf">I глава</a></p>
      <p>Уроки 7 класс <a href="/sites/ptlab.mccme.ru/files/7_1_itog.pdf">1</a>
         <a href="/sites/ptlab.mccme.ru/files/7_2_itog.pdf">2</a></p>
      <p><a href="/sites/ptlab.mccme.ru/files/7_52_itog.pdf">52</a></p>
      <p>Блоки 10 класс <a href="/sites/ptlab.mccme.ru/files/blok_1.pdf">1</a></p>
    </div></body></html>
    """

    def test_parse_links_and_fetch_ptlab(self) -> None:
        links = extra_sources.parse_ptlab_links(self.PTLAB_HTML)
        self.assertEqual(len(links), 5)
        self.assertIsNone(links[0]["grade"])
        self.assertEqual(links[1]["grade"], 7)
        self.assertEqual(links[1]["title"], "Урок 1 (7 класс)")
        self.assertEqual(links[2]["grade"], 7)
        self.assertEqual(links[2]["title"], "Урок 2 (7 класс)")
        self.assertEqual(links[3]["grade"], 7)
        self.assertEqual(links[3]["title"], "Урок 52 (7 класс)")
        self.assertEqual(links[4]["grade"], 10)
        self.assertEqual(links[4]["title"], "Блок 1 (10 класс)")

        pdf_bytes = make_pdf_bytes("Task 1. Probability of heads is 0.5.")
        routes: dict[str, str | bytes] = {extra_sources.PTLAB_URL: self.PTLAB_HTML}
        for item in links:
            routes[item["url"]] = pdf_bytes

        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)
            fake = FakeFetcher(routes)
            res = extra_sources.fetch_ptlab(fake, lib_dir=lib_dir, resume=False)
            self.assertEqual(res["extracted"], 5)
            self.assertEqual(res["downloaded"], 5)

            idx = lib_dir / "08-veroyatnost-i-statistika" / "ptlab-vertical" / "index.jsonl"
            rows = [json.loads(line) for line in idx.read_text(encoding="utf-8").splitlines() if line.strip()]
            self.assertEqual(len(rows), 5)
            self.assertEqual(rows[1]["source"], "ptlab_vertical")
            self.assertEqual(rows[1]["grade"], 7)
            self.assertEqual(rows[1]["pages"], 1)
            self.assertGreater(rows[1]["chars"], 10)
            self.assertTrue((lib_dir / rows[1]["md_path"]).exists())

            # Повтор с --resume не перекачивает уже скачанные PDF
            fake2 = FakeFetcher(routes)
            res2 = extra_sources.fetch_ptlab(fake2, lib_dir=lib_dir, resume=True)
            self.assertEqual(res2["downloaded"], 0)
            self.assertEqual(res2["extracted"], 5)


class DocxOmmlTests(unittest.TestCase):
    def _parse_omml(self, xml: str) -> str:
        el = etree.fromstring(
            f'<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">{xml}</m:oMath>'
        )
        return docx_omml.omml_to_latex(el)

    def test_fraction_scripts_radical_and_greek(self) -> None:
        tex = self._parse_omml(
            """
            <m:f>
              <m:num><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:num>
              <m:den><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>3</m:t></m:r></m:e></m:rad></m:den>
            </m:f>
            <m:r><m:t>+</m:t></m:r>
            <m:sSub><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sub><m:r><m:t>1</m:t></m:r></m:sub></m:sSub>
            <m:r><m:t>·π</m:t></m:r>
            """
        )
        self.assertEqual(tex, r"\frac{x^{2}}{\sqrt{3}}+a_{1}\cdot\pi")

    def test_nth_root_accents_groupchr_func_cases_and_nary(self) -> None:
        rad_n = self._parse_omml(
            "<m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>8</m:t></m:r></m:e></m:rad>"
        )
        self.assertEqual(rad_n, r"\sqrt[3]{8}")

        vec = self._parse_omml(
            '<m:acc><m:accPr><m:chr m:val="\u20d7"/></m:accPr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:acc>'
        )
        self.assertEqual(vec, r"\vec{a}")

        vec_mn = self._parse_omml(
            '<m:groupChr><m:groupChrPr><m:chr m:val="→"/><m:pos m:val="top"/></m:groupChrPr>'
            "<m:e><m:r><m:t>MN</m:t></m:r></m:e></m:groupChr>"
        )
        self.assertEqual(vec_mn, r"\overrightarrow{MN}")

        fn = self._parse_omml(
            "<m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>α</m:t></m:r></m:e></m:func>"
        )
        self.assertEqual(fn, r"\sin \alpha")

        sys_eq = self._parse_omml(
            '<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr>'
            "<m:e><m:eqArr>"
            "<m:e><m:r><m:t>x+y=5,</m:t></m:r></m:e>"
            "<m:e><m:r><m:t>x−y=1.</m:t></m:r></m:e>"
            "</m:eqArr></m:e></m:d>"
        )
        self.assertEqual(sys_eq, r"\begin{cases} x+y=5, \\ x-y=1. \end{cases}")

        nary = self._parse_omml(
            '<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr>'
            "<m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>"
            "<m:sup><m:r><m:t>n</m:t></m:r></m:sup>"
            "<m:e><m:r><m:t>i</m:t></m:r></m:e></m:nary>"
        )
        self.assertEqual(nary, r"\sum_{i=1}^{n} i")

    def test_docx_extraction_and_build_index(self) -> None:
        docx_bytes = make_docx_bytes(
            """
            <w:p>
              <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
              <w:r><w:t>Самостоятельная работа 1</w:t></w:r>
            </w:p>
            <w:p>
              <w:r><w:t>1. Найдите </w:t></w:r>
              <m:oMath><m:f><m:num><m:r><m:t>AB</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>
              <m:oMath><m:r><m:t>=5</m:t></m:r></m:oMath>
              <w:r><w:t>см.</w:t></w:r>
            </w:p>
            """
        )
        md, stats = docx_omml.extract_docx_to_markdown(docx_bytes)
        self.assertEqual(stats["paragraphs"], 2)
        self.assertEqual(stats["omath_count"], 2)
        self.assertIn("# Самостоятельная работа 1", md)
        self.assertIn(r"$\frac{AB}{2}$ $=5$ см.", md)
        self.assertNotIn("$$", md)

        # Проверяем fetch_vasmirnov + build_index
        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = Path(tmp)
            routes = {url: docx_bytes for _, url, _ in extra_sources.VASMIRNOV_FILES}
            fake = FakeFetcher(routes)
            res = extra_sources.fetch_vasmirnov(fake, lib_dir=lib_dir, resume=False)
            self.assertEqual(res["files"], 4)
            self.assertEqual(res["omath_count"], 8)

            smirnov_idx = lib_dir / "07-geometriya" / "smirnov-didakt" / "index.jsonl"
            rows = [json.loads(line) for line in smirnov_idx.read_text(encoding="utf-8").splitlines() if line.strip()]
            self.assertEqual(rows[0]["source"], "vasmirnov_didakt")
            self.assertEqual(rows[0]["grades"], [7])
            self.assertEqual(rows[3]["grades"], [10, 11])
            self.assertTrue((lib_dir / rows[0]["md_path"]).exists())

            index_md = build_index.build_index(lib_dir)
            text = index_md.read_text(encoding="utf-8")
            self.assertIn("Дидактические материалы В. А. Смирнова", text)
            self.assertIn("Didakt7.docx", text)
            self.assertIn("СДАМ ГИА", text)


if __name__ == "__main__":
    unittest.main()
