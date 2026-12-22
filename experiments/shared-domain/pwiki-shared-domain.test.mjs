// Pwiki 1.4 — isolated shared domain experiment. From a trusted, built Pwiki checkout:
// node --test /path/to/pwiki-shared-domain.test.mjs
// Requires Node 22+, repository MCP SDK 1.29 and zod. Local ephemeral fixtures only.
// Never run this fixture as a production service. Credentials are in-memory test identities.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(resolve('mcp/package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const backend = resolve('mcp/dist/index.js');
assert(existsSync(backend), 'Run from a Pwiki checkout built with npx tsc -b mcp');
const hash = text => createHash('sha256').update(text).digest('hex');
const pathSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}\.md$/);
const revisionSchema = z.string().regex(/^[a-f0-9]{64}$/);
const body = z.string().trim().min(1).max(8192);
const result = value => ({ structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] });
const reject = message => ({ isError: true, content: [{ type: 'text', text: message }] });
const call = (c, name, args = {}) => c.callTool({ name, arguments: args });
async function invoke(c, name, args) {
  const r = await call(c, name, args);
  assert(!r.isError, name + ' failed');
  return r.structuredContent;
}

// Each domain owns a separate Pwiki process, data directory and Markdown source.
// Only the test harness knows these paths. Remote clients never supply them.
async function openDomain(root, key) {
  const dir = join(root, key);
  const sourcePath = join(dir, 'documents');
  mkdirSync(sourcePath, { recursive: true });
  const c = new Client({ name: 'test-gateway', version: '1' });
  try {
    await c.connect(new StdioClientTransport({
      command: process.execPath, args: [backend], cwd: dir, stderr: 'pipe',
      env: { HOME: dir, WIKI_HOME: join(dir, 'data'), WIKI_SOURCE: sourcePath, WIKI_MODELS_DIR: join(dir, 'models'), PWIKI_ENABLE_LEGACY_AREA_WRITE: '1', PWIKI_TRUSTED_OPERATOR_WRITE: '1' }
    }));
    const source = (await invoke(c, 'wiki_status')).sourceId;
    assert(source);
    const run = (name, args = {}) => invoke(c, name, args);
    const read = async path => {
      const f = await call(c, 'wiki_read_entry', { source, path });
      if (f.isError) return null;
      const content = f.structuredContent.content;
      return { path, content, revision: hash(content) };
    };
    // Serialize requests at this single gateway, including the read/check/write sequence.
    // No coordination with external editors or multiple gateway replicas is assumed.
    let tail = Promise.resolve();
    function queue(fn) {
      const next = tail.then(fn);
      tail = next.catch(() => {});
      return next;
    }
    // This fixture offers one flat collection of Markdown files, no arbitrary path browsing.
    const list = () => readdirSync(sourcePath, { withFileTypes: true })
      .filter(f => f.isFile() && pathSchema.safeParse(f.name).success)
      .map(f => f.name).sort();
    const prefix = 'minutes/' + source + '/';
    const journal = async () => (await run('wiki_area_list')).areas
      .filter(a => a.id.startsWith(prefix)).sort((a, b) => b.id.localeCompare(a.id));
    async function append({ path, revision, summary, next }) {
      if ((await read(path))?.revision !== revision) return reject('STALE_REFERENCE');
      const seq = (await journal()).length + 1;
      const areaId = prefix + String(seq).padStart(12, '0') + '-' + randomUUID();
      const content = '# Handoff\n\n' + summary + '\n\n## Next\n\n' + next + '\n\n> File ' + path + ' ' + revision + '\n';
      const saved = await run('wiki_area_write', { areaId, content });
      const verified = await run('wiki_area_read', { areaId });
      assert.equal(verified.content, content);
      assert.equal(verified.contentHash, saved.contentHash);
      return result({ id: areaId, saved: true });
    }
    async function latest() {
      const [last] = await journal();
      if (!last) return null;
      const note = await run('wiki_area_read', { areaId: last.id });
      const m = note.content.match(/\n> File ([a-z][a-z0-9_-]{0,63}\.md) ([a-f0-9]{64})\n$/);
      if (!m) return { id: last.id, state: 'review' };
      const file = await read(m[1]);
      const state = file ? (file.revision === m[2] ? 'unchanged' : 'review') : 'unavailable';
      return { id: last.id, path: m[1], state, ...(state === 'unchanged' ? { content: note.content } : {}) };
    }
    return { source, key, list, read, run, queue, append, latest, close: () => c.close() };
  } catch (e) { await c.close(); throw e; }
}

