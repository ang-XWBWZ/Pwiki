import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from ingest import IngestError, ingest


def office(parts):
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as f:
        for path, content in parts.items():
            f.writestr(path, content)
    return archive.getvalue()


def pdf(pages, image=False):
    """Actual two-page-compatible PDF; second stream may lack a text layer."""
    count = len(pages)
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
               f"<< /Type /Pages /Count {count} /Kids [{' '.join(str(4+i*2)+' 0 R' for i in range(count))}] >>".encode(),
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    image_ref = f"/XObject << /Im0 {4 + count * 2} 0 R >>" if image else ""
    for i, content in enumerate(pages):
        stream_id = 5 + 2 * i
        objects.extend([
            (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
             f"/Resources << /Font << /F1 3 0 R >> {image_ref} >> /Contents {stream_id} 0 R >>").encode(),
            f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream",
        ])
    if image:
        objects.append(b"<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /BitsPerComponent 8 "
                       b"/ColorSpace /DeviceGray /Length 4096 >>\nstream\n" + b"M" * 4096 + b"\nendstream")
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(out.tell())
        out.write(f"{i} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        out.write(f"{offset:010} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


class IngestTest(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.temp = Path(sandbox.name)
        self.storage = self.temp / "store"

    def file(self, name, content):
        p = self.temp / name
        p.write_bytes(content)
        return p

    def go(self, path, domain="notes", ident=None, pdf_min=12):
        return ingest(self.storage, domain, path, ident, pdf_min)

    def test_domain_cache_immutable_original_and_manual_reparse(self):
        content = b"# Search facts\n\nSource Orchid.\n"
        path = self.file("source.md", content)
        first = self.go(path)
        self.assertFalse(first["cache_hit"])
        self.assertEqual(first["units"][0]["status"], "ok")
        orig = Path(first["original_path"])
        self.assertEqual(orig.read_bytes(), content)
        self.assertEqual(first["sha256"], hashlib.sha256(content).hexdigest())
        md = Path(first["markdown_path"])
        self.assertIn("> Source Orchid.", md.read_text())
        self.assertIn(f"../originals/{first['sha256']}.md", md.read_text())
        self.assertEqual(md.parent, Path(first["index_dir"]))
        unchanged_ns = md.stat().st_mtime_ns
        again = self.go(path)
        self.assertTrue(again["cache_hit"])
        self.assertEqual(md.stat().st_mtime_ns, unchanged_ns)
        disjoint = self.go(path, domain="other")
        self.assertFalse(disjoint["cache_hit"])
        self.assertNotEqual(disjoint["original_path"], str(orig))
        same_domain_renamed = self.go(self.file("renamed.md", content))
        self.assertTrue(same_domain_renamed["cache_hit"])
        self.assertNotEqual(same_domain_renamed["document_id"], first["document_id"])

        manual = Path(first["manual_path"])
        manual.write_text("Human corrections")
        path.write_text("A new source revision")
        revised = self.go(path)
        self.assertFalse(revised["cache_hit"])
        self.assertNotEqual(revised["sha256"], first["sha256"])
        self.assertEqual(revised["markdown_path"], first["markdown_path"])
        self.assertEqual(orig.read_bytes(), content)
        self.assertEqual(manual.read_text(), "Human corrections")
        self.assertNotIn("Human corrections", md.read_text())
        self.assertIn("A new source revision", md.read_text())
        self.assertTrue(Path(revised["manifest_path"]).is_file())

    def test_html_text_no_script_or_links_fetched(self):
        p = self.file("test.html", b"<head><title>hidden</title></head><h2>Title</h2><p>Hello &amp; world</p>"
                      b"<script>never expose script</script><a href='https://example.invalid/private'>read</a>")
        result = self.go(p)
        text = Path(result["markdown_path"]).read_text()
        self.assertIn("## Title", text)
        self.assertIn("Hello & world", text)
        self.assertNotIn("never expose script", text)
        self.assertNotIn("example.invalid", text)

    def test_docx_uses_package_xml_without_running_any_external_code(self):
        xml = "<w:document xmlns:w='urn:w'><w:body><w:p><w:r><w:t>Chinese 中文</w:t></w:r></w:p></w:body></w:document>"
        p = self.file("test.docx", office({"word/document.xml": xml}))
        result = self.go(p)
        self.assertIn("Chinese 中文", Path(result["markdown_path"]).read_text())
        self.assertEqual(result["units"][0]["locator"], "document=1")

    def test_slides_and_sheets_follow_package_order(self):
        slides = office({
            "ppt/presentation.xml": "<p xmlns:r='urn:r'><sldId r:id='slide2'/><sldId r:id='slide1'/></p>",
            "ppt/_rels/presentation.xml.rels": "<R><x Id='slide1' Target='slides/slide1.xml'/><x Id='slide2' Target='slides/slide2.xml'/></R>",
            "ppt/slides/slide1.xml": "<s><p><t>Second item</t></p></s>",
            "ppt/slides/slide2.xml": "<s><p><t>First item</t></p></s>",
        })
        p = self.file("test.pptx", slides)
        doc = self.go(p)
        md = Path(doc["markdown_path"]).read_text()
        self.assertLess(md.index("First item"), md.index("Second item"))
        self.assertEqual([u["kind"] for u in doc["units"]], ["slide", "slide"])
        sheets = office({
            "xl/workbook.xml": "<book xmlns:r='urn:r'><sheet name='Data' r:id='same'/></book>",
            "xl/_rels/workbook.xml.rels": "<R><x Id='same' Target='/xl/worksheets/sheet8.xml'/></R>",
            "xl/sharedStrings.xml": "<sst><si><t>Header</t></si></sst>",
            "xl/worksheets/sheet8.xml": "<ws><row><c r='A1' t='s'><v>0</v></c>"
                                      "<c r='B1'><f>SUM(A2:A3)</f><v>7</v></c></row></ws>",
        })
        doc = self.go(self.file("test.xlsx", sheets))
        md = Path(doc["markdown_path"]).read_text()
        self.assertIn("A1: Header", md)
        self.assertIn("B1: =SUM(A2:A3) (cached: 7)", md)
        self.assertEqual(doc["units"][0]["label"], "Data")

    @unittest.skipUnless(all(shutil.which(cmd) for cmd in ("pdftotext", "pdfinfo", "pdfimages")), "Poppler not installed")
    def test_pdf_per_page_flags_and_original_resolution(self):
        data = pdf([b"BT /F1 12 Tf 72 700 Td (The document gives one detailed text page.) Tj ET",
                    b"1 0 0 rg 72 600 200 50 re f"])
        path = self.file("mixed.pdf", data)
        result = self.go(path)
        self.assertEqual([(u["number"], u["status"]) for u in result["units"]],
                         [(1, "ok"), (2, "needs_ocr")])
        self.assertEqual(result["units"][1]["reasons"], ["no_text"])
        self.assertEqual(Path(result["original_path"]).read_bytes(), data)
        self.assertIn(".pdf#page=2)", Path(result["markdown_path"]).read_text())
        self.assertTrue(self.go(path)["cache_hit"])
        self.assertFalse(self.go(path, pdf_min=6)["cache_hit"])

    @unittest.skipUnless(all(shutil.which(cmd) for cmd in ("pdftotext", "pdfinfo", "pdfimages")), "Poppler not installed")
    def test_pdf_mixed_raster_body_not_confused_with_small_logo(self):
        heading = b"BT /F1 12 Tf 72 747 Td (A heading with native text) Tj ET"
        p = self.file("hybrid.pdf", pdf([
            heading,
            b"q 24 0 0 24 72 600 cm /Im0 Do Q " + heading,
            b"q 520 0 0 620 50 76 cm /Im0 Do Q " + heading,
        ], image=True))
        result = self.go(p)
        self.assertEqual([u["status"] for u in result["units"]], ["ok", "ok", "needs_ocr"])
        self.assertEqual(result["units"][2]["reasons"], ["mixed_image_text"])

    def test_invalid_domain_symlink_and_office_declarations(self):
        p = self.file("test.txt", b"content")
        with self.assertRaises(IngestError):
            self.go(p, "../outside")
        symlink = self.temp / "linked.txt"
        symlink.symlink_to(p)
        with self.assertRaises(OSError):
            self.go(symlink)
        self.storage.mkdir()
        external = self.temp / "external"
        external.mkdir()
        (self.storage / "notes").symlink_to(external)
        with self.assertRaises(IngestError):
            self.go(p)
        self.assertEqual(list(external.iterdir()), [])
        p = self.file("doctype.docx", office({"word/document.xml": "<!DOCTYPE r><r/>"}))
        with self.assertRaises(IngestError):
            self.go(p, "safe")

    def test_cli_outputs_machine_json_and_marks_invalid_utf8(self):
        source = self.file("bad.txt", b"ab\xffc\xff")
        r = subprocess.run([sys.executable, str(Path(__file__).with_name("ingest.py")),
                            "--root", str(self.storage), "--domain", "test", "--input", str(source)],
                           capture_output=True, text=True, check=True)
        manifest = json.loads(r.stdout)
        self.assertEqual(manifest["domain"], "test")
        self.assertEqual(manifest["units"][0]["reasons"], ["garbled"])
        self.assertEqual(json.loads(Path(manifest["manifest_path"]).read_text())["sha256"], manifest["sha256"])


if __name__ == "__main__":
    unittest.main()
