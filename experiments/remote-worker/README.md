# Two-node compute lab (one Docker host)

Run from the repo root:

```sh
docker build -f worker/Dockerfile -t pwiki-worker:local .
bash experiments/remote-worker/smoke.sh pwiki-worker:local
```

Host requirements: Docker, Bash, Python 3, OpenSSL and sha256sum. Without
an argument the script uses the locally built `pwiki-worker:dot-review-20261217`
image. The test creates a private internal Docker bridge and publishes no
ports. It uses only a temporary fixture, not personal content.

The broker owns the only SQLite database, original and publication directory.
A separate, disposable worker container gets an opaque lease and a hash-checked
copy of the single allowlisted TXT input over the bridge. It runs the real M3
native parser in temporary storage. The broker validates the returned digest
and source revision, then publishes with an atomic rename. Only the initial
allowlisted fixture is registered; the worker has no mounted broker storage
or arbitrary file-fetch interface.

The test leaves the worker offline, deliberately abandons its first lease,
restarts the broker, waits for lease expiry, completes and retries the same
receipt, checks exact content and checksum, starts another worker (no repeated
job), and restarts the broker again to verify durable completion. It removes its
temporary containers, network and fixture state on exit.

Limitations: simulated nodes on one physical host, not an externally accessible
service. The token is for this one internal fixture network only; do not deploy
this HTTP lab, attach untrusted workers, or reuse its authentication design.
Digest integrity is not proof that an untrusted worker parsed correctly.
Single allowlisted native fixture; no OCR/GPU/remote filesystem, lease heartbeat,
multiple active jobs, or broker high availability. Atomic rename and DB commit
are separate; simultaneous storage failure or crash between those operations is
not covered and no exactly-once guarantee is claimed.

Recorded result with the existing review image on 2026-12-16 (local time):
all smoke assertions passed. Published fixture SHA-256:
`d13dd5809aeb174b54cc803268c59d8ead57f2d3887741da2b2dd6b1266eb201`.
