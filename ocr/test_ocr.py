from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest

from bench import fixture, metrics
from run_ocr import OcrError, cache_directory, command, engine_signature, from_ingest, parse_tsv, raster, recognize, sha256


class UnitTests(unittest.TestCase):
    def test_tsv_word_shape_and_missing_config_detection(self):
        tsv = ("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
               "1\t1\t0\t0\t0\t0\t0\t0\t100\t200\t-1\t\n"
               "5\t1\t1\t1\t1\t1\t4\t8\t40\t8\t91\tPwiki\n"
               "5\t1\t1\t1\t1\t2\t52\t8\t42\t8\t88.9\tOCR\n")
        text, words, size = parse_tsv(tsv.encode())
        self.assertEqual(text, "Pwiki OCR")
        self.assertEqual(words[1]["box"], [52, 8, 42, 8])
        self.assertEqual(size, [100, 200])
        with self.assertRaises(OcrError):
            parse_tsv(b"this looks like plain text and must not count as empty OCR")

    def test_domain_separation_and_invalid_cache(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertNotEqual(cache_directory(root, "first"), cache_directory(root, "second"))
            with self.assertRaises(OcrError):
                cache_directory(root, "../unsafe")
            (root / "linked").symlink_to(root / "first", target_is_directory=True)
            with self.assertRaises(OcrError):
                cache_directory(root, "linked")

    def test_quality_gate_does_not_claim_structure(self):
        result = metrics("Item Qty\nPine 3", "Item Qty\nPine 3", "table")
        self.assertEqual(result["cer"], 0)
        self.assertIsNone(result["prose_gate_pass"])
        self.assertTrue(result["requires_structure_review"])
        self.assertFalse(result["structure"]["layout_or_equivalence_verified"])
        self.assertTrue(metrics("same", "same", "scan")["prose_gate_pass"])

    def test_ingest_rejects_manifest_outside_domain(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "domain").mkdir()
            (root / "foreign").touch()
            with self.assertRaisesRegex(OcrError, "outside"):
                from_ingest(root, "domain", root / "foreign", lang="eng", psm=6, tessdata=None)


@unittest.skipUnless(all(shutil.which(x) for x in ("tesseract", "pdftotext", "pdftoppm")), "OCR tools unavailable")
class NativeOcrTests(unittest.TestCase):
    def test_real_scan_recognition_m3_manifest_and_immutable_source(self):
        tessdata = Path(os.environ["PWIKI_TEST_TESSDATA"]) if "PWIKI_TEST_TESSDATA" in os.environ else None
        try:
            signature = engine_signature("eng", tessdata)
        except (OcrError, OSError) as e:
            self.skipTest(str(e))
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            originals = root / "domain" / "originals"
            originals.mkdir(parents=True)
            manifest = root / "domain" / "manifests" / "paper.current.json"
            manifest.parent.mkdir()
            original = fixture(originals)
            digest = sha256(original, 1024 * 1024)
            native, _ = command(["pdftotext", "-f", "2", "-l", "2", str(original), "-"])
            self.assertFalse(native.strip())
            image, _ = raster(original, 2, root / "page-2")
            first = recognize(image, root=root, domain="unrelated", tessdata=tessdata, signature=signature)
            self.assertIn("PHOENIX 2026", first["text"])
            self.assertFalse(first["cache_hit"])
            self.assertTrue(recognize(image, root=root, domain="unrelated", tessdata=tessdata, signature=signature)["cache_hit"])
            manifest.write_text(json.dumps({
                "domain": "domain", "document_id": "paper", "original": "originals/synthetic-ocr.pdf",
                "sha256": digest,
                "units": [{"number": 1, "kind": "page", "status": "ok"},
                          {"number": 2, "kind": "page", "status": "needs_ocr"}],
            }), encoding="utf-8")
            before = manifest.read_bytes()
            output = from_ingest(root, "domain", manifest, lang="eng", psm=6, tessdata=tessdata)
            self.assertEqual([row["page"] for row in output["pages"]], [2])
            self.assertIn("PHOENIX 2026", output["pages"][0]["text"])
            self.assertFalse(output["pages"][0]["cache_hit"], "a different authorization domain cannot reuse OCR")
            self.assertTrue(output["pages"][0]["manual_review_required"])
            self.assertFalse(output["indexed"])
            self.assertEqual(before, manifest.read_bytes())
            self.assertEqual(digest, sha256(original, 1024 * 1024))
            with original.open("ab") as f:
                f.write(b"% changed")
            with self.assertRaisesRegex(OcrError, "changed since ingest"):
                from_ingest(root, "domain", manifest, lang="eng", psm=6, tessdata=tessdata)


if __name__ == "__main__":
    unittest.main()
