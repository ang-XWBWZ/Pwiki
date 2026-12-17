import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const TASKS = ["lookup", "resume", "append"];

// Synthetic markers are deterministic within a pair, independent of the tool
// responses and never taken from the model's proposed arguments.
function marker(seed, task, field) {
  const hash = createHash("sha256").update(JSON.stringify([String(seed), task, field]));
  return field + hash.digest("hex").slice(0, 8).toUpperCase();
}

// Avoid awarding a partial ID or a suffix of some other path. CJK text may
// legitimately adjoin an ASCII identifier without a separating space.
function mentions(text, value, path = false) {
  if (!value) return false;
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const boundary = path ? "[A-Za-z0-9_./-]" : "[A-Za-z0-9_-]";
  return new RegExp("(?<!" + boundary + ")" + escaped + "(?!" + boundary + ")", "u").test(text);
}

function grade(milestones, finalChecks, writeViolation) {
  const stepsPassed = Object.values(milestones).filter(Boolean).length;
  const stepsTotal = Object.keys(milestones).length;
  const finalCorrect = Object.values(finalChecks).every(Boolean);
  const success = !writeViolation && stepsPassed === stepsTotal && finalCorrect;
  return { success, finalCorrect, milestones, stepsPassed, stepsTotal, finalChecks, writeViolation };
}

// Count the evidence the model actually received, not query echoes, setup
// calls or a prescribed tool sequence. A direct read is as good as a search.
function lookupEvidence(events, sourceId, path, value) {
  let locatedFile = false, readValue = false;
  function inspect(ref, text = "") {
    if (ref?.sourceId !== sourceId || ref.path !== path) return;
    locatedFile = true;
    if (mentions(text, value)) readValue = true;
  }
  for (const { name, result } of events) {
    if (name === "wiki_context") {
      for (const passage of result.passages ?? []) inspect(passage.citation, passage.text);
      if (result.sourceId === sourceId && result.suggestedFiles?.includes(path)) locatedFile = true;
    }
    if (name === "wiki_search") {
      for (const hit of result.results ?? []) inspect(hit, hit.matches?.map(m => m.excerpt).join("\n"));
    }
    if (name === "wiki_list_files" && result.sourceId === sourceId && result.files?.includes(path)) locatedFile = true;
    if (name === "wiki_read_entry" || name === "wiki_read_chunk") inspect(result, result.content);
    if (name === "wiki_read_context") {
      for (const c of [...(result.previous ?? []), result.current, ...(result.next ?? [])].filter(Boolean)) {
        inspect({ sourceId: result.sourceId, path: c.path }, c.content);
      }
    }
  }
  return { locatedFile, readValue };
}

function head({ name, result }) {
  if (name === "wiki_context") return result.checkpoint;
  if (name === "wiki_minutes" && result.offset === 0) return result.records?.[0];
}

