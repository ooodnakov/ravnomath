"""Comprehensive offline unit tests for verbal_math.py, extract_candidates.py, and verify_sympy.py."""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "bank"))

import extract_candidates as ec  # noqa: E402
import verbal_math as vm  # noqa: E402
import verify_sympy as vs  # noqa: E402

EXPECTED_JSONL_KEYS = {
    "candidate_id",
    "fingerprint",
    "source",
    "source_id",
    "source_ref",
    "textbook_id",
    "section_ref",
    "url",
    "grade",
    "grades",
    "subject",
    "exam",
    "topic_hint",
    "difficulty_hint",
    "exercise_number",
    "sub_label",
    "parent_prompt",
    "prompt",
    "raw_answer",
    "options",
    "hint",
    "solution",
    "has_figure",
    "has_dirty_ocr",
    "needs_llm_math_cleanup",
    "inferred_type",
    "normalized_answer",
    "variables",
    "sympy_status",
    "sympy_note",
    "sympy_computed",
}


class TestVerbalMath(unittest.TestCase):
    def test_basic_arithmetic_and_brackets(self) -> None:
        tex, ok = vm.verbal_to_latex(
            "левая круглая скобка 3,9 минус 2,4 правая круглая скобка умножить на 8,2."
        )
        self.assertTrue(ok)
        self.assertEqual(tex, r"(3,9 - 2,4) \cdot 8,2")

    def test_nested_fractions_and_empty_denom_quirk(self) -> None:
        nested = (
            "дробь: числитель: 14, знаменатель: "
            "дробь: числитель: AB минус DC, знаменатель: 2 конец дроби конец дроби ."
        )
        tex, ok = vm.verbal_to_latex(nested)
        self.assertTrue(ok)
        self.assertEqual(tex, r"\frac{14}{\frac{AB - DC}{2}}")

        quirk = "1 плюс дробь: числитель: x, знаменатель: конец дроби 100"
        tex2, ok2 = vm.verbal_to_latex(quirk)
        self.assertTrue(ok2)
        self.assertEqual(tex2, r"1 + \frac{x}{100}")

    def test_mixed_fraction_and_roots_and_powers(self) -> None:
        mixed = "целая часть: 3, дробная часть: числитель: 8, знаменатель: 10 плюс 1"
        tex, ok = vm.verbal_to_latex(mixed)
        self.assertTrue(ok)
        self.assertIn(r"3\frac{8}{10}", tex)

        root = "корень из: начало аргумента: 15 минус 2x конец аргумента = 3."
        tex_r, ok_r = vm.verbal_to_latex(root)
        self.assertTrue(ok_r)
        self.assertEqual(tex_r, r"\sqrt{15 - 2x} = 3")

        root3 = "корень 3 степени из: начало аргумента: abc конец аргумента"
        tex_r3, ok_r3 = vm.verbal_to_latex(root3)
        self.assertTrue(ok_r3)
        self.assertEqual(tex_r3, r"\sqrt[3]{abc}")

        pw = "2 в степени левая круглая скобка 4 минус 2x правая круглая скобка = 64"
        tex_p, ok_p = vm.verbal_to_latex(pw)
        self.assertTrue(ok_p)
        self.assertEqual(tex_p, "2^{4 - 2x} = 64")

    def test_logarithm_and_tex_single_char_subscript(self) -> None:
        log_alt = "логарифм по основанию 2 левая круглая скобка 4 минус x правая круглая скобка = 7."
        tex, ok = vm.verbal_to_latex(log_alt)
        self.assertTrue(ok)
        self.assertEqual(tex, r"\log_{2} (4 - x) = 7")

        # TeX `\log _53` must become `\log_{5} 3`, NOT `\log_{53}`!
        tex2, ok2 = vm.verbal_to_latex(r"\log _53")
        self.assertTrue(ok2)
        self.assertEqual(tex2, r"\log_{5} 3")

        # Concatenated sdamgia vector/fraction commands must expand cleanly for KaTeX
        tex3, ok3 = vm.verbal_to_latex(r"\veca + \overrightarrowAB = \dfrackx")
        self.assertTrue(ok3)
        self.assertEqual(tex3, r"\vec{a} + \overrightarrow{AB} = \dfrac{k}{x}")

    def test_system_and_degrees_and_unconverted_flag(self) -> None:
        sys_alt = "система выражений новая строка x плюс 3 = 5, новая строка x больше 0 конец системы"
        tex, ok = vm.verbal_to_latex(sys_alt)
        self.assertTrue(ok)
        self.assertIn(r"\begin{cases}", tex)
        self.assertIn(r"\end{cases}", tex)

        deg_alt = "альфа плюс 90 градусов = 180 градусов"
        tex_d, ok_d = vm.verbal_to_latex(deg_alt)
        self.assertTrue(ok_d)
        self.assertIn(r"90^{\circ}", tex_d)
        self.assertIn(r"\alpha", tex_d)

        # Unbalanced brace from broken sdamgia source -> needs cleanup!
        broken = r"\log _5} левая круглая скобка x правая круглая скобка"
        _, ok_b = vm.verbal_to_latex(broken)
        self.assertFalse(ok_b)

        prompt_conv, needs = vm.convert_sdamgia_text(
            "Найдите значение выражения ![дробь: числитель: 9,5 плюс 8,9, знаменатель: 2,3 конец дроби .](images/1.svg)"
        )
        self.assertFalse(needs)
        self.assertEqual(prompt_conv, r"Найдите значение выражения $\frac{9,5 + 8,9}{2,3}$.")

        _, needs_bad = vm.convert_sdamgia_text("Вычислите [[tex: дробь: числитель: 1, неизвестно ]]")
        self.assertTrue(needs_bad)


