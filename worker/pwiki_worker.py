#!/usr/bin/env python3
"""Local, durable queue for Pwiki native document ingestion. No listener."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path, PurePath
import re
import secrets
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from dataclasses import dataclass

ROOT = Path(__file__).resolve().parent.parent
INGEST = ROOT / "ingest" / "ingest.py"
OCR = ROOT / "ocr" / "run_ocr.py"
VECTOR = ROOT / "worker" / "vector-worker.mjs"
ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\Z")
HEX = re.compile(r"[a-f0-9]{64}\Z")
LANG = re.compile(r"[A-Za-z0-9_]{1,16}(?:\+[A-Za-z0-9_]{1,16}){0,3}\Z")
EXTENSIONS = {".txt", ".md", ".markdown", ".html", ".htm", ".docx", ".xlsx", ".pptx", ".pdf"}
MAX_INPUT = 64 * 1024 * 1024
MAX_OUTPUT = 1024 * 1024
MAX_VECTOR_CONFIG = 64 * 1024


class QueueError(Exception):
    pass


class LeaseLost(QueueError):
    pass


class WorkerFailure(QueueError):
    def __init__(self, reason, retryable=True):
        super().__init__(reason)
        self.retryable = retryable


@dataclass(frozen=True)
class Lease:
    job_id: str
    domain: str
    sha256: str
    extension: str
    version: str
    worker: str
    lease_id: str
    attempt: int
    document_id: str | None = None


@dataclass(frozen=True)
class VectorPolicy:
    contents: bytes
    domain: str
    source_path: Path


def load_vector_policy(path: Path | None, domain: str) -> VectorPolicy | None:
    if path is None:
        return None
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0))
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_size > MAX_VECTOR_CONFIG
                or (os.name != "nt" and info.st_mode & 0o022)):
            raise QueueError("Vector policy must be a bounded, trusted configuration file.")
        with os.fdopen(os.dup(fd), "rb") as config:
            contents = config.read(MAX_VECTOR_CONFIG + 1)
        if len(contents) > MAX_VECTOR_CONFIG:
            raise QueueError("Vector configuration exceeds its local limit.")
        config = json.loads(contents)
        if not isinstance(config, dict) or config.get("domain") != identifier(domain):
            raise QueueError("Vector policy must bind the requested domain.")
        source = config.get("sourcePath")
        if not isinstance(source, str) or not Path(source).is_absolute() or ".." in Path(source).parts:
            raise QueueError("Vector policy sourcePath must be an absolute Markdown directory.")
        return VectorPolicy(contents, domain, Path(source))
    except (ValueError, UnicodeError) as error:
        raise QueueError("Invalid local vector configuration.") from error
    finally:
        os.close(fd)


def identifier(value: str) -> str:
    if not ID.fullmatch(value):
        raise QueueError("Invalid domain or worker ID.")
    return value


def parser_version(path: Path = INGEST, ocr_lang=None, vector_policy=None) -> str:
    if ocr_lang is not None and not LANG.fullmatch(ocr_lang):
        raise QueueError("Invalid local OCR language.")
    try:
        digest = hashlib.sha256(path.read_bytes())
        if ocr_lang:
            # A native worker cannot claim OCR jobs, and different OCR policies do not collide.
            digest.update(b"\x00pwiki-local-tesseract-v1\x00")
            digest.update(ocr_lang.encode("ascii") + b"\x00")
            digest.update(hashlib.sha256(OCR.read_bytes()).digest())
        if vector_policy is not None:
            digest.update(b"\x00pwiki-local-vector-v1\x00")
            digest.update(hashlib.sha256(VECTOR.read_bytes()).digest())
            digest.update(hashlib.sha256(vector_policy.contents).digest())
        return digest.hexdigest()
    except OSError as e:
        raise QueueError("Build or mount the required local ingest, OCR, or vector script first.") from e


def canonical_directory(path: Path, *, create=False) -> Path:
    if create:
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
    canonical = path.resolve(strict=True)
    if not canonical.is_dir():
        raise QueueError("Expected a directory.")
    return canonical


def assert_within_private(parent: Path, path: Path) -> None:
    if path.is_symlink() or not path.resolve().is_relative_to(parent):
        raise QueueError("Unexpected symlink or out-of-root path.")


def secret_from_file(path: Path) -> str:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "r", encoding="ascii") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 256:
            raise QueueError("Invalid worker credential file.")
        if os.name != "nt" and info.st_mode & 0o077:
            raise QueueError("Worker credential file must be owner-only.")
        secret = stream.read(256).strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", secret):
        raise QueueError("Invalid worker credential file.")
    return secret


def secret_hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("ascii")).hexdigest()


class Queue:
    def __init__(self, root: Path, now=time.time):
        self.root = canonical_directory(root, create=True)
        if os.name != "nt" and self.root.stat().st_mode & 0o077:
            raise QueueError("Queue root must be owner-only (0700).")
        self.spool = self.root / "inputs"
        assert_within_private(self.root, self.spool)
        self.spool.mkdir(mode=0o700, exist_ok=True)
        self.db = self.root / "queue.sqlite3"
        assert_within_private(self.root, self.db)
        self.now = now
        with self.connection() as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.executescript("""
                CREATE TABLE IF NOT EXISTS workers (
                    domain TEXT NOT NULL, id TEXT NOT NULL, token_hash TEXT NOT NULL,
                    active INTEGER NOT NULL CHECK(active IN (0,1)), PRIMARY KEY(domain,id)
                );
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, domain TEXT NOT NULL, sha256 TEXT NOT NULL,
                    extension TEXT NOT NULL, version TEXT NOT NULL,
                    state TEXT NOT NULL CHECK(state IN ('queued','leased','done','failed')),
                    attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL,
                    available_at REAL NOT NULL, created_at REAL NOT NULL,
                    lease_worker TEXT, lease_id TEXT, lease_expires REAL,
                    error TEXT, result TEXT,
                    UNIQUE(domain, sha256, extension, version)
                );
                CREATE TABLE IF NOT EXISTS document_heads (
                    domain TEXT NOT NULL, document_id TEXT NOT NULL, job_id TEXT NOT NULL,
                    generation INTEGER NOT NULL, PRIMARY KEY(domain,document_id)
                );
                CREATE TABLE IF NOT EXISTS document_jobs (
                    job_id TEXT PRIMARY KEY, parser TEXT NOT NULL, document_id TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS document_job_parser ON document_jobs(parser);
                CREATE INDEX IF NOT EXISTS job_ready ON jobs(domain,version,state,available_at,created_at,id);
            """)

    @contextmanager
    def connection(self):
        con = sqlite3.connect(self.db, timeout=10, isolation_level=None)
        con.row_factory = sqlite3.Row
        try:
            con.execute("PRAGMA synchronous=FULL")
            yield con
        finally:
            con.close()

    @contextmanager
    def transaction(self):
        with self.connection() as con:
            con.execute("BEGIN IMMEDIATE")
            try:
                yield con
                con.execute("COMMIT")
            except BaseException:
                con.execute("ROLLBACK")
                raise

    def register(self, domain: str, worker: str, credential_file: Path) -> None:
        identifier(domain)
        identifier(worker)
        secret = secrets.token_urlsafe(32)
        # Never overwrite another key; rotation is revoke followed by a new id/key.
        fd = os.open(credential_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="ascii") as stream:
                stream.write(secret + "\n")
                stream.flush()
                os.fsync(stream.fileno())
            with self.transaction() as con:
                con.execute("INSERT INTO workers VALUES(?,?,?,1)", (domain, worker, secret_hash(secret)))
        except BaseException:
            credential_file.unlink(missing_ok=True)
            raise

    def _authorized(self, con, domain, worker, secret):
        match = con.execute("SELECT token_hash,active FROM workers WHERE domain=? AND id=?", (domain, worker)).fetchone()
        if not match or not match["active"] or not hmac.compare_digest(match["token_hash"], secret_hash(secret)):
            raise LeaseLost("Worker not authorized for this domain.")

    def revoke(self, domain: str, worker: str) -> bool:
        with self.transaction() as con:
            return con.execute("UPDATE workers SET active=0 WHERE domain=? AND id=? AND active=1",
                               (identifier(domain), identifier(worker))).rowcount == 1

    def source_path(self, domain: str, sha256: str, extension: str) -> Path:
        if not HEX.fullmatch(sha256) or extension not in EXTENSIONS:
            raise QueueError("Invalid queued input identity.")
        folder = self.spool / identifier(domain) / sha256
        assert_within_private(self.spool, folder.parent)
        assert_within_private(self.spool, folder)
        source = folder / ("source" + extension)
        assert_within_private(self.spool, source)
        return source

    def _stage(self, domain, inbox, input_name):
        parts = PurePath(input_name).parts
        if not parts or PurePath(input_name).is_absolute() or ".." in parts or "\\" in input_name:
            raise QueueError("Pass an inbox-relative file path.")
        inbox = canonical_directory(inbox)
        file = inbox.joinpath(*parts)
        current = inbox
        for name in parts:
            current /= name
            assert_within_private(inbox, current)
        suffix = file.suffix.lower()
        if suffix not in EXTENSIONS:
            raise QueueError("Unsupported native ingest extension.")
        domain_dir = self.spool / domain
        assert_within_private(self.spool, domain_dir)
        domain_dir.mkdir(mode=0o700, exist_ok=True)
        source_fd = os.open(file, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0))
        try:
            info = os.fstat(source_fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_INPUT:
                raise QueueError("Input must be a regular file no larger than 64 MiB.")
            with tempfile.NamedTemporaryFile(dir=domain_dir, prefix=".upload-", delete=False) as dest:
                temp = Path(dest.name)
                try:
                    digest = hashlib.sha256()
                    with os.fdopen(os.dup(source_fd), "rb") as source:
                        size = 0
                        for chunk in iter(lambda: source.read(256 * 1024), b""):
                            size += len(chunk)
                            if size > MAX_INPUT:
                                raise QueueError("Input exceeds 64 MiB.")
                            digest.update(chunk)
                            dest.write(chunk)
                    after = os.fstat(source_fd)
                    if (after.st_size, after.st_mtime_ns, after.st_ctime_ns) != (
                            info.st_size, info.st_mtime_ns, info.st_ctime_ns):
                        raise QueueError("Input changed while being staged; try again.")
                    dest.flush()
                    os.fsync(dest.fileno())
                    sha256 = digest.hexdigest()
                    target = self.source_path(domain, sha256, suffix)
                    target.parent.mkdir(mode=0o700, exist_ok=True)
                    if not target.is_file():
                        try:
                            os.link(temp, target)
                        except FileExistsError:
                            pass
                    self._sync_directory(target.parent)
                    self._sync_directory(domain_dir)
                    self._sync_directory(self.spool)
                    return sha256, suffix
                finally:
                    temp.unlink(missing_ok=True)
        finally:
            os.close(source_fd)

    @staticmethod
    def _sync_directory(path):
        if os.name != "nt":
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

    def enqueue(self, domain, inbox, input_name, version, max_attempts=3, document_id=None):
        domain = identifier(domain)
        if not HEX.fullmatch(version) or not 1 <= max_attempts <= 20:
            raise QueueError("Invalid parser version or retry count.")
        sha256, extension = self._stage(domain, Path(inbox), input_name)
        document_id = ("doc-" + hashlib.sha256(os.fsencode(PurePath(input_name).as_posix())).hexdigest()[:48]
                       if document_id is None else identifier(document_id))
        if not document_id.startswith("doc-"):
            raise QueueError("Explicit document ID must start with doc-.")
        with self.transaction() as con:
            head = con.execute("""SELECT document_heads.job_id,generation,jobs.sha256,jobs.extension,document_jobs.parser
                 FROM document_heads JOIN jobs ON jobs.id=document_heads.job_id
                 JOIN document_jobs ON jobs.id=document_jobs.job_id WHERE document_heads.domain=? AND document_heads.document_id=?""",
                 (domain, document_id)).fetchone()
            if head and (head["sha256"], head["extension"], head["parser"]) == (sha256, extension, version):
                return {"job_id": head["job_id"], "created": False, "document_id": document_id}
            generation = (head["generation"] if head else 0) + 1
            identity = hashlib.sha256(json.dumps((version, document_id, generation)).encode()).hexdigest()
            fields = (domain, sha256, extension, identity)
            job_id = hashlib.sha256(json.dumps(fields, separators=(",", ":")).encode()).hexdigest()
            t = self.now()
            con.execute(
                """INSERT INTO jobs(id,domain,sha256,extension,version,state,max_attempts,available_at,created_at)
                   VALUES(?,?,?,?,?,'queued',?,?,?)""",
                (job_id, *fields, max_attempts, t, t),
            )
            con.execute("INSERT INTO document_jobs VALUES (?,?,?)", (job_id, version, document_id))
            con.execute("""INSERT INTO document_heads VALUES (?,?,?,?)
                ON CONFLICT(domain,document_id) DO UPDATE SET job_id=excluded.job_id,generation=excluded.generation""",
                (domain, document_id, job_id, generation))
        return {"job_id": job_id, "created": True, "document_id": document_id}

    def claim(self, domain, worker, secret, version, ttl=60):
        identifier(domain)
        identifier(worker)
        if ttl <= 0 or not HEX.fullmatch(version):
            raise QueueError("Invalid lease duration or parser version.")
        with self.transaction() as con:
            self._authorized(con, domain, worker, secret)
            t = self.now()
            con.execute(
                """UPDATE jobs SET state=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'queued' END,
                   error='lease_expired_or_revoked',available_at=?,lease_worker=NULL,lease_id=NULL,lease_expires=NULL
                   WHERE domain=? AND state='leased' AND (lease_expires<=? OR NOT EXISTS
                      (SELECT 1 FROM workers WHERE workers.domain=jobs.domain AND workers.id=jobs.lease_worker AND active=1))""",
                (t, domain, t),
            )
            row = con.execute(
                """SELECT jobs.*, document_jobs.document_id FROM jobs LEFT JOIN document_jobs ON jobs.id=document_jobs.job_id
                   WHERE domain=? AND COALESCE(document_jobs.parser,jobs.version)=? AND state='queued' AND available_at<=?
                   ORDER BY available_at,created_at,id LIMIT 1""",
                (domain, version, t),
            ).fetchone()
            if row is None:
                return None
            token = secrets.token_hex(24)
            con.execute(
                """UPDATE jobs SET state='leased',attempts=attempts+1,lease_worker=?,lease_id=?,lease_expires=?
                   WHERE id=?""", (worker, token, t + ttl, row["id"]),
            )
            return Lease(row["id"], domain, row["sha256"], row["extension"], version, worker, token, row["attempts"] + 1, row["document_id"])

    def _lease_row(self, con, lease, secret, now):
        self._authorized(con, lease.domain, lease.worker, secret)
        row = con.execute(
            """SELECT * FROM jobs WHERE id=? AND domain=? AND state='leased'
               AND lease_worker=? AND lease_id=? AND lease_expires>?""",
            (lease.job_id, lease.domain, lease.worker, lease.lease_id, now),
        ).fetchone()
        if not row:
            raise LeaseLost("Lease expired or superseded.")
        return row

    def renew(self, lease, secret, ttl):
        if ttl <= 0:
            raise QueueError("Invalid lease duration.")
        with self.transaction() as con:
            now = self.now()
            self._lease_row(con, lease, secret, now)
            con.execute("UPDATE jobs SET lease_expires=? WHERE id=?", (now + ttl, lease.job_id))

    def complete(self, lease, secret, result):
        encoded = json.dumps(result, ensure_ascii=False, allow_nan=False)
        if len(encoded.encode()) > MAX_OUTPUT:
            raise QueueError("Native ingest result exceeds 1 MiB.")
        with self.transaction() as con:
            self._lease_row(con, lease, secret, self.now())
            con.execute("""UPDATE jobs SET state='done',result=?,error=NULL,
                lease_worker=NULL,lease_id=NULL,lease_expires=NULL WHERE id=?""", (encoded, lease.job_id))

    def publish_current(self, lease, secret, storage, result):
        """Fence the only mutable index file against revoked/expired and superseded jobs."""
        if lease.document_id is None:
            return False
        # Reuse ingest's storage validation, symlink policy, and atomic writer.
        import importlib.util
        spec = importlib.util.spec_from_file_location("pwiki_ingest_publication", INGEST)
        ingest = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ingest)
        root = storage / lease.domain
        manifest = Path(result["manifest_path"])
        draft = Path(result["draft_path"])
        published = root / "markdown" / (lease.document_id + ".md")
        if manifest.parent != root / "manifests" or draft.parent != root / "drafts":
            raise WorkerFailure("invalid_prepared_ingest_output", retryable=False)
        try:
            with ingest.exclusive(root), self.transaction() as con:
                self._lease_row(con, lease, secret, self.now())
                head = con.execute("SELECT job_id FROM document_heads WHERE domain=? AND document_id=?",
                                   (lease.domain, lease.document_id)).fetchone()
                if not head or head["job_id"] != lease.job_id:
                    return False
                for name in ("manifests", "drafts", "markdown"):
                    ingest.directory(root / name)
                machine = ingest.regular(draft)
                meta = ingest.regular(manifest)
                rendered = machine.replace(b"# Source document\n", f"# {lease.document_id}\n".encode(), 1)
                current = manifest.parent / (lease.document_id + ".current.json")
                # Current Markdown is authoritative for retrieval/citation. The companion
                # file is reconstructible by retrying this immutable job revision.
                ingest.atomic(published, rendered)
                ingest.atomic(current, meta)
                self._sync_directory(published.parent)
                self._sync_directory(current.parent)
        except ingest.IngestError as exc:
            raise WorkerFailure("invalid_prepared_ingest_output", retryable=False) from exc
        return hashlib.sha256(rendered).hexdigest()

    def fail(self, lease, secret, reason, *, retryable=True):
        with self.transaction() as con:
            now = self.now()
            row = self._lease_row(con, lease, secret, now)
            state = "queued" if retryable and row["attempts"] < row["max_attempts"] else "failed"
            # Delay repeated errors while allowing other jobs to proceed.
            delay = min(300, 2 ** min(row["attempts"] - 1, 9))
            con.execute("""UPDATE jobs SET state=?,available_at=?,error=?,
                lease_worker=NULL,lease_id=NULL,lease_expires=NULL WHERE id=?""",
                        (state, now + delay, reason, lease.job_id))
            return state

    def show(self, domain, job_id):
        identifier(domain)
        if not HEX.fullmatch(job_id):
            raise QueueError("Invalid job ID.")
        with self.connection() as con:
            row = con.execute(
                """SELECT id AS job_id,domain,sha256,extension,COALESCE((SELECT parser FROM document_jobs WHERE job_id=jobs.id),version) AS version,state,attempts,max_attempts,error,
                          result,lease_expires,available_at FROM jobs WHERE domain=? AND id=?""", (domain, job_id),
            ).fetchone()
        if not row:
            raise QueueError("Job not found in this domain.")
        result = dict(row)
        result["result"] = json.loads(row["result"]) if row["result"] is not None else None
        result["source_path"] = str(self.source_path(domain, row["sha256"], row["extension"]))
        return result


def run_phase(queue, lease, secret, ttl, deadline, args, name, output_limit=MAX_OUTPUT):
    env = {name: os.environ[name] for name in ("PATH", "LANG", "LC_ALL", "SYSTEMROOT") if name in os.environ}
    env["PYTHONUTF8"] = "1"
    if name == "local_vector":
        env.update(HOME=str(queue.root), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    if time.monotonic() >= deadline:
        raise WorkerFailure(name + "_timed_out")
    with tempfile.TemporaryFile(dir=queue.root) as output:
        process = subprocess.Popen(args, env=env, cwd=queue.root, stdin=subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.DEVNULL, start_new_session=os.name != "nt")
        try:
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise WorkerFailure(name + "_timed_out")
                try:
                    rc = process.wait(timeout=min(remaining, ttl / 3, 1))
                    break
                except subprocess.TimeoutExpired:
                    if os.fstat(output.fileno()).st_size > output_limit:
                        raise WorkerFailure(name + "_output_too_large", retryable=False)
                    queue.renew(lease, secret, ttl)
            if rc != 0:
                raise WorkerFailure(name + "_failed")
            if os.fstat(output.fileno()).st_size > output_limit:
                raise WorkerFailure(name + "_output_too_large", retryable=False)
            output.seek(0)
            try:
                result = json.load(output)
                if not isinstance(result, dict):
                    raise ValueError()
            except (ValueError, UnicodeError):
                raise WorkerFailure("invalid_" + name + "_output", retryable=False) from None
            queue.renew(lease, secret, ttl)
            return result
        finally:
            if process.poll() is None:
                if os.name == "nt":
                    process.kill()
                else:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                process.wait()


def vector_handler(queue, lease, secret, ttl, storage, deadline, native, policy):
    domain_root = storage / identifier(lease.domain)
    expected = domain_root / "markdown"
    if (policy.domain != lease.domain or policy.source_path != expected
            or expected.resolve(strict=True) != expected):
        raise WorkerFailure("vector_project_source_mismatch", retryable=False)
    if not isinstance(native.get("markdown_path"), str):
        raise WorkerFailure("invalid_vector_document", retryable=False)
    markdown = Path(native["markdown_path"])
    if (markdown.parent != expected or markdown.suffix != ".md" or markdown.is_symlink()
            or not markdown.is_file() or markdown.stat().st_size > MAX_INPUT
            or not ID.fullmatch(native.get("document_id", ""))):
        raise WorkerFailure("invalid_vector_document", retryable=False)
    with markdown.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if native.get("published_markdown_sha256", digest) != digest:
        raise WorkerFailure("vector_document_revision_changed")
    # Pin the validated configuration bytes; live config rotation cannot change a running job.
    with tempfile.NamedTemporaryFile(dir=queue.root, prefix=".vector-policy-", delete=False) as config:
        snapshot = Path(config.name)
        config.write(policy.contents)
    try:
        command = ["node", str(VECTOR), "--config", str(snapshot), "--domain", lease.domain,
                   "--document-id", native["document_id"], "--markdown", str(markdown), "--sha256", digest]
        result = run_phase(queue, lease, secret, ttl, deadline, command, "local_vector")
        if (result.get("domain") != lease.domain or result.get("document_id") != native["document_id"]
                or result.get("indexed") is not True or result.get("markdown_sha256") != digest):
            raise WorkerFailure("invalid_local_vector_output", retryable=False)
        # Keep only the verified scope and counts in the queue receipt, never local model paths or vectors.
        summary = {key: result[key] for key in ("domain", "document_id", "indexed", "markdown_sha256")}
        summary.update({key: result[key] for key in ("chunks", "vectors", "reused", "dimension", "newly_generated")
                        if isinstance(result.get(key), (int, bool))})
        return summary
    finally:
        snapshot.unlink(missing_ok=True)


def native_handler(queue, lease, secret, ttl, storage, timeout, ocr_lang=None, vector_policy=None):
    deadline = time.monotonic() + timeout
    source = queue.source_path(lease.domain, lease.sha256, lease.extension)
    if not source.is_file():
        return queue.fail(lease, secret, "staged_source_missing", retryable=False)
    document = lease.document_id or "job-" + hashlib.sha256((lease.sha256 + lease.extension).encode()).hexdigest()[:40]
    command = [sys.executable, str(INGEST), "--root", str(storage), "--domain", lease.domain,
               "--input", str(source), "--document-id", document]
    if lease.document_id is not None:
        command.append("--prepare-only")
    try:
        result = run_phase(queue, lease, secret, ttl, deadline, command, "native_ingest")
        if result.get("sha256") != lease.sha256 or result.get("domain") != lease.domain:
            raise WorkerFailure("invalid_native_ingest_output", retryable=False)
        if ocr_lang:
            flagged = any(unit.get("kind") == "page" and unit.get("status") == "needs_ocr"
                          for unit in result.get("units", []))
            if lease.extension != ".pdf" or not flagged:
                result["ocr"] = {"state": "no_eligible_pdf_pages", "indexed": False}
            else:
                manifest = Path(result["manifest_path"]).resolve(strict=True)
                if not manifest.is_relative_to(storage / lease.domain):
                    raise WorkerFailure("invalid_native_manifest", retryable=False)
                cmd = [sys.executable, str(OCR), "ingest", "--root", str(storage), "--domain", lease.domain,
                       "--manifest", str(manifest), "--lang", ocr_lang]
                proposals = run_phase(queue, lease, secret, ttl, deadline, cmd, "local_ocr", 8 * MAX_OUTPUT)
                if (proposals.get("domain") != lease.domain or proposals.get("document_id") != document
                        or proposals.get("indexed") is not False or proposals.get("manual_revision_changed") is not False):
                    raise WorkerFailure("invalid_local_ocr_output", retryable=False)
                # Keep excerpts and per-word OCR out of the shared queue DB.
                pages = [{"page": page["page"], "artifact_path": page["artifact_path"],
                          "cache_hit": page["cache_hit"], "manual_review_required": True}
                         for page in proposals["pages"]]
                result["ocr"] = {"state": "review_required", "indexed": False, "pages": pages}
        published = lease.document_id is None or queue.publish_current(lease, secret, storage, result)
        if lease.document_id is not None:
            result["publication"] = "published" if published else "superseded"
            if not published:
                result["markdown_path"] = None
            else:
                result["published_markdown_sha256"] = published
        if published and vector_policy is not None:
            result["vector"] = vector_handler(queue, lease, secret, ttl, storage, deadline, result, vector_policy)
        queue.complete(lease, secret, result)
        return "done"
    except WorkerFailure as error:
        return queue.fail(lease, secret, str(error), retryable=error.retryable)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--queue-root", type=Path, required=True)
    sub = parser.add_subparsers(dest="action", required=True)
    for action in ("register", "revoke", "enqueue", "show", "work-once", "serve"):
        p = sub.add_parser(action)
        p.add_argument("--domain", required=True)
        if action in ("register", "revoke", "work-once", "serve"):
            p.add_argument("--worker", required=True)
        if action in ("register", "work-once", "serve"):
            p.add_argument("--credential-file", type=Path, required=True)
        if action in ("enqueue", "work-once", "serve"):
            p.add_argument("--ocr-lang", help="Optional local-only Tesseract language; use same worker policy when enqueuing")
            p.add_argument("--vector-config", type=Path, help="Optional trusted local ONNX vector policy JSON; use same bytes when enqueuing")
        if action == "enqueue":
            p.add_argument("--inbox", type=Path, required=True)
            p.add_argument("--input", required=True)
            p.add_argument("--document-id", help="Explicit stable doc- ID; otherwise derived from relative input path")
            p.add_argument("--max-attempts", type=int, default=3)
        if action == "show":
            p.add_argument("--job", required=True)
        if action in ("work-once", "serve"):
            p.add_argument("--storage", required=True, type=Path)
            p.add_argument("--lease-seconds", default=60, type=int)
            p.add_argument("--job-timeout", default=300, type=int)
            p.add_argument("--poll-seconds", default=2, type=int)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        queue = Queue(args.queue_root)
        if args.action == "register":
            queue.register(args.domain, args.worker, args.credential_file)
            result = {"registered": True}
        elif args.action == "revoke":
            result = {"revoked": queue.revoke(args.domain, args.worker)}
        elif args.action == "enqueue":
            policy = load_vector_policy(args.vector_config, args.domain)
            version = parser_version(ocr_lang=args.ocr_lang, vector_policy=policy)
            result = queue.enqueue(args.domain, args.inbox, args.input, version, args.max_attempts, args.document_id)
        elif args.action == "show":
            result = queue.show(args.domain, args.job)
        else:
            if not (3 <= args.lease_seconds <= 3600 and 1 <= args.job_timeout <= 86400 and 1 <= args.poll_seconds <= 60):
                raise QueueError("Invalid lease, timeout, or polling interval.")
            storage = canonical_directory(args.storage, create=True)
            if storage.is_relative_to(queue.root) or queue.root.is_relative_to(storage):
                raise QueueError("Use separate, non-nested queue and ingest storage roots.")
            secret = secret_from_file(args.credential_file)
            policy = load_vector_policy(args.vector_config, args.domain)
            if policy is not None and policy.source_path != storage / args.domain / "markdown":
                raise QueueError("Vector sourcePath must exactly match this domain's Markdown directory.")
            version = parser_version(ocr_lang=args.ocr_lang, vector_policy=policy)
            while True:
                lease = queue.claim(args.domain, args.worker, secret, version, args.lease_seconds)
                if lease:
                    try:
                        state = native_handler(queue, lease, secret, args.lease_seconds, storage,
                                               args.job_timeout, args.ocr_lang, policy)
                    except OSError:
                        state = queue.fail(lease, secret, "native_ingest_worker_error")
                    result = {"job_id": lease.job_id, "state": state}
                    if args.action == "work-once":
                        break
                    print(json.dumps(result), flush=True)
                elif args.action == "work-once":
                    result = {"state": "idle"}
                    break
                else:
                    time.sleep(args.poll_seconds)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except KeyboardInterrupt:
        return 130
    except (QueueError, OSError, sqlite3.Error, UnicodeError, ValueError) as e:
        # Known queue errors have fixed messages; never return stray path, bytes, or key values.
        print(str(e) if isinstance(e, QueueError) else "Local queue operation failed.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    def stop_after_cleanup(_signal, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop_after_cleanup)
    sys.exit(main())
