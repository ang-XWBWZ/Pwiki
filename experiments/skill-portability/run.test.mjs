import assert from "node:assert/strict";
import test from "node:test";
import { action, dialogue, discovery, localModel } from "./run.mjs";

function replay(outputs, replies = []) {
  const prompts = [], calls = [];
  const infer = async messages => {
    prompts.push(structuredClone(messages));
    const next = outputs[prompts.length - 1];
    assert.notEqual(next, undefined, "unexpected inference or retry");
    if (typeof next !== "string") return next;
    return { message: { content: next }, done: true, done_reason: "stop" };
  };
  const client = {
    async callTool(request) {
      calls.push(request);
      assert(calls.length <= replies.length, "unexpected dispatch");
      return replies[calls.length - 1];
    },
  };
  const run = () => dialogue({ system: "generic", prompt: "question", infer, client });
  return { prompts, calls, run };
}

test("the only accepted actions are one exact tool call or one nonempty answer", () => {
  for (const bad of ["[]", "null", "{}", "not JSON", '{"final":""}', '{"final":12}',
    '{"final":"a"}{"final":"b"}', '{"name":"wiki_status"}', '{"name":"wiki_status","arguments":[]}',
    '{"name":"wiki_status","arguments":{},"final":"a"}', '{"final":"a","notes":null}']) {
    assert.equal(action(bad), null, bad);
  }
  assert.deepEqual(action('{"final":"引用"}'), { final: "引用" });
  assert.deepEqual(action('{"name":"x","arguments":{"k":1}}'), { name: "x", arguments: { k: 1 } });
});

test("no dispatch or retry on malformed, unknown, disallowed or truncated requests", async () => {
  for (const [raw, stop] of [
    ['{"name":"wiki_load","arguments":{"path":"."}}', "unknown_tool"],
    ['{"name":"bogus","arguments":{}}', "unknown_tool"],
    ['{"name":"wiki_status"}', "invalid_action"],
    [{ done: true, done_reason: "length", message: { content: '{"final":"partial"}' } }, "generation_limit"],
    [{ contextError: "exceeds the available context size" }, "context_limit"],
    [{ repeatError: "prediction aborted, token repeat limit reached" }, "repeat_limit"],
  ]) {
    const f = replay([raw]);
    const result = await f.run();
    assert.equal(result.stop, stop);
    assert.equal(result.final, "");
    assert.equal(result.trace.length, 0);
    assert.equal(f.calls.length, 0);
    assert.equal(f.prompts.length, 1);
  }
});

test("natural errors pass through unchanged; any retries and arguments are the model's", async () => {
  const first = '{"name":"wiki_context","arguments":{"query":42}}';
  const second = '{"name":"wiki_context","arguments":{"source":"missing"}}';
  const third = '{"name":"wiki_status","arguments":{}}';
  const replies = [
    { isError: true, content: [{ type: "text", text: "MCP error -32602: rejected" }] },
    { isError: true, structuredContent: { code: "UNKNOWN_SOURCE" }, content: [] },
    { structuredContent: { next: "provided by server" } },
    { structuredContent: { next: "provided by server" } },
  ];
  const outputs = [first, second, third, third, '{"final":"done"}'];
  const { run, calls, prompts } = replay(outputs, replies);
  const { trace, stop, final } = await run();
  assert.equal(stop, "final");
  assert.equal(final, "done");
  assert.deepEqual(calls, outputs.slice(0, -1).map(raw => JSON.parse(raw)));
  assert.deepEqual(trace.map(t => t.errorType), ["invalid_params", "tool_error", null, null]);
  assert.deepEqual(trace.map(t => t.repeated), [false, false, false, true]);
  assert.deepEqual(prompts[0], [{ role: "system", content: "generic" }, { role: "user", content: "question" }]);
  for (const [i, reply] of replies.entries()) {
    const result = reply.structuredContent ?? reply.content;
    assert.deepEqual(prompts[i + 1], [...prompts[i], { role: "assistant", content: outputs[i] },
      { role: "user", content: JSON.stringify({ isError: Boolean(reply.isError), result }) }]);
  }
});

test("the turn cap terminates a model loop without claiming completion", async () => {
  const f = replay(Array(8).fill('{"name":"wiki_status","arguments":{}}'), Array(8).fill({ structuredContent: {} }));
  const result = await f.run();
  assert.equal(result.stop, "turn_limit");
  assert.equal(result.trace.length, 8);
  assert.equal(result.trace.filter(t => t.repeated).length, 7);
});

test("bare discovery preserves parameters, even one named description, and changes nothing else", () => {
  const names = ["wiki_status", "wiki_context", "wiki_list_files", "wiki_search",
    "wiki_read_entry", "wiki_minutes", "wiki_checkpoint"];
  const tools = [...names, "wiki_load"].map(name => ({ name, description: "hint", inputSchema: {
    type: "object", properties: { description: { type: "string", description: "hint" } }, required: ["description"],
  } }));
  assert.deepEqual(JSON.parse(discovery(tools, false)), tools.slice(0, -1));
  assert.deepEqual(JSON.parse(discovery(tools, true)), names.map(name => ({ name, inputSchema: {
    type: "object", properties: { description: { type: "string" } }, required: ["description"],
  } })));
  assert.throws(() => discovery(tools.slice(1), true), /Incomplete MCP discovery/);
});

test("reject cloud names, uninstalled tags, and local aliases of remote models before chat", async () => {
  const model = "a:b";
  const local = { name: model, size: 100, digest: "digest" };
  const gguf = { details: { format: "gguf" } };
  const stub = (tag, info) => async endpoint => {
    assert(["tags", "show", "version"].includes(endpoint));
    return { tags: { models: [tag] }, show: info, version: { version: "test" } }[endpoint];
  };
  for (const name of ["a", "a:cloud", "a:foo-Cloud", "host/a:b", "http://host/b"]) {
    await assert.rejects(localModel(name, assert.fail), /Expected a local/);
  }
  for (const bad of [{ name: "other" }, { remote_host: "remote" }, { remote_model: "alias" }, { size: 0 }]) {
    await assert.rejects(localModel(model, stub({ ...local, ...bad }, gguf)), /unavailable/);
  }
  await assert.rejects(localModel(model, stub(local, { ...gguf, remote_model: "alias" })), /GGUF/);
  assert.equal((await localModel(model, stub(local, gguf))).modelDigest, local.digest);
});
