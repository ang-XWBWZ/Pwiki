import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '/opt/pwiki/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '/opt/pwiki/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
const client = new Client({ name: 'fixture', version: '1' });
await client.connect(new StdioClientTransport({ command: 'node', args: ['/opt/pwiki/mcp/dist/index.js'],
  env: { WIKI_HOME: '/tmp/pwiki-chinese', WIKI_SOURCE: '/fixture/archive/chinese/markdown' } }));
try {
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert(!r.isError && r.structuredContent, JSON.stringify(r));
    return r.structuredContent;
  };
  const { sourceId } = await call('wiki_status');
  const cases = [
    ['青槐回传', 'native.md', 'page=1'],
    ['AC44', 'native.md', 'page=2'],
    ['平均温差', 'native.md', 'page=3'],
    ['银竹备件', 'html.md', null],
    ['蓝杉巡检', 'office.md', null],
    ['枫桥复核', 'scan-reviewed.md', 'page=1'],
  ];
  const results = [];
  for (const [query, path, page] of cases) {
    const ctx = await call('wiki_context', { source: sourceId, query, mode: 'keyword' });
    const result = ctx.passages.find(p => p.citation.path === path && p.text.includes(query));
    assert(result, JSON.stringify(ctx));
    const raw = await call('wiki_read_entry', {source:sourceId, path});
    assert(raw.content.includes(query));
    if (page) assert(raw.content.includes('#' + page));
    assert.equal(result.citation.contentHash, raw.reference.contentHash);
    if (path === 'native.md') {
      const expected = readFileSync('/fixture/archive/chinese/manifests/native.current.json', 'utf8');
      const unit = JSON.parse(expected).units.find(p => p.locator === page);
      assert(unit?.status === 'ok' && raw.content.includes(unit.original + '#' + page));
    }
    results.push({query, path, page, citation: {start: result.citation.startLine, end: result.citation.endLine, hash_agreed: true}});
  }
  console.log(JSON.stringify(results));
} finally {
  await client.close();
}
