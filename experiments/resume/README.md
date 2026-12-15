# Returning to a project with Pwiki

The [demo](demo.mjs) uses the compiled CLI and MCP server, the MCP SDK client and six disposable copies of the repository READMEs. It generates a real client configuration, runs a search, saves one scripted decision, closes the client, then resumes with a new server process. Finally, it changes a cited document on disk. The previous decision stays in its Markdown area, but the server withholds the text until it is reviewed again.

Run from the workspace root with dependencies installed. The demo needs no model or API key.

```sh
npm run demo
npm run demo -- "pathPrefix 找不到结果会回退吗"
```

Passing a question runs just the retrieval step. To connect your own agent, see the [connection guide](../../mcp/README.md). The [CLI guide](../../cli/README.md) covers the same workflow at a terminal.

## How the experiment reached Core

The initial [passage selector](passage.mjs) and [single-note prototype](decision.mjs) are retained for the original experiment tests. Current product code lives in [Core search](../../core/src/lib/search.ts) and [project context](../../core/src/lib/project-context.ts). A decision belongs to one source, has a key and revision, and cites one document's relative path, line range and SHA-256. The server checks the document on disk even while the process has a warm cache. An unchanged digest establishes only that the source text still matches. It cannot establish the truth of the decision. Changes to other documents require separate judgment.

## Reproduce the comparison

```sh
node experiments/resume/evaluate.mjs
node experiments/resume/evaluate.mjs --original "$HOME/.pwiki/models"
node experiments/resume/evaluate.mjs "$HOME/.pwiki/models"
```

The optional model directory must already contain `bge-base-zh-v1.5`. Remote model loading is disabled. Without the directory the evaluation runs only keyword queries. The optional `--original` flag reads the six original Markdown files from Git commit `ba9956d`. No checkout is changed.

The [evaluation](evaluate.mjs) compares the old first-token rule with current Core previews for the **same ranked documents**. The legacy rule is reconstructed on current search results. The semantic excerpts and display limits stay fixed, including a 600-character semantic cap. A success requires the designated file in the top three and a [reference string](cases.mjs) visible in one of its excerpts. This measures passage visibility. Answer quality, time saved and cost on large collections remain unmeasured.

| Documents | Query set | Mode | File in top three | First token | Current Core |
| --- | --- | --- | ---: | ---: | ---: |
| Original | Questions | Keyword | 12/12 | 0/12 | 8/12 |
| Original | Questions | Hybrid | 12/12 | 2/12 | 9/12 |
| Original | Identifiers | Keyword | 8/8 | 2/8 | 8/8 |
| Original | Identifiers | Hybrid | 8/8 | 2/8 | 8/8 |
| 1.4.0 | Questions | Keyword | 11/12 | 0/12 | 9/12 |
| 1.4.0 | Questions | Hybrid | 12/12 | 1/12 | 10/12 |
| 1.4.0 | Identifiers | Keyword | 7/8 | 0/8 | 7/8 |
| 1.4.0 | Identifiers | Hybrid | 8/8 | 0/8 | 7/8 |

Measured locally with Node 24.13.1, Jieba and BGE Base Chinese v1.5 Q8, with reranking disabled. The original corpus produced 111 chunks and the 1.4.0 corpus 74. The detailed engine reference moved out of the six README files for this release. Mean combined hybrid excerpt length for the questions grew from 802 to 884 UTF-16 units on the original corpus and from 985 to 1077 on the 1.4.0 corpus. Compare columns within each row because the underlying documents differ between versions.

The sample is small and hand-selected. The eight identifier controls were added after trying the twelve questions. The remaining 1.4.0 misses include the CLI directory flag in an example and the storage location for search history. The designated documents for duplicate paths and `contentHash` fell outside the top three in keyword mode. In hybrid mode the designated `contentHash` document ranked first but its excerpt missed the literal marker. Preserve these failures in subsequent comparisons.

## Measure first connection and refresh

```sh
node experiments/resume/scale.mjs 1000
node experiments/resume/scale.mjs 10000
```

The [workload](scale.mjs) creates short, repetitive bilingual Markdown files in ten directories. It starts a new MCP server, discovers the tools, reads status and checks that the first query returns a passage containing an expected string. It edits a file while preserving the timestamp, removes another file and adds a third. The script verifies the results, then repeats the connection with the same index. It uses keyword search only.

These are local elapsed times in milliseconds. The 1,000-file measurements are medians of three alternating trials against a saved build from before the incremental update and the updated build. The earlier build reused its index without checking the source at startup. The updated build reads the configured source on reconnect, including files with unchanged timestamps.

| Files | Build | First cited result | Three changes | No changes | Reconnect to cited result |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1,000 | Before incremental refresh | 2,044 | 1,531 | 1,536 | 275 |
| 1,000 | Incremental | 896 | 47 | 34 | 289 |
| 10,000 | Incremental, one run | 5,547 | 301 | 198 | 543 |

These timings exclude model inference and agent reasoning. Disk speed, document length, vocabulary and the number of vectors can substantially affect results. No pass threshold is attached to the timings.

## Run the regression checks

```sh
npm test
PWIKI_TEST_MODELS_DIR="$HOME/.pwiki/models" npm test
```

The second command also exercises actual local model inference over stdio. The [agent tests](../../mcp/test/agent.test.mjs) cover discovery, startup errors, client configuration, project selection, citation validation, explicit saves, restart, replacement checks and external changes.

## Next trial

Take paused tasks from two other projects. Record the expected decisions, supporting passages, obsolete guidance and unanswered questions before running either workflow. Give fresh sessions the same time and excerpt budgets. Compare current search plus reads against the proposed brief. Proceed only if more tasks resume with the correct next action and citation, with no cross-project references or changed guidance silently treated as current. Count the time spent saving and reviewing notes as part of the cost. If that work cancels the benefit, ship the passage improvement alone.
