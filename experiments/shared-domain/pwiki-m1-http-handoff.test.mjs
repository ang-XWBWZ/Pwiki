// Local MCP transport integration. No production authentication or listeners.
// Run from a Pwiki checkout: npx tsc -b mcp && node --test experiments/shared-domain/pwiki-m1-http-handoff.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProject, startGateway } from './m1-http-gateway.mjs';

const require = createRequire(new URL('../../mcp/package.json', import.meta.url));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const backend = fileURLToPath(new URL('../../mcp/dist/index.js', import.meta.url));
const path = 'docs/guide.md';
const suffix = '本地 Markdown 可以用关键词检索。';
const contentA = '# amberorchid\n\n' + suffix + '\n';
const contentB = '# violetfern\n\n' + suffix + '\n';
const progress = {
  authorization: 'user',
  taskId: 'import',
  id: 'run-1',
  title: '复测 Markdown 导入',
  verified: '关键词检索已通过',
  unverified: 'PDF 尚未复测',
  next: '复测 Markdown 导入',
};

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
async function invoke(client, name, args) {
  const result = await call(client, name, args);
  assert(!result.isError, name + ': ' + JSON.stringify(result.content));
  assert(result.structuredContent, name + ': missing structured content');
  return result.structuredContent;
}

async function denied(request) {
  // An unregistered tool may surface as either an MCP protocol error or a tool error.
  const response = await request.catch(error => {
    assert.equal(error.code, -32602);
    return { isError: true };
  });
  assert.equal(response.isError, true);
}

