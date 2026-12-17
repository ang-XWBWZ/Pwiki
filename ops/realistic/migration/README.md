# Explicit retirement of legacy Worker Markdown

This Linux-only maintenance tool never guesses that two jobs are revisions of
the same document. Operators must stop **all** writers, snapshot the SQLite
queue and domain together, publish and verify the replacement, and inspect
old job receipts/manifests before manually preparing a mapping. An old job
and its replacement may have different original hashes and still be related.
The tool cannot establish that relationship for you.

For each approved old publication, put a mapping in a private JSON array:
`legacy` is the complete `job-…` ID without `.md`; `stable` is the published
`doc-…` ID. `legacy_sha256` and `stable_sha256` pin the exact indexed Markdown
bytes (use `sha256sum`); `legacy_original_sha256` and
`stable_original_sha256` are from the corresponding manifests and are checked
against both retained originals. Do not bulk-map by filename or similar text.
Several individually approved historical revisions may point to one stable
publication, but no old publication can be mapped twice.

```sh
python3 ops/realistic/migration/retire.py --domain /private/worker-archive/domain --map /private/approved-mapping.json
# Only after reviewing the dry run and confirming the snapshot:
python3 ops/realistic/migration/retire.py --domain /private/worker-archive/domain --map /private/approved-mapping.json --apply
```

Use only when Pwiki indexes the domain's `markdown/` subdirectory, not its
parent. Verify no other Pwiki source includes the private archive. All entries
are validated before any retirement. The tool creates a no-overwrite same-
filesystem hard link to each legacy Markdown in the owner-only sibling
`retired-legacy-markdown/`, syncs it, then removes only the indexed name.
Archive bytes, drafts, manifests, originals, queue and checkpoints are retained.
If interrupted, rerun the **same mapping**: a matching partial move resumes,
completed moves are idempotent, and collisions fail closed. This is per-file
atomic visibility, not an all-or-nothing batch transaction. To restore old
index visibility, use the preflight snapshot; no automatic restore, deletion
of archive content, or checkpoint rewrite is offered.

Refresh the intended project. The legacy checkpoint becomes `unavailable`
rather than silently pointing to a different file. Re-anchor to the stable
publication only after checking the current evidence.

## Synthetic acceptance

With Node dependencies installed and MCP built, run:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s ops/realistic/migration -v
```

The test runs legacy Worker code from Git `e901dc5`, migrates its populated
queue with the current Worker and creates a checkpoint through real stdio
MCP. It verifies rejection of a wrong stable hash, read-only dry run, recovery
from a partially linked archive, repeat application, both retained originals,
absence of old search results after refresh and unavailable legacy citation.
No personal data is opened or modified.
