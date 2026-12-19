"""Офлайн unit-тесты для scripts/library/pdf_to_md.py и scripts/library/textbooks.py."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import pymupdf
from pypdf import PdfReader

REPO_ROOT = Path(__file__).resolve().parents[2]
LIB_SCRIPTS = REPO_ROOT / "scripts" / "library"
if str(LIB_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LIB_SCRIPTS))

import pdf_to_md
import textbooks


class SymbolPuaAndNormalizationTests(unittest.TestCase):
    def test_decode_symbol_pua_maps_greek_operators_and_geometry(self) -> None:
        raw = (
            "Угол \uf0d0ABC \uf03d 180\uf0b0 \uf02d \uf061 \uf02b \uf062, "
            "S \uf03d \uf070r\uf0d7r, x \uf0b9 0, a \uf0a3 b \uf0b3 c, "
            "ABC\uf0a2, \uf0d6x \uf0ce \uf0c6"
        )
        decoded = pdf_to_md.decode_symbol_pua(raw)
        self.assertEqual(
            decoded,
            "Угол ∠ABC = 180° − α + β, S = πr·r, x ≠ 0, a ≤ b ≥ c, ABC′, √x ∈ ∅",
        )
        pua, ctrl = pdf_to_md.count_text_artifacts(decoded)
        self.assertEqual((pua, ctrl), (0, 0))

    def test_normalize_vector_arrows_for_atanasyan_10_11(self) -> None:
        raw = "Ненулевые векторы aÁ, bÁ и cÁ, а также вектор OCÁ."
        cleaned = pdf_to_md.normalize_pdf_text(raw, slug="atanasyan-10-11")
        self.assertEqual(
            cleaned,
            f"Ненулевые векторы a{pdf_to_md.VECTOR_ARROW}, "
            f"b{pdf_to_md.VECTOR_ARROW} и c{pdf_to_md.VECTOR_ARROW}, "
            f"а также вектор OC{pdf_to_md.VECTOR_ARROW}.",
        )
        self.assertNotIn("Á", cleaned)

    def test_normalize_keeps_capital_a_acute_outside_atanasyan(self) -> None:
        raw = "Слово Á остается без изменений."
        cleaned = pdf_to_md.normalize_pdf_text(raw, slug="nikolsky-10")
        self.assertIn("Á", cleaned)

    def test_soft_hyphen_and_control_char_cleanup(self) -> None:
        raw = "пре\u00ad\nдусмот\u00adренных ФГОС\xa0и\u2005\x07УДК\x00 180Ë"
        cleaned = pdf_to_md.normalize_pdf_text(raw, slug="vilenkin-6")
        self.assertEqual(cleaned, "предусмотренных ФГОС и УДК 180°")
        self.assertEqual(pdf_to_md.count_text_artifacts(cleaned), (0, 0))

    def test_span_normalizer_handles_fonts_distinctly(self) -> None:
        # ArrowsV_Lena_X: 0xF061 is vector arrow, NOT Greek alpha
        self.assertEqual(
            pdf_to_md._normalize_span_text("\uf061", "ArrowsV_Lena_X"),
            pdf_to_md.VECTOR_ARROW,
        )
        # Symbol: 0xF061 is Greek alpha
        self.assertEqual(
            pdf_to_md._normalize_span_text("\uf061", "Symbol"),
            "α",
        )
        # MT-Extra: 0xF072 is vector arrow, 0xF075 is arrow extender (stripped)
        self.assertEqual(
            pdf_to_md._normalize_span_text("\uf072\uf075\uf075", "MT-Extra"),
            pdf_to_md.VECTOR_ARROW,
        )
        # SymbolMat: ♠ and ♣ are triangles
        self.assertEqual(
            pdf_to_md._normalize_span_text("♠ABC = ♣A1B1C1", "SymbolMat"),
            "△ABC = △A1B1C1",
        )
        # MathA: control bytes are <=, >=, inf
        self.assertEqual(
            pdf_to_md._normalize_span_text("0 \x02 x \x03 -\x04", "MathA"),
            "0 ≤ x ≥ -∞",
        )
        # Book-specific MathFont1 control codes
        self.assertEqual(
            pdf_to_md._normalize_span_text("16 \x05 2, \x0bx\x0b = 1", "MathFont1", slug="makarychev-7"),
            "16 · 2, |x| = 1",
        )
        self.assertEqual(
            pdf_to_md._normalize_span_text("x \x06 0, y \x07 1, (3; +\x0c)", "MathFont1", slug="makarychev-8"),
            "x ≥ 0, y ≤ 1, (3; +∞)",
        )
        self.assertEqual(
            pdf_to_md._normalize_span_text("\x02ABC \x03 \x02A1B1C1, \x05CLD", "MathFont1", slug="atanasyan-10-11"),
            "△ABC ~ △A1B1C1, ◡CLD",
        )


class PdfConversionAndEncryptionTests(unittest.TestCase):
    def test_strip_aes128_owner_password_and_convert_to_md(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            encrypted_pdf = tmp_dir / "locked.pdf"
            unlocked_pdf = tmp_dir / "unlocked.pdf"
            out_md = tmp_dir / "unlocked.md"

            doc = pymupdf.open()
            page = doc.new_page()
            page.insert_text((72, 72), "Algebra 8 test: x + 2 = 5")
            doc.save(
                str(encrypted_pdf),
                encryption=pymupdf.PDF_ENCRYPT_AES_128,
                owner_pw="secret-owner-pw",
                user_pw="",
            )
            doc.close()

            self.assertTrue(PdfReader(str(encrypted_pdf)).is_encrypted)

            pages = pdf_to_md.strip_pdf_owner_password(encrypted_pdf, unlocked_pdf)
            self.assertEqual(pages, 1)
            self.assertFalse(PdfReader(str(unlocked_pdf)).is_encrypted)

            stats = pdf_to_md.convert_pdf_to_md(
                unlocked_pdf,
                out_md,
                title="Тестовый учебник",
                author="Автор А.А.",
                grade="8 класс",
                year=2024,
                source_url="https://example.invalid/book.pdf",
                slug="test-book",
            )
            self.assertEqual(stats.pages, 1)
            self.assertEqual(stats.remaining_pua, 0)
            self.assertEqual(stats.remaining_ctrl, 0)
            md_text = out_md.read_text(encoding="utf-8")
            self.assertIn("# Тестовый учебник", md_text)
            self.assertIn("**Текстовый слой: есть.**", md_text)
            self.assertIn("Algebra 8 test: x + 2 = 5", md_text)
            self.assertEqual(textbooks.md_status(out_md), "есть")


class TextbooksRegistryTests(unittest.TestCase):
    def test_books_registry_metadata_and_unique_slugs(self) -> None:
        by_slug = {b["slug"]: b for b in textbooks.BOOKS}
        self.assertEqual(len(by_slug), len(textbooks.BOOKS))

        # Updated years & split Nikolsky 10/11 + promoted new core books
        self.assertEqual(by_slug["vilenkin-5"]["year"], "2023")
        self.assertEqual(by_slug["merzlyak-5"]["year"], "2022")
        self.assertEqual(by_slug["makarychev-9"]["year"], "2014")
        self.assertEqual(by_slug["makarychev-7"]["year"], "2024")
        self.assertEqual(by_slug["makarychev-8"]["year"], "2024")
        self.assertEqual(by_slug["atanasyan-10-11"]["year"], "2024")
        self.assertEqual(by_slug["smirnov-10-11"]["year"], "2019")
        self.assertEqual(by_slug["nikolsky-7"]["year"], "2022")
        self.assertEqual(by_slug["nikolsky-9"]["year"], "2022")
        self.assertEqual(by_slug["nikolsky-10"]["year"], "2022")
        self.assertEqual(by_slug["nikolsky-11"]["year"], "2022")
        self.assertNotIn("nikolsky-10-11", by_slug)
        self.assertIn("vilenkin-6-part2", by_slug)
        self.assertIn("tyurin-vysotsky-vis-7-9", by_slug)
        self.assertIn("vis-10-11-mccme", by_slug)


if __name__ == "__main__":
    unittest.main()
