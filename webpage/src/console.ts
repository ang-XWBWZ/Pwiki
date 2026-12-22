import type { ApiConsoleDecision, ApiSource } from "@llangtop/pwiki-api";
import type { PwikiApiClient } from "./api-client.js";
import { MilestonePanel } from "./milestones.js";

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function element(tag: string, text?: string, classes?: string): HTMLElement {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (classes) node.className = classes;
  return node;
}

const TASK_LABEL: ReadonlyMap<string, string> = new Map([
  ["active", "进行中"], ["open", "未结束"], ["blocked", "受阻"], ["in_progress", "进行中"],
  ["complete", "已完成"], ["completed", "已完成"], ["cancelled", "已取消"], ["retracted", "已撤回"], ["closed", "已结束"],
]);

function describeDecision(decision: ApiConsoleDecision): HTMLElement {
  const row = element("li", undefined, "console-item");
  const heading = element("div", undefined, "console-item-heading");
  const labels = { unchanged: "依据未变", review: "待复核", unavailable: "原文不可用" };
  heading.append(element("h3", decision.key), element("span", labels[decision.state], "console-badge " + decision.state));
  row.append(heading);
  const c = decision.citation;
  const lines = c.startLine === c.endLine ? c.startLine : `${c.startLine}–${c.endLine}`;
  const reference = `${c.path} · 第 ${lines} 行`;
  row.append(element("p", decision.state === "unchanged" ? reference : `历史引用：${reference}`, "console-reference"));
  if (decision.state !== "unchanged") {
    row.append(element("p", decision.state === "review" ? "当前原文与原引用不同；旧结论已隐藏。" : "无法读取原始位置；旧结论已隐藏。", "console-hint"));
    return row;
  }
  if (decision.decision) row.append(element("p", decision.decision, "console-decision-text"));
  if (decision.evidence) {
    const details = element("details", undefined, "console-citation");
    details.append(element("summary", "查看原文片段"));
    details.append(element("pre", decision.evidence.excerpt));
    if (decision.evidence.truncated) details.append(element("p", "片段过长，已截断。", "console-hint"));
    details.append(element("p", `内容哈希：${c.contentHash}`, "console-hash"));
    row.append(details);
  }
  return row;
}

function fillList(target: HTMLElement, items: HTMLElement[], empty: string): void {
  target.replaceChildren(...(items.length ? items : [element("li", empty, "console-hint")]));
}

export class LocalConsole {
  private readonly panel = byId("console-panel");
  private readonly title = byId("console-title");
  private readonly toggle = byId<HTMLButtonElement>("toggle-console");
  private readonly source = byId<HTMLSelectElement>("console-source");
  private readonly status = byId("console-status");
  private readonly refresh = byId<HTMLButtonElement>("console-refresh");
  private readonly review = byId("console-review");
  private readonly decisions = byId("console-decisions");
  private readonly tasks = byId("console-tasks");
  private readonly files = byId("console-files");
  private request = 0;
  private latestSourceKey: string | undefined;
  private selected: string | undefined;
  active = false;
  private readonly milestones: MilestonePanel;

  constructor(private readonly client: PwikiApiClient, beforeOpen: () => void, canWrite: () => boolean) {
    this.milestones = new MilestonePanel(byId("milestones"), client, canWrite);
    this.toggle.addEventListener("click", () => {
      if (this.active) this.close();
      else { beforeOpen(); this.open(); }
    });
    byId("console-back").addEventListener("click", () => this.close());
    this.source.addEventListener("change", () => {
      if (!this.milestones.canLeave()) { this.source.value = this.selected ?? ""; return; }
      this.selected = this.source.value || undefined;
      void this.load();
    });
    this.refresh.addEventListener("click", () => { if (this.milestones.canLeave()) void this.load(true); });
  }

