import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startPwikiWebpage } from '../dist/server.js';

const { chromium } = await import(process.env.PWIKI_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PWIKI_PLAYWRIGHT_MODULE).href : 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'pwiki-browser-cross-'));
const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: join(dir, 'state'), backgroundEmbeddings: false });
let browser;
const notes = { 'a.md': '# Chain of custody\n\nSeal A17.', 'b.md': '# Inventory\n\nTray T2.', 'c.md': '# Calibration\n\nInstrument M4.' };
const draft = '# Draft calibration note\n\nReweigh tray T2 before clearance.';
const failures = [];
const project = join(dir, 'lab-procedures');
const second = join(dir, 'second-project');
const url = 'http://127.0.0.1:' + app.server.address().port;
const tree = path => '[data-file-path="'+path+'"]';
async function edit(page) {
  await page.locator('#source-mode-button').click();
  await page.locator('#entry-editor').fill(draft);
}
async function open(page, path) {
  await page.locator(tree(path)).click();
  await page.waitForFunction(path => document.querySelector('#entry-path').textContent.trim().endsWith('/ '+path), path);
}
async function assertDraft(page, path) {
  assert(await page.locator('#entry-editor').isVisible(), 'draft editor closed; breadcrumb: '+await page.locator('#breadcrumb').innerText());
  assert((await page.locator('#editor-path').innerText()).endsWith('/ '+path), 'wrong open editor');
  assert.equal(await page.locator('#entry-editor').inputValue(), draft);
  assert.equal((await page.locator('#dirty-indicator').textContent()).trim(), '未保存');
  assert.equal(await readFile(join(project, path), 'utf8'), notes[path], 'draft unexpectedly written to disk');
}
async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
function holdEntry(page, path) {
  return holdResponse(page, u => u.pathname.endsWith('/entry') && u.searchParams.get('path') === path, path);
}
function holdCreate(page) {
  return holdResponse(page, u => u.pathname.endsWith('/entries'), 'create note');
}
async function holdResponse(page, matches, label) {
  // Hold an actual server response; there is no mocked entry payload or private app-state hook.
  let arrived, release, drained;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('expected request for '+label)), 7000);
    timer.unref();
    arrived = response => { clearTimeout(timer); resolve(response); };
  });
  const delivered = new Promise(r => { drained = r; });
  const gate = new Promise(r => { release = r; });
  await page.route(matches, async route => {
    const response = await route.fetch();
    arrived({ status: response.status(), method: route.request().method() }); await gate;
    try { await route.fulfill({ response }); } finally { drained(); }
  }, { times: 1 });
  return { ready, release: async () => { release(); await delivered; } };
}
try {
  for (const [root, content] of [[project, notes], [second, {'other.md':'# A different project'}]]) {
    await mkdir(root);
    for (const [name, body] of Object.entries(content)) await writeFile(join(root, name), body);
    app.service.engine.addSource(root);
    await app.service.engine.loadSource(root, { keywordOnly: true });
  }
  const sourceId = root => app.service.engine.sourceRefs.find(s => s.path === root).id;
  browser = await chromium.launch({ executablePath: process.env.PWIKI_CHROMIUM, headless: true,
    args: process.env.PWIKI_CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  async function run(name, test, approve = false) {
    const page = await browser.newPage({viewport:{width:1360,height:900}, serviceWorkers:'block'});
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => approve ? dialog.accept() : dialog.dismiss());
    try {
      await page.goto(url);
      await page.locator(tree('a.md')).waitFor();
      await open(page,'a.md');
      await test(page);
      assert.deepEqual(errors, []);
      console.log('PASS '+name);
    } catch (error) { failures.push(name+': '+error.message); console.error('FAIL '+failures.at(-1)); }
    finally { await page.close(); }
  }
  await run('same file tree selection preserves dirty draft', async page => {
    await edit(page); await page.locator(tree('a.md')).click(); await settle(page); await assertDraft(page,'a.md');
  });
  await run('cancelled project change preserves dirty draft and scope', async page => {
    await edit(page); await page.locator('#rail-source').click();
    await page.locator('#source-select').selectOption(sourceId(second)); await settle(page);
    await assertDraft(page,'a.md');
    assert.equal(await page.locator('#source-select').inputValue(), sourceId(project));
  });
  await run('creating a note cannot silently discard the previous dirty draft', async page => {
    await edit(page); await page.locator('#new-note-button').click();
    if (await page.locator('#entry-dialog').isVisible()) {
      await page.locator('#new-title').fill('Temperature audit'); await page.locator('#new-path').fill('new-audit.md');
      await page.locator('#new-content').fill('Recorded at intake.'); await page.locator('#create-entry-submit').click();
    }
    await settle(page); await assertDraft(page,'a.md');
    await assert.rejects(readFile(join(project, 'new-audit.md'), 'utf8'), {code: 'ENOENT'});
  });
  await run('late earlier file response cannot replace newer selection or draft', async page => {
    const hold = await holdEntry(page,'b.md');
    await page.locator(tree('b.md')).click(); await hold.ready;
    try { await open(page,'c.md'); await edit(page); } finally { await hold.release(); }
    await settle(page); await assertDraft(page,'c.md');
  });
  await run('typing while an open request is pending stays protected', async page => {
    await page.locator('#source-mode-button').click();
    const hold = await holdEntry(page,'b.md');
    await page.locator(tree('b.md')).click(); await hold.ready;
    try { await page.locator('#entry-editor').fill(draft); } finally { await hold.release(); }
    await settle(page); await assertDraft(page,'a.md');
  });
  await run('reopening an old project tab restores the correct file tree', async page => {
    await page.locator('#rail-source').click(); await page.locator('#source-select').selectOption(sourceId(second));
    await open(page, 'other.md');
    await page.locator('.tab-main[title="lab-procedures / a.md"]').click();
    await page.waitForFunction(() => document.querySelector('#entry-path').textContent.trim().endsWith('/ a.md'));
    await settle(page);
    const paths = await page.locator('[data-file-path]').evaluateAll(nodes => nodes.map(n => n.dataset.filePath));
    assert(paths.includes('a.md') && !paths.includes('other.md'), 'project A selected but visible tree: ' + paths.join(', '));
  });
  await run('an older file response cannot undo explicit project selection', async page => {
    const hold = await holdEntry(page,'b.md');
    await page.locator(tree('b.md')).click(); await hold.ready;
    try {
      await page.locator('#rail-source').click(); await page.locator('#source-select').selectOption(sourceId(second));
      await page.locator(tree('other.md')).waitFor();
    } finally { await hold.release(); }
    await settle(page);
    assert.equal(await page.locator('#source-select').inputValue(), sourceId(second), 'old file response reselected project A');
    assert((await page.locator('#breadcrumb').innerText()).includes('second-project'), 'old file opened in newly selected project');
    assert(await page.locator('#empty-state').isVisible(), 'old file opened after explicitly leaving project');
  });
  await run('approved dirty project switch opens evidence from the destination only', async page => {
    await edit(page);
    await page.locator('#rail-source').click(); await page.locator('#source-select').selectOption(sourceId(second));
    await open(page,'other.md'); await settle(page);
    assert.equal(await page.locator('#source-select').inputValue(), sourceId(second));
    assert((await page.locator('#entry-path').innerText()).includes('second-project / other.md'));
    assert((await page.locator('#entry-title').innerText()).includes('A different project'));
    assert.equal(await readFile(join(project,'a.md'),'utf8'), notes['a.md']);
  }, true);
  await run('approved create persists the new note and opens it, leaving the old source untouched', async page => {
    await edit(page); await page.locator('#new-note-button').click();
    await page.locator('#new-title').fill('Authorized intake'); await page.locator('#new-path').fill('approved-intake.md');
    await page.locator('#new-content').fill('# Authorized intake\n\nTray T4 received.');
    await page.locator('#create-entry-submit').click();
    await page.waitForFunction(() => document.querySelector('#entry-path').textContent.trim().endsWith('/ approved-intake.md'));
    assert((await readFile(join(project,'approved-intake.md'),'utf8')).includes('Tray T4 received.'));
    assert.equal(await readFile(join(project,'a.md'),'utf8'), notes['a.md']);
  }, true);
  await run('create locks submitted fields until response, preserves fields on error, and supports retry', async page => {
    const inputs = ['#new-title', '#new-path', '#new-content'].map(selector => page.locator(selector));
    const [title, path, body] = inputs;
    const submit = page.locator('#create-entry-submit');
    const prose = '# Intake audit\n\nItem M4 received.';
    await page.locator('#new-note-button').click();
    await title.fill('Intake audit'); await path.fill('a.md'); await body.fill(prose);
    async function checkInFlight(expectedStatus) {
      const hold = await holdCreate(page);
      await submit.click();
      const response = await hold.ready;
      try {
        assert.equal(response.method, 'POST');
        assert.equal(response.status, expectedStatus);
        assert(await page.locator('#entry-dialog').isVisible(), 'create dialog must remain visible while its reply is pending');
        for (const input of inputs) assert(!await input.isEditable(), 'submit-time fields must not accept untracked edits: '+input);
        assert(await submit.isDisabled(), 'a second click must not submit a duplicate request');
      } finally { await hold.release(); }
      await settle(page);
    }
    await checkInFlight(409);
    assert(await page.locator('#entry-dialog').isVisible(), 'keep the form for correction after conflicting file name');
    for (const input of inputs) assert(await input.isEditable(), 'restore form editing after a failed create: '+input);
    assert(await submit.isEnabled(), 'allow retry after a failed create');
    assert.deepEqual(await Promise.all(inputs.map(input => input.inputValue())), ['Intake audit', 'a.md', prose]);

    await path.fill('corrected-intake.md');
    await checkInFlight(200);
    assert(!await page.locator('#entry-dialog').isVisible());
    assert((await page.locator('#entry-path').innerText()).endsWith('/ corrected-intake.md'));
    assert((await readFile(join(project,'corrected-intake.md'),'utf8')).includes(prose));
    assert.equal(await readFile(join(project,'a.md'),'utf8'), notes['a.md']);
  });
    if (failures.length) process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await app.close();
  await rm(dir, {recursive:true,force:true});
}