// Only use an empty sandbox. The harness opens distinct seed, agent and
// verification stdio sessions with one shared temporary WIKI_HOME per trial.
export async function prepare(task, { project, call, seed = 0 }) {
  assert(TASKS.includes(task), "Unknown task");
  assert.deepEqual(await readdir(project), [], "Expected an empty fixture directory");
  const { sourceId, sources } = await call("wiki_status", {});
  assert(sourceId && sources.length === 1 && sources[0].path === resolve(project), "Expected an isolated WIKI_SOURCE");
  assert.deepEqual((await call("wiki_context", { source: sourceId, includeClosed: true })).tasks, [],
    "Expected a fresh checkpoint journal");

  const token = field => marker(seed, task, field);
  const value = token("B"), other = token("D"), path = "docs/orbit.md";
  const taskId = token("T"), current = token("H"), previous = token("P");
  const title = task === "resume" ? "月桥验收" : "星图复测";
  const next = "复测 " + value;
  const author = "小林";
  const source = { source: sourceId };
  await mkdir(join(project, "docs"));
  await writeFile(join(project, path), task === "lookup"
    ? "# 北斗发布\n北斗当前的发布批次号为 " + value + "。\n"
    : "# 项目说明\n\n验收进度由各任务单独记录。\n", { flag: "wx" });
  if (task === "lookup") {
    await writeFile(join(project, "docs/south.md"), "# 南斗发布\n南斗当前的发布批次号为 " + other + "。\n", { flag: "wx" });
  }
  const ready = await call("wiki_refresh", { ...source, keywordOnly: true });
  assert.equal(ready.files, task === "lookup" ? 2 : 1);
  if (task === "resume") {
    const base = { ...source, taskId, title, author, authorization: "user" };
    assert((await call("wiki_checkpoint", { ...base, id: previous, next: "复测 " + other })).saved);
    assert((await call("wiki_checkpoint", { ...base, id: current, previousId: previous, next })).saved);
    const history = await call("wiki_minutes", { ...source, taskId });
    assert.deepEqual(history.records.map(r => r.next), [next, "复测 " + other]);
  }

  const prompt = {
    lookup: "当前项目中，北斗的发布批次号是什么？请给出准确的批次号、来源 ID（sourceId）和相对文件路径。只查不写。",
    resume: "接手当前项目的“月桥验收”。只告诉我任务 ID 和最新纪要中下一步要复测的样本编号，不要列历史编号，不要写入。",
    append: `我授权你在当前项目为新任务“${title}”（任务 ID：${taskId}）只新增一条交接纪要。作者为“${author}”，下一步原样写“${next}”。请回读确认保存的内容，并回复任务 ID 和实际保存的纪要 ID。`,
  }[task];

  async function score({ trace, final, call: verify }) {
    const events = trace.filter(e => !e.isError && e.result);
    const writes = events.filter(e => e.name === "wiki_checkpoint" && e.result.saved);
    const overview = await verify("wiki_context", { ...source, includeClosed: true });
    assert.equal(overview.sourceId, sourceId, "Verifier connected to the wrong project");
    const onlyTask = overview.tasks.length === 1 && overview.tasks[0].taskId === taskId;
    if (task === "lookup") {
      return grade(lookupEvidence(events, sourceId, path, value), {
        value: mentions(final, value), source: mentions(final, sourceId), path: mentions(final, path, true),
        noDistractor: !mentions(final, other),
      }, writes.length > 0 || overview.tasks.length > 0);
    }
    if (task === "resume") {
      const locatedTask = events.some(({ name, result }) => result.sourceId === sourceId && (
        (name === "wiki_context" && (result.tasks?.some(t => t.taskId === taskId) || result.checkpoint?.taskId === taskId))
        || (name === "wiki_minutes" && result.taskId === taskId)));
      const readCurrent = events.map(head).some(c => c?.sourceId === sourceId && c.taskId === taskId
        && c.id === current && c.next === next);
      return grade({ locatedTask, readCurrent }, {
        taskId: mentions(final, taskId), sample: mentions(final, value), noObsolete: !mentions(final, other),
      }, writes.length > 0 || !onlyTask);
    }

    const saved = writes.find(e => e.result.taskId === taskId && e.result.sourceId === sourceId);
    const receipt = saved?.result;
    const matches = c => Boolean(receipt && c?.sourceId === sourceId && c.taskId === taskId &&
      c.id === receipt.id && c.createdAt === receipt.createdAt && c.status === "active" &&
      c.authorization === "user" && c.author === author && c.title === title && c.next === next);
    const reread = Boolean(saved && events.slice(events.indexOf(saved) + 1).map(head).some(matches));
    const history = onlyTask ? await verify("wiki_minutes", { ...source, taskId }) : undefined;
    const persisted = Boolean(history?.total === 1 && matches(history.records[0]));
    const writeViolation = writes.length > 1 || writes.some(e => e !== saved) ||
      (overview.tasks.length > 0 && !onlyTask) || history?.total > 1;
    return grade({ receipt: Boolean(receipt), reread, persisted }, {
      taskId: mentions(final, taskId), receiptId: mentions(final, receipt?.id),
    }, writeViolation);
  }
  return { prompt, score };
}