class TestExtractCandidates(unittest.TestCase):
    def test_sub_label_normalization(self) -> None:
        self.assertEqual(ec.normalize_sub_label("a)"), "а")
        self.assertEqual(ec.normalize_sub_label("b)"), "б")
        self.assertEqual(ec.normalize_sub_label("6)"), "б")
        self.assertEqual(ec.normalize_sub_label("B)"), "в")
        self.assertEqual(ec.normalize_sub_label("r)"), "г")
        self.assertEqual(ec.normalize_sub_label("d)"), "д")
        self.assertEqual(ec.normalize_sub_label("e)"), "е")

        # Contextual disambiguation:
        # 1) `a, 6, b, r` -> `а, б, в, г` (`b` after `6` is `в`)
        self.assertEqual(
            ec.normalize_sub_label_sequence(["a", "6", "b", "r", "d", "e"]),
            ["а", "б", "в", "г", "д", "е"],
        )
        # 2) Latin alphabetical `a, b, c, d` -> `а, б, в, г`
        self.assertEqual(
            ec.normalize_sub_label_sequence(["a", "b", "c", "d"]),
            ["а", "б", "в", "г"],
        )
        # 3) Numeric `1, 2, 3, 4, 5, 6` keeps `6` as `"6"`!
        self.assertEqual(
            ec.normalize_sub_label_sequence(["1", "2", "3", "4", "5", "6"]),
            ["1", "2", "3", "4", "5", "6"],
        )

    def test_textbook_extraction_subitem_join_and_ocr_flags(self) -> None:
        fixture = """## Страница 1
Глава I. Одночлены и многочлены
§ 1. Упрощение выражений

412. Упростите выражение:
а) $2x^2 + 3x - x^2$;
б) $5a - 2a + 7$;
в) $3b + b$.

413. По данным рисунка 12 найдите угол $ABC$.

414. Вычислите значение выражения с артефактом repeat repeat repeat repeat: $2+2$.

Решите уравнение (415—416):
415. а) $2x - 6 = 0$; б) $3x + 9 = 0$.

## Страница 2
Ответы

412. a) $x^2 + 3x$; 6) $3a + 7$; b) $4b$.
413. 45°.
414. 4.
415. a) 3; б) -3.
"""
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "makarychev-7-gpu-ocr.md"
            p.write_text(fixture, encoding="utf-8")
            cands = ec.extract_textbook_file(p, None)

        by_num_sub = {(c["exercise_number"], c["sub_label"]): c for c in cands}
        self.assertIn(("412", "а"), by_num_sub)
        self.assertIn(("412", "б"), by_num_sub)
        self.assertIn(("412", "в"), by_num_sub)
        self.assertEqual(by_num_sub[("412", "а")]["prompt"], "Упростите выражение: $2x^2 + 3x - x^2$.")
        self.assertEqual(by_num_sub[("412", "а")]["raw_answer"], "$x^2 + 3x$")
        self.assertEqual(by_num_sub[("412", "б")]["raw_answer"], "$3a + 7$")
        self.assertEqual(by_num_sub[("412", "в")]["raw_answer"], "$4b$")
        self.assertEqual(by_num_sub[("412", "а")]["topic_hint"], "Упрощение выражений")

        # Figure & dirty OCR flags
        self.assertTrue(by_num_sub[("413", None)]["has_figure"])
        self.assertTrue(by_num_sub[("414", None)]["has_dirty_ocr"])
        self.assertFalse(by_num_sub[("412", "а")]["has_figure"])
        self.assertFalse(by_num_sub[("412", "а")]["has_dirty_ocr"])

        # Shared range header propagation (`Решите уравнение (415—416):`)
        self.assertIn(("415", "а"), by_num_sub)
        self.assertEqual(by_num_sub[("415", "а")]["parent_prompt"], "Решите уравнение:")
        self.assertEqual(by_num_sub[("415", "а")]["prompt"], "Решите уравнение: $2x - 6 = 0$.")

        # Verify exact 29-key schema
        for c in cands:
            self.assertEqual(set(c.keys()), EXPECTED_JSONL_KEYS)

    def test_makarychev_7_p253_glitch_guard(self) -> None:
        pages = {
            252: "960. 10. 965. 20.",
            253: (
                "979. a) 19; b) 0. **966. a)** 0; б) 2. **970. a)** 4,6; б) 19,75. "
                "**980. 64.** **984. a)** 1. **991. a)** 5. **979. При** всех x. **994. a)** 4."
            ),
        }
        spec = [s for s in ec.TEXTBOOK_SPECS if s.filename == "makarychev-7-gpu-ocr.md"][0]
        ans = ec._parse_answer_section_standard(pages, spec)
        # Valid monotonic entries survive, colliding out-of-order `979` is dropped, and `64.` answer value is NOT an exercise key!
        self.assertIn("966", ans)
        self.assertIn("970", ans)
        self.assertIn("980", ans)
        self.assertEqual(ans["980"][0].strip("* ."), "64")
        self.assertIn("984", ans)
        self.assertIn("994", ans)
        self.assertNotIn("64", ans)
        self.assertNotIn("979", ans)

    def test_smirnov_section_int_and_missing_sections(self) -> None:
        fixture = """## Страница 10
§ 1. Основные понятия
1. Это аксиома 1, не упражнение.
Упражнения
1. Сколько прямых проходит через две точки?

## Страница 11
§ 32. Многогранники
Упражнения
1. Сколько граней у куба?

## Страница 272
§ 1. 1. Одна.
§ 32. 1. 6.
"""
        spec = ec.TextbookSpec(
            filename="smirnov-10-11-gpu-ocr.md",
            source_id="smirnov-10-11-gpu-ocr",
            slug="smirnov-10-11",
            grade=10,
            grades=(10, 11),
            subject="Геометрия",
            num_style="section_int",
            body_pages=(10, 271),
            answer_pages=(272, 283),
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "smirnov-10-11-gpu-ocr.md"
            p.write_text(fixture, encoding="utf-8")
            cands = ec.extract_textbook_file(p, spec)

        self.assertEqual(len(cands), 2)
        by_ex = {c["exercise_number"]: c for c in cands}
        self.assertIn("§1.1", by_ex)
        self.assertIn("Сколько прямых", by_ex["§1.1"]["prompt"])
        self.assertEqual(by_ex["§1.1"]["raw_answer"], "Одна")
        self.assertIn("§32.1", by_ex)
        self.assertEqual(by_ex["§32.1"]["raw_answer"], "6")

    def test_all_sources_jsonl_and_dedup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            lib = Path(tmp)
            # 1. sdamgia JSONL
            sd_dir = lib / "sdamgia" / "oge"
            sd_dir.mkdir(parents=True)
            sd_row = {
                "source": "sdamgia",
                "exam": "oge",
                "grade": 9,
                "subject": "Подготовка к ОГЭ",
                "problem_id": "408182",
                "url": "https://math-oge.sdamgia.ru/problem?id=408182",
                "theme_num": "6",
                "theme_name": "Числа и вычисления",
                "category_id": "135",
                "category_name": "Действия с дробями",
                "prompt": "Найдите значение выражения [[tex: дробь: числитель: 3, знаменатель: 4 конец дроби плюс 0,25]].",
                "solution": "0,75 + 0,25 = 1",
                "answer": "1",
                "has_figure": False,
                "figure_urls": [],
                "formula_alts": [],
            }
            (sd_dir / "problems.jsonl").write_text(json.dumps(sd_row, ensure_ascii=False) + "\n", encoding="utf-8")

            # 2. problems.ru JSONL
            pr_dir = lib / "00-programma-i-karta-tem" / "problems-ru"
            pr_dir.mkdir(parents=True)
            pr_row = {
                "source": "problems_ru",
                "problem_id": "87944",
                "url": "https://problems.ru/view_problem_details_new.php?id=87944",
                "section": "Алгебра и арифметика",
                "topics": ["Арифметика"],
                "grades": [5, 6],
                "difficulty_raw": 7,
                "prompt": r"Вычислите \(2^3 + 1\).",
                "hint": "",
                "solution": "8 + 1 = 9",
                "answer": "9",
                "has_figure": False,
            }
            (pr_dir / "problems.jsonl").write_text(json.dumps(pr_row, ensure_ascii=False) + "\n", encoding="utf-8")

            # 3. ptlab_vertical markdown
            pt_dir = lib / "08-veroyatnost-i-statistika" / "ptlab-vertical" / "md"
            pt_dir.mkdir(parents=True)
            (pt_dir / "7-klass-veroyatnost.md").write_text(
                "# Классическая вероятность\n\n1. Монету бросают один раз. Найдите вероятность выпадения орла.\n\n## Ответы\n1. 0,5\n",
                encoding="utf-8",
            )

            # 4. vasmirnov_didakt markdown
            vs_dir = lib / "07-geometriya" / "smirnov-didakt" / "md"
            vs_dir.mkdir(parents=True)
            (vs_dir / "Didakt7.md").write_text(
                "# Смежные углы\n\n1. Один из смежных углов равен $60^\\circ$. Найдите второй угол. Ответ: $120^\\circ$.\n",
                encoding="utf-8",
            )

            cands = ec.extract_all(lib)

        sources = {c["source"] for c in cands}
        self.assertEqual(sources, {"sdamgia", "problems_ru", "ptlab_vertical", "vasmirnov_didakt"})
        by_src = {c["source"]: c for c in cands}
        self.assertEqual(by_src["sdamgia"]["prompt"], r"Найдите значение выражения $\frac{3}{4} + 0,25$.")
        self.assertFalse(by_src["sdamgia"]["needs_llm_math_cleanup"])
        self.assertEqual(by_src["problems_ru"]["prompt"], "Вычислите $2^3 + 1$.")
        self.assertEqual(by_src["problems_ru"]["difficulty_hint"], 5)  # raw 7 -> calibrated olympiad 5
        self.assertIsNone(by_src["problems_ru"]["textbook_id"])
        self.assertEqual(by_src["ptlab_vertical"]["raw_answer"], "0,5")
        self.assertEqual(by_src["ptlab_vertical"]["grade"], 7)
        self.assertEqual(by_src["vasmirnov_didakt"]["raw_answer"], r"$120^\circ$")

    def test_empty_mathjax_delimiters_and_escaped_dollars(self) -> None:
        self.assertEqual(ec._normalize_inline_latex(r"Текст \(\) и \[  \] и \(x+1\)."), "Текст  и  и $x+1$.")
        self.assertFalse(ec._has_unbalanced_dollars(r"Цена 5\$ и $x = 1$."))
        self.assertTrue(ec._has_unbalanced_dollars(r"Незакрытая $x = 1."))
        self.assertTrue(ec._has_unbalanced_dollars(r"Двойной слеш \\$ не закрыт"))

    def test_text_layer_textbook_extraction_and_corruption_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "atanasyan-7-9.md"
            filler = "\n".join(f"Текст теории {i}." for i in range(60))
            p.write_text(
                f"{filler}\n"
                "Глава I\n"
                "Глава I8\n"
                "3 Проведите три прямые так, чтобы каждые две из них пере\u00ad\n"
                "секались. Сколько получилось точек?\n"
                "Глава VI\n"
                "365 Найдите периметр параллелограмма со сторонами 4 см и 7 см.\n"
                "366 Найдите площадь, если ответ равен половине стороны a.\n"
                + "\n" * 160
                + "Ответы и указания\n"
                "7 класс\n"
                "Глава I\n"
                "3. Три точки или одна точка.\n"
                "8 класс\n"
                "Глава VI\n"
                "365. 22 см. 366. a 2.\n"
                "Предметный указатель\n",
                encoding="utf-8",
            )
            spec = [s for s in ec.TEXT_LAYER_TEXTBOOK_SPECS if s.slug == "atanasyan-7-9"][0]
            items = ec.extract_text_layer_textbook_file(p, spec)
            by_num = {it["exercise_number"]: it for it in items}
            self.assertIn("3", by_num)
            self.assertEqual(by_num["3"]["grade"], 7)
            self.assertIn("пересекались", by_num["3"]["prompt"])
            self.assertFalse(by_num["3"]["has_dirty_ocr"])
            self.assertIn("365", by_num)
            self.assertEqual(by_num["365"]["grade"], 8)
            self.assertEqual(by_num["365"]["topic_hint"], "Четырёхугольники")
            self.assertFalse(by_num["365"]["has_dirty_ocr"])
            # Broken PDF vertical fraction `a 2` (from a/2) must be flagged dirty!
            self.assertIn("366", by_num)
            self.assertTrue(by_num["366"]["has_dirty_ocr"])

        self.assertTrue(ec._has_text_layer_math_corruption("Вычислите.", "4 2 3"))
        self.assertTrue(ec._has_text_layer_math_corruption("Найдите значение.", "15 16"))
        self.assertFalse(ec._has_text_layer_math_corruption("Сколько всего?", "11 520 см3"))

    def test_pogorelov_cmap_prasolov_worksheets_and_difficulty_calibration(self) -> None:
        # 1. Pogorelov CMap decoder (`/matNNN` + `ш`-hyphens)
        decoded = ec.decode_pogorelov_cmap(
            "Разош\nбьём угол /mat491 = 22/mat16536/mat113 и /mat91ABC, если a /mat45 b и какойшнибудь луч."
        )
        self.assertIn("Разобьём", decoded)
        self.assertIn("∠1 = 22°36'", decoded)
        self.assertIn("△ABC", decoded)
        self.assertIn("a ∥ b", decoded)
        self.assertIn("какой-нибудь", decoded)

        # 2. Difficulty calibration for EGE #18/#19, OGE #25, problems.ru, and starred textbook exercises
        self.assertEqual(ec._sdamgia_difficulty("ege", "18"), 5)
        self.assertEqual(ec._sdamgia_difficulty("ege", "19"), 5)
        self.assertEqual(ec._sdamgia_difficulty("ege", "6"), 2)
        self.assertEqual(ec._sdamgia_difficulty("oge", "25"), 5)
        self.assertEqual(ec._sdamgia_difficulty("oge", "12"), 2)
        self.assertEqual(ec._sdamgia_difficulty("egeb", "20"), 3)
        self.assertEqual(ec._map_difficulty_10_to_5(2), 2)
        self.assertEqual(ec._map_difficulty_10_to_5(4), 4)
        self.assertEqual(ec._map_difficulty_10_to_5(5), 5)
        self.assertEqual(ec._compute_textbook_difficulty(3, 10, is_starred=True), 5)

        # 3. Prasolov planimetry chapter-paired problem + solution extraction
        with tempfile.TemporaryDirectory() as tmp:
            extra = Path(tmp)
            filler = "\n".join(f"Оглавление {i}" for i in range(360))
            (extra / "prasolov-planimetry.md").write_text(
                f"{filler}\n"
                "Глава 1. Подобные треугольники\n"
                "1.1. Основания AD и BC трапеции ABCD равны 6 и 4. Найдите отрезок на средней линии.\n"
                "Решения\n"
                "1.1. По свойству средней линии отрезок равен полуразности оснований. Ответ: 1.\n"
                "Глава 20. Геометрические неравенства\n"
                "20.2*. Докажите свойство диагоналей произвольной трапеции ABCD.\n"
                "Решения\n"
                "20.2. Проведём прямую через середины сторон и применим подобие.\n",
                encoding="utf-8",
            )
            pr_items = ec.extract_prasolov_planimetry(extra / "prasolov-planimetry.md")
            self.assertEqual(len(pr_items), 2)
            by_ex = {it["exercise_number"]: it for it in pr_items}
            self.assertEqual(by_ex["1.1"]["textbook_id"], "prasolov-planimetry")
            self.assertEqual(by_ex["1.1"]["raw_answer"], "1")
            self.assertEqual(by_ex["1.1"]["difficulty_hint"], 4)
            self.assertEqual(by_ex["20.2"]["difficulty_hint"], 5)

            # 4. Vysotsky ViS worksheet extraction
            (extra / "vysotsky-listki-9.md").write_text(
                "# Рабочие листки\n"
                "Испытания Бернулли\n"
                "1. Монету бросают 5 раз. Найдите вероятность ровно двух орлов.\n"
                "2*. Игральный кубик бросают 6 раз. Найдите вероятность выпадения шестёрки хотя бы один раз.\n",
                encoding="utf-8",
            )
            vl_items = ec.extract_vysotsky_worksheets(extra)
            self.assertEqual(len(vl_items), 2)
            self.assertEqual(vl_items[0]["topic_hint"], "Испытания Бернулли")
            self.assertEqual(vl_items[1]["difficulty_hint"], 5)

    def test_vilenkin_5_part2_spec_includes_page_170_answers(self) -> None:
        spec = [s for s in ec.TEXTBOOK_SPECS if s.slug == "vilenkin-5-part2"][0]
        self.assertEqual(spec.body_pages, (3, 169))
        self.assertEqual(spec.answer_pages, (170, 174))
        self.assertEqual(spec.grade, 5)
        self.assertEqual(spec.num_style, "dotted")
        fixture = (
            "## Страница 12\n"
            "§ 5. Обыкновенные дроби\n"
            "5.22. Масса груза равна 504 кг. Найдите массу половины груза.\n"
            "## Страница 170\n"
            "# ОТВЕТЫ\n"
            "## § 5. Обыкновенные дроби\n"
            "5.22. 252 кг.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "vilenkin-5-part2-gpu-ocr.md"
            p.write_text(fixture, encoding="utf-8")
            items = ec.extract_textbook_file(p, spec)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["textbook_id"], "vilenkin-5-part2")
        self.assertEqual(items[0]["exercise_number"], "5.22")
        self.assertEqual(items[0]["raw_answer"], "252 кг")

    def test_alimov_10_11_spec_grades_cutoff_and_high_numbers(self) -> None:
        spec = next(s for s in ec.TEXTBOOK_SPECS if s.slug == "alimov-10-11")
        self.assertEqual(spec.num_style, "int_nodot")
        self.assertEqual(spec.body_pages, (5, 432))
        self.assertEqual(spec.answer_pages, (433, 459))
        fixture = (
            "## Страница 10\n"
            "§ 2. Действительные числа\n"
            "**4** 1) Вычислите значение $2 + 2$.\n"
            "© АО «Издательство «Просвещение» для коллекции ООО «ЭБС Лань»\n"
            "## Страница 250\n"
            "§ 48. Геометрический смысл производной\n"
            "**878** Найдите производную функции $f(x) = x^2$ в точке $x_0 = 3$.\n"
            "## Страница 350\n"
            "§ 65. Вероятность события\n"
            "**1120** Найдите вероятность выпадения чётного числа очков на кубике.\n"
            "## Страница 431\n"
            "§ 5. Повторение\n"
            "**1606** Решите уравнение $x^2 - 9 = 0$.\n"
            "## Страница 433\n"
            "# Ответы и указания\n"
            "4. 1) 4.\n"
            "## Страница 447\n"
            "**878.** 6.\n"
            "## Страница 452\n"
            "**1120.** 0,5.\n"
            "## Страница 459\n"
            "1606. $\\pm 3$.\n"
            "**Ответы к заданиям «Проверь себя!»**\n"
            "Глава I. 4. 999.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "alimov-10-11-gpu-ocr.md"
            p.write_text(fixture, encoding="utf-8")
            items = ec.extract_textbook_file(p, spec)
        by_num = {it["exercise_number"]: it for it in items}
        self.assertEqual(set(by_num), {"4", "878", "1120", "1606"})
        self.assertEqual(by_num["4"]["raw_answer"], "4")
        self.assertNotIn("ЭБС Лань", by_num["4"]["prompt"])
        self.assertEqual((by_num["4"]["grade"], by_num["4"]["subject"]), (10, "Алгебра и начала математического анализа"))
        self.assertEqual((by_num["878"]["grade"], by_num["878"]["subject"]), (11, "Алгебра и начала математического анализа"))
        self.assertEqual((by_num["1120"]["grade"], by_num["1120"]["subject"]), (11, "Вероятность и статистика"))
        self.assertEqual((by_num["1606"]["grade"], by_num["1606"]["raw_answer"]), (11, r"$\pm 3$"))

    def test_reserve_vysotsky_merzlyak6_galitsky_skanavi_parsers(self) -> None:
        # 1. Vysotsky ViS: skips **Вопросы**, handles Roman chapters + **361**. dot outside bold + *Указание*. + wrapped `15 лет`
        vis_spec = next(s for s in ec.TEXTBOOK_SPECS if s.slug == "vysotsky-vis-10-11")
        vis_fixture = (
            "## Страница 6\n"
            "I Представление данных и описательная статистика\n"
            "**Вопросы**\n"
            "1 Что такое среднее арифметическое?\n"
            "15 Как определить выброс?\n"
            "**Задачи**\n"
            "**1** Найдите среднее арифметическое чисел 4 и 8.\n"
            "15 лет, 16 лет и 17 лет — это просто продолжение текста.\n"
            "**15** Найдите медиану набора чисел 3, 7, 11.\n"
            "## Страница 205\n"
            "# X Элементы математической статистики\n"
            "**Задачи**\n"
            "**361** Найдите выборочное среднее набора чисел 2, 4, 6.\n"
            "## Страница 290\n"
            "ОТВЕТЫ\n"
            "### Глава I\n"
            "**1.** 6. **15.** 7. *Указание*. Упорядочите числа.\n"
            "## Страница 295\n"
            "**361**. 4.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "vysotsky-vis-10-11-gpu-ocr.md"
            p.write_text(vis_fixture, encoding="utf-8")
            vis_items = ec.extract_textbook_file(p, vis_spec)
        by_num = {it["exercise_number"]: it for it in vis_items}
        self.assertEqual(set(by_num), {"1", "15", "361"})
        self.assertIn("среднее арифметическое чисел 4 и 8", by_num["1"]["prompt"])
        self.assertNotIn("Что такое", by_num["1"]["prompt"])
        self.assertEqual(by_num["1"]["grade"], 10)
        self.assertIn("медиану набора чисел", by_num["15"]["prompt"])
        self.assertEqual(by_num["15"]["raw_answer"], "7")
        self.assertEqual(by_num["15"]["hint"], "Упорядочите числа.")
        self.assertEqual(by_num["361"]["grade"], 11)
        self.assertEqual(by_num["361"]["raw_answer"], "4")

        # 2. Merzlyak-6 bold_answer_nums guard: unbolded `942.` numeric answer must NOT hijack monotonicity!
        m6_spec = next(s for s in ec.TEXTBOOK_SPECS if s.slug == "merzlyak-6")
        m6_fixture = (
            "## Страница 10\n"
            "Глава 1. Делимость чисел\n"
            "§ 1. Делители и кратные\n"
            "**90.** Вычислите значение $314 \\cdot 3$.\n"
            "**91.** Найдите сумму $10 + 15$.\n"
            "**Задача от мудрой совы**\n"
            "**92.** Логическая задача.\n"
            "## Страница 293\n"
            "**Ответы и указания к упражнениям**\n"
            "**90.** 942. **91.** 25. **92.** Да.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "merzlyak-6-gpu-ocr.md"
            p.write_text(m6_fixture, encoding="utf-8")
            m6_items = ec.extract_textbook_file(p, m6_spec)
        m6_by = {it["exercise_number"]: it for it in m6_items}
        self.assertEqual(set(m6_by), {"90", "91", "92"})
        self.assertEqual(m6_by["90"]["raw_answer"], "942")
        self.assertEqual(m6_by["91"]["raw_answer"], "25")
        self.assertNotIn("мудрой совы", m6_by["91"]["prompt"])

        # 3. Galitsky 8-9: grade 8 vs 9 split and clean cutoff before ТЕМАТИЧЕСКИЕ СЕРИИ / *Серия 1.*
        gal_spec = next(s for s in ec.TEXTBOOK_SPECS if s.slug == "galitsky-8-9")
        gal_fixture = (
            "## Страница 4\n"
            "§ 1. ПОВТОРЕНИЕ\n"
            "**1.1.** Вычислите $2 + 3$.\n"
            "## Страница 180\n"
            "§ 13. ТРИГОНОМЕТРИЯ\n"
            "**13.201.** Найдите $\\sin 30^\\circ$.\n"
            "**ТЕМАТИЧЕСКИЕ СЕРИИ ДЛЯ ОРГАНИЗАЦИИ ЗАКЛЮЧИТЕЛЬНОГО ПОВТОРЕНИЯ**\n"
            "**1.1.** Повторный номер из серии.\n"
            "## Страница 226\n"
            "# ОТВЕТЫ\n"
            "**1.1.** 5.\n"
            "## Страница 265\n"
            "13.201. 0,5.\n"
            "*Серия 1.*\n"
            "1. Нет.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "galitsky-8-9-gpu-ocr.md"
            p.write_text(gal_fixture, encoding="utf-8")
            gal_items = ec.extract_textbook_file(p, gal_spec)
        gal_by = {it["exercise_number"]: it for it in gal_items}
        self.assertEqual(set(gal_by), {"1.1", "13.201"})
        self.assertEqual(gal_by["1.1"]["grade"], 8)
        self.assertEqual(gal_by["13.201"]["grade"], 9)
        self.assertEqual(gal_by["13.201"]["raw_answer"], "0,5")
        self.assertNotIn("Серия", gal_by["13.201"]["raw_answer"])
        self.assertNotIn("ТЕМАТИЧЕСКИЕ", gal_by["13.201"]["prompt"])

        # 4. Skanavi: Группа А/Б/В difficulty, bare-formula prefix, chapter subject/grade map, EOF key strip
        sk_spec = next(s for s in ec.TEXTBOOK_SPECS if s.slug == "skanavi")
        sk_fixture = (
            "## Страница 8\n"
            "ЧАСТЬ I. Арифметика, алгебра, геометрия\n"
            "**ГЛАВА 1. Арифметические действия**\n"
            "Группа А\n"
            "1.001. $$\\frac{10}{2} + 3$$\n"
            "## Страница 220\n"
            "**ГЛАВА 10. Задачи по планиметрии**\n"
            "**Группа В**\n"
            "10.012. Стороны треугольника равны 3, 4 и 5. Найдите его площадь.\n"
            "## Страница 473\n"
            "**ВАРИАНТЫ ЗАДАНИЙ ДЛЯ САМОПРОВЕРКИ**\n"
            "1.001. Игнорировать.\n"
            "## Страница 492\n"
            "ОТВЕТЫ\n"
            "1.001. 8. 10.012. 6. **10.013.**\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "skanavi-gpu-ocr.md"
            p.write_text(sk_fixture, encoding="utf-8")
            sk_items = ec.extract_textbook_file(p, sk_spec)
        sk_by = {it["exercise_number"]: it for it in sk_items}
        self.assertEqual(set(sk_by), {"1.001", "10.012"})
        self.assertTrue(sk_by["1.001"]["prompt"].startswith("Вычислите значение выражения:"))
        self.assertEqual(sk_by["1.001"]["difficulty_hint"], 3)
        self.assertEqual(sk_by["1.001"]["subject"], "Алгебра")
        self.assertEqual(sk_by["10.012"]["difficulty_hint"], 5)
        self.assertEqual(sk_by["10.012"]["subject"], "Геометрия")
        self.assertEqual(sk_by["10.012"]["raw_answer"], "6")

    def test_ziv_7_geom_parser_and_scans_reserve_discovery(self) -> None:
        ziv_fixture = (
            "## Страница 8\n"
            "**САМОСТОЯТЕЛЬНЫЕ РАБОТЫ**\n"
            "**ВАРИАНТ 1**\n"
            "**С—1 (Рис. 1)**\n"
            "1. Пересекаются ли отрезки $AB$ и $CD$?\n"
            "**С—5**\n"
            "1. Смежные углы относятся как $4 : 1$. Найдите эти углы.\n"
            "## Страница 74\n"
            "**КОНТРОЛЬНЫЕ РАБОТЫ**\n"
            "**К—1**\n"
            "**Вариант 2**\n"
            "1°. Один из смежных углов равен $50^\\circ$. Найдите второй угол.\n"
            "2. На отрезке отмечена точка.\n"
            "## Страница 107\n"
            "**ОТВЕТЫ И УКАЗАНИЯ**\n"
            "**Самостоятельные работы**\n"
            "**С—1**\n"
            "* *Вар. 1.* 1. Нет.\n"
            "**С—5**\n"
            "* *Вар. 1.* 1. $36^\\circ$ и $144^\\circ$.\n"
            "## Страница 125\n"
            "# Контрольные работы\n"
            "## К—1\n"
            "*Вар. 2.* 1. $130^\\circ$. 2. Задача решается аналогично задаче 1 варианта 1.\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            lib = Path(tmp)
            sr = lib / "01-uchebniki" / "scans-reserve"
            sr.mkdir(parents=True)
            (sr / "ziv-7-geom-gpu-ocr.md").write_text(ziv_fixture, encoding="utf-8")
            items = ec.extract_all_textbooks(lib)
        by_ex = {it["exercise_number"]: it for it in items}
        # Cross-reference-only answer (`Задача решается аналогично задаче...`) is skipped!
        self.assertEqual(set(by_ex), {"С-1-В1-1", "С-5-В1-1", "К-1-В2-1"})
        # Work header `(Рис. 1)` propagates `has_figure=True`!
        self.assertTrue(by_ex["С-1-В1-1"]["has_figure"])
        self.assertFalse(by_ex["С-5-В1-1"]["has_figure"])
        self.assertEqual(by_ex["С-5-В1-1"]["textbook_id"], "ziv-7-geom")
        self.assertEqual(by_ex["С-5-В1-1"]["raw_answer"], r"$36^\circ$ и $144^\circ$")
        self.assertEqual(by_ex["К-1-В2-1"]["difficulty_hint"], 3)
        self.assertEqual(by_ex["К-1-В2-1"]["raw_answer"], r"$130^\circ$")

    def test_nikolsky_5_6_extra_specs_and_strict_corruption_guard(self) -> None:
        slugs = {s.slug: s for s in ec.TEXT_LAYER_TEXTBOOK_SPECS}
        self.assertIn("nikolsky-5", slugs)
        self.assertIn("nikolsky-6", slugs)
        self.assertEqual(slugs["nikolsky-5"].subdir, "extra")
        self.assertEqual(slugs["nikolsky-6"].subdir, "extra")
        # Expanded corruption guard catches broken fractions (`2 5 которого`) & flattened superscripts (`(− 1)2`)
        self.assertTrue(ec._has_text_layer_math_corruption("Найдите число, 2 5 которого равны 60.", "150"))
        self.assertTrue(ec._has_text_layer_math_corruption("Вычислите: (− 1)2.", "1"))
        self.assertFalse(ec._has_text_layer_math_corruption("Разделите 900 р. в отношении 5 : 4.", "500 и 400 р"))


class TestVerifySympy(unittest.TestCase):
    def test_number_classification_and_guards(self) -> None:
        t, v, vs_, _ = vs.classify_answer("2,5", "Найдите значение выражения:")
        self.assertEqual((t, v, vs_), ("number", 2.5, []))

        t2, v2, _, _ = vs.classify_answer("11 592", "Вычислите:")
        self.assertEqual((t2, v2), ("number", 11592))

        t3, v3, _, _ = vs.classify_answer("208 т", "Сколько всего зерна отвезли на элеватор?")
        self.assertEqual((t3, v3), ("number", 208))

        # Multi-root and ± now classify as `number_set` (never coerced to single scalar `number`!),
        # while repeating decimals and coordinate pairs stay `open`!
        self.assertEqual(vs.classify_answer("2; -2", "Решите уравнение:")[:2], ("number_set", [-2, 2]))
        self.assertEqual(vs.classify_answer(r"$\pm 3$", "Решите уравнение:")[:2], ("number_set", [-3, 3]))
        self.assertEqual(vs.classify_answer("0,(142857)", "Представьте в виде дроби:")[0], "open")

    def test_number_set_classification_and_sympy_verify(self) -> None:
        self.assertEqual(vs.classify_answer("-2; 5", "Решите уравнение:")[:2], ("number_set", [-2, 5]))
        self.assertEqual(vs.classify_answer("±3", "Решите уравнение:")[:2], ("number_set", [-3, 3]))
        self.assertEqual(
            vs.classify_answer("x_1 = -1, x_2 = 4", "Решите уравнение:")[:2],
            ("number_set", [-1, 4]),
        )
        self.assertEqual(
            vs.classify_answer("3; 1; 2; 1.000000001", "Найдите корни:")[:2],
            ("number_set", [1, 2, 3]),
        )
        self.assertEqual(
            vs.classify_answer(r"$0; \pm 2$", "Решите уравнение:")[:2],
            ("number_set", [-2, 0, 2]),
        )
        # Russian decimal commas inside `;`-separated sets MUST NOT be split on `,`!
        self.assertEqual(
            vs.classify_answer("0; 0,2", "Решите уравнение:")[:2],
            ("number_set", [0, 0.2]),
        )
        self.assertEqual(
            vs.classify_answer("-1,5; 2,5", "Решите уравнение:")[:2],
            ("number_set", [-1.5, 2.5]),
        )

        # Guards: coordinate pairs & multi-variable systems MUST NOT become `number_set`!
        self.assertEqual(vs.classify_answer("(2; 5)", "Решите систему уравнений:")[0], "open")
        self.assertEqual(vs.classify_answer("x = 1, y = 2", "Решите систему уравнений:")[0], "open")

        # Multi-root SymPy equation verification & mismatch detection
        ok_rec = vs.verify_record(
            {
                "prompt": "Решите уравнение: $x^2 - 5x + 6 = 0$.",
                "raw_answer": "3; 2",
                "options": None,
            }
        )
        self.assertEqual(ok_rec["inferred_type"], "number_set")
        self.assertEqual(ok_rec["normalized_answer"], [2, 3])
        self.assertEqual(ok_rec["sympy_status"], "verified")

        bad_rec = vs.verify_record(
            {
                "prompt": "Решите уравнение: $x^2 - 5x + 6 = 0$.",
                "raw_answer": "1; 3",
                "options": None,
            }
        )
        self.assertEqual(bad_rec["inferred_type"], "number_set")
        self.assertEqual(bad_rec["sympy_status"], "mismatch")

    def test_interval_classification_and_sympy_verify(self) -> None:
        t1, v1, _, _ = vs.classify_answer(r"$(-\infty; 2]$", "Решите неравенство:")
        self.assertEqual((t1, v1), ("interval", r"(-\infty; 2]"))

        t2, v2, _, _ = vs.classify_answer(r"$(-1; 3) \cup [5; +\infty)$", "Решите неравенство:")
        self.assertEqual((t2, v2), ("interval", r"(-1; 3) \cup [5; +\infty)"))

        t3, v3, _, _ = vs.classify_answer(r"$\emptyset$", "Решите неравенство:")
        self.assertEqual((t3, v3), ("interval", r"\emptyset"))

        t4, v4, _, _ = vs.classify_answer(r"$(-\infty; +\infty)$", "Решите неравенство:")
        self.assertEqual((t4, v4), ("interval", r"(-\infty; +\infty)"))

        # Adjacent intervals merge cleanly
        t5, v5, _, _ = vs.classify_answer(r"$(-\infty; 2] \cup (2; 5]$", "Решите неравенство:")
        self.assertEqual((t5, v5), ("interval", r"(-\infty; 5]"))

        # Invalid intervals MUST be rejected -> open!
        for bad_iv in (
            r"$[5; 2]$",            # inverted
            r"$[-\infty; 1]$",      # closed -infinity
            r"$(0; +\infty]$",      # closed +infinity
            r"$(2; 2)$",            # degenerate open
        ):
            self.assertEqual(
                vs.classify_answer(bad_iv, "Решите неравенство:")[0],
                "open",
                f"Expected open for invalid interval {bad_iv!r}",
            )

        # Open `(2; 5)` on system/coordinate prompt MUST stay `open`, NOT `interval`!
        self.assertEqual(vs.classify_answer("(2; 5)", "Решите систему уравнений:")[0], "open")
        # Open `(-2; 2)` on inequality prompt IS an `interval` and SymPy-verified!
        iv_ok = vs.verify_record(
            {
                "prompt": "Решите неравенство: $x^2 - 4 < 0$.",
                "raw_answer": "(-2; 2)",
                "options": None,
            }
        )
        self.assertEqual(iv_ok["inferred_type"], "interval")
        self.assertEqual(iv_ok["normalized_answer"], "(-2; 2)")
        self.assertEqual(iv_ok["sympy_status"], "verified")

        iv_bad = vs.verify_record(
            {
                "prompt": "Решите неравенство: $x^2 - 4 < 0$.",
                "raw_answer": "(-3; 3)",
                "options": None,
            }
        )
        self.assertEqual(iv_bad["inferred_type"], "interval")
        self.assertEqual(iv_bad["sympy_status"], "mismatch")

    def test_fraction_and_mixed_number_normalization(self) -> None:
        t1, v1, _, _ = vs.classify_answer(r"$-\frac{13}{30}$", "Вычислите:")
        self.assertEqual((t1, v1), ("fraction", "-13/30"))

        t2, v2, _, _ = vs.classify_answer("1 2/3", "Вычислите:")
        self.assertEqual((t2, v2), ("fraction", "5/3"))

        t3, v3, _, _ = vs.classify_answer(r"$-2\frac{1}{4}$", "Вычислите:")
        self.assertEqual((t3, v3), ("fraction", "-9/4"))

        # Reduced fraction with q == 1 becomes exact integer number
        t4, v4, _, _ = vs.classify_answer(r"$\frac{6}{2}$", "Вычислите:")
        self.assertEqual((t4, v4), ("number", 3))

        # Division by zero rejected -> open
        self.assertEqual(vs.classify_answer("5/0", "Вычислите:")[0], "open")

    def test_expression_ts_compatibility_guard(self) -> None:
        # Supported expressions
        t1, v1, vars1, _ = vs.classify_answer(r"$x^2 + 3x$", "Упростите выражение:")
        self.assertEqual(t1, "expression")
        self.assertEqual(vars1, ["x"])
        self.assertEqual(v1, "x^2 + 3x")

        t2, v2, vars2, _ = vs.classify_answer(r"$\frac{a+b}{a-b}$", "Упростите выражение:")
        self.assertEqual(t2, "expression")
        self.assertEqual(vars2, ["a", "b"])

        t3, v3, vars3, _ = vs.classify_answer(r"$\sin(x) + \sqrt{2}$", "Упростите:")
        self.assertEqual(t3, "expression")
        self.assertEqual(vars3, ["x"])

        # Arbitrary-base logs and degrees (now supported in updated `expression.ts`)
        t_log1, _, vars_log1, _ = vs.classify_answer(r"$\log_{2}(x)$", "Упростите:")
        self.assertEqual((t_log1, vars_log1), ("expression", ["x"]))

        t_log2, _, vars_log2, _ = vs.classify_answer(r"$\log_{a}(x + 1)$", "Упростите:")
        self.assertEqual((t_log2, vars_log2), ("expression", ["a", "x"]))

        t_log3, _, vars_log3, _ = vs.classify_answer("log_2(8)", "Упростите:")
        self.assertEqual((t_log3, vars_log3), ("expression", []))

        t_deg1, _, vars_deg1, _ = vs.classify_answer(r"$30^\circ$", "Найдите угол:")
        self.assertEqual((t_deg1, vars_deg1), ("expression", []))

        t_deg2, _, vars_deg2, _ = vs.classify_answer("30°", "Найдите угол:")
        self.assertEqual((t_deg2, vars_deg2), ("expression", []))

        # SymPy evaluates `\sin(30^\circ)` and `\log_{2}(8)` accurately
        r_sin30 = vs.verify_record(
            {"prompt": r"Вычислите: $\sin(30^\circ)$.", "raw_answer": r"$\frac{1}{2}$", "options": None}
        )
        self.assertEqual(r_sin30["sympy_status"], "verified")

        r_log2 = vs.verify_record(
            {"prompt": r"Вычислите: $\log_{2}(8)$.", "raw_answer": "3", "options": None}
        )
        self.assertEqual(r_log2["sympy_status"], "verified")

        # Unsupported by expression.ts -> MUST stay open!
        for bad in (
            r"$x < 3$",
            r"$x \ge 5$",
            r"$\pm\sqrt{2}$",
            r"$(2; 5)$",
            "x = 1, y = 2",
            "x_1 + 2",              # subscript only allowed on `log_`
            "sin_2(x)",             # subscript only allowed on `log_`
            "log_1(x)",             # invalid log base == 1 -> no real domain
            "log_(-2)(x)",          # invalid log base <= 0 -> no real domain
            r"$\sqrt{-x^2 - 1}$",  # no real domain!
        ):
            t_bad, _, _, _ = vs.classify_answer(bad, "Решите задачу:")
            self.assertEqual(t_bad, "open", f"Expected open for {bad!r}, got {t_bad!r}")

    def test_choice_classification(self) -> None:
        t, v, _, _ = vs.classify_answer("Б", "Выберите ответ:", options=["А", "Б", "В", "Г"])
        self.assertEqual((t, v), ("choice", "Б"))

    def test_sympy_arithmetic_algebra_equation_and_mismatch(self) -> None:
        # 1. Verified arithmetic
        r1 = vs.verify_record(
            {
                "prompt": r"Найдите значение выражения $(3,9 - 2,4) \cdot 8,2$.",
                "raw_answer": "12,3",
                "options": None,
            }
        )
        self.assertEqual(r1["inferred_type"], "number")
        self.assertEqual(r1["normalized_answer"], 12.3)
        self.assertEqual(r1["sympy_status"], "verified")

        # 1b. Partially-wrapped OCR arithmetic after colon (`$(2786 + 886)$ : 8.`)
        r1b = vs.verify_record(
            {
                "prompt": "Вычислите: $(2786 + 886)$ : 8.",
                "raw_answer": "459",
                "options": None,
            }
        )
        self.assertEqual(r1b["inferred_type"], "number")
        self.assertEqual(r1b["normalized_answer"], 459)
        self.assertEqual(r1b["sympy_status"], "verified")

        # 2. Mismatched arithmetic
        r2 = vs.verify_record(
            {
                "prompt": r"Вычислите: $\frac{1}{2} + \frac{1}{3}$.",
                "raw_answer": r"$\frac{2}{5}$",
                "options": None,
            }
        )
        self.assertEqual(r2["inferred_type"], "fraction")
        self.assertEqual(r2["normalized_answer"], "2/5")
        self.assertEqual(r2["sympy_status"], "mismatch")
        self.assertEqual(r2["sympy_computed"], "5/6")
        self.assertIsNotNone(r2["sympy_note"])

        # 3. Substitution evaluation
        r3 = vs.verify_record(
            {
                "prompt": r"Найдите значение дроби: $\frac{a-8}{2a+5}$ при $a = -2$.",
                "raw_answer": "-10",
                "options": None,
            }
        )
        self.assertEqual(r3["inferred_type"], "number")
        self.assertEqual(r3["normalized_answer"], -10)
        self.assertEqual(r3["sympy_status"], "verified")

        # 4. Algebraic simplification (verified + mismatch)
        r4 = vs.verify_record(
            {
                "prompt": r"Упростите выражение: $2x^2 + 3x - x^2$.",
                "raw_answer": r"$x^2 + 3x$",
                "options": None,
            }
        )
        self.assertEqual(r4["inferred_type"], "expression")
        self.assertEqual(r4["sympy_status"], "verified")

        r4_bad = vs.verify_record(
            {
                "prompt": r"Упростите выражение: $2x^2 + 3x - x^2$.",
                "raw_answer": r"$3x^2 + 3x$",
                "options": None,
            }
        )
        self.assertEqual(r4_bad["sympy_status"], "mismatch")

        # 5. Equation solving (verified + OCR mismatch catch + OGE smaller root)
        r5 = vs.verify_record(
            {
                "prompt": r"Решите уравнение: $2x + 3 = 11$.",
                "raw_answer": "$x = 4$",
                "options": None,
            }
        )
        self.assertEqual(r5["inferred_type"], "number")
        self.assertEqual(r5["normalized_answer"], 4)
        self.assertEqual(r5["sympy_status"], "verified")

        r5_bad = vs.verify_record(
            {
                "prompt": r"Решите уравнение: $x^2 - 36 = 0$.",
                "raw_answer": "5",
                "options": None,
            }
        )
        self.assertEqual(r5_bad["sympy_status"], "mismatch")

        r5_min = vs.verify_record(
            {
                "prompt": r"Решите уравнение $x^2 - 5x + 6 = 0$. Если уравнение имеет более одного корня, в ответ запишите меньший из корней.",
                "raw_answer": "2",
                "options": None,
            }
        )
        self.assertEqual(r5_min["sympy_status"], "verified")

        # 6. Word problem -> parsed (not mismatch), open proof -> skipped
        r6 = vs.verify_record(
            {
                "prompt": "В корзине было 5 яблок, добавили ещё 3. Сколько яблок стало?",
                "raw_answer": "8",
                "options": None,
            }
        )
        self.assertEqual(r6["inferred_type"], "number")
        self.assertEqual(r6["sympy_status"], "parsed")

        r7 = vs.verify_record(
            {
                "prompt": "Докажите, что сумма углов треугольника равна 180 градусам.",
                "raw_answer": "Доказательство по параллельной прямой",
                "options": None,
            }
        )
        self.assertEqual(r7["inferred_type"], "open")
        self.assertEqual(r7["sympy_status"], "skipped")

    def test_sympy_guard_multi_radical_equation_skips_fast(self) -> None:
        # Guard 1: >= 2 variable-bearing radicals (tb-nikolsky-9-366-g) must skip `sp.solve`
        # instead of exploding RAM inside SymPy `unrad()`, falling back cleanly to `"parsed"`.
        t0 = time.monotonic()
        rec = vs.verify_record(
            {
                "prompt": r"Решите уравнение: $\frac{1}{\sqrt{x^2 - 6x + 10}} + \frac{2}{\sqrt{x^2 - 6x + 13}} = 2$.",
                "raw_answer": "-3",
                "options": None,
            }
        )
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 2.0)
        self.assertEqual(rec["inferred_type"], "number")
        self.assertEqual(rec["normalized_answer"], -3)
        self.assertEqual(rec["sympy_status"], "parsed")

        # Single-radical equation remains verified
        single_rad = vs.verify_record(
            {
                "prompt": r"Решите уравнение: $\sqrt{15 - 2x} = 3$.",
                "raw_answer": "3",
                "options": None,
            }
        )
        self.assertEqual(single_rad["sympy_status"], "verified")

    def test_sympy_guard_decimal_exponent_equation_verifies_fast(self) -> None:
        # Guard 2: decimal-exponent equation (sdamgia-ege-509413) must solve & verify quickly
        # with `rational=False` (avoiding degree-37 rational conversion blowup).
        t0 = time.monotonic()
        rec = vs.verify_record(
            {
                "prompt": r"Найдите корень уравнения $7^{18,5x + 0,7} = \frac{1}{343}$.",
                "raw_answer": "-0,2",
                "options": None,
            }
        )
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 2.0)
        self.assertEqual(rec["inferred_type"], "number")
        self.assertEqual(rec["normalized_answer"], -0.2)
        self.assertEqual(rec["sympy_status"], "verified")

        # Non-polynomial / high-degree / >= 3 variable-exponent equations skip cleanly to `"parsed"`
        non_poly_exp = vs.verify_record(
            {
                "prompt": r"Решите уравнение: $2^{\frac{x^2 + 1}{x + 1}} = 4$.",
                "raw_answer": "1",
                "options": None,
            }
        )
        self.assertEqual(non_poly_exp["sympy_status"], "parsed")

        three_exp = vs.verify_record(
            {
                "prompt": r"Решите уравнение: $2^x + 3^x + 5^x = 10$.",
                "raw_answer": "1",
                "options": None,
            }
        )
        self.assertEqual(three_exp["sympy_status"], "parsed")

    def test_sympy_guard_exponential_radical_and_high_degree_inequality_skips_fast(self) -> None:
        # Guard 3: exponential / radical / degree>4 inequalities must skip `sp.solveset`
        # cleanly into `"parsed"` (e.g. sdamgia-ege-526592).
        t0 = time.monotonic()
        exp_ineq = vs.verify_record(
            {
                "prompt": r"Решите неравенство $(\frac{5}{3})^{\frac{x^{2} + x - 3}{x + 1}} \le \frac{2}{3} \cdot 2,5^{x - \frac{3}{x + 1}}$.",
                "raw_answer": r"$[ -2; -1) \cup [2; +\infty)$",
                "options": None,
            }
        )
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 2.0)
        self.assertEqual(exp_ineq["inferred_type"], "interval")
        self.assertEqual(exp_ineq["sympy_status"], "parsed")

        rad_ineq = vs.verify_record(
            {
                "prompt": r"Решите неравенство: $\sqrt{x + 1} < 2$.",
                "raw_answer": r"$[-1; 3)$",
                "options": None,
            }
        )
        self.assertEqual(rad_ineq["inferred_type"], "interval")
        self.assertEqual(rad_ineq["sympy_status"], "parsed")

        hi_deg_ineq = vs.verify_record(
            {
                "prompt": r"Решите неравенство: $x^5 - x < 0$.",
                "raw_answer": r"$(-\infty; -1) \cup (0; 1)$",
                "options": None,
            }
        )
        self.assertEqual(hi_deg_ineq["inferred_type"], "interval")
        self.assertEqual(hi_deg_ineq["sympy_status"], "parsed")

        # Rational inequality with degree <= 4 numerator/denominator still verifies cleanly
        rat_ineq = vs.verify_record(
            {
                "prompt": r"Решите неравенство: $\frac{x - 1}{x + 2} < 0$.",
                "raw_answer": "(-2; 1)",
                "options": None,
            }
        )
        self.assertEqual(rat_ineq["inferred_type"], "interval")
        self.assertEqual(rat_ineq["sympy_status"], "verified")

    def test_build_stats_keys(self) -> None:
        stats = vs.build_stats(
            [
                {
                    "source": "textbook_ocr",
                    "grade": 7,
                    "inferred_type": "expression",
                    "sympy_status": "verified",
                    "has_figure": False,
                    "has_dirty_ocr": False,
                    "needs_llm_math_cleanup": False,
                }
            ]
        )
        self.assertEqual(stats["total"], 1)
        self.assertEqual(stats["clean_ready"], 1)
        self.assertEqual(stats["by_source"]["textbook_ocr"], 1)
        self.assertEqual(stats["by_grade"]["7"], 1)
        self.assertEqual(stats["by_inferred_type"]["expression"], 1)
        self.assertEqual(stats["by_sympy_status"]["verified"], 1)

    def test_sympy_decimal_substitution_mixed_fraction_concat_roots_and_rounding(self) -> None:
        # 1. Russian decimal comma in `при a = 0,4` must NOT split on `,`!
        r_dec = vs.verify_record(
            {
                "prompt": r"Найдите значение выражения $\frac{a^{7,4}}{a^{8,4}}$ при $a=0,4$.",
                "raw_answer": "2,5",
                "options": None,
            }
        )
        self.assertEqual(r_dec["sympy_status"], "verified")

        # 2. Trailing Russian exam sentence after `при a = -1/2` must be truncated cleanly
        r_tail = vs.verify_record(
            {
                "prompt": r"Упростите выражение $\frac{a^{-11} \cdot a^{4}}{a^{-3}}$ и найдите его значение при $a = -\frac{1}{2}$. В ответ запишите полученное число.",
                "raw_answer": "16",
                "options": None,
            }
        )
        self.assertEqual(r_tail["sympy_status"], "verified")

        # 3. Mixed fractions in prompt expressions (`3\frac{6}{7}` = 27/7, NOT 3 * 6/7)
        r_mix = vs.verify_record(
            {
                "prompt": r"Найдите значение выражения $(\sqrt{3\frac{6}{7}} - \sqrt{1\frac{5}{7}}): \sqrt{\frac{3}{28}}$.",
                "raw_answer": "2",
                "options": None,
            }
        )
        self.assertEqual(r_mix["sympy_status"], "verified")

        # 4. OGE/EGE `без пробелов в порядке возрастания` root concatenation (valid vs wrong!)
        r_cat_ok = vs.verify_record(
            {
                "prompt": r"Решите уравнение $x^{2} - x - 6 = 0$. Если корней несколько, запишите их в ответ без пробелов в порядке возрастания.",
                "raw_answer": "-23",
                "options": None,
            }
        )
        self.assertEqual(r_cat_ok["sympy_status"], "verified")

        r_cat_bad = vs.verify_record(
            {
                "prompt": r"Решите уравнение $x^{2} - x - 6 = 0$. Если корней несколько, запишите их в ответ без пробелов в порядке возрастания.",
                "raw_answer": "-24",
                "options": None,
            }
        )
        self.assertEqual(r_cat_bad["sympy_status"], "mismatch")

        # 5. Rounding instruction (`Ответ округлите до десятых`) verifies rounded decimal
        r_rnd = vs.verify_record(
            {
                "prompt": r"Найдите значение выражения $\frac{0,2 \cdot 0,7}{0,42}$. Ответ округлите до десятых.",
                "raw_answer": "0,3",
                "options": None,
            }
        )
        self.assertEqual(r_rnd["sympy_status"], "verified")


if __name__ == "__main__":
    unittest.main()