test('M2 local gate: real M1 handoff through scoped Streamable HTTP', { timeout: 25000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pwiki-m1-http-'));
  const projects = new Map();
  const identities = new Map();
  const clients = new Set();
  const projectOptions = projectId => ({
    dataDir: join(root, projectId, 'data'),
    sourcePath: join(root, projectId, 'documents'),
    backend,
  });
  let gateway;

  async function connect(projectId, canWrite, name, author) {
    const token = 'Bearer ' + randomUUID();
    identities.set(token, { projectId, canWrite, author });
    const client = new Client({ name, version: '1' });
    clients.add(client);
    await client.connect(new StreamableHTTPClientTransport(gateway.url, {
      requestInit: { headers: { authorization: token } },
    }));
    return { client, token };
  }

  try {
    for (const [id, content] of [['a', contentA], ['b', contentB]]) {
      const options = projectOptions(id);
      await mkdir(join(options.sourcePath, 'docs'), { recursive: true });
      await writeFile(join(options.sourcePath, path), content);
      projects.set(id, await openProject(options));
    }
    gateway = await startGateway({ resolveIdentity: bearer => identities.get(bearer), projects });
    const desktop = (await connect('a', true, 'desktop-agent', 'Desktop Agent')).client;
    const other = (await connect('b', true, 'other-project-agent', 'Other Project Agent')).client;
    const aStatus = await invoke(desktop, 'wiki_status');
    const bStatus = await invoke(other, 'wiki_status');
    assert(!JSON.stringify([aStatus, bStatus]).includes(root), 'status must not disclose host paths');

    const a = await invoke(desktop, 'wiki_read_entry', { path });
    const b = await invoke(other, 'wiki_read_entry', { path });
    assert.equal(a.content, contentA);
    assert.equal(b.content, contentB);
    assert.notEqual(a.reference.sourceId, b.reference.sourceId);
    const { tools } = await desktop.listTools();
    for (const name of ['wiki_status', 'wiki_context', 'wiki_checkpoint', 'wiki_minutes', 'wiki_read_entry', 'wiki_list_files']) {
      assert(tools.some(tool => tool.name === name), 'missing ' + name);
    }
    assert(!tools.some(tool => tool.name === 'wiki_load'), 'host-source management must not be advertised');
    assert.deepEqual((await invoke(desktop, 'wiki_list_files')).files, [path]);
    const ownMatch = await invoke(desktop, 'wiki_context', { query: 'amberorchid' });
    assert(ownMatch.passages.some(passage => passage.text.includes('amberorchid')));
    assert.equal((await invoke(other, 'wiki_context', { query: 'amberorchid' })).passages.length, 0);

    // Existing and unregistered tools must not be able to select another host path.
    await denied(call(desktop, 'wiki_load', { path: projectOptions('b').sourcePath }));
    await denied(call(desktop, 'unknown_tool'));
    await denied(call(desktop, 'wiki_read_entry', { path, source: b.reference.sourceId }));
    await denied(call(desktop, 'wiki_read_entry', { path: projectOptions('b').sourcePath + '/' + path }));
    await denied(call(desktop, 'wiki_read_entry', { path: '../documents/' + path }));
    const expected = { ...progress, references: [a.reference] };
    const foreign = await call(desktop, 'wiki_checkpoint', { ...progress, references: [b.reference] });
    assert.equal(foreign.isError, true);
    assert.equal(foreign.structuredContent.code, 'INVALID_CHECKPOINT');
    await denied(call(desktop, 'wiki_checkpoint', { ...expected, authorization: undefined }));
    await denied(call(desktop, 'wiki_checkpoint', { ...expected, author: 'Unverified Author' }));
    const saved = await invoke(desktop, 'wiki_checkpoint', expected);
    assert.equal(saved.saved, true);
    assert.equal((await invoke(desktop, 'wiki_checkpoint', expected)).saved, false);
    await invoke(other, 'wiki_checkpoint', {
      ...progress, verified: '仅在另一项目验证', references: [b.reference],
    });
    const otherTask = await invoke(other, 'wiki_context', { taskId: progress.taskId });
    assert.equal(otherTask.checkpoint.verified, '仅在另一项目验证');
    assert.equal(otherTask.checkpoint.references[0].sourceId, b.reference.sourceId);

    // Close the original client, HTTP listener, and project worker. Start a new process
    // from the same local files; the second client receives no old task ID or citation.
    for (const client of clients) await client.close();
    clients.clear();
    await gateway.close();
    gateway = undefined;
    const oldProjectA = projects.get('a');
    projects.delete('a');
    await oldProjectA.close();
    projects.set('a', await openProject(projectOptions('a')));
    gateway = await startGateway({ resolveIdentity: bearer => identities.get(bearer), projects });
    const { client: phone, token } = await connect('a', false, 'phone-agent');
    const overview = await invoke(phone, 'wiki_context');
    assert.equal(overview.tasks.length, 1);
    assert.equal(overview.tasks[0].title, progress.title);
    const taskId = overview.tasks[0].taskId;
    const { checkpoint } = await invoke(phone, 'wiki_context', { taskId });
    assert.equal(checkpoint.author, 'Desktop Agent');
    assert.equal(checkpoint.verified, progress.verified);
    assert.equal(checkpoint.unverified, progress.unverified);
    assert.equal(checkpoint.next, progress.next);
    assert.equal(checkpoint.state, 'unchanged');
    assert.equal(checkpoint.references[0].path, path);
    assert.equal((await invoke(phone, 'wiki_read_entry', { path: checkpoint.references[0].path })).content, contentA);
    assert.equal((await invoke(phone, 'wiki_minutes', { taskId })).total, 1);

    assert(!(await phone.listTools()).tools.some(tool => tool.name === 'wiki_checkpoint'));
    await denied(call(phone, 'wiki_checkpoint', { ...expected, id: 'run-2', previousId: progress.id }));
    assert.equal((await invoke(phone, 'wiki_minutes', { taskId })).total, 1);

    await writeFile(join(projectOptions('a').sourcePath, path), contentA + '\nChanged locally.\n');
    const { checkpoint: changed } = await invoke(phone, 'wiki_context', { taskId });
    assert.equal(changed.state, 'review');
    assert.equal(changed.references[0].state, 'review');
    assert.equal(changed.verified, undefined);
    await rm(join(projectOptions('a').sourcePath, path));
    const { checkpoint: missing } = await invoke(phone, 'wiki_context', { taskId });
    assert.equal(missing.state, 'unavailable');
    assert.equal(missing.verified, undefined);

    // Real request from the same already-initialized client, not a malformed probe.
    identities.delete(token);
    await assert.rejects(call(phone, 'wiki_context', { taskId }), { code: 401 });
  } finally {
    await Promise.allSettled([...clients].map(client => client.close()));
    try {
      if (gateway) await gateway.close();
    } finally {
      await Promise.allSettled([...projects.values()].map(project => project.close()));
      await rm(root, { recursive: true, force: true });
    }
  }
});
