from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
import json
import shutil
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

from pwiki_worker import INGEST, OCR, Queue, QueueError, LeaseLost, parser_version, native_handler, secret_from_file, load_vector_policy

HERE = Path(__file__).resolve().parent
VERSION = "1" * 64


class QueueTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.inbox = self.home / "inbox"
        self.inbox.mkdir()
        self.source = self.inbox / "source.txt"
        self.source.write_text("Pwiki fixture content\n\nNo worker is required to read the staged original.\n", encoding="utf-8")
        self.time = 1_700_000_000
        self.root = self.home / "queue"
        self.queue = Queue(self.root, lambda: self.time)
        self.a = self.register("alpha", "a")
        self.b = self.register("alpha", "b")

    def register(self, domain, worker):
        path = self.home / (domain + "-" + worker)
        self.queue.register(domain, worker, path)
        return secret_from_file(path)

    def restart(self):
        return Queue(self.root, lambda: self.time)

    def enqueue(self, domain="alpha", version=VERSION, max_attempts=3):
        return self.queue.enqueue(domain, self.inbox, self.source.name, version, max_attempts)

    def test_worker_offline_and_deduplication_survive_restart(self):
        first = self.enqueue()
        self.assertTrue(first["created"])
        job_id = first["job_id"]
        repeated = self.enqueue()
        self.assertEqual(repeated, {"created": False, "job_id": job_id, "document_id": first["document_id"]})
        self.assertNotEqual(self.enqueue("beta")["job_id"], job_id)
        self.assertNotEqual(self.enqueue(version="2" * 64)["job_id"], job_id)
        q2 = self.restart()
        job = q2.show("alpha", job_id)
        self.assertEqual(job["state"], "queued")
        self.assertEqual(Path(job["source_path"]).read_bytes(), self.source.read_bytes())
        with self.assertRaises(QueueError):
            q2.show("beta", job_id)
        # The worker only sees a snapshot, not an arbitrarily re-resolved inbox path.
        self.source.unlink()
        self.assertTrue(Path(job["source_path"]).is_file())

    def test_one_logical_document_retains_originals_and_fences_older_publication(self):
        storage = self.home / "storage"
        first = self.enqueue()
        lease_one = self.queue.claim("alpha", "a", self.a, VERSION)
        self.assertEqual(native_handler(self.queue, lease_one, self.a, 60, storage, 20), "done")
        receipt_one = self.queue.show("alpha", first["job_id"])["result"]
        current = Path(receipt_one["markdown_path"])
        first_bytes = current.read_bytes()
        self.source.write_text("superseded content marker", encoding="utf-8")
        middle = self.enqueue()
        lease_late = self.queue.claim("alpha", "a", self.a, VERSION)
        self.source.write_text("latest current marker", encoding="utf-8")
        latest = self.enqueue()
        lease_latest = self.queue.claim("alpha", "b", self.b, VERSION)
        self.assertEqual(first["document_id"], latest["document_id"])
        self.assertNotEqual(first["job_id"], latest["job_id"])
        self.assertEqual(native_handler(self.queue, lease_latest, self.b, 60, storage, 20), "done")
        self.assertEqual(native_handler(self.queue, lease_late, self.a, 60, storage, 20), "done")
        self.assertEqual(self.queue.show("alpha", middle["job_id"])["result"]["publication"], "superseded")
        self.assertEqual(list(current.parent.glob("*.md")), [current])
        self.assertIn(b"latest current marker", current.read_bytes())
        self.assertNotEqual(first_bytes, current.read_bytes())
        self.assertEqual(len(list((storage / "alpha" / "originals").glob("*.txt"))), 3)
        # Reverting content is a new generation, but reuses immutable extraction.
        original = Path(receipt_one["original_path"])
        self.source.write_bytes(original.read_bytes())
        rollback = self.enqueue()
        self.assertNotEqual(first["job_id"], rollback["job_id"])
        lease_roll = self.queue.claim("alpha", "a", self.a, VERSION)
        self.assertEqual(native_handler(self.queue, lease_roll, self.a, 60, storage, 20), "done")
        self.assertTrue(self.queue.show("alpha", rollback["job_id"])["result"]["cache_hit"])
        self.assertEqual(first_bytes, current.read_bytes())

    def test_only_one_concurrent_claim_and_two_readers_reuse_result(self):
        job = self.enqueue()["job_id"]
        barrier = Barrier(2)
        def try_claim(pair):
            instance = self.restart()
            barrier.wait(timeout=5)
            name, key = pair
            return (instance.claim("alpha", name, key, VERSION), key)
        with ThreadPoolExecutor(max_workers=2) as threads:
            claims = list(threads.map(try_claim, [("a", self.a), ("b", self.b)]))
        wins = [(lease, key) for lease, key in claims if lease is not None]
        self.assertEqual(len(wins), 1)
        lease, key = wins[0]
        self.assertEqual(lease.job_id, job)
        self.queue.complete(lease, key, {"output": "native-source-reference"})
        with self.assertRaises(LeaseLost):
            self.queue.complete(lease, key, {"output": "duplicate"})
        consumer_1 = self.restart().show("alpha", job)
        consumer_2 = self.restart().show("alpha", job)
        self.assertEqual(consumer_1["state"], "done")
        self.assertEqual(consumer_1["result"], {"output": "native-source-reference"})
        self.assertEqual(consumer_1, consumer_2)
        self.assertFalse(self.enqueue()["created"])
        self.assertIsNone(self.restart().claim("alpha", "b", self.b, VERSION))

    def test_lease_timeout_fences_a_stale_worker_and_recovers_after_restart(self):
        job = self.enqueue()["job_id"]
        first = self.queue.claim("alpha", "a", self.a, VERSION, ttl=10)
        self.time += 5
        self.queue.renew(first, self.a, 10)
        self.time += 5
        self.assertIsNone(self.restart().claim("alpha", "b", self.b, VERSION))
        self.time += 5
        second = self.restart().claim("alpha", "b", self.b, VERSION, ttl=10)
        self.assertEqual(second.job_id, job)
        self.assertEqual(second.attempt, 2)
        with self.assertRaises(LeaseLost):
            self.queue.complete(first, self.a, {"unexpected": True})
        self.queue.complete(second, self.b, {"ok": True})
        self.assertEqual(self.queue.show("alpha", job)["result"], {"ok": True})

    def test_real_child_crash_is_reclaimed_after_lease_expires(self):
        real = Queue(self.root)
        job = real.enqueue("alpha", self.inbox, self.source.name, VERSION)["job_id"]
        code = """from pathlib import Path
import sys, time
from pwiki_worker import Queue, secret_from_file
q = Queue(Path(sys.argv[1]))
lease = q.claim("alpha", "a", secret_from_file(Path(sys.argv[2])), sys.argv[3], ttl=0.5)
print(lease.job_id, flush=True)
time.sleep(30)
"""
        child = subprocess.Popen([sys.executable, "-c", code, str(self.root), str(self.home / "alpha-a"), VERSION],
                                 cwd=HERE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), job)
        finally:
            child.kill()
            child.wait(timeout=3)
            child.stdout.close()
        remote = Queue(self.root)
        expires = time.monotonic() + 3
        resumed = None
        while resumed is None and time.monotonic() < expires:
            resumed = remote.claim("alpha", "b", self.b, VERSION)
            if resumed is None:
                time.sleep(0.05)
        self.assertIsNotNone(resumed)
        self.assertEqual((resumed.job_id, resumed.attempt), (job, 2))
        remote.complete(resumed, self.b, {"restored": True})
        self.assertEqual(real.show("alpha", job)["result"], {"restored": True})

    def test_worker_cannot_claim_other_domain_and_revocation_fences_lease(self):
        job = self.enqueue()["job_id"]
        other = self.register("beta", "other")
        with self.assertRaises(LeaseLost):
            self.queue.claim("alpha", "other", other, VERSION)
        with self.assertRaises(LeaseLost):
            self.queue.claim("alpha", "b", self.a, VERSION)
        first = self.queue.claim("alpha", "a", self.a, VERSION)
        self.assertTrue(self.queue.revoke("alpha", "a"))
        with self.assertRaises(LeaseLost):
            self.restart().renew(first, self.a, 30)
        with self.assertRaises(LeaseLost):
            self.queue.complete(first, self.a, {"not": "permitted"})
        recovered = self.restart().claim("alpha", "b", self.b, VERSION)
        self.assertEqual(recovered.job_id, job)
        self.queue.complete(recovered, self.b, {"permitted": True})

    def test_bounded_retries_and_version_filter(self):
        job = self.enqueue(max_attempts=2)["job_id"]
        self.assertIsNone(self.queue.claim("alpha", "a", self.a, "8" * 64))
        first = self.queue.claim("alpha", "a", self.a, VERSION)
        self.assertEqual(self.queue.fail(first, self.a, "fixture_failure"), "queued")
        self.assertIsNone(self.queue.claim("alpha", "b", self.b, VERSION))
        self.time += 1
        second = self.restart().claim("alpha", "b", self.b, VERSION)
        self.assertEqual(self.queue.fail(second, self.b, "fixture_failure"), "failed")
        self.assertEqual(self.queue.show("alpha", job)["attempts"], 2)
        self.assertFalse(self.enqueue()["created"])
        self.assertIsNone(self.queue.claim("alpha", "b", self.b, VERSION))

    def test_rejects_absolute_parent_and_symlink_paths(self):
        outside = self.home / "outside.txt"
        outside.write_text("fixture", encoding="utf-8")
        (self.inbox / "link.txt").symlink_to(outside)
        for name in [str(outside), "../outside.txt", "link.txt", "not-there.txt"]:
            with self.subTest(name=name):
                with self.assertRaises((OSError, QueueError)):
                    self.queue.enqueue("alpha", self.inbox, name, VERSION)

    @unittest.skipUnless(INGEST.is_file(), "M3 ingest script not present")
    def test_real_m3_cli_runs_in_persistent_separate_processes(self):
        queue_root = self.root
        storage = self.home / "storage"
        storage.mkdir()
        command = [sys.executable, str(HERE / "pwiki_worker.py"), "--queue-root", str(queue_root)]
        def run(*args):
            return json.loads(subprocess.check_output([*command, *map(str, args)], text=True, timeout=20))
        receipt = run("enqueue", "--domain", "alpha", "--inbox", self.inbox, "--input", self.source.name)
        self.assertEqual(run("show", "--domain", "alpha", "--job", receipt["job_id"])["state"], "queued")
        self.source.unlink()
        result = run("work-once", "--domain", "alpha", "--worker", "a",
                     "--credential-file", self.home / "alpha-a", "--storage", storage)
        self.assertEqual(result, {"state": "done", "job_id": receipt["job_id"]})
        completed = run("show", "--domain", "alpha", "--job", receipt["job_id"])
        self.assertEqual(completed["version"], parser_version())
        self.assertIn("staged original", Path(completed["result"]["markdown_path"]).read_text(encoding="utf-8"))
        self.assertTrue(Path(completed["result"]["original_path"]).is_file())
        self.assertEqual(run("work-once", "--domain", "alpha", "--worker", "a",
                             "--credential-file", self.home / "alpha-a", "--storage", storage), {"state": "idle"})

    @unittest.skipUnless(INGEST.is_file() and OCR.is_file(), "M3/M4 scripts not present")
    def test_optional_local_ocr_policy_and_unindexed_proposals(self):
        if not all(shutil.which(x) for x in ("tesseract", "pdftotext", "pdftoppm")):
            self.skipTest("Native OCR binaries unavailable")
        langs = subprocess.check_output(["tesseract", "--list-langs"], text=True, stderr=subprocess.DEVNULL).splitlines()
        lang = next((x for x in ("eng", "afr") if x in langs), None)
        if not lang:
            self.skipTest("Needs installed English or Afrikaans OCR data")
        sys.path.insert(0, str(OCR.parent))
        self.addCleanup(sys.path.remove, str(OCR.parent))
        from bench import fixture
        pdf = fixture(self.inbox)
        storage = self.home / "storage"
        storage.mkdir()
        version = parser_version(ocr_lang=lang)
        self.assertNotEqual(version, parser_version())
        queue = Queue(self.root)
        receipt = queue.enqueue("alpha", self.inbox, pdf.name, version)
        self.assertIsNone(queue.claim("alpha", "a", self.a, parser_version()))
        lease = queue.claim("alpha", "a", self.a, version, ttl=30)
        self.assertEqual(native_handler(queue, lease, self.a, 30, storage, 40, lang), "done")
        result = queue.show("alpha", receipt["job_id"])["result"]
        ocr = result["ocr"]
        self.assertEqual(ocr["state"], "review_required")
        self.assertFalse(ocr["indexed"])
        self.assertTrue(ocr["pages"])
        for page in ocr["pages"]:
            self.assertTrue(page["manual_review_required"])
            self.assertTrue(Path(page["artifact_path"]).is_relative_to(storage / "alpha" / "ocr"))
            self.assertTrue(Path(page["artifact_path"]).is_file())
            self.assertNotIn("text", page)
        self.assertFalse(Path(result["manual_path"]).exists())
        self.assertEqual(len(list((storage / "alpha" / "markdown").glob("*.md"))), 1)

    @unittest.skipUnless(INGEST.is_file() and shutil.which("node"), "M3 ingest or local Node unavailable")
    def test_optional_vector_policy_is_versioned_domain_bound_and_fenced(self):
        mock = self.home / "fixture-vector.mjs"
        mock.write_text("""
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
const params = new Map();
for (let i=2;i<process.argv.length;i+=2) params.set(process.argv[i], process.argv[i+1]);
const policy = JSON.parse(readFileSync(params.get('--config'), 'utf8'));
const markdown = params.get('--markdown');
const digest = createHash('sha256').update(readFileSync(markdown)).digest('hex');
if (policy.domain !== params.get('--domain') || dirname(markdown) !== policy.sourcePath
    || digest !== params.get('--sha256') || process.env.HF_HUB_OFFLINE !== '1'
    || policy.revision !== 1 || !readFileSync(markdown, 'utf8').includes('Pwiki fixture')) process.exit(2);
console.log(JSON.stringify({domain:policy.domain, document_id:params.get('--document-id'),
    indexed:true, markdown_sha256:digest, chunks:1, audit_secret:'must not survive allowlist'}));
""", encoding="utf-8")
        storage = self.home / "storage"
        storage.mkdir()
        policy_file = self.home / "vector.json"
        config = {"domain": "alpha", "sourcePath": str(storage / "alpha" / "markdown"), "revision": 1}
        policy_file.write_text(json.dumps(config), encoding="utf-8")
        policy = load_vector_policy(policy_file, "alpha")
        with self.assertRaises(QueueError):
            load_vector_policy(policy_file, "beta")
        with patch("pwiki_worker.VECTOR", mock):
            version = parser_version(vector_policy=policy)
            self.assertNotEqual(version, parser_version())
            # A rotated config yields a different job identity. The already selected
            # task still sends the pinned, trusted original config bytes, not a live read.
            policy_file.write_text(json.dumps({**config, "revision": 2}), encoding="utf-8")
            self.assertNotEqual(parser_version(vector_policy=load_vector_policy(policy_file, "alpha")), version)
            real = Queue(self.root)
            job = real.enqueue("alpha", self.inbox, self.source.name, version)["job_id"]
            self.assertIsNone(real.claim("alpha", "a", self.a, parser_version()))
            lease = real.claim("alpha", "a", self.a, version, ttl=20)
            self.assertEqual(native_handler(real, lease, self.a, 20, storage, 20, vector_policy=policy), "done")
            result = real.show("alpha", job)["result"]["vector"]
            self.assertTrue(result["indexed"])
            self.assertEqual(result["chunks"], 1)
            self.assertNotIn("audit_secret", result)
            self.assertFalse(list(self.root.glob(".vector-policy-*")))
            wrong = load_vector_policy(policy_file, "alpha")
            wrong = type(wrong)(wrong.contents, "alpha", storage / "beta" / "markdown")
            version = parser_version(vector_policy=wrong)
            self.source.write_text("Different input for a different job.\n", encoding="utf-8")
            job = real.enqueue("alpha", self.inbox, self.source.name, version)["job_id"]
            lease = real.claim("alpha", "a", self.a, version, ttl=20)
            self.assertEqual(native_handler(real, lease, self.a, 20, storage, 20, vector_policy=wrong), "failed")
            self.assertEqual(real.show("alpha", job)["error"], "vector_project_source_mismatch")


if __name__ == "__main__":
    unittest.main()