  setSources(sources: ApiSource[], reload = true): void {
    const key = JSON.stringify(sources.map(({ id, name }) => [id, name]));
    if (this.latestSourceKey === key) return;
    this.latestSourceKey = key;
    // Preserve a removed selection long enough to report it as unavailable; never switch to a different project implicitly.
    if (!this.selected && sources.length === 1) this.selected = sources[0].id;
    this.source.replaceChildren(new Option(sources.length ? "请选择项目" : "尚未加载项目", ""));
    for (const source of sources) this.source.add(new Option(source.name, source.id));
    this.source.disabled = !sources.length;
    this.source.value = sources.some(source => source.id === this.selected) ? this.selected! : "";
    if (this.active && reload && (!this.selected || !sources.some(source => source.id === this.selected) || !this.milestones.editing)) void this.load();
  }

  close(): void {
    if (!this.milestones.canLeave()) return;
    this.milestones.hide();
    this.request++;
    this.active = false;
    this.panel.classList.add("hidden");
    document.body.classList.remove("console-open");
    this.toggle.setAttribute("aria-expanded", "false");
    this.toggle.focus();
  }

  private open(): void {
    this.active = true;
    document.body.classList.add("console-open");
    this.panel.classList.remove("hidden");
    this.panel.scrollTop = 0;
    this.toggle.setAttribute("aria-expanded", "true");
    this.title.focus({ preventScroll: true });
    void this.load(true);
  }

  private clearEvidence(): void {
    this.review.classList.add("hidden");
    this.decisions.replaceChildren();
    this.tasks.replaceChildren();
    this.files.replaceChildren();
  }

  private async load(refreshSources = false): Promise<void> {
    const request = ++this.request;
    this.refresh.disabled = true;
    this.clearEvidence();
    this.milestones.hide();
    this.status.textContent = "正在读取本机状态…";
    if (refreshSources) {
      const sources = await this.client.sources();
      if (request !== this.request || !this.active) return;
      if (!sources.ok) {
        this.refresh.disabled = false;
        this.status.textContent = "未能读取本机项目列表。请检查服务是否运行，再重新读取。";
        return;
      }
      this.setSources(sources.value, false);
    }
    const selected = this.selected;
    const response = await this.client.consoleOverview(selected);
    if (request !== this.request || !this.active) return;
    this.refresh.disabled = false;
    if (!response.ok) {
      this.status.textContent = "未能读取本机状态。请检查服务是否运行，再重新读取。";
      return;
    }
    const overview = response.value;
    const review = overview.review;
    if (selected && overview.workspace?.selectedSourceId !== selected && review?.state !== "unavailable") {
      this.status.textContent = "返回的项目与当前选择不一致，未显示决策。请重新读取。";
      return;
    }
    if (review?.state === "choose_source") {
      this.status.textContent = `此实例有 ${overview.workspace.sourceCount} 个项目，请先选择要查看的项目。`;
      return;
    }
    if (review?.state === "empty") {
      this.status.textContent = "尚未加载项目。回到工作区，加载一个 Markdown 目录。";
      return;
    }
    if (review?.state !== "ready") {
      this.status.textContent = "当前项目不可用。请检查本机目录或选择其他项目。";
      return;
    }
    this.status.textContent = review.hasMore ? "正在显示本机核对过的部分记录；此摘要不是完整列表。" : "显示本次从本机读取的项目摘要。";
    const priority = { review: 0, unavailable: 1, unchanged: 2 };
    const decisions = [...review.decisions].sort((a, b) => priority[a.state] - priority[b.state]);
    fillList(this.decisions, decisions.map(describeDecision), "该项目暂无已保存的决策。");
    fillList(this.tasks, review.tasks.map(task => {
      const item = element("li", undefined, "console-item");
      const heading = element("div", undefined, "console-item-heading");
      heading.append(element("h3", task.title), element("span", TASK_LABEL.get(task.status) ?? task.status, "console-badge"));
      item.append(heading, element("p", task.taskId, "console-reference"));
      return item;
    }), "该项目暂无任务摘要。");
    fillList(this.files, review.suggestedFiles.map(path => element("li", path, "console-item console-reference")), "暂无推荐文件。");
    this.review.classList.remove("hidden");
    if (selected) this.milestones.open(selected);
  }
}
