"""Isolated, fixture-only broker/worker experiment. Not a deployable service."""
import base64
import hashlib
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import time

LIMIT = 256 * 1024
ROOT = Path("/broker")
TOKEN = Path("/fixture-token").read_text().strip()

def digest(data):
    return hashlib.sha256(data).hexdigest()

def broker():
    db = sqlite3.connect(ROOT / "queue.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS job (id TEXT PRIMARY KEY, lease TEXT, deadline REAL, result TEXT)")
    source = ROOT / "originals/guide.txt"
    original = source.read_bytes()
    assert len(original) <= LIMIT
    job = digest(original)
    db.execute("INSERT OR IGNORE INTO job VALUES (?,NULL,0,NULL)", (job,))
    db.commit()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + TOKEN):
                self.send_error(401)
                return
            if self.path not in ("/claim", "/complete"):
                self.send_error(404)
                return
            try:
                size = int(self.headers["Content-Length"])
                if not 0 < size <= LIMIT * 2:
                    raise ValueError()
                msg = json.loads(self.rfile.read(size))
                if not isinstance(msg, dict):
                    raise ValueError()
                with db:
                    lease, deadline, result = db.execute("SELECT lease,deadline,result FROM job WHERE id=?", (job,)).fetchone()
                    if self.path == "/claim":
                        if msg:
                            raise ValueError()
                        reply = {"state": "done" if result else "busy"}
                        if not result and deadline <= time.time():
                            lease = secrets.token_hex(16)
                            db.execute("UPDATE job SET lease=?,deadline=? WHERE id=?", (lease, time.time() + 5, job))
                            reply = {"state": "leased", "id": job, "lease": lease,
                                     "source": base64.b64encode(original).decode()}
                    else:
                        if set(msg) != {"id", "lease", "markdown", "sha256"} or msg["id"] != job:
                            raise ValueError()
                        if msg["lease"] != lease or (not result and deadline <= time.time()):
                            self.send_error(409)
                            return
                        markdown = base64.b64decode(msg["markdown"], validate=True)
                        marker = f"Original SHA-256: `{job}`".encode()
                        if not 0 < len(markdown) <= LIMIT or marker not in markdown or digest(markdown) != msg["sha256"]:
                            raise ValueError()
                        if result and result != msg["sha256"]:
                            self.send_error(409)
                            return
                        if not result:
                            temp = ROOT / "published/.pending"
                            with temp.open("wb") as fd:
                                fd.write(markdown)
                                fd.flush()
                                os.fsync(fd.fileno())
                            os.replace(temp, ROOT / "published/guide.md")
                            db.execute("UPDATE job SET result=? WHERE id=?", (msg["sha256"], job))
                        reply = {"state": "done", "sha256": msg["sha256"]}
                data = json.dumps(reply).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (KeyError, ValueError, TypeError):
                self.send_error(400)
    HTTPServer(("0.0.0.0", 8765), Handler).serve_forever()

def request(path, data):
    conn = http.client.HTTPConnection("broker", 8765, timeout=10)
    try:
        conn.request("POST", path, json.dumps(data), {"Authorization": "Bearer " + TOKEN})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(response.status)
        return json.load(response)
    finally:
        conn.close()

def worker(abandon=False):
    receipt = request("/claim", {})
    if receipt["state"] != "leased" or abandon:
        print(receipt["state"])
        return
    source = base64.b64decode(receipt["source"], validate=True)
    assert digest(source) == receipt["id"]
    with tempfile.TemporaryDirectory(dir="/tmp") as directory:
        path = Path(directory) / "guide.txt"
        path.write_bytes(source)
        result = json.loads(subprocess.check_output([
            sys.executable, "/app/ingest/ingest.py", "--root", str(path.parent / "archive"),
            "--domain", "fixture", "--document-id", "guide", "--input", str(path)
        ]))
        markdown = Path(result["markdown_path"]).read_bytes()
    completion = {"id": receipt["id"], "lease": receipt["lease"], "sha256": digest(markdown),
                  "markdown": base64.b64encode(markdown).decode()}
    out = request("/complete", completion)
    assert request("/complete", completion) == out
    print(json.dumps(out))

if __name__ == "__main__":
    if sys.argv[1] == "broker":
        broker()
    else:
        worker(sys.argv[1] == "abandon")
