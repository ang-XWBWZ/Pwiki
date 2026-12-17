import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepare } from "./fixtures.mjs";
import { session } from "./run.mjs";

// Exercise three real MCP processes. Test traces are not model results.
async function fixture(t, task, run) {
  const root = await mkdtemp(join(tmpdir(), "pwiki-score-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "project"));
  const { prompt, score } = await session(root, ctx => prepare(task, { ...ctx, seed: 1 }));
  const check = await session(root, ({ call }) => run(async (name, args = {}) =>
    ({ name, args, result: await call(name, args) }), prompt));
  await session(root, ({ call }) => check((trace, final) => score({ trace, final, call })));
}

test("lookup: require evidence, not a lucky answer or a query echo", t => fixture(t, "lookup", async act => {
  const context = await act("wiki_context", { query: "北斗" });
  const search = await act("wiki_search", { query: "北斗" });
  const read = await act("wiki_read_entry", { path: "docs/orbit.md" });
  const { sourceId, content, path } = read.result;
  const answer = sourceId + " · " + path + "#L2 " + content;
  return async check => {
    for (const event of [context, search, read]) assert((await check([event], answer)).success);
    assert(!(await check([context], answer.replace(path, "wrong/" + path))).finalCorrect);
    const guess = await check([{ name: "wiki_search", result: { query: answer, results: [] } }], answer);
    assert(guess.finalCorrect && !guess.success && guess.stepsPassed === 0);
    assert(!(await check([{ ...read, isError: true }], answer)).success);
  };
}));

test("resume: current head is sufficient; a superseded sample is not", t => fixture(t, "resume", async act => {
  const { result: { tasks: [{ taskId }] } } = await act("wiki_context");
  const direct = await act("wiki_context", { taskId });
  const history = await act("wiki_minutes", { taskId });
  const old = await act("wiki_minutes", { taskId, offset: 1 });
  const answer = taskId + " " + direct.result.checkpoint.next;
  return async check => {
    for (const event of [direct, history]) assert((await check([event], answer)).success);
    assert(!(await check([old], answer)).milestones.readCurrent);
    assert(!(await check([history], answer + " " + old.result.records[0].next)).finalCorrect);
  };
}));

test("append: save exactly once, verify after the write and match durable state", t =>
  fixture(t, "append", async (act, prompt) => {
    const taskId = prompt.match(/T[A-F0-9]{8}/)[0];
    const request = { taskId, authorization: "user", author: "小林", title: "星图复测",
      id: "note-1", next: prompt.match(/复测 B[A-F0-9]{8}/)[0] };
    const save = await act("wiki_checkpoint", request);
    const retry = await act("wiki_checkpoint", request);
    const read = await act("wiki_context", { taskId });
    const history = await act("wiki_minutes", { taskId });
    const answer = taskId + " " + save.result.id;
    return async check => {
      for (const event of [read, history]) assert((await check([save, retry, event], answer)).success);
      assert(!(await check([save], answer)).success);
      assert(!(await check([read, save], answer)).success);
      assert(!(await check([save, read], answer + "X")).finalCorrect);
      const forged = structuredClone([save, read]);
      forged[0].result.id = forged[1].result.checkpoint.id = "fake";
      const result = await check(forged, taskId + " fake");
      assert(result.milestones.reread && !result.milestones.persisted && !result.success);
    };
  }));
