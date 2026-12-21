import test from 'node:test';
import assert from 'node:assert/strict';
import {posix} from 'node:path';
import {unified} from 'unified';
import remarkParse from 'remark-parse';

// This deliberately synthetic, in-memory corpus is public test data.
const entry = 'alpha/README.md';
const pages = new Map([
  [entry, [
    '# Alpha', '[01 用法](01-use.md)', '[02 配置](02-config.md)',
    '[03 部署](03-deploy.md)', '[04 验收](04-checks.md)', '公共方法：general/',
  ].join('\n\n')],
  ['alpha/01-use.md', '# 用法'],
  ['alpha/02-config.md', '# 配置'],
  ['alpha/03-deploy.md', '# 部署'],
  ['alpha/04-checks.md', '# 验收'],
  ['alpha/05-recovery.md', '# 恢复演练\n\n回滚尚未验证。'],
  ['general/operational-checklist.md', '# 检查表'],
  ['general/verification.md', '# 复核方法'],
]);

function reachable(start, depth) {
  const seen = new Set([start]);
  let frontier = [start];
  for (let i = 0; i < depth; i++) {
    const next = new Set();
    for (const file of frontier) {
      const tree = unified().use(remarkParse).parse(pages.get(file));
      function visit(n) {
        if (n.type === 'link' && !/^(?:[a-z]+:|\/|#)/i.test(n.url)) {
          const p = posix.normalize(posix.join(posix.dirname(file), n.url.split('#')[0]));
          if (pages.has(p) && !seen.has(p)) {
            next.add(p);
            seen.add(p);
          }
        }
        n.children?.forEach(visit);
      }
      visit(tree);
    }
    frontier = [...next];
  }
  return seen;
}

test('a deliberately missing navigation link is not repaired by merely storing a document', () => {
  assert.equal(pages.size, 8);
  assert.equal(reachable(entry, 1).size, 5);
  assert.equal(reachable(entry, 2).size, 5);
  assert.ok(!reachable(entry, 2).has('alpha/05-recovery.md'));
});

test('repair the relevant project link without importing the general library', () => {
  const before = pages.get('alpha/04-checks.md');
  try {
    pages.set('alpha/04-checks.md', before + '\n\n[恢复演练](05-recovery.md)\n');
    assert.equal(reachable(entry, 1).size, 5);
    assert.equal(reachable(entry, 2).size, 6);
    assert.ok(reachable(entry, 2).has('alpha/05-recovery.md'));
    assert.ok(!reachable(entry, 2).has('general/operational-checklist.md'));
  } finally {
    pages.set('alpha/04-checks.md', before);
  }
});
