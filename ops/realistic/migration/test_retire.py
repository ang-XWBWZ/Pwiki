import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from retire import hash_file, migrate

ROOT = Path(__file__).resolve().parents[3]


class Migration(unittest.TestCase):
    def test_old_worker_to_new_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inbox = root / "inbox"
            inbox.mkdir()
            source = inbox / "guide.txt"
            old = root / "old"
            for name in ("worker/pwiki_worker.py", "ingest/ingest.py"):
                p = old / name
                p.parent.mkdir(parents=True)
                p.write_bytes(subprocess.check_output(["git", "show", "e901dc5:" + name], cwd=ROOT))
            db, store, credential = (root / x for x in ("queue", "store", "credential"))
            domain = store / "demo"

            def worker(tree, action, *args):
                return json.loads(subprocess.check_output([
                    sys.executable, tree / "worker/pwiki_worker.py", "--queue-root", db,
                    action, "--domain", "demo", *args], text=True))

            worker(old, "register", "--worker", "cpu", "--credential-file", credential)
            for tree, word in ((old, "Quartzobsolete"), (ROOT, "Quartzcurrent")):
                source.write_text(word + "\n")
                worker(tree, "enqueue", "--inbox", inbox, "--input", "guide.txt")
                done = worker(tree, "work-once", "--worker", "cpu", "--credential-file", credential, "--storage", store)
                self.assertEqual(done["state"], "done")

            a, = (domain / "markdown").glob("job-*.md")
            b, = (domain / "markdown").glob("doc-*.md")
            entry = {"legacy": a.stem, "stable": b.stem}
            for prefix, path in (("legacy", a), ("stable", b)):
                manifest = json.loads((domain / "manifests" / (path.stem + ".current.json")).read_text())
                entry[prefix + "_sha256"] = hash_file(path)
                entry[prefix + "_original_sha256"] = manifest["sha256"]
            with self.assertRaisesRegex(ValueError, "stable hash mismatch"):
                migrate(domain, [entry | {"stable_sha256": "0" * 64}], True)
            self.assertEqual(migrate(domain, [entry])[0]["state"], "would_archive")
            self.assertFalse((domain / "retired-legacy-markdown").exists())

            # Produce a real checkpoint through the existing built MCP entry point.
            mcp = Path(os.environ.get("PWIKI_MCP_ENTRY", ROOT / "mcp/dist/index.js"))
            self.assertTrue(mcp.is_file(), "build MCP or set PWIKI_MCP_ENTRY")
            env = {**os.environ, "WIKI_HOME": str(root / "wiki"), "WIKI_SOURCE": str(domain / "markdown")}
            with subprocess.Popen(["node", mcp], env=env, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, text=True) as proc:
                counter = 0

                def send(method, params, request=True):
                    nonlocal counter
                    counter += 1
                    msg = {"jsonrpc": "2.0", "method": method, "params": params}
                    if request:
                        msg["id"] = counter
                    proc.stdin.write(json.dumps(msg) + "\n")
                    proc.stdin.flush()
                    if request:
                        reply = json.loads(proc.stdout.readline())
                        self.assertNotIn("error", reply, reply)
                        return reply["result"]

                def call(name, **args):
                    result = send("tools/call", {"name": name, "arguments": args})
                    self.assertFalse(result.get("isError"), result)
                    return result["structuredContent"]

                send("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                                    "clientInfo": {"name": "migration-test", "version": "1"}})
                send("notifications/initialized", {}, False)
                ref = call("wiki_read_entry", path=a.name)["reference"]
                call("wiki_checkpoint", taskId="migration", id="old-ref", title="Migration",
                     references=[ref], next="Recheck source", authorization="user", author="Tester")
                self.assertEqual(call("wiki_context", taskId="migration")["checkpoint"]["references"][0]["state"], "unchanged")
                self.assertTrue(call("wiki_context", query="Quartzobsolete", mode="keyword")["passages"])
                # Crash equivalent: backup link created, visible name not yet removed.
                retired = domain / "retired-legacy-markdown"
                retired.mkdir(mode=0o700)
                archived = retired / a.name
                os.link(a, archived)
                self.assertEqual(migrate(domain, [entry], True)[0]["state"], "archived")
                self.assertEqual(migrate(domain, [entry], True)[0]["state"], "already_archived")
                self.assertEqual(hash_file(archived), entry["legacy_sha256"])
                self.assertEqual(len(list((domain / "originals").iterdir())), 2)
                call("wiki_refresh", source=ref["sourceId"])
                self.assertFalse(call("wiki_context", query="Quartzobsolete", mode="keyword")["passages"])
                self.assertTrue(call("wiki_context", query="Quartzcurrent", mode="keyword")["passages"])
                self.assertEqual(call("wiki_context", taskId="migration")["checkpoint"]["references"][0]["state"], "unavailable")
                proc.stdin.close()
                proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