// Narrow, deliberately experimental tool surface. Never forward arbitrary MCP tool calls.
function toolsFor({ domain: d, writer }) {
  const server = new McpServer({ name: 'pwiki-domain-lab', version: '0.1' });
  const tool = (name, description, inputSchema, fn) => server.registerTool(name,
    { description, inputSchema }, args => d.queue(() => fn(args)).catch(() => reject('FAILED')));
  tool('wiki_status', 'Call this first to confirm the assigned domain. Then call wiki_context.', {}, async () =>
    result({ domain: d.key, sourceId: d.source, writer }));
  tool('wiki_list_files', 'After wiki_status, list Markdown in this domain. Then use wiki_read_entry.',
    { offset: z.number().int().nonnegative().default(0) }, async ({ offset }) => {
      const files = d.list();
      return result({ files: files.slice(offset, offset + 20), total: files.length });
    });
  tool('wiki_context', 'After wiki_status, omit query for the latest note or query Markdown. Verify via wiki_read_entry.',
    { query: z.string().min(1).max(120).optional() }, async ({ query }) => {
      const ctx = await d.run('wiki_context', { source: d.source, ...(query ? { query } : {}) });
      return result(query ? ctx : { ...ctx, latest: await d.latest() });
    });
  tool('wiki_read_entry', 'After wiki_status read one file. Keep revision for edits or a checkpoint.',
    { path: pathSchema }, async ({ path }) => {
      const f = await d.read(path);
      return f ? result(f) : reject('NOT_FOUND');
    });
  if (writer) {
    tool('wiki_create_entry', 'After approval create Markdown. Verify with wiki_read_entry.',
      { path: pathSchema, content: body }, async args => {
        if (await d.read(args.path)) return reject('ALREADY_EXISTS');
        await d.run('wiki_create_entry', { source: d.source, ...args });
        return result({ created: args.path });
      });
    tool('wiki_modify_entry', 'After approved edit, supply the last read revision and full Markdown. Verify via wiki_read_entry.',
      { path: pathSchema, revision: revisionSchema, content: body }, async ({ path, revision, content }) => {
        if ((await d.read(path))?.revision !== revision) return reject('CONFLICT');
        await d.run('wiki_modify_entry', { source: d.source, path, content, previousRevision: revision });
        return result({ path, revision: (await d.read(path)).revision });
      });
    tool('wiki_checkpoint', 'With approval append a summary and next step linked to a reviewed file. Reopen wiki_context.',
      { path: pathSchema, revision: revisionSchema, summary: body, next: body }, d.append);
  }
  return server;
}

// One random loopback port. Tokens identify test clients, not an OAuth implementation.
async function gateway(identities) {
  const web = createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.method !== 'POST') return res.writeHead(405).end();
    if (req.headers.host !== '127.0.0.1:' + web.address().port || req.headers.origin !== undefined)
      return res.writeHead(403).end();
    const identity = identities.get(req.headers.authorization);
    if (!identity) return res.writeHead(401).end();
    const server = toolsFor(identity);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise((ok, fail) => web.once('error', fail).listen(0, '127.0.0.1', ok));
  return { url: new URL('http://127.0.0.1:' + web.address().port + '/mcp'),
    close: () => new Promise(done => web.close(done)) };
}

