import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

CLI = Path(__file__).with_name("lifecycle.py")

class Lifecycle(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.log = self.root / "log.sqlite"
        self.host = self.root / "host.json"
        self.evidence = self.root / "evidence" / "alpha" / "wiki.txt"
        self.evidence.parent.mkdir(parents=True)
        self.evidence.write_text("first", encoding="utf-8")
        context = {"enabled": True, "project": "alpha", "persona": "reviewer"}
        self.host.write_text(json.dumps({
            "desktop": dict(context, device="lab-a"), "phone": dict(context, device="lab-b"),
            "other": dict(context, project="beta", device="lab-a"),
            "different-persona": dict(context, persona="second", device="lab-a"),
            "disabled": dict(context, enabled=False, device="lab-a"),
        }), encoding="utf-8")

    def run_cli(self, *args, ok=True):
        r = subprocess.run([sys.executable, str(CLI), "--log", str(self.log), *map(str,args)],
                           capture_output=True, text=True, timeout=5)
        self.assertEqual(r.returncode, 0 if ok else 1, r.stderr)
        return r.stdout

    def candidate(self, key, devices=None, ok=True, **extra):
        f = self.root / "candidate.json"
        f.write_text(json.dumps({"id": key, "project": "alpha", "persona": "reviewer",
            "check": "table-structure", "evidence": "wiki",
            "sha256": hashlib.sha256(self.evidence.read_bytes()).hexdigest(),
            "devices": devices or [], **extra}), encoding="utf-8")
        self.run_cli("candidate", f, ok=ok)

    def selected(self, binding, ok=True):
        return json.loads(self.run_cli("select", self.host, binding, ok=ok))["checks"]

    def test_cross_device_lifecycle(self):
        self.candidate("first")
        self.assertEqual(self.selected("desktop"), [])
        self.run_cli("approve", "first")
        for binding in ("desktop", "phone"):
            self.assertEqual(self.selected(binding), ["table-structure"])
        for binding in ("other", "disabled", "unknown", "different-persona"):
            self.assertEqual(self.selected(binding), [])
        self.evidence.write_text("second", encoding="utf-8")
        self.assertEqual(self.selected("desktop"), [])
        self.candidate("second", ["lab-b"])
        self.run_cli("approve", "second", ok=False)
        self.run_cli("approve", "second", "--supersedes", "first")
        self.assertEqual(self.selected("desktop"), [])
        self.assertEqual(self.selected("phone"), ["table-structure"])
        self.run_cli("revoke", "second")
        self.assertEqual(self.selected("phone"), [])
        self.evidence.write_text("first", encoding="utf-8")
        self.assertEqual(self.selected("desktop"), [])
        with sqlite3.connect(self.log) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM events").fetchone()[0], 5)
            for sql in ("DELETE FROM events", "UPDATE events SET kind='candidate'"):
                with self.assertRaises(sqlite3.IntegrityError):
                    db.execute(sql)

    def test_fail_closed(self):
        self.assertEqual(self.selected("desktop", ok=False), [])
        self.assertFalse(self.log.exists())
        self.candidate("bad", ok=False, summary="CANARY_MUST_NOT_ENTER_LOG")
        self.candidate("bad", ok=False, check="invalid")
        self.candidate("first")
        self.run_cli("approve", "first")
        self.evidence.unlink()
        self.assertEqual(self.selected("desktop"), [])
        self.host.write_text("invalid JSON", encoding="utf-8")
        self.assertEqual(self.selected("desktop", ok=False), [])

if __name__ == "__main__":
    unittest.main()
