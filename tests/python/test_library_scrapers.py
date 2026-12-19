"""Offline unit tests for scripts/library/fetch.py and scripts/library/extra_sources.py."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "library"))

import extra_sources as ex  # noqa: E402
import fetch  # noqa: E402


class FakeFetcher:
    """Offline fake fetcher keyed by exact URL or callable."""

    def __init__(self, responses: dict[str, str | Exception]) -> None:
        self.responses = dict(responses)
        self.calls: list[str] = []
        self.count = 0

    def get(self, url: str, **kwargs) -> str:
        self.calls.append(url)
        self.count += 1
        if url not in self.responses:
            raise RuntimeError(f"Unexpected URL in FakeFetcher: {url}")
        val = self.responses[url]
        if isinstance(val, Exception):
            raise val
        return val


SDAMGIA_CATALOG_FIXTURE = """
<html><body>
<div class="cat_main">
  <div class="cat_category">
    <b class="cat_name"><span class="pcat_num">23</span>. Геометрические задачи на вычисление</b>
    <div class="cat_children">
      <div class="cat_category" data-id="82">
        <a class="cat_name" href="/test?filter=all&amp;category_id=82">Углы</a>
        <div class="cat_count">3</div>
      </div>
      <div class="cat_category" data-id="24">
        <a class="cat_name" href="/test?filter=all&amp;category_id=24">Треугольники</a>
        <div class="cat_count">10</div>
      </div>
    </div>
  </div>
  <div class="cat_category">
    <b class="cat_name">
      <span class="theory">Т</span>Задания Д5. Вычисления и преобразования
    </b>
    <div class="cat_children">
      <div class="cat_category" data-id="501">
        <a class="cat_name" href="/test?filter=all&amp;category_id=501">Степени и корни</a>
        <div class="cat_count">12</div>
      </div>
    </div>
  </div>
  <div class="cat_category" data-id="1">
    <b><a class="cat_name" href="/test?filter=all&amp;category_id=1">Задания Д1 B1. Натуральное число</a></b>
    <div class="cat_count">91</div>
    <a class="cat_show" href="/test?filter=all&amp;category_id=1">Перейти</a>
  </div>
  <div class="cat_category" data-id="52">
    <b><a class="cat_name" href="/test?filter=all&amp;category_id=52">Задания Д17. Задачи на совместную работу</a></b>
    <div class="cat_count">0</div>
  </div>
</div>
</body></html>
"""

SDAMGIA_TEST_PAGE_FIXTURE = """
<html><body>
<div class="problem_container" id="problem_1001">
  <div class="prob_maindiv">
    <div class="nobreak">
      <div class="pbody">
        <p>Найдите значение выражения <img class="tex" src="/formula/svg/ab/ab12.svg" alt="x^2 + 1"> при x = 3.</p>
      </div>
    </div>
    <div class="solution" id="sol1001">
      <p>Решение. Подставим x = 3: 9 + 1 = 10.</p>
    </div>
    <div class="answer">Ответ: 10</div>
  </div>
</div>
<div class="problem_container" id="problem_1002">
  <div class="prob_maindiv">
    <div class="nobreak">
      <div class="pbody">
        <p>Вычислите 2<sup>3</sup> + 4.</p>
      </div>
    </div>
    <div class="solution" id="sol1002"><p>Решение. 8 + 4 = 12. Ответ: 12.</p></div>
  </div>
</div>
</body></html>
"""

UMSCHOOL_INDEX_FIXTURE = """
<html><body>
<main>
  <div class="posts__grid">
    <div class="posts__item">
      <a href="/library/matematika/">Назад</a>
      <a href="/library/matematika/page/2/">2</a>
    </div>
    <div class="posts__item">
      <span class="post-item__tag">Теория вероятности</span>
      <a href="https://umschool.net/library/matematika/binomialnoe-raspredelenie/">Биномиальное распределение</a>
    </div>
    <div class="posts__item">
      <span class="post-item__tag">Алгебра</span>
      <a href="/library/matematika/svojstva-chisel/">Свойства чисел</a>
    </div>
    <div class="posts__item">
      <a href="https://umschool.net/library/matematika/svojstva-chisel/">Дубликат ссылки</a>
    </div>
  </div>