test('Pwiki shared domains, separate clients on loopback only', { timeout: 25000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'pwiki-domain-'));
  const clients = new Set();
  const domains = new Set();
  const identities = new Map();
  let http;
  const connect = async (domain, writer, name) => {
    const authorization = 'Bearer ' + randomUUID();
    identities.set(authorization, { domain, writer });
    const c = new Client({ name, version: '1' });
    clients.add(c);
    await c.connect(new StreamableHTTPClientTransport(http.url, { requestInit: { headers: { authorization } } }));
    const status = await invoke(c, 'wiki_status');
    assert.equal(status.domain, domain.key);
    assert.equal(status.writer, writer);
    return { c, authorization };
  };
  async function start(key) {
    const d = await openDomain(root, key);
    domains.add(d);
    return d;
  }
  try {
    let project = await start('school');
    const privateDomain = await start('personal');
    http = await gateway(identities);
    const probe = async headers => {
      const r = await fetch(http.url, { method: 'POST', headers });
      await r.text();
      return r.status;
    };
    assert.equal(await probe({}), 401);
    const laptop = await connect(project, true, 'desktop');
    assert.equal(await probe({ authorization: laptop.authorization, origin: 'https://invalid.example' }), 403);
    const path = 'demo.md';
    const marker = 'OrchidProject';
    await invoke(laptop.c, 'wiki_create_entry', { path, content: '# ' + marker + '\n离线场次使用本地关键词搜索。' });
    const doc = await invoke(laptop.c, 'wiki_read_entry', { path });
    const args = { path, revision: doc.revision, summary: '已经离线验证关键词检索。', next: '在演示机复测导入。' };
    const note = await invoke(laptop.c, 'wiki_checkpoint', args);
    const other = await connect(privateDomain, true, 'personal');
    assert.deepEqual((await invoke(other.c, 'wiki_list_files')).files, []);
    assert((await call(other.c, 'wiki_read_entry', { path })).isError);
    await invoke(other.c, 'wiki_create_entry', { path, content: '# OnlyPersonal' });
    assert.equal((await invoke(other.c, 'wiki_context')).latest, null);
    assert.equal((await invoke(other.c, 'wiki_context', { query: marker })).passages.length, 0);
    assert(!JSON.stringify(await invoke(other.c, 'wiki_read_entry', { path })).includes(marker));
    t.diagnostic('Independent domains, same relative path, isolated minutes and search.');
    identities.clear();
    await Promise.all([...clients].map(c => c.close()));
    clients.clear();
    await http.close();
    http = undefined;
    await project.close();
    domains.delete(project);
    project = await start('school');
    http = await gateway(identities);
    const phone = await connect(project, false, 'mobile');
    const resume = await invoke(phone.c, 'wiki_context');
    assert.equal(resume.latest.id, note.id);
    assert.equal(resume.latest.state, 'unchanged');
    assert(resume.latest.content.includes(args.next));
    assert.deepEqual((await invoke(phone.c, 'wiki_list_files')).files, [path]);
    assert.deepEqual(await invoke(phone.c, 'wiki_read_entry', { path }), doc);
    assert((await invoke(phone.c, 'wiki_context', { query: marker })).passages[0].text.includes(marker));
    assert((await call(phone.c, 'wiki_checkpoint', args)).isError);
    assert((await call(phone.c, 'wiki_modify_entry', { path, revision: doc.revision, content: 'x' })).isError);
    t.diagnostic('Fresh HTTP server + Pwiki process, new read-only client recovered note, file and search. Writes denied.');
    const a = await connect(project, true, 'editor-a');
    const b = await connect(project, true, 'editor-b');
    const edits = await Promise.all([a, b].map(({ c }, i) =>
      call(c, 'wiki_modify_entry', { path, revision: doc.revision, content: doc.content + '\nEdit ' + i })));
    assert.equal(edits.filter(r => !r.isError).length, 1);
    assert.equal(edits.find(r => r.isError).content[0].text, 'CONFLICT');
    const changed = (await invoke(phone.c, 'wiki_context')).latest;
    assert.equal(changed.state, 'review');
    assert(!changed.content);
    assert.equal((await call(a.c, 'wiki_checkpoint', args)).content[0].text, 'STALE_REFERENCE');
    const edited = await invoke(b.c, 'wiki_read_entry', { path });
    const second = await invoke(b.c, 'wiki_checkpoint', { ...args, revision: edited.revision,
      summary: '已更新演示稿。', next: '核对现场设备。' });
    assert.notEqual(second.id, note.id);
    assert.equal((await invoke(phone.c, 'wiki_context')).latest.id, second.id);
    assert((await project.run('wiki_area_read', { areaId: note.id })).content.includes(args.next));
    identities.delete(phone.authorization);
    assert.equal(await probe({ authorization: phone.authorization }), 401);
    t.diagnostic('Two edits on one revision: one accepted, one conflict. Old note flagged for review, stale save rejected, access revoked.');
  } finally {
    await Promise.allSettled([...clients].map(c => c.close()));
    if (http) await http.close();
    await Promise.allSettled([...domains].map(d => d.close()));
    rmSync(root, { recursive: true, force: true });
  }
});
