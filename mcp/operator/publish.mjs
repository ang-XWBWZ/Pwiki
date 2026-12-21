#!/usr/bin/env node
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

function readPlan(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > 1024n * 1024n) throw Error("invalid_plan_file");
    const buffer = Buffer.alloc(Number(stat.size) + 1);
    let length = 0, n;
    while (length < buffer.length && (n = readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += n;
    const end = fstatSync(fd, { bigint: true });
    if (length !== Number(stat.size) || end.size !== stat.size || end.mtimeNs !== stat.mtimeNs || end.ctimeNs !== stat.ctimeNs)
      throw Error("plan_changed");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)));
  } finally { closeSync(fd); }
}

const args = process.argv.slice(2);
if (!args.length || (args.length === 1 && args[0] === "--help")) {
  console.log(`Usage: pwiki-curate PLAN.json [--apply PREVIEW_SHA256]
Review the printed Markdown before/after and digest; only --apply with that
digest writes. Requires a loaded repository in the selected WIKI_HOME, and
the owner-configured WIKI_HOME/projects.json (0600). PWIKI_PROJECT_MAP,
if set, overrides that file. Linux local operator; existing files only.
Never expose this command to untrusted remote callers.`);
  process.exitCode = args.length ? 0 : 2;
} else {
  try {
    if (process.platform !== "linux" || typeof process.getuid !== "function") throw Error("linux_only");
    if (!(args.length === 1 || args.length === 3 && args[1] === "--apply" && /^[a-f0-9]{64}$/.test(args[2]))) throw Error("invalid_arguments");
    const home = resolve(process.env.WIKI_HOME || join(process.env.HOME || ".", ".pwiki"));
    if (!statSync(join(home, "config.json"), { throwIfNoEntry: false })?.isFile()) throw Error("repository_not_registered");
    const plan = readPlan(args[0]);
    const { WikiEngine, withWorkspaceWrite } = await import("@llangtop/pwiki-core");
    const { validatePlan, preview, applyPrepared } = await import("./workflow.mjs");
    validatePlan(plan);
    const engine = new WikiEngine({ basePath: home });
    const selected = () => engine.sourceRefs.find(source => source.id === plan.sourceId);
    const result = args.length === 1 ? preview(selected(), plan)
      : await withWorkspaceWrite(() => applyPrepared(selected(), plan, args[2]));
    console.log(JSON.stringify(result, null, 2));
    if (result.state !== "preview" && result.state !== "reachable") process.exitCode = 1;
  } catch { console.log(JSON.stringify({ state: "invalid_or_unavailable", writes: [] })); process.exitCode = 1; }
}