</main>
</body></html>
"""

UMSCHOOL_ARTICLE_FIXTURE = """
<html><head><title>Биномиальное распределение — Умскул</title></head>
<body>
<main class="main_content">
<div class="breadcrumbs__content"><a href="/">Умскул</a><span>Математика</span></div>
<div class="post__top">Поделитесь статьей в социальных сетях</div>
<article class="post__content">
  <h1>Биномиальное распределение: правила и примеры</h1>
  <div class="post__tags"><a href="#">Теория вероятности</a><span>ЕГЭ</span></div>
  <div class="post__text">
    <p>Вероятность ровно \\(k\\) успехов в \\(n\\) испытаниях Бернулли задаётся формулой:</p>
    <p>\\[P(X=k) = C_n^k p^k (1-p)^{n-k}\\]</p>
    <p>С помощью KaTeX также пишут <span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">q = 1 - p</annotation></semantics></math></span><span class="katex-html">q=1-p</span></span>.</p>
    <div class="promo-banner">Запишись на курс прямо сейчас</div>
    <h2>Таблица значений</h2>
    <figure class="wp-block-table">
      <table>
        <tr><th>k</th><th>P(X=k)</th></tr>
        <tr><td>0</td><td>\\(q^n\\)</td></tr>
      </table>
    </figure>
    <figure class="wp-block-image"><img src="/wp-content/uploads/binom-chart.png" alt="График распределения"></figure>
    <img src="/static/icons/logo.svg" alt="logo">
  </div>
</article>
</main>
</body></html>
"""

YAKLASS_SUBJECT_FIXTURE = """
<html><body>
<div class="subject-tree">
  <a href="/p/veroyatnost-i-statistika/4-klass/vvedenie-1/tema-1">Младшая тема (4 класс)</a>
  <a href="/p/veroyatnost-i-statistika/7-klass/opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448">Числовые наборы. Среднее арифметическое</a>
  <a href="/p/veroyatnost-i-statistika/10-klass/elementy-kombinatoriki-7432070/perestanovki-7412483">Перестановки и факториал</a>
  <a href="/p/veroyatnost-i-statistika/7-klass/opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448/re-abc123">Прямая ссылка на элемент</a>
</div>
</body></html>
"""

YAKLASS_TOPIC_FIXTURE = """
<html><body>
<section class="topic-block-v2 topic-block-v2--theory TheoryBlock">
  <ol class="topic-block-v2__list">
    <li><a href="/p/veroyatnost-i-statistika/7-klass/opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448/re-11111111-1111-1111-1111-111111111111">Описательная статистика</a></li>
  </ol>
</section>
<section class="topic-block-v2 topic-block-v2--exercise ExerciseBlock">
  <ol class="topic-block-v2__list">
    <li><a href="/p/veroyatnost-i-statistika/7-klass/opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448/re-22222222-2222-2222-2222-222222222222">Вычисли среднее</a></li>
    <li><a href="/p/veroyatnost-i-statistika/7-klass/opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448/re-33333333-3333-3333-3333-333333333333">Средний балл</a></li>
  </ol>
</section>
<section class="topic-block-v2 TestBlock">
  <ol>
    <li><a href="/p/veroyatnost-i-statistika/7-klass/opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448/tv-99999999-9999-9999-9999-999999999999">Тест</a></li>
  </ol>
</section>
</body></html>
"""

YAKLASS_THEORY_FIXTURE = """
<html><head><title>Описательная статистика — урок. ЯКласс</title></head>
<body>
<div class="taskhtmlwrapper" id="taskhtml">
  <div>Среднее арифметическое вычисляется по формуле
    <math xmlns="http://www.w3.org/1998/Math/MathML">
      <mrow>
        <mover><mi>x</mi><mo>¯</mo></mover>
        <mo>=</mo>
        <mfrac>
          <mrow><msub><mi>x</mi><mn>1</mn></msub><mo>+</mo><mo>…</mo><mo>+</mo><msub><mi>x</mi><mi>n</mi></msub></mrow>
          <mi>n</mi>
        </mfrac>
      </mrow>
    </math>.
  </div>
  <div>Также используется запись \\(\\sigma^2 \\ge 0\\) и угол <math><mrow><mo>∠</mo><mi>A</mi><mo>=</mo><mn>45</mn><mo>°</mo></mrow></math>.</div>
  <img src="//cdn.example.org/diagram-1.png" alt="Диаграмма">
