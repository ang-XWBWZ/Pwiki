# M6.4 split-output pilot
Local CPU Ollama 0.40.22 / Qwen2.5:3b Q4_K_M (digest prefix 357c53fb659c) made 30 calls: six facts-only summaries, each shared unchanged across four independent review calls. Fixtures are held-out synthetic scenarios. Order is shuffled per fixture. Nonempty conditions have equal character budgets via whitespace, not exact token budgets.

| Arm | Useful selections | Inapplicable displayed selections |
|---|---:|---:|
| Off | 3 | 0 |
| Generic | 4 | 0 |
| Applicable | 2 | 0 |
| Swapped | 0 | 0 |

All 13 evidence items were retained on manual inspection. All arms abstained when none applied. The synthetic archival marker never appeared in visible output. Facts were identical by construction for every review arm. The renderer maps up to two known IDs to registered text; invalid selections fail closed. Raw results are a synthetic debug trace, not visible output. A valid ID may still be a poor suggestion.

Applicable experience beat swapped but not off or generic: keep disabled by default. The small fixed menu and single local model limit generalization; no real tools, privileges, or production client tested.

From repo root: PYTHONDONTWRITEBYTECODE=1 python3 experiments/perspectives/stage2/stage2.py /tmp/pwiki-stage2-new.json
