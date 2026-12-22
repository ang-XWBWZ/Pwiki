import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { markdownHash } from "../../core/dist/index.js";
import { startPwikiWebpage } from "../dist/server.js";

const modulePath = process.env.PWIKI_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : "playwright");
const root = await mkdtemp(join(tmpdir(), "pwiki-console-browser-"));
const app = await startPwikiWebpage({ allowSourceManagement: true, allowRepositoryWrites: true, port: 0, basePath: join(root, "state"), backgroundEmbeddings: false });
const engine = app.service.engine;
const browser = await chromium.launch({
  executablePath: process.env.PWIKI_CHROMIUM,
  headless: true,
  args: process.env.PWIKI_CHROMIUM_NO_SANDBOX ? ["--no-sandbox"] : [],
});
const url = "http://127.0.0.1:" + app.server.address().port + "/";
const errors = [];
const awaitText = (page, selector, phrase) => page.waitForFunction(([s, p]) =>
  document.querySelector(s)?.textContent?.includes(p), [selector, phrase]);
try {
  const projects = [];
  for (const [name, key, sentence] of [
    ["冷链手册", "入库温控", "保温上限为 8°C；验收后核对封签。"],
    ["设备维护", "周检记录", "停机后核对设备编号并留存周检记录。"],
  ]) {
    const dir = join(root, name);
    const file = join(dir, "guide.md");
    const doc = "# " + name + "\n\n" + sentence + "\n";
    await mkdir(dir);
    await writeFile(file, doc);
    engine.addSource(dir);
    await engine.loadSource(dir, { keywordOnly: true });
    const { id } = engine.sourceRefs.find(ref => ref.path === dir);
    await engine.checkpoint({ taskId: "handoff", id: "one", title: "继续" + name,
      author: "fixture", authorization: "user", next: "核对最新原文。" }, id);
    engine.remember({ key, decision: name + "的项目决策", citation: {
      sourceId: id, path: "guide.md", startLine: 3, endLine: 3, contentHash: markdownHash(doc),
    } });
    projects.push({ name, key, sentence, id, doc, file });
  }
  const [a, b] = projects;
  const desktop = await browser.newPage({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block" });
  desktop.on("pageerror", error => errors.push(String(error)));
  await desktop.addInitScript(([sourceId]) => localStorage.setItem("pwiki-search-history", JSON.stringify([{
    id: "legacy", query: "封签", mode: "keyword", sourceId, total: 1, createdAt: "2026-12-17",
    result: { query: "封签", mode: "keyword", total: 1, results: [{ snippet: "DO_NOT_REPLAY_OLD_EXCERPT" }] },
  }])), [a.id]);
  await desktop.goto(url);
  await desktop.locator('[data-file-path="guide.md"]').first().click();
  await desktop.locator("#source-mode-button").click();
  await desktop.locator("#entry-editor").fill("# 尚未保存的草稿");
  await desktop.locator("#toggle-console").click();
  await awaitText(desktop, "#console-status", "请先选择");
  await desktop.locator("#console-source").selectOption(a.id);
  await awaitText(desktop, "#console-decisions", a.key);
  await desktop.getByText("查看原文片段", { exact: true }).click();
  await awaitText(desktop, "#console-decisions pre", a.sentence);
  assert.match(await desktop.locator("#console-panel").innerText(), /多端同步[\s\S]*尚不可用[\s\S]*未检查/);
  assert(!((await desktop.locator("#console-decisions").innerText()).includes(b.key)));
  const screenshots = process.env.PWIKI_SCREENSHOT_DIR;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await desktop.screenshot({ path: join(screenshots, "Pwiki-console-desktop.png") });
  }

  // Delay one real response, change scope, then deliver the older response after the newer one.
  let release;
  let queued;
  const ready = new Promise(resolve => { queued = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const pattern = "**/api/v1/console?sourceId=" + a.id;
  await desktop.route(pattern, async route => {
    const response = await route.fetch();
    queued();
    await pending;
    await route.fulfill({ response });
  }, { times: 1 });
  await desktop.locator("#console-refresh").click();
  await ready;
  await desktop.locator("#console-source").selectOption(b.id);
  await awaitText(desktop, "#console-decisions", b.key);
  const oldResponse = desktop.waitForResponse(r => r.url().includes("sourceId=" + a.id));
  release();
  await oldResponse;
  await desktop.waitForFunction(key => document.querySelector("#console-decisions")?.textContent?.includes(key), b.key);
  assert(!((await desktop.locator("#console-decisions").innerText()).includes(a.key)));

  const management = await browser.newPage({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block" });
  management.on("pageerror", error => errors.push(String(error)));
  await management.goto(url);
  await management.locator('[data-file-path="guide.md"]').first().click();
  await management.locator("#document-more-button").click();
  await management.locator("#delete-entry-button").waitFor();
  await writeFile(a.file, a.doc.replace("8°C", "6°C"));
  management.once("dialog", dialog => dialog.accept());
  const staleDelete = management.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith("/api/v1/entry"));
  await management.locator("#delete-entry-button").click();
  assert.equal((await staleDelete).status(), 409);
  await awaitText(management, "#toast", "未执行操作");
  assert((await readFile(a.file, "utf8")).includes("6°C"));
  await desktop.locator("#console-source").selectOption(a.id);
  await awaitText(desktop, "#console-decisions", "待复核");
  assert(!((await desktop.locator("#console-decisions").innerText()).includes(a.sentence)));
  assert(!((await desktop.locator("#console-decisions").innerText()).includes(a.name + "的项目决策")));
  await desktop.route("**/api/v1/console?*", r => r.abort(), { times: 1 });
  await desktop.locator("#console-refresh").click();
  await awaitText(desktop, "#console-status", "未能读取");
  await desktop.locator("#console-back").click();
  assert.equal(await desktop.locator("#entry-editor").inputValue(), "# 尚未保存的草稿");
  assert(!((await readFile(b.file, "utf8")).includes("尚未保存")));
  const staleSave = desktop.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/api/v1/entry"));
  await desktop.locator("#save-entry-button").click();
  assert.equal((await staleSave).status(), 409);
  await awaitText(desktop, "#toast", "当前草稿保留");
  assert.equal(await desktop.locator("#entry-editor").inputValue(), "# 尚未保存的草稿");
  assert((await readFile(a.file, "utf8")).includes("6°C"));
  await desktop.locator("#document-more-button").click();
  await desktop.locator("#delete-entry-button").click();
  await awaitText(desktop, "#toast", "不会丢弃未保存的草稿");
  assert.equal(await desktop.locator("#entry-editor").inputValue(), "# 尚未保存的草稿");
  assert(!((await desktop.evaluate(() => localStorage.getItem("pwiki-search-history"))).includes("DO_NOT_REPLAY_OLD_EXCERPT")));
  await desktop.locator("#focus-search").click();
  await desktop.locator("#search-history summary").click();
  const liveSearch = desktop.waitForRequest(r => r.url().includes("/api/v1/search?") && r.url().includes(a.id));
  await desktop.locator('[data-search-history-id="legacy"]').click();
  await liveSearch;
  await awaitText(desktop, "#search-meta", "原文有变化");
  assert(!((await desktop.locator("#search-result-list").innerText()).includes("DO_NOT_REPLAY_OLD_EXCERPT")));

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, serviceWorkers: "block" });
  mobile.on("pageerror", error => errors.push(String(error)));
  await mobile.goto(url);
  await mobile.locator("#toggle-console").click();
  await mobile.locator("#console-source").selectOption(a.id);
  await awaitText(mobile, "#console-decisions", "待复核");
  assert(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert(await mobile.locator("#console-source").isVisible());
  if (screenshots) await mobile.screenshot({ path: join(screenshots, "Pwiki-console-mobile.png") });
  assert.deepEqual(errors, []);
  console.log("Browser console: desktop/mobile, project scope, response race, stale evidence, offline error, stale-save draft retention and query-history migration verified.");
} finally {
  await browser.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
}
