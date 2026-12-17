#!/usr/bin/env python3
"""Archive explicitly mapped legacy Worker publications (dry-run by default)."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
import re
import stat
from pathlib import Path


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(p):
    require(p.is_file() and not p.is_symlink(), f"not a regular file: {p.name}")
    return p.read_bytes()


def hash_file(p):
    return hashlib.sha256(read(p)).hexdigest()


def verify_manifest(domain, name, source_hash):
    m = json.loads(read(domain / "manifests" / f"{name}.current.json"))
    require(m["document_id"] == name and m["sha256"] == source_hash
            and m["markdown"] == f"markdown/{name}.md", f"manifest mismatch: {name}")
    original = m["original"]
    require(re.fullmatch(rf"originals/{source_hash}\.[a-z0-9]+", original), f"invalid original: {name}")
    require(hash_file(domain / original) == source_hash, f"original hash mismatch: {name}")


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def migrate(domain, mapping, apply=False):
    """Caller must stop other writers and snapshot queue plus domain first."""
    domain = domain.absolute()
    require(domain.resolve(strict=True) == domain and domain.is_dir(), "domain must be a real directory")
    index = domain / "markdown"
    archive = domain / "retired-legacy-markdown"
    for folder in (index, domain / "manifests", domain / "originals"):
        require(folder.is_dir() and not folder.is_symlink(), f"invalid {folder.name} directory")
    if archive.exists() or archive.is_symlink():
        mode = archive.lstat()
        require(stat.S_ISDIR(mode.st_mode) and mode.st_uid == os.getuid()
                and not (mode.st_mode & 0o077), "archive must be an owner-only real directory")
        require(archive.stat().st_dev == index.stat().st_dev, "archive and index must share a filesystem")
    require(isinstance(mapping, list) and mapping, "expected a nonempty array of approved mappings")
    with _locked(domain, apply):
        plan, seen = [], set()
        for entry in mapping:
            keys = {"legacy", "stable", "legacy_sha256", "stable_sha256", "legacy_original_sha256", "stable_original_sha256"}
            require(isinstance(entry, dict) and set(entry) == keys and all(isinstance(x, str) for x in entry.values()),
                    "unexpected mapping fields")
            legacy, stable = entry["legacy"], entry["stable"]
            require(re.fullmatch(r"job-[a-f0-9]{40}", legacy) and re.fullmatch(r"doc-[A-Za-z0-9_-]{1,59}", stable),
                    "invalid document IDs")
            require(legacy not in seen, "duplicate legacy mapping")
            seen.add(legacy)
            for field in keys - {"legacy", "stable"}:
                require(re.fullmatch(r"[a-f0-9]{64}", entry[field]), f"invalid digest: {field}")
            verify_manifest(domain, legacy, entry["legacy_original_sha256"])
            verify_manifest(domain, stable, entry["stable_original_sha256"])
            require(hash_file(index / (stable + ".md")) == entry["stable_sha256"], f"stable hash mismatch: {stable}")
            src, dst = index / (legacy + ".md"), archive / (legacy + ".md")
            in_index, in_archive = os.path.lexists(src), os.path.lexists(dst)
            require(in_index or in_archive, f"legacy file missing: {legacy}")
            if in_index:
                require(hash_file(src) == entry["legacy_sha256"], f"legacy hash mismatch: {legacy}")
            if in_archive:
                require(hash_file(dst) == entry["legacy_sha256"], f"archive hash mismatch: {legacy}")
            if in_index and in_archive:
                require(os.path.samefile(src, dst), f"archive collision: {legacy}")
            plan.append((src, dst, in_index, in_archive, stable))

        # Validate every row before any change. A restart after link creation
        # verifies the identical inode and resumes without overwriting anything.
        if apply and any(in_index for _, _, in_index, _, _ in plan):
            archive.mkdir(mode=0o700, exist_ok=True)
            sync(domain)
            for src, dst, in_index, in_archive, _ in plan:
                if in_index:
                    if not in_archive:
                        os.link(src, dst, follow_symlinks=False)
                    sync(archive)
                    require(os.path.samefile(src, dst), f"archive mismatch: {src.name}")
                    src.unlink()
                    sync(index)
        return [{"legacy": src.name, "stable": stable + ".md",
                 "state": ("archived" if in_index else "already_archived") if apply else
                 ("would_archive" if in_index else "already_archived")}
                for src, _, in_index, _, stable in plan]




@contextmanager
def _locked(domain, apply):
    fd = os.open(domain, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX if apply else fcntl.LOCK_SH)
        yield
    finally:
        os.close(fd)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--domain", type=Path, required=True, help="one stopped Worker archive domain, not the Markdown directory")
    p.add_argument("--map", type=Path, required=True)
    p.add_argument("--apply", action="store_true")
    args = p.parse_args()
    try:
        print(json.dumps({"applied": args.apply, "documents": migrate(args.domain, json.loads(read(args.map)), args.apply)}, indent=2))
    except (ValueError, OSError, KeyError, TypeError) as exc:
        p.exit(2, f"migration refused: {exc}\n")


if __name__ == "__main__":
    main()