</div>
</body></html>
"""

YAKLASS_EXERCISE_FIXTURE = """
<html><head><title>Вычисли среднее — задание. ЯКласс</title></head>
<body>
<div class="taskhtmlwrapper" id="taskhtml">
  <div>Найди среднее арифметическое чисел
    <math xmlns="http://www.w3.org/1998/Math/MathML">
      <mrow><mn>3</mn><mo>;</mo><mspace width="0.147em"></mspace><mn>6</mn><mo>;</mo><mspace width="0.147em"></mspace><mn>9</mn></mrow>
    </math>.
  </div>
  <div>Ответ: <input type="text" name="ans"></div>
</div>
</body></html>
"""


class TestCaptchaDetection(unittest.TestCase):
    def test_detects_cloudflare_and_smartcaptcha_gates(self) -> None:
        cf_html = "<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>"
        self.assertIsNotNone(fetch.detect_captcha_or_waf(cf_html, status_code=403, url="https://example.org"))

        sc_html = (
            "<html><head><title>Проверка</title></head><body>"
            "<script src='https://smartcaptcha.yandexcloud.net/captcha.js'></script>"
            "<p>Подтвердите, что вы не робот</p></body></html>"
        )
        self.assertIsNotNone(fetch.detect_captcha_or_waf(sc_html, status_code=200, url="https://example.org"))

    def test_allows_normal_long_page_with_footer_recaptcha(self) -> None:
        long_text = "Учебный материал по математике и геометрии. " * 40
        html = (
            f"<html><head><title>Рабочие программы</title></head><body>"
            f"<main><p>{long_text}</p></main>"
            f"<div class='g-recaptcha'></div></body></html>"
        )
        self.assertIsNone(fetch.detect_captcha_or_waf(html, status_code=200, url="https://edsoo.ru/"))


class TestSdamgiaScraper(unittest.TestCase):
    def test_parse_sdamgia_catalog_handles_nested_theory_prefix_and_leaf_rows(self) -> None:
        themes = fetch.parse_sdamgia_catalog(SDAMGIA_CATALOG_FIXTURE, "https://math5-vpr.sdamgia.ru")
        self.assertEqual(len(themes), 4)

        self.assertEqual(themes[0]["num"], "23")
        self.assertEqual(themes[0]["name"], "Геометрические задачи на вычисление")
        self.assertEqual([it["id"] for it in themes[0]["items"]], ["82", "24"])

        # Stripping <span class="theory">Т</span> allows parsing Д5 cleanly.
        self.assertEqual(themes[1]["num"], "Д5")
        self.assertEqual(themes[1]["name"], "Вычисления и преобразования")
        self.assertEqual(themes[1]["items"][0]["id"], "501")

        # Top-level leaf categories without .cat_children are recovered.
        self.assertEqual(themes[2]["num"], "Д1 B1")
        self.assertEqual(themes[2]["name"], "Натуральное число")
        self.assertEqual(themes[2]["items"][0]["id"], "1")
        self.assertEqual(themes[2]["items"][0]["count"], 91)

        self.assertEqual(themes[3]["num"], "Д17")
        self.assertEqual(themes[3]["items"][0]["id"], "52")
        self.assertEqual(themes[3]["items"][0]["count"], 0)

    def test_parse_sdamgia_test_page_and_delta_fetch(self) -> None:
        recs = fetch.parse_sdamgia_test_page(
            SDAMGIA_TEST_PAGE_FIXTURE,
            base_url="https://math5-vpr.sdamgia.ru",
            exam="vpr5",
            grade=5,
            subject="Математика",
            theme_num="Д1 B1",
            theme_name="Натуральное число",
            category_id="1",
            category_name="Натуральное число",
        )
        self.assertEqual(len(recs), 2)
        self.assertEqual(recs[0]["problem_id"], "1001")
        self.assertIn("[[tex: x^2 + 1]]", recs[0]["prompt"])
        self.assertEqual(recs[0]["answer"], "10")
        self.assertEqual(recs[1]["problem_id"], "1002")
        self.assertIn("2^3", recs[1]["prompt"])
        self.assertEqual(recs[1]["answer"], "12")

        with tempfile.TemporaryDirectory() as tmp:
            lib = Path(tmp)
            # Pre-seed base library/sdamgia/vpr5/problems.jsonl with problem 1001.
            base_exam = lib / "sdamgia" / "vpr5"
            base_exam.mkdir(parents=True)
            (base_exam / "problems.jsonl").write_text(
                json.dumps({"problem_id": "1001", "category_id": "1", "prompt": "old"}, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )

            fake = FakeFetcher(
                {
                    "https://math5-vpr.sdamgia.ru/prob_catalog": SDAMGIA_CATALOG_FIXTURE,
                    "https://math5-vpr.sdamgia.ru/test?filter=all&category_id=1&page=1": SDAMGIA_TEST_PAGE_FIXTURE,
                    "https://math5-vpr.sdamgia.ru/test?filter=all&category_id=1&page=2": "<html><body></body></html>",
                }
            )
            stats = fetch.fetch_sdamgia_exam(
                fake,
                "vpr5",
                out_dir=lib,
                per_category=10,
                resume=True,
                sdamgia_subdir="08-sdamgia-extra",
                categories={"1"},
                exclude_jsonl_dir=lib / "sdamgia",
            )
            self.assertEqual(stats["added"], 1)
            self.assertEqual(stats["total"], 1)

            extra_jsonl = lib / "08-sdamgia-extra" / "vpr5" / "problems.jsonl"
            lines = [json.loads(l) for l in extra_jsonl.read_text(encoding="utf-8").splitlines() if l.strip()]
            self.assertEqual([r["problem_id"] for r in lines], ["1002"])

            # Verify audit_sdamgia_coverage accounts for both base and extra dirs.
            audit = fetch.audit_sdamgia_coverage(
                fake,
                out_dir=lib,
                exams=["vpr5"],
                sdamgia_subdir="sdamgia",
                extra_subdir="08-sdamgia-extra",
            )
            self.assertEqual(audit["vpr5"]["local_problems"], 2)
            missing_ids = {m["category_id"] for m in audit["vpr5"]["missing_categories"]}
            self.assertEqual(missing_ids, {"82", "24", "501"})


class TestMathMLAndDelimiters(unittest.TestCase):
    def _convert(self, mathml: str) -> str:
        soup = BeautifulSoup(mathml, "lxml")
        return ex.mathml_to_latex(soup.find("math"))

    def test_trig_fraction_power_and_greek(self) -> None:
        xml = """
        <math xmlns="http://www.w3.org/1998/Math/MathML">
          <mrow>
            <mi mathvariant="italic">cos</mi><mspace width="0.147em"></mspace><mi>α</mi>
            <mo>=</mo>
            <msup><mi mathvariant="italic">cos</mi><mn>2</mn></msup>
            <mfrac><mi>α</mi><mn>2</mn></mfrac>
            <mo>−</mo>
            <msup><mi>sin</mi><mn>2</mn></msup>
            <mfrac><mi>α</mi><mn>2</mn></mfrac>
          </mrow>
        </math>
        """
        tex = self._convert(xml)
        self.assertIn(r"\cos \alpha", tex)
        self.assertIn(r"\cos^2", tex)
        self.assertIn(r"\frac{\alpha}{2}", tex)
        self.assertIn(r"-\sin^2", tex.replace(" ", ""))

    def test_mroot_mover_cases_and_semantics(self) -> None:
        root_xml = "<math><mroot><mi>x</mi><mn>3</mn></mroot></math>"
        self.assertEqual(self._convert(root_xml), r"\sqrt[3]{x}")

        vec_xml = "<math><mover><mrow><mi>A</mi><mi>B</mi></mrow><mo>→</mo></mover></math>"
        self.assertEqual(self._convert(vec_xml), r"\vec{AB}")

        cases_xml = """
        <math>
          <mfenced open="{" close="">
            <mtable>
              <mtr><mtd><mi>x</mi><mo>+</mo><mi>y</mi><mo>=</mo><mn>5</mn></mtd></mtr>
              <mtr><mtd><mi>x</mi><mo>−</mo><mi>y</mi><mo>=</mo><mn>1</mn></mtd></mtr>
            </mtable>
          </mfenced>
        </math>
        """
        self.assertEqual(
            self._convert(cases_xml),
            r"\begin{cases} x+y=5 \\ x-y=1 \end{cases}",
        )

        sem_xml = """
        <math><semantics>
          <mi>fallback</mi>
          <annotation encoding="application/x-tex">\\int_0^1 x^2\\,dx</annotation>
        </semantics></math>
        """
        self.assertEqual(self._convert(sem_xml), r"\int_0^1 x^2\,dx")

    def test_normalize_math_delimiters(self) -> None:
        raw = r"Пусть \(a + b = 2\) и \[c = \sqrt{a^2 + b^2}\]."
        out = ex.normalize_math_delimiters(raw)
        self.assertIn("$a + b = 2$", out)
        self.assertIn(r"$$c = \sqrt{a^2 + b^2}$$", out)
        self.assertEqual(ex.count_latex_formulas(out), 2)


class TestUmschoolScraper(unittest.TestCase):
    def test_parse_index_and_article(self) -> None:
        guides = ex.parse_umschool_index(UMSCHOOL_INDEX_FIXTURE)
        self.assertEqual(len(guides), 2)
        self.assertEqual(guides[0]["slug"], "binomialnoe-raspredelenie")
        self.assertEqual(guides[0]["section"], "Теория вероятности")
        self.assertEqual(guides[1]["slug"], "svojstva-chisel")

        art = ex.parse_umschool_article(
            UMSCHOOL_ARTICLE_FIXTURE,
            "https://umschool.net/library/matematika/binomialnoe-raspredelenie/",
        )
        self.assertIsNotNone(art)
        assert art is not None
        self.assertEqual(art["title"], "Биномиальное распределение: правила и примеры")
        self.assertEqual(art["tags"], ["Теория вероятности", "ЕГЭ"])
        self.assertIn("$k$", art["markdown"])
        self.assertIn(r"$$P(X=k) = C_n^k p^k (1-p)^{n-k}$$", art["markdown"])
        self.assertIn("$q = 1 - p$", art["markdown"])
        self.assertIn("| k | P(X=k) |", art["markdown"])
        self.assertIn("## Таблица значений", art["markdown"])
        self.assertNotIn("Запишись на курс", art["markdown"])
        self.assertNotIn("Поделитесь статьей", art["markdown"])
        self.assertEqual(art["image_urls"], ["https://umschool.net/wp-content/uploads/binom-chart.png"])
        self.assertGreaterEqual(art["formula_count"], 4)

    def test_fetch_umschool_resumable_and_captcha_safe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            lib = Path(tmp)
            u1 = "https://umschool.net/library/matematika/binomialnoe-raspredelenie/"
            u2 = "https://umschool.net/library/matematika/svojstva-chisel/"
            fake = FakeFetcher(
                {
                    ex.UMSCHOOL_INDEX: UMSCHOOL_INDEX_FIXTURE,
                    u1: UMSCHOOL_ARTICLE_FIXTURE,
                    u2: UMSCHOOL_ARTICLE_FIXTURE.replace("Биномиальное распределение", "Свойства чисел"),
                }
            )
            stats1 = ex.fetch_umschool(fake, lib_dir=lib, resume=True)
            self.assertEqual(stats1["added"], 2)
            self.assertEqual(stats1["total"], 2)
            self.assertTrue((lib / "10-umschool" / "index.json").exists())
            self.assertTrue((lib / "10-umschool" / "md" / "binomialnoe-raspredelenie.md").exists())

            # Second run with resume skips already downloaded articles.
            fake2 = FakeFetcher({ex.UMSCHOOL_INDEX: UMSCHOOL_INDEX_FIXTURE})
            stats2 = ex.fetch_umschool(fake2, lib_dir=lib, resume=True)
            self.assertEqual(stats2["added"], 0)
            self.assertEqual(stats2["skipped"], 2)
            self.assertEqual(stats2["total"], 2)

            # Captcha gate stops cleanly without raising.
            fake_cap = FakeFetcher({ex.UMSCHOOL_INDEX: fetch.CaptchaOrWafError("gate")})
            stats_cap = ex.fetch_umschool(fake_cap, lib_dir=lib, resume=True)
            self.assertEqual(stats_cap["catalog"], 0)


class TestYaklassScraper(unittest.TestCase):
    def test_parse_subject_topics_grade_filter(self) -> None:
        topics = ex.parse_yaklass_subject_topics(
            YAKLASS_SUBJECT_FIXTURE,
            "veroyatnost-i-statistika",
            grades={5, 6, 7, 8, 9, 10, 11},
        )
        self.assertEqual(len(topics), 2)
        self.assertEqual([t["grade"] for t in topics], [7, 10])

    def test_parse_topic_items_and_item_pages(self) -> None:
        turl = (
            "https://www.yaklass.ru/p/veroyatnost-i-statistika/7-klass/"
            "opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448"
        )
        items = ex.parse_yaklass_topic_items(YAKLASS_TOPIC_FIXTURE, turl)
        self.assertEqual([it["kind"] for it in items], ["theory", "exercise", "exercise"])

        theory_rec = ex.parse_yaklass_item_page(
            YAKLASS_THEORY_FIXTURE,
            items[0]["url"],
            kind="theory",
            subject="veroyatnost-i-statistika",
            grade=7,
            topic_title="Числовые наборы",
            item_title="Описательная статистика",
        )
        self.assertIsNotNone(theory_rec)
        assert theory_rec is not None
        self.assertIn(r"\overline{x}", theory_rec["markdown"])
        self.assertIn(r"\frac{x_1+\dots+x_n}{n}", theory_rec["markdown"].replace(" ", ""))
        self.assertIn(r"$\sigma^2 \ge 0$", theory_rec["markdown"])
        self.assertIn(r"\angle A=45^\circ", theory_rec["markdown"].replace(" ", "").replace(r"\angleA", r"\angle A"))
        self.assertEqual(theory_rec["figure_urls"], ["https://cdn.example.org/diagram-1.png"])

        ex_rec = ex.parse_yaklass_item_page(
            YAKLASS_EXERCISE_FIXTURE,
            items[1]["url"],
            kind="exercise",
            subject="veroyatnost-i-statistika",
            grade=7,
            topic_title="Числовые наборы",
            item_title="Вычисли среднее",
        )
        self.assertIsNotNone(ex_rec)
        assert ex_rec is not None
        self.assertIn("$3; 6; 9$", ex_rec["markdown"])
        self.assertIn("___", ex_rec["markdown"])

    def test_fetch_yaklass_resumable(self) -> None:
        subj_url = "https://www.yaklass.ru/p/veroyatnost-i-statistika"
        turl1 = (
            "https://www.yaklass.ru/p/veroyatnost-i-statistika/7-klass/"
            "opisatelnaia-statistika-7274867/chislovye-nabory-srednee-arifmeticheskoe-7262448"
        )
        turl2 = (
            "https://www.yaklass.ru/p/veroyatnost-i-statistika/10-klass/"
            "elementy-kombinatoriki-7432070/perestanovki-7412483"
        )
        re1 = turl1 + "/re-11111111-1111-1111-1111-111111111111"
        re2 = turl1 + "/re-22222222-2222-2222-2222-222222222222"

        with tempfile.TemporaryDirectory() as tmp:
            lib = Path(tmp)
            fake = FakeFetcher(
                {
                    subj_url: YAKLASS_SUBJECT_FIXTURE,
                    turl1: YAKLASS_TOPIC_FIXTURE,
                    re1: YAKLASS_THEORY_FIXTURE,
                    re2: YAKLASS_EXERCISE_FIXTURE,
                    turl2: "<html><body></body></html>",
                }
            )
            stats1 = ex.fetch_yaklass(
                fake,
                lib_dir=lib,
                subjects=["veroyatnost-i-statistika"],
                grades={7, 10},
                include_exercises=True,
                max_exercises_per_topic=1,
                resume=True,
            )
            self.assertEqual(stats1["added"], 2)
            self.assertEqual(stats1["theory"], 1)
            self.assertEqual(stats1["exercises"], 1)
            self.assertTrue((lib / "11-yaklass" / "items.jsonl").exists())
            self.assertTrue((lib / "11-yaklass" / "index.json").exists())
            self.assertTrue(
                (
                    lib
                    / "11-yaklass"
                    / "md"
                    / "veroyatnost-i-statistika"
                    / "7-klass"
                    / "chislovye-nabory-srednee-arifmeticheskoe-7262448.md"
                ).exists()
            )

            # Second run skips completed topics without fetching topic or item pages again.
            fake2 = FakeFetcher({subj_url: YAKLASS_SUBJECT_FIXTURE})
            stats2 = ex.fetch_yaklass(
                fake2,
                lib_dir=lib,
                subjects=["veroyatnost-i-statistika"],
                grades={7, 10},
                include_exercises=True,
                max_exercises_per_topic=1,
                resume=True,
            )
            self.assertEqual(stats2["added"], 0)
            self.assertEqual(stats2["skipped_topics"], 2)
            self.assertEqual(fake2.calls, [subj_url])


if __name__ == "__main__":
    unittest.main()
