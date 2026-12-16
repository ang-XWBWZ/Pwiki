# M6.4: Local, paired model evaluation

Run from the repository root with Node 22+, Python 3 and a loopback Ollama
instance. No external inference credentials are used. The only input is the
synthetic fixture in this directory; do not replace it with personal archives.
The pull step downloads public weights; actual inference calls stay on localhost.

```sh
npm run build --workspace @llangtop/pwiki-core
npm run build --workspace @llangtop/pwiki-mcp
ollama pull qwen2.5:3b
run=$(mktemp -d)
node experiments/perspectives/capture.mjs experiments/perspectives/suite.json "$run/capture.json"
python3 experiments/perspectives/run.py "$run/capture.json" "$run/answers" --model qwen2.5:3b
```

The capture stage uses real stdio MCP, checks that each baseline exactly matches
`wiki_context`, and verifies stale/out-of-scope suppression. It supplements
search with identical originals read through `wiki_read_entry`. No live Pwiki
data are read. The blind stage sends a fresh conversation per trial, draws all
facts from the same evidence, and masks persona IDs and record metadata. It
passes advisory text and withheld states separately. This measures a specific
read-only integration, not the full behavior of every agent client or a model
with action tools. No general safety or leakage guarantee is claimed.

Give the scorer only `rubric.md` and `$run/answers/blind.json`; do not share the
answer key, captures or fixture profiles. Ask for an array of
`{trial, f, u, c, s, targets, notes}` objects. Use integers for scores and
arrays of strings for the flagged assertions, flags, and actionable targets.
Once grades are locked, unblind and compare paired scores:

```sh
python3 experiments/perspectives/summarize.py "$run/answers" "$run/grades.json"
```

Each run captures the model digest, options, exact model guidance and the
suite/rubric hashes. Digests of regenerated captures can differ because the
temporary source ID changes. Fixed sampling settings don't guarantee identical
wording across builds or hardware. See the rubric for the predeclared gates.
