import type {
  ApiEntry,
  ApiFile,
  ApiSearchEvidence,
  ApiSearchResult,
  ApiSettings,
  ApiSource,
  ApiStatus,
} from "@llangtop/pwiki-api";
import { PwikiApiClient } from "./api-client.js";
import { LocalConsole } from "./console.js";

type ThemeId =
  | "midnight"
  | "paper"
  | "ocean"
  | "forest"
  | "rose"
  | "amber"
  | "vscode-modern-dark"
  | "vscode-modern-light"
  | "vscode-classic-dark"
  | "vscode-classic-light"
  | "high-contrast"
  | "oled"
  | "modern-black";
type ViewMode = "preview" | "live" | "source";
type SidebarMode = "files" | "search";

interface HeadingItem {
  id: string;
  level: number;
  text: string;
  line: number;
}

interface ThemeOption {
  id: ThemeId;
  label: string;
  description: string;
  swatch: string;
}

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type SidebarResizeKind = "file" | "outline";

type WindowKind = "entry" | "workspace";

interface WorkspaceWindow {
  id: string;
  kind: WindowKind;
  sourceId: string;
  sourceName: string;
  relPath: string;
  title: string;
}

interface SearchHistoryItem {
  id: string;
  query: string;
  mode: "keyword" | "semantic" | "hybrid";
  sourceId?: string;
  total: number;
  createdAt: string;
}

interface RecentlyClosedFile {
  id: string;
  sourceId: string;
  sourceName: string;
  relPath: string;
  title: string;
  closedAt: string;
}

const themes: ThemeOption[] = [
  { id: "midnight", label: "夜幕紫", description: "深色 · 紫罗兰", swatch: "#a78bfa" },
  { id: "paper", label: "纸张米白", description: "浅色 · 暖灰", swatch: "#c88b5a" },
  { id: "ocean", label: "海湾蓝", description: "深色 · 青蓝", swatch: "#62c8d4" },
  { id: "forest", label: "松林绿", description: "深色 · 松石", swatch: "#78c59a" },
  { id: "rose", label: "玫瑰粉", description: "深色 · 柔粉", swatch: "#ef91ae" },
  { id: "amber", label: "琥珀橙", description: "深色 · 金橙", swatch: "#e6ad68" },
  { id: "vscode-modern-dark", label: "VSCode 现代黑", description: "编辑器 · 冷灰蓝", swatch: "#3794ff" },
  { id: "vscode-modern-light", label: "VSCode 现代白", description: "编辑器 · 清爽白", swatch: "#007acc" },
  { id: "vscode-classic-dark", label: "VSCode 经典黑", description: "经典 · 紫蓝强调", swatch: "#c586c0" },
  { id: "vscode-classic-light", label: "VSCode 经典白", description: "经典 · 蓝色强调", swatch: "#005fb8" },
  { id: "high-contrast", label: "高对比度", description: "黑底 · 强边界", swatch: "#ffff00" },
  { id: "oled", label: "OLED 优化", description: "纯黑 · 节能显示", swatch: "#00b7ff" },
  { id: "modern-black", label: "现代黑色", description: "深黑 · 柔和层次", swatch: "#8ab4f8" },
];

const client = new PwikiApiClient();
const SEARCH_HISTORY_KEY = "pwiki-search-history";
const SEARCH_HISTORY_LIMIT = 8;
const RECENTLY_CLOSED_KEY = "pwiki-recently-closed";
const RECENTLY_CLOSED_LIMIT = 8;
const FILE_SIDEBAR_WIDTH_KEY = "pwiki-file-sidebar-width";
const OUTLINE_WIDTH_KEY = "pwiki-outline-width";
const DEFAULT_FILE_SIDEBAR_WIDTH = 248;
const DEFAULT_OUTLINE_WIDTH = 230;
const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const elements = {
  mobileSidebarButton: el<HTMLButtonElement>("mobile-sidebar-button"),
  brandRepositoryName: el<HTMLElement>("brand-repository-name"),
  brandProductName: el<HTMLElement>("brand-product-name"),
  fileSidebar: el<HTMLElement>("file-sidebar"),
  tabBar: el<HTMLElement>("tab-bar"),
  windowManagerButton: el<HTMLButtonElement>("window-manager-button"),
  newWindowButton: el<HTMLButtonElement>("new-window-button"),
  windowManagerPopover: el<HTMLElement>("window-manager-popover"),
  windowManagerContent: el<HTMLElement>("window-manager-content"),
  focusSearch: el<HTMLButtonElement>("focus-search"),
  themeButton: el<HTMLButtonElement>("theme-button"),
  themePopover: el<HTMLElement>("theme-popover"),
  themeOptions: el<HTMLElement>("theme-options"),
  settingsInstallButton: el<HTMLButtonElement>("settings-install-button"),
  statusPill: el<HTMLElement>("status-pill"),
  workspaceGrid: el<HTMLElement>("workspace-grid"),
  fileSidebarResizer: el<HTMLElement>("file-sidebar-resizer"),
  outlineSidebarResizer: el<HTMLElement>("outline-sidebar-resizer"),
  sourcePopover: el<HTMLElement>("source-popover"),
  sourceSelect: el<HTMLSelectElement>("source-select"),
  closeSourcePopover: el<HTMLButtonElement>("close-source-popover"),
  sourcePopoverSettings: el<HTMLButtonElement>("source-popover-settings"),
  sourcePopoverRefresh: el<HTMLButtonElement>("source-popover-refresh"),
  sourcePopoverMeta: el<HTMLElement>("source-popover-meta"),
  sourcePopoverName: el<HTMLElement>("source-popover-name"),
  newNoteButton: el<HTMLButtonElement>("new-note-button"),
  refreshButton: el<HTMLButtonElement>("refresh-button"),
  fileManagerPanel: el<HTMLElement>("file-manager-panel"),
  searchSidebarPanel: el<HTMLElement>("search-sidebar-panel"),
  railFiles: el<HTMLButtonElement>("rail-files"),
  railSearch: el<HTMLButtonElement>("rail-search"),
  fileFilter: el<HTMLInputElement>("file-filter"),
  treeCount: el<HTMLElement>("tree-count"),
  fileTree: el<HTMLElement>("file-tree"),
  fileCount: el<HTMLElement>("file-count"),
  indexState: el<HTMLElement>("index-state"),
  loadSourceButton: el<HTMLButtonElement>("load-source-button"),
  breadcrumb: el<HTMLElement>("breadcrumb"),
  previewModeButton: el<HTMLButtonElement>("preview-mode-button"),
  liveModeButton: el<HTMLButtonElement>("live-mode-button"),
  sourceModeButton: el<HTMLButtonElement>("source-mode-button"),
  saveEntryButton: el<HTMLButtonElement>("save-entry-button"),
  documentMoreButton: el<HTMLButtonElement>("document-more-button"),
  searchForm: el<HTMLFormElement>("search-form"),
  searchInput: el<HTMLInputElement>("search-input"),
  searchMode: el<HTMLSelectElement>("search-mode"),
  searchSubmitButton: el<HTMLButtonElement>("search-submit-button"),
  searchHeading: el<HTMLElement>("search-heading"),
  searchMeta: el<HTMLElement>("search-meta"),
  closeSearchButton: el<HTMLButtonElement>("close-search-button"),
  searchResultList: el<HTMLElement>("search-result-list"),
  searchHistory: el<HTMLDetailsElement>("search-history"),
  searchHistoryList: el<HTMLElement>("search-history-list"),
  searchHistoryCount: el<HTMLElement>("search-history-count"),
  clearSearchHistoryButton: el<HTMLButtonElement>("clear-search-history"),
  emptyState: el<HTMLElement>("empty-state"),
  emptyNewButton: el<HTMLButtonElement>("empty-new-button"),
  emptySourceButton: el<HTMLButtonElement>("empty-source-button"),
  recentlyClosedList: el<HTMLElement>("recently-closed-list"),
  clearRecentlyClosedButton: el<HTMLButtonElement>("clear-recently-closed"),
  entryView: el<HTMLElement>("entry-view"),
  entryPath: el<HTMLElement>("entry-path"),
  entryTitle: el<HTMLElement>("entry-title"),
  entryTags: el<HTMLElement>("entry-tags"),
  entryMeta: el<HTMLElement>("entry-meta"),
  markdownView: el<HTMLElement>("markdown-view"),
  liveEditorView: el<HTMLElement>("live-editor-view"),
  liveEditorPath: el<HTMLElement>("live-editor-path"),
  liveEntryEditor: el<HTMLTextAreaElement>("live-entry-editor"),
  liveMarkdownView: el<HTMLElement>("live-markdown-view"),
  liveDirtyIndicator: el<HTMLElement>("live-dirty-indicator"),
  liveEditorCount: el<HTMLElement>("live-editor-count"),
  editorView: el<HTMLElement>("editor-view"),
  editorPath: el<HTMLElement>("editor-path"),
  entryEditor: el<HTMLTextAreaElement>("entry-editor"),
  dirtyIndicator: el<HTMLElement>("dirty-indicator"),
  editorCount: el<HTMLElement>("editor-count"),
  outlinePane: el<HTMLElement>("outline-pane"),
  toggleOutlineButton: el<HTMLButtonElement>("toggle-outline-button"),
  outlineList: el<HTMLElement>("outline-list"),
  outlineEmpty: el<HTMLElement>("outline-empty"),
  detailsCard: el<HTMLElement>("details-card"),
  entryDialog: el<HTMLDialogElement>("entry-dialog"),
  entryForm: el<HTMLFormElement>("entry-form"),
  newTitle: el<HTMLInputElement>("new-title"),
  newPath: el<HTMLInputElement>("new-path"),
  newContent: el<HTMLTextAreaElement>("new-content"),
  createEntrySubmit: el<HTMLButtonElement>("create-entry-submit"),
  sourceDialog: el<HTMLDialogElement>("source-dialog"),
  sourceForm: el<HTMLFormElement>("source-form"),
  sourcePath: el<HTMLInputElement>("source-path"),
  settingsView: el<HTMLElement>("settings-view"),
  settingsBackButton: el<HTMLButtonElement>("settings-back-button"),
  settingsRefreshButton: el<HTMLButtonElement>("settings-refresh-button"),
  settingsRepositoryStats: el<HTMLElement>("settings-repository-stats"),
  settingsLastScan: el<HTMLElement>("settings-last-scan"),
  settingsVectorState: el<HTMLElement>("settings-vector-state"),
  settingsStorageBadge: el<HTMLElement>("settings-storage-badge"),
  settingsSemanticBadge: el<HTMLElement>("settings-semantic-badge"),
  settingsSemanticButton: el<HTMLButtonElement>("settings-semantic-button"),
  settingsModelList: el<HTMLElement>("settings-model-list"),
  settingsModelMessage: el<HTMLElement>("settings-model-message"),
  settingsModelRegisterForm: el<HTMLFormElement>("settings-model-register-form"),
  settingsModelPath: el<HTMLInputElement>("settings-model-path"),
  settingsModelId: el<HTMLInputElement>("settings-model-id"),
  settingsModelName: el<HTMLInputElement>("settings-model-name"),
  settingsModelDim: el<HTMLInputElement>("settings-model-dim"),
  settingsModelMaxTokens: el<HTMLInputElement>("settings-model-max-tokens"),
  settingsModelPooling: el<HTMLSelectElement>("settings-model-pooling"),
  settingsModelDtype: el<HTMLSelectElement>("settings-model-dtype"),
  settingsModelQueryInstruction: el<HTMLInputElement>("settings-model-query-instruction"),
  settingsRerankerToggle: el<HTMLInputElement>("settings-reranker-toggle"),
  settingsRerankerState: el<HTMLElement>("settings-reranker-state"),
  settingsRerankerBadge: el<HTMLElement>("settings-reranker-badge"),
  settingsLlmBadge: el<HTMLElement>("settings-llm-badge"),
  settingsLlmBase: el<HTMLElement>("settings-llm-base"),
  settingsLlmModel: el<HTMLElement>("settings-llm-model"),
  settingsLlmKey: el<HTMLElement>("settings-llm-key"),
  settingsSourceCount: el<HTMLElement>("settings-source-count"),
  settingsSourceForm: el<HTMLFormElement>("settings-source-form"),
  settingsSourcePath: el<HTMLInputElement>("settings-source-path"),
  settingsSourceMessage: el<HTMLElement>("settings-source-message"),
  settingsSourceList: el<HTMLElement>("settings-source-list"),
  toast: el<HTMLElement>("toast"),
};

const state: {
  status?: ApiStatus;
  sources: ApiSource[];
  selectedSource?: ApiSource;
  folders: Map<string, ApiFile[]>;
  expandedFolders: Set<string>;
  loadingFolders: Set<string>;
  currentFolder: string;
  entry: ApiEntry | null;
  viewMode: ViewMode;
  draftContent: string;
  dirty: boolean;
  sidebarMode: SidebarMode;
  windows: WorkspaceWindow[];
  activeWindowId?: string;
  windowManagerOpen: boolean;
  detailsOpen: boolean;
  searchResult?: ApiSearchResult;
  searchHistory: SearchHistoryItem[];
  activeSearchHistoryId?: string;
  recentlyClosed: RecentlyClosedFile[];
  searchLoading: boolean;
  searchRequest: number;
  filter: string;
  filterResults: ApiFile[] | null;
  filterTotal: number;
  filterLoading: boolean;
  filterRequest: number;
  settings?: ApiSettings;
  settingsOpen: boolean;
  fileCollapsed: boolean;
  outlineCollapsed: boolean;
  fileSidebarWidth: number;
  outlineWidth: number;
} = {
  sources: [],
  folders: new Map(),
  expandedFolders: new Set([""]),
  loadingFolders: new Set(),
  currentFolder: "",
  entry: null,
  viewMode: "preview",
  draftContent: "",
  dirty: false,
  sidebarMode: "files",
  windows: [],
  windowManagerOpen: false,
  detailsOpen: false,
  searchHistory: [],
  recentlyClosed: [],
  searchLoading: false,
  searchRequest: 0,
  filter: "",
  filterResults: null,
  filterTotal: 0,
  filterLoading: false,
  filterRequest: 0,
  settingsOpen: false,
  fileCollapsed: false,
  outlineCollapsed: false,
  fileSidebarWidth: DEFAULT_FILE_SIDEBAR_WIDTH,
  outlineWidth: DEFAULT_OUTLINE_WIDTH,
};

let toastTimer: number | undefined;
let workspaceWindowSerial = 0;
// A newer selection or keystroke cancels an unfinished document open.
let navigationRevision = 0;
let fileTreeRevision = 0;
let createDialogRevision = 0;
let pendingCreateDialog: number | undefined;
let deferredInstallPrompt: InstallPromptEvent | undefined;
let activeSidebarResize: { kind: SidebarResizeKind; startX: number; startWidth: number } | undefined;
let repositoryWritable = false;
let sourcesManageable = false;
const localConsole = new LocalConsole(client, () => {
  closeSourcePopover();
  closeWindowManager();
  closeSettings();
  elements.fileSidebar.classList.remove("mobile-open");
}, () => repositoryWritable);

async function boot(): Promise<void> {
  loadLayoutPreferences();
  applyStoredTheme();
  renderThemeOptions();
  loadSearchHistory();
  loadRecentlyClosed();
  bindEvents();
  registerServiceWorker();
  syncInstallControl();
  renderWorkspace();
  await Promise.all([loadStatus(), loadSources()]);
}

function bindEvents(): void {
  elements.searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void runSearch();
  });
  elements.focusSearch.addEventListener("click", () => openSearch());
  elements.closeSearchButton.addEventListener("click", () => closeSearch());
  elements.railFiles.addEventListener("click", () => toggleSidebarMode("files"));
  elements.railSearch.addEventListener("click", () => toggleSidebarMode("search"));
  elements.settingsRerankerToggle.addEventListener("change", () => { void toggleReranker(); });
  elements.settingsInstallButton.addEventListener("click", () => { void installWebApp(); });
  elements.clearSearchHistoryButton.addEventListener("click", () => clearSearchHistory());
  elements.clearRecentlyClosedButton.addEventListener("click", () => clearRecentlyClosed());
  elements.fileFilter.addEventListener("input", () => {
    void applyFileFilter();
  });
  elements.sourceSelect.addEventListener("change", () => {
    const source = state.sources.find((candidate) => candidate.id === elements.sourceSelect.value);
    if (source) {
      closeSourcePopover();
      void selectSource(source);
    }
  });
  elements.closeSourcePopover.addEventListener("click", () => closeSourcePopover());
  elements.sourcePopoverSettings.addEventListener("click", () => openSettings());
  elements.sourcePopoverRefresh.addEventListener("click", () => { void refreshWorkspace(); });
  elements.newNoteButton.addEventListener("click", () => openCreateDialog());
  elements.newWindowButton.addEventListener("click", () => openWorkspaceWindow());
  elements.windowManagerButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleWindowManager();
  });
  elements.emptyNewButton.addEventListener("click", () => openCreateDialog());
  elements.refreshButton.addEventListener("click", () => { void refreshWorkspace(); });
  elements.loadSourceButton.addEventListener("click", () => openSourceDialog());
  document.getElementById("rail-refresh")?.addEventListener("click", () => { void refreshWorkspace(); });
  document.getElementById("rail-source")?.addEventListener("click", () => toggleSourcePopover());
  document.getElementById("rail-settings")?.addEventListener("click", () => openSettings());
  elements.emptySourceButton.addEventListener("click", () => openSourceDialog());
  elements.previewModeButton.addEventListener("click", () => setViewMode("preview"));
  elements.liveModeButton.addEventListener("click", () => setViewMode("live"));
  elements.sourceModeButton.addEventListener("click", () => setViewMode("source"));
  elements.saveEntryButton.addEventListener("click", () => { void saveEntry(); });
  elements.entryEditor.addEventListener("input", () => handleDraftInput(elements.entryEditor.value));
  elements.liveEntryEditor.addEventListener("input", () => handleDraftInput(elements.liveEntryEditor.value));
  elements.documentMoreButton.addEventListener("click", () => {
    toggleDetails();
  });
  elements.toggleOutlineButton.addEventListener("click", () => toggleOutline());
  bindSidebarResizers();
  elements.mobileSidebarButton.addEventListener("click", () => {
    elements.fileSidebar.classList.toggle("mobile-open");
  });
  elements.themeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    elements.themePopover.classList.toggle("hidden");
  });
  document.addEventListener("click", (event) => {
    const target = event.target as Node;
    if (!elements.themePopover.contains(target) && !elements.themeButton.contains(target)) {
      elements.themePopover.classList.add("hidden");
    }
    if (!elements.sourcePopover.contains(target) && !document.getElementById("rail-source")?.contains(target)) {
      closeSourcePopover();
    }
    if (!elements.windowManagerPopover.contains(target) && !elements.windowManagerButton.contains(target)) {
      closeWindowManager();
    }
    if (state.detailsOpen && !elements.detailsCard.contains(target) && !elements.documentMoreButton.contains(target)) {
      state.detailsOpen = false;
      renderDetails();
    }
  });
  elements.entryForm.addEventListener("submit", (event) => {
    const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter && submitter.value !== "default") return;
    event.preventDefault();
    void createEntry();
  });
  elements.sourceForm.addEventListener("submit", (event) => {
    const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter && submitter.value !== "default") return;
    event.preventDefault();
    void addSource();
  });
  elements.settingsBackButton.addEventListener("click", () => closeSettings());
  elements.settingsRefreshButton.addEventListener("click", () => { void loadSettings(); });
  elements.settingsSemanticButton.addEventListener("click", () => { void toggleSemanticService(); });
  elements.settingsModelRegisterForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void registerSettingsModel();
  });
  elements.settingsSourceForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void addSettingsSource();
  });
  elements.settingsModelList.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-model-id]");
    if (button) void selectSettingsModel(button.dataset.modelId ?? "");
  });
  elements.settingsSourceList.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const sourceButton = target.closest<HTMLButtonElement>("[data-settings-source]");
    if (!sourceButton) return;
    const sourceId = sourceButton.dataset.sourceId ?? "";
    if (sourceButton.dataset.settingsSource === "select") {
      const source = state.sources.find((candidate) => candidate.id === sourceId);
      if (source) {
        closeSettings();
        void selectSource(source);
      }
    } else if (sourceButton.dataset.settingsSource === "refresh") {
      void refreshSource(sourceId);
    } else if (sourceButton.dataset.settingsSource === "remove") {
      void removeSettingsSource(sourceId);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (localConsole.active) {
      if (event.key === "Escape") localConsole.close();
      return;
    }
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === "k") {
      event.preventDefault();
      openSearch();
    }
    if ((event.metaKey || event.ctrlKey) && key === "p") {
      event.preventDefault();
      setSidebarMode("files");
      elements.fileFilter.focus();
    }
    if ((event.metaKey || event.ctrlKey) && key === "s" && state.entry && state.dirty) {
      event.preventDefault();
      void saveEntry();
    }
    if (!event.metaKey && !event.ctrlKey && key === "n" && !isTypingTarget(event.target)) {
      event.preventDefault();
      openCreateDialog();
    }
    if (event.key === "Escape") elements.fileSidebar.classList.remove("mobile-open");
    if (event.key === "Escape") {
      closeWindowManager();
      state.detailsOpen = false;
      renderDetails();
    }
  });
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as InstallPromptEvent;
    syncInstallControl();
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = undefined;
    syncInstallControl();
    notify("pwiki 已安装为 WebApp。");
  });
}

function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

function syncInstallControl(): void {
  const installed = window.matchMedia("(display-mode: standalone)").matches
    || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  if (installed) {
    elements.settingsInstallButton.disabled = true;
    elements.settingsInstallButton.textContent = "已安装 WebApp";
    elements.settingsInstallButton.title = "pwiki 已作为 WebApp 运行";
    return;
  }
  elements.settingsInstallButton.disabled = !deferredInstallPrompt;
  elements.settingsInstallButton.textContent = deferredInstallPrompt ? "安装 WebApp" : "Chrome 菜单安装";
  elements.settingsInstallButton.title = deferredInstallPrompt
    ? "安装 pwiki WebApp"
    : "满足条件后可从 Chrome 地址栏或菜单安装";
}

async function installWebApp(): Promise<void> {
  if (!deferredInstallPrompt) {
    notify("请使用 Chrome 地址栏或菜单中的“安装 pwiki”完成安装。", true);
    return;
  }
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = undefined;
  syncInstallControl();
  await promptEvent.prompt();
  const choice = await promptEvent.userChoice;
  if (choice.outcome === "accepted") notify("正在安装 pwiki WebApp…");
}

async function loadStatus(): Promise<void> {
  const response = await client.status();
  if (!response.ok) {
    setConnectionState(false, response.error.message);
    return;
  }
  state.status = response.value;
  repositoryWritable = response.value.repositoryWrites === true;
  sourcesManageable = response.value.sourceManagement === true;
  renderDocumentActions();
  setConnectionState(true, "已连接");
  elements.fileCount.textContent = String(response.value.files);
  elements.indexState.textContent = response.value.semantic ? "语义就绪" : "关键词可用";
  elements.indexState.title = response.value.lastScan ? `最近扫描：${response.value.lastScan}` : "尚未扫描";
  renderRerankerControl();
  if (state.settingsOpen) renderSettings();
}

async function loadSettings(): Promise<void> {
  const response = await client.settings();
  if (!response.ok) {
    elements.settingsModelMessage.textContent = response.error.message;
    notify(response.error.message, true);
    return;
  }
  state.settings = response.value;
  state.sources = response.value.sources;
  const selected = state.sources.find((source) => source.id === state.selectedSource?.id);
  state.selectedSource = selected ?? (state.entry ? undefined : state.sources[0]);
  renderSourcePicker();
  renderRerankerControl();
  renderSettings();
}

async function loadSources(preferredId?: string, revision = navigationRevision): Promise<void> {
  const response = await client.sources();
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  const previousId = state.selectedSource?.id;
  state.sources = response.value;
  const requested = revision === navigationRevision ? preferredId : undefined;
  const next = state.sources.find((source) => source.id === (requested ?? previousId))
    ?? (state.entry ? undefined : state.sources[0]);
  if (!next) {
    state.selectedSource = undefined;
    resetFileState();
    renderWorkspace();
    return;
  }
  if (previousId !== next.id) {
    await selectSource(next);
    return;
  }
  state.selectedSource = next;
  if (!state.folders.has("")) await loadFolder("");
  renderWorkspace();
}

async function refreshSourceList(): Promise<void> {
  const response = await client.sources();
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  state.sources = response.value;
  const selected = state.sources.find((source) => source.id === state.selectedSource?.id);
  state.selectedSource = selected;
  renderSourcePicker();
  if (state.settingsOpen) await loadSettings();
}

async function applyFileFilter(): Promise<void> {
  state.filter = elements.fileFilter.value.trim();
  const query = state.filter;
  const request = ++state.filterRequest;
  if (!query) {
    state.filterResults = null;
    state.filterTotal = 0;
    state.filterLoading = false;
    renderFileTree();
    return;
  }
  const source = state.selectedSource;
  if (!source) {
    state.filterResults = [];
    state.filterTotal = 0;
    state.filterLoading = false;
    renderFileTree();
    return;
  }
  state.filterLoading = true;
  state.filterResults = null;
  renderFileTree();
  const response = await client.files(source.id, "", 100, query);
  if (request !== state.filterRequest) return;
  state.filterLoading = false;
  if (!response.ok) {
    state.filterResults = [];
    state.filterTotal = 0;
    notify(response.error.message, true);
    renderFileTree();
    return;
  }
  state.filterResults = response.value.items.filter((item) => item.kind === "file");
  state.filterTotal = response.value.total;
  renderFileTree();
}

async function loadFolder(path: string, force = false): Promise<void> {
  const source = state.selectedSource;
  if (!source || (!force && state.folders.has(path))) return;
  const revision = fileTreeRevision;
  state.loadingFolders.add(path);
  renderFileTree();
  const response = await client.files(source.id, path, 200);
  if (revision !== fileTreeRevision || state.selectedSource?.id !== source.id) return;
  state.loadingFolders.delete(path);
  if (!response.ok) {
    notify(response.error.message, true);
    renderFileTree();
    return;
  }
  state.folders.set(path, response.value.items);
  renderFileTree();
}

async function selectSource(source: ApiSource): Promise<void> {
  navigationRevision++;
  if (source.id === state.selectedSource?.id) return;
  if (!confirmLeaveWindow()) {
    renderSourcePicker(); // Undo the native select's tentative change.
    return;
  }
  state.selectedSource = source;
  resetFileState();
  state.filter = "";
  elements.fileFilter.value = "";
  state.entry = null;
  state.draftContent = "";
  state.dirty = false;
  state.activeWindowId = undefined;
  state.detailsOpen = false;
  state.viewMode = "preview";
  clearSearchSession();
  closeSearch();
  renderWorkspace();
  await loadFolder("");
}

async function toggleFolder(path: string): Promise<void> {
  state.currentFolder = path;
  if (state.expandedFolders.has(path)) {
    state.expandedFolders.delete(path);
  } else {
    state.expandedFolders.add(path);
    await loadFolder(path);
  }
  renderBreadcrumb();
  renderFileTree();
}

async function openEntry(path: string, sourceId = state.selectedSource?.id): Promise<void> {
  if (!sourceId) return;
  const revision = ++navigationRevision;
  const nextId = windowKey(sourceId, path);
  if (state.activeWindowId === nextId && state.dirty) {
    closeSearch();
    closeWindowManager();
    return;
  }
  if (!confirmLeaveWindow()) return;
  const response = await client.entry(sourceId, path);
  if (revision !== navigationRevision) return;
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  if (!response.value) {
    notify("文件不存在，可能已被外部修改。请刷新文件树。", true);
    return;
  }
  const source = state.sources.find((candidate) => candidate.id === response.value?.sourceId);
  if (!source || source.id !== sourceId || response.value.relPath !== path) {
    notify("返回的原文与所选项目或路径不符，未切换文档。", true);
    return;
  }
  if (source.id !== state.selectedSource?.id) {
    resetFileState();
    state.filter = "";
    elements.fileFilter.value = "";
    clearSearchSession();
  }
  state.selectedSource = source;
  state.entry = response.value;
  state.draftContent = response.value.content;
  removeRecentlyClosed(response.value.sourceId, response.value.relPath);
  upsertWindow(response.value);
  state.currentFolder = parentPath(response.value.relPath);
  state.viewMode = "preview";
  state.dirty = false;
  state.detailsOpen = false;
  closeSearch();
  closeWindowManager();
  expandFolderState(state.currentFolder);
  renderWorkspace();
  elements.fileSidebar.classList.remove("mobile-open");
  await loadFolderPath(state.currentFolder, revision);
}

async function loadFolderPath(path: string, revision?: number): Promise<void> {
  let prefix = "";
  state.expandedFolders.add("");
  await loadFolder("");
  for (const part of path.split("/").filter(Boolean)) {
    if (revision !== undefined && revision !== navigationRevision) return;
    prefix = prefix ? `${prefix}/${part}` : part;
    state.expandedFolders.add(prefix);
    await loadFolder(prefix);
  }
}

async function runSearch(history?: Pick<SearchHistoryItem, "query" | "mode" | "sourceId">): Promise<void> {
  const query = elements.searchInput.value.trim();
  if (!query) {
    notify("请输入搜索关键词。", true);
    return;
  }
  if (state.searchLoading) return;
  const source = history ? history.sourceId : state.selectedSource?.id;
  const requestId = ++state.searchRequest;
  state.searchLoading = true;
  state.searchResult = undefined;
  elements.searchSubmitButton.disabled = true;
  elements.searchSubmitButton.textContent = "搜索中…";
  elements.searchMeta.textContent = "正在检索并整理结果…";
  elements.searchResultList.innerHTML = `<div class="search-loading"><span class="loading-spinner"></span><strong>正在搜索</strong><span>二次精排可能需要几秒钟。</span></div>`;
  const response = await client.search({
    query,
    mode: elements.searchMode.value as "keyword" | "semantic" | "hybrid",
    sourceId: source,
    limit: 30,
  });
  if (requestId !== state.searchRequest) return;
  if (!response.ok || (source !== undefined && response.value.source !== source)) {
    notify(response.ok ? "返回结果不属于指定项目。" : response.error.message, true);
    elements.searchResultList.innerHTML = `<div class="search-empty">搜索失败，请稍后重试。</div>`;
    state.searchLoading = false;
    elements.searchSubmitButton.disabled = false;
    elements.searchSubmitButton.textContent = "搜索";
    return;
  }
  state.searchResult = response.value;
  saveSearchHistory(response.value);
  renderSearchResults(response.value);
}

function openSearch(): void {
  if (state.settingsOpen) closeSettings();
  closeSourcePopover();
  setFileSidebarCollapsed(false);
  setSidebarMode("search");
  renderSearchPanel();
  window.setTimeout(() => elements.searchInput.focus(), 0);
}

function closeSearch(): void {
  state.searchRequest += 1;
  state.searchLoading = false;
  elements.searchSubmitButton.disabled = false;
  elements.searchSubmitButton.textContent = "搜索";
  setSidebarMode("files");
}

function clearSearchSession(): void {
  state.searchRequest += 1;
  state.searchLoading = false;
  state.searchResult = undefined;
  state.activeSearchHistoryId = undefined;
  elements.searchInput.value = "";
  elements.searchSubmitButton.disabled = false;
  elements.searchSubmitButton.textContent = "搜索";
  resetSearchDisplay();
  renderSearchHistory();
}

function renderSearchPanel(): void {
  renderSearchHistory();
  if (state.searchResult) {
    const last = state.searchResult;
    elements.searchInput.value = last.query;
    elements.searchMode.value = last.mode;
    void runSearch({ query: last.query, mode: last.mode, sourceId: last.source });
  } else if (!state.searchLoading) {
    resetSearchDisplay();
  }
}

function resetSearchDisplay(): void {
  elements.searchHeading.textContent = "搜索";
  elements.searchMeta.textContent = "";
  elements.searchResultList.innerHTML = "";
}

function renderSearchResults(result: ApiSearchResult, focus = false): void {
  state.searchResult = result;
  state.searchLoading = false;
  elements.searchSubmitButton.disabled = false;
  elements.searchSubmitButton.textContent = "搜索";
  setSidebarMode("search");
  elements.searchInput.value = result.query;
  elements.searchMode.value = result.mode;
  elements.searchHeading.textContent = "搜索";
  elements.searchMeta.textContent = `“${result.query}” · ${result.total} 个结果 · ${result.mode}`;
  if (result.source) elements.searchMeta.textContent += " · " +
    (state.sources.find(item => item.id === result.source)?.name ?? result.source);
  if (result.refresh?.length) elements.searchMeta.textContent += ` · ${result.refresh.length} 条原文有变化，已隐藏，需刷新索引`;
  renderSearchHistory();
  if (result.results.length === 0) {
    elements.searchResultList.innerHTML = result.refresh?.length
      ? '<div class="search-empty">没有可显示的当前片段。刷新项目索引后再试。</div>'
      : '<div class="search-empty">没有找到匹配的 Markdown 文件。</div>';
    if (focus) window.setTimeout(() => elements.searchInput.focus(), 0);
    return;
  }
  elements.searchResultList.innerHTML = result.results.map((hit) => {
    const evidence = hit.matches?.length
      ? hit.matches.map(renderSearchEvidence).join("")
      : `<pre class="search-result-excerpt">${escapeHtml(hit.snippet || hit.summary || "无摘要")}</pre>`;
    return `
      <article class="search-result">
        <button class="search-result-open" type="button" data-search-source="${escapeHtml(hit.sourceId)}" data-search-path="${escapeHtml(hit.relPath)}">
          <span class="search-result-title">${escapeHtml(hit.title)}</span>
          <span class="search-result-path">${escapeHtml(hit.sourceId)} / ${escapeHtml(hit.relPath)}</span>
          <span class="search-result-score">${formatScore(hit.score)}</span>
        </button>
        <div class="search-result-evidence-list">${evidence}</div>
      </article>`;
  }).join("");
  elements.searchResultList.querySelectorAll<HTMLButtonElement>("[data-search-path]").forEach((button) => {
    button.addEventListener("click", () => {
      void openEntry(button.dataset.searchPath ?? "", button.dataset.searchSource);
    });
  });
  if (focus) window.setTimeout(() => elements.searchInput.focus(), 0);
}

function renderSearchEvidence(evidence: ApiSearchEvidence): string {
  const label = evidence.kind === "keyword"
    ? "关键词命中"
    : evidence.kind === "semantic"
      ? "语义块"
      : "语义摘要";
  const location: string[] = [];
  if (evidence.chunkIndex !== undefined) location.push(`chunk ${evidence.chunkIndex}`);
  if (evidence.headingPath?.length) location.push(evidence.headingPath.join(" › "));
  else if (evidence.chunkHeading) location.push(evidence.chunkHeading);
  if (evidence.matchLine !== undefined) location.push(`命中 L${evidence.matchLine}`);
  if (evidence.startLine !== undefined && evidence.endLine !== undefined) {
    location.push(`L${evidence.startLine}–L${evidence.endLine}`);
  }
  return `<section class="search-result-evidence">
    <div class="search-result-evidence-heading"><strong>${label}</strong>${location.length ? `<span>${escapeHtml(location.join(" · "))}</span>` : ""}</div>
    <pre class="search-result-excerpt">${escapeHtml(evidence.excerpt)}</pre>
  </section>`;
}

function loadSearchHistory(): void {
  try {
    const value = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? "[]") as unknown;
    state.searchHistory = Array.isArray(value)
      ? value.filter(isSearchHistoryItem).slice(0, SEARCH_HISTORY_LIMIT)
        .map(({ id, query, mode, sourceId, total, createdAt }) => ({ id, query, mode, sourceId, total, createdAt }))
      : [];
  } catch {
    state.searchHistory = [];
  }
  persistSearchHistory(); // Purge legacy result bodies on first load.
}

function isSearchHistoryItem(value: unknown): value is SearchHistoryItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<SearchHistoryItem>;
  return typeof item.id === "string"
    && typeof item.query === "string"
    && (item.mode === "keyword" || item.mode === "semantic" || item.mode === "hybrid")
    && (item.sourceId === undefined || typeof item.sourceId === "string")
    && typeof item.total === "number" && Number.isSafeInteger(item.total) && item.total >= 0
    && typeof item.createdAt === "string";
}

function persistSearchHistory(): void {
  try {
    if (state.searchHistory.length) localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(state.searchHistory));
    else localStorage.removeItem(SEARCH_HISTORY_KEY);
  } catch {
    // Browsers may disable storage; live search does not depend on it.
  }
}

function saveSearchHistory(result: ApiSearchResult): void {
  const item: SearchHistoryItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    query: result.query,
    mode: result.mode,
    sourceId: result.source,
    total: result.total,
    createdAt: new Date().toISOString(),
  };
  state.searchHistory = [
    item,
    ...state.searchHistory.filter((candidate) => !(candidate.query === item.query && candidate.mode === item.mode && candidate.sourceId === item.sourceId)),
  ].slice(0, SEARCH_HISTORY_LIMIT);
  state.activeSearchHistoryId = item.id;
  persistSearchHistory();
  renderSearchHistory();
}

function clearSearchHistory(): void {
  state.searchHistory = [];
  state.activeSearchHistoryId = undefined;
  persistSearchHistory();
  renderSearchHistory();
  notify("已清空搜索历史");
}

function renderSearchHistory(): void {
  elements.searchHistory.classList.toggle("hidden", state.searchHistory.length === 0);
  if (state.searchHistory.length === 0) {
    elements.searchHistory.open = false;
    elements.searchHistoryCount.textContent = "";
    elements.searchHistoryList.innerHTML = "";
    return;
  }
  elements.searchHistoryCount.textContent = `${state.searchHistory.length}`;
  elements.searchHistoryList.innerHTML = state.searchHistory.map((item) => `
    <button class="search-history-item${item.id === state.activeSearchHistoryId ? " active" : ""}" type="button" data-search-history-id="${escapeHtml(item.id)}">
      <span>${escapeHtml(item.query)}</span>
      <small>${escapeHtml(item.mode)} · ${item.total} 个结果 · ${formatSearchHistoryTime(item.createdAt)}</small>
    </button>`).join("");
  elements.searchHistoryList.querySelectorAll<HTMLButtonElement>("[data-search-history-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const item = state.searchHistory.find((candidate) => candidate.id === button.dataset.searchHistoryId);
      if (!item || state.searchLoading) return;
      state.activeSearchHistoryId = item.id;
      elements.searchInput.value = item.query;
      elements.searchMode.value = item.mode;
      setSidebarMode("search");
      void runSearch(item);
    });
  });
}

function formatSearchHistoryTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "较早";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function loadRecentlyClosed(): void {
  try {
    const value = JSON.parse(localStorage.getItem(RECENTLY_CLOSED_KEY) ?? "[]") as unknown;
    state.recentlyClosed = Array.isArray(value)
      ? value.filter(isRecentlyClosedFile).slice(0, RECENTLY_CLOSED_LIMIT)
      : [];
  } catch {
    state.recentlyClosed = [];
  }
}

function isRecentlyClosedFile(value: unknown): value is RecentlyClosedFile {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<RecentlyClosedFile>;
  return typeof item.id === "string"
    && typeof item.sourceId === "string"
    && typeof item.sourceName === "string"
    && typeof item.relPath === "string"
    && typeof item.title === "string"
    && typeof item.closedAt === "string";
}

function rememberRecentlyClosed(item: WorkspaceWindow): void {
  if (item.kind !== "entry") return;
  const recentlyClosed: RecentlyClosedFile = {
    id: item.id,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    relPath: item.relPath,
    title: item.title,
    closedAt: new Date().toISOString(),
  };
  state.recentlyClosed = [
    recentlyClosed,
    ...state.recentlyClosed.filter((candidate) => candidate.id !== recentlyClosed.id),
  ].slice(0, RECENTLY_CLOSED_LIMIT);
  persistRecentlyClosed();
}

function removeRecentlyClosed(sourceId: string, relPath: string): void {
  const id = windowKey(sourceId, relPath);
  const next = state.recentlyClosed.filter((item) => item.id !== id);
  if (next.length === state.recentlyClosed.length) return;
  state.recentlyClosed = next;
  persistRecentlyClosed();
}

function persistRecentlyClosed(): void {
  localStorage.setItem(RECENTLY_CLOSED_KEY, JSON.stringify(state.recentlyClosed));
}

function clearRecentlyClosed(): void {
  state.recentlyClosed = [];
  localStorage.removeItem(RECENTLY_CLOSED_KEY);
  renderRecentlyClosed();
  notify("已清空最近关闭");
}

function renderRecentlyClosed(): void {
  elements.clearRecentlyClosedButton.classList.toggle("hidden", state.recentlyClosed.length === 0);
  if (state.recentlyClosed.length === 0) {
    elements.recentlyClosedList.innerHTML = `<div class="recently-closed-empty">关闭过的 Markdown 会出现在这里，点击即可快速恢复。</div>`;
    return;
  }
  elements.recentlyClosedList.innerHTML = state.recentlyClosed.map((item) => `
    <button class="recently-closed-item" type="button" data-reopen-source="${escapeHtml(item.sourceId)}" data-reopen-path="${escapeHtml(item.relPath)}">
      <span class="recently-closed-icon">·</span>
      <span class="recently-closed-main"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.sourceName)} / ${escapeHtml(item.relPath)}</small></span>
      <span class="recently-closed-time">${formatSearchHistoryTime(item.closedAt)}</span>
      <em>打开</em>
    </button>`).join("");
  elements.recentlyClosedList.querySelectorAll<HTMLButtonElement>("[data-reopen-path]").forEach((button) => {
    button.addEventListener("click", () => {
      void openEntry(button.dataset.reopenPath ?? "", button.dataset.reopenSource);
    });
  });
}

function toggleSidebarMode(mode: SidebarMode): void {
  if (state.sidebarMode === mode) {
    if (state.fileCollapsed) {
      if (mode === "search") openSearch();
      else setFileSidebarCollapsed(false);
    } else {
      setFileSidebarCollapsed(true);
    }
    return;
  }
  if (mode === "search") {
    openSearch();
    return;
  }
  setFileSidebarCollapsed(false);
  setSidebarMode("files");
}

function setSidebarMode(mode: SidebarMode): void {
  state.sidebarMode = mode;
  elements.fileManagerPanel.classList.toggle("hidden", mode !== "files");
  elements.searchSidebarPanel.classList.toggle("hidden", mode !== "search");
  elements.fileSidebar.classList.toggle("search-mode", mode === "search");
  elements.railFiles.classList.toggle("active", mode === "files");
  elements.railSearch.classList.toggle("active", mode === "search");
  syncSidebarRailState();
}

function setFileSidebarCollapsed(collapsed: boolean): void {
  state.fileCollapsed = collapsed;
  applyWorkspaceLayout();
}

function toggleOutline(): void {
  state.outlineCollapsed = !state.outlineCollapsed;
  applyWorkspaceLayout();
  renderDetails();
}

function loadLayoutPreferences(): void {
  state.fileSidebarWidth = readStoredWidth(FILE_SIDEBAR_WIDTH_KEY, DEFAULT_FILE_SIDEBAR_WIDTH, 190, 520);
  state.outlineWidth = readStoredWidth(OUTLINE_WIDTH_KEY, DEFAULT_OUTLINE_WIDTH, 190, 420);
}

function readStoredWidth(key: string, fallback: number, minimum: number, maximum: number): number {
  const value = Number(localStorage.getItem(key));
  return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, value)) : fallback;
}

function applyWorkspaceLayout(): void {
  elements.workspaceGrid.style.setProperty("--file-sidebar-width", `${state.fileSidebarWidth}px`);
  elements.workspaceGrid.style.setProperty("--outline-pane-width", `${state.outlineWidth}px`);
  elements.fileSidebar.classList.toggle("collapsed", state.fileCollapsed);
  elements.outlinePane.classList.toggle("collapsed", state.outlineCollapsed);
  elements.workspaceGrid.classList.toggle("file-collapsed", state.fileCollapsed);
  elements.workspaceGrid.classList.toggle("outline-collapsed", state.outlineCollapsed);
  elements.toggleOutlineButton.setAttribute("aria-expanded", String(!state.outlineCollapsed));
  elements.toggleOutlineButton.title = state.outlineCollapsed ? "展开大纲" : "收起大纲";
  elements.toggleOutlineButton.classList.toggle("active", !state.outlineCollapsed);
  syncSidebarRailState();
}

function bindSidebarResizers(): void {
  const startResize = (kind: SidebarResizeKind, event: PointerEvent): void => {
    if (window.matchMedia("(max-width: 680px)").matches) return;
    if (kind === "file" && state.fileCollapsed) return;
    if (kind === "outline" && state.outlineCollapsed) return;
    activeSidebarResize = {
      kind,
      startX: event.clientX,
      startWidth: kind === "file" ? state.fileSidebarWidth : state.outlineWidth,
    };
    document.body.classList.add("resizing-sidebar");
    event.preventDefault();
  };
  elements.fileSidebarResizer.addEventListener("pointerdown", (event) => startResize("file", event));
  elements.outlineSidebarResizer.addEventListener("pointerdown", (event) => startResize("outline", event));
  window.addEventListener("pointermove", (event) => {
    if (!activeSidebarResize) return;
    const delta = event.clientX - activeSidebarResize.startX;
    if (activeSidebarResize.kind === "file") {
      state.fileSidebarWidth = Math.min(520, Math.max(190, activeSidebarResize.startWidth + delta));
    } else {
      state.outlineWidth = Math.min(420, Math.max(190, activeSidebarResize.startWidth - delta));
    }
    applyWorkspaceLayout();
  });
  const stopResize = (): void => {
    if (!activeSidebarResize) return;
    localStorage.setItem(FILE_SIDEBAR_WIDTH_KEY, String(Math.round(state.fileSidebarWidth)));
    localStorage.setItem(OUTLINE_WIDTH_KEY, String(Math.round(state.outlineWidth)));
    activeSidebarResize = undefined;
    document.body.classList.remove("resizing-sidebar");
  };
  window.addEventListener("pointerup", stopResize);
  window.addEventListener("pointercancel", stopResize);
}

function syncSidebarRailState(): void {
  const filesActive = state.sidebarMode === "files";
  const searchActive = state.sidebarMode === "search";
  elements.railFiles.setAttribute("aria-pressed", String(filesActive));
  elements.railSearch.setAttribute("aria-pressed", String(searchActive));
  elements.railFiles.setAttribute("aria-expanded", String(filesActive && !state.fileCollapsed));
  elements.railSearch.setAttribute("aria-expanded", String(searchActive && !state.fileCollapsed));
  elements.railFiles.title = filesActive
    ? (state.fileCollapsed ? "文件管理（展开）" : "文件管理（点击收起）")
    : "文件管理";
  elements.railSearch.title = searchActive
    ? (state.fileCollapsed ? "搜索（展开）" : "搜索（点击收起）")
    : "搜索";
}

function setCreateDialogPending(pending: boolean): void {
  elements.newTitle.readOnly = pending;
  elements.newPath.readOnly = pending;
  elements.newContent.readOnly = pending;
  elements.createEntrySubmit.disabled = pending;
  elements.createEntrySubmit.textContent = pending ? "正在创建…" : "创建文件";
}

function openCreateDialog(): void {
  if (!repositoryWritable) return;
  if (elements.entryDialog.open) return;
  if (!state.selectedSource) {
    notify("请先加载一个 Markdown 知识库目录。", true);
    openSourceDialog();
    return;
  }
  createDialogRevision++;
  setCreateDialogPending(false);
  elements.entryForm.reset();
  const base = state.currentFolder ? `${state.currentFolder}/` : "";
  elements.newPath.value = `${base}新笔记.md`;
  elements.entryDialog.showModal();
  window.setTimeout(() => elements.newTitle.focus(), 0);
}

async function createEntry(): Promise<void> {
  const source = state.selectedSource;
  if (pendingCreateDialog === createDialogRevision) return;
  const path = elements.newPath.value.trim();
  if (!source || !path) {
    notify("新建笔记需要相对路径。", true);
    return;
  }
  const title = elements.newTitle.value.trim() || titleFromPath(path);
  const revision = ++navigationRevision;
  if (!confirmLeaveWindow()) return;
  const dialog = createDialogRevision;
  pendingCreateDialog = dialog;
  setCreateDialogPending(true);
  const response = await client.createEntry({
    source: source.id,
    relPath: path,
    title,
    content: elements.newContent.value,
  }).finally(() => {
    if (pendingCreateDialog === dialog) pendingCreateDialog = undefined;
    if (createDialogRevision === dialog) setCreateDialogPending(false);
  });
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  const sameDialog = dialog === createDialogRevision && elements.entryDialog.open;
  if (sameDialog) elements.entryDialog.close("default");
  if (!sameDialog || revision !== navigationRevision || source.id !== state.selectedSource?.id) {
    await refreshAfterMutation();
    notify(`已创建 ${response.value.relPath}，当前文档未切换。`);
    return;
  }
  state.entry = response.value;
  state.draftContent = response.value.content;
  upsertWindow(response.value);
  state.currentFolder = parentPath(response.value.relPath);
  state.viewMode = "preview";
  state.dirty = false;
  expandFolderState(state.currentFolder);
  renderWorkspace();
  await refreshAfterMutation();
  if (revision === navigationRevision) await loadFolderPath(state.currentFolder, revision);
  notify(`已创建 ${response.value.relPath}`);
}

function openSourceDialog(): void {
  if (!sourcesManageable) return;
  elements.sourceForm.reset();
  elements.sourceDialog.showModal();
  window.setTimeout(() => elements.sourcePath.focus(), 0);
}

async function addSource(): Promise<void> {
  const path = elements.sourcePath.value.trim();
  if (!path) {
    notify("请输入本地目录绝对路径。", true);
    return;
  }
  const revision = navigationRevision;
  const response = await client.addSource({ path });
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  elements.sourceDialog.close("default");
  await loadSources(response.value.source.id, revision);
  notify(`已加载 ${response.value.source.name} · ${response.value.files} 个 Markdown 文件`);
}

function toggleSourcePopover(): void {
  if (state.settingsOpen) closeSettings();
  elements.sourcePopover.classList.toggle("hidden");
}

function closeSourcePopover(): void {
  elements.sourcePopover.classList.add("hidden");
}

function toggleWindowManager(): void {
  state.windowManagerOpen = !state.windowManagerOpen;
  elements.windowManagerPopover.classList.toggle("hidden", !state.windowManagerOpen);
  elements.windowManagerButton.setAttribute("aria-expanded", String(state.windowManagerOpen));
  if (state.windowManagerOpen) renderWindowManager();
}

function closeWindowManager(): void {
  if (!state.windowManagerOpen) return;
  state.windowManagerOpen = false;
  elements.windowManagerPopover.classList.add("hidden");
  elements.windowManagerButton.setAttribute("aria-expanded", "false");
}

function toggleDetails(): void {
  state.detailsOpen = !state.detailsOpen;
  renderDetails();
}

function openWorkspaceWindow(): void {
  if (!confirmLeaveWindow()) return;
  const id = `workspace:${Date.now()}-${++workspaceWindowSerial}`;
  state.windows.push({
    id,
    kind: "workspace",
    sourceId: "",
    sourceName: "pwiki",
    relPath: "",
    title: "新工作区",
  });
  activateWorkspaceWindow(state.windows.at(-1)!);
}

function windowKey(sourceId: string, relPath: string): string {
  return `${sourceId}::${relPath}`;
}

function upsertWindow(entry: ApiEntry): void {
  const id = windowKey(entry.sourceId, entry.relPath);
  const source = state.sources.find((candidate) => candidate.id === entry.sourceId);
  const existing = state.windows.find((item) => item.id === id);
  if (existing) {
    existing.title = entry.title;
    existing.sourceName = source?.name ?? existing.sourceName;
  } else {
    state.windows.push({
      id,
      kind: "entry",
      sourceId: entry.sourceId,
      sourceName: source?.name ?? entry.sourceId,
      relPath: entry.relPath,
      title: entry.title,
    });
  }
  state.activeWindowId = id;
}

function removeWindow(id: string): void {
  state.windows = state.windows.filter((item) => item.id !== id);
  if (state.activeWindowId === id) state.activeWindowId = undefined;
}

function updateWindowPath(previousId: string | undefined, entry: ApiEntry): void {
  if (previousId && previousId !== windowKey(entry.sourceId, entry.relPath)) removeWindow(previousId);
  upsertWindow(entry);
}

function confirmLeaveWindow(): boolean {
  return !state.dirty || window.confirm("当前 Markdown 有未保存修改，切换窗口会放弃这些修改。是否继续？");
}

async function closeWindow(id: string): Promise<void> {
  const index = state.windows.findIndex((item) => item.id === id);
  if (index < 0) return;
  navigationRevision++;
  if (state.activeWindowId === id && !confirmLeaveWindow()) return;
  rememberRecentlyClosed(state.windows[index]);
  const wasActive = state.activeWindowId === id;
  removeWindow(id);
  if (!wasActive) {
    renderWorkspace();
    return;
  }
  const next = state.windows[index] ?? state.windows[index - 1];
  state.entry = null;
  state.draftContent = "";
  state.viewMode = "preview";
  state.dirty = false;
  state.detailsOpen = false;
  renderWorkspace();
  if (next) await activateWindow(next.id);
}

function windowLocation(item: WorkspaceWindow): string {
  return item.kind === "workspace" ? "空白工作区" : `${item.sourceName} / ${item.relPath}`;
}

function renderTabs(): void {
  elements.tabBar.classList.toggle("empty-tabs", state.windows.length === 0);
  elements.tabBar.classList.toggle("compact-tabs", state.windows.length > 5);
  elements.tabBar.classList.toggle("stacked-tabs", state.windows.length > 10);
  elements.tabBar.innerHTML = state.windows.length
    ? state.windows.map((item) => `<div class="note-tab${item.id === state.activeWindowId ? " active" : ""}" role="tab" aria-selected="${item.id === state.activeWindowId}">
        <button class="tab-main" type="button" data-window-open="${escapeHtml(item.id)}" title="${escapeHtml(windowLocation(item))}"><span class="tab-dot"></span><span class="tab-title">${escapeHtml(item.title)}</span></button>
        <button class="tab-close" type="button" data-window-close="${escapeHtml(item.id)}" title="关闭窗口">×</button>
      </div>`).join("")
    : `<div class="tab-empty"><span class="tab-dot"></span><span>没有打开的窗口</span></div>`;
  elements.tabBar.querySelectorAll<HTMLButtonElement>("[data-window-open]").forEach((button) => {
    button.addEventListener("click", () => { void activateWindow(button.dataset.windowOpen ?? ""); });
  });
  elements.tabBar.querySelectorAll<HTMLButtonElement>("[data-window-close]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void closeWindow(button.dataset.windowClose ?? "");
    });
  });
}

function renderWindowManager(): void {
  const opened = state.windows;
  const candidates = allLoadedFiles().filter((file) => !state.windows.some((item) => item.id === windowKey(file.sourceId, file.relPath)));
  elements.windowManagerContent.innerHTML = `
    <div class="window-manager-heading"><div><span class="panel-eyebrow">Workspace windows</span><strong>窗口管理</strong></div><span class="window-manager-count">${opened.length} 个已打开</span></div>
    <section class="window-manager-section"><div class="window-manager-section-title">已打开 <span>${opened.length}</span></div>
      ${opened.length ? opened.map((item) => `<div class="window-row${item.id === state.activeWindowId ? " active" : ""}">
        <button class="window-row-main" type="button" data-window-open="${escapeHtml(item.id)}"><span class="tab-dot"></span><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(windowLocation(item))}</small></span></button>
        <button class="small-icon-button" type="button" data-window-close="${escapeHtml(item.id)}" title="关闭窗口">×</button>
      </div>`).join("") : `<div class="window-empty">暂无打开窗口。点击文件或从下方选择页面。</div>`}
    </section>
    <section class="window-manager-section unopened-section"><div class="window-manager-section-title">未打开页面 <span>${candidates.length}</span></div>
      ${candidates.length ? candidates.slice(0, 40).map((file) => `<button class="window-row unopened" type="button" data-window-open="${escapeHtml(windowKey(file.sourceId, file.relPath))}" data-window-source="${escapeHtml(file.sourceId)}" data-window-path="${escapeHtml(file.relPath)}"><span class="tab-dot"></span><span><strong>${escapeHtml(file.title ?? file.name)}</strong><small>${escapeHtml(file.relPath)}</small></span><em>打开</em></button>`).join("") : `<div class="window-empty">当前已加载的文件都已打开，或请先展开文件目录。</div>`}
    </section>`;
  elements.windowManagerContent.querySelectorAll<HTMLElement>("[data-window-open]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.windowOpen ?? "";
      const sourceId = button.dataset.windowSource;
      const path = button.dataset.windowPath;
      if (sourceId && path) void openEntry(path, sourceId);
      else void activateWindow(id);
    });
  });
  elements.windowManagerContent.querySelectorAll<HTMLButtonElement>("[data-window-close]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void closeWindow(button.dataset.windowClose ?? "");
    });
  });
}

async function activateWindow(id: string): Promise<void> {
  const item = state.windows.find((candidate) => candidate.id === id);
  if (!item || state.activeWindowId === id) {
    if (item) navigationRevision++;
    closeWindowManager();
    return;
  }
  if (item.kind === "workspace") {
    if (!confirmLeaveWindow()) return;
    activateWorkspaceWindow(item);
  } else {
    await openEntry(item.relPath, item.sourceId);
  }
  closeWindowManager();
}

function activateWorkspaceWindow(item: WorkspaceWindow): void {
  navigationRevision++;
  state.activeWindowId = item.id;
  state.entry = null;
  state.draftContent = "";
  state.currentFolder = "";
  state.viewMode = "preview";
  state.dirty = false;
  state.detailsOpen = false;
  setSidebarMode("files");
  renderWorkspace();
  elements.fileSidebar.classList.remove("mobile-open");
}

function openSettings(): void {
  closeSourcePopover();
  closeSearch();
  elements.fileSidebar.classList.remove("mobile-open");
  state.settingsOpen = true;
  elements.workspaceGrid.classList.add("settings-mode");
  elements.settingsView.classList.remove("hidden");
  renderSettings();
  void loadSettings();
}

function closeSettings(): void {
  state.settingsOpen = false;
  elements.workspaceGrid.classList.remove("settings-mode");
  elements.settingsView.classList.add("hidden");
}

async function selectSettingsModel(modelId: string): Promise<void> {
  if (!modelId || modelId === state.settings?.currentModelId) return;
  const response = await client.selectModel({ modelId });
  if (!response.ok) {
    elements.settingsModelMessage.textContent = response.error.message;
    notify(response.error.message, true);
    return;
  }
  state.settings = response.value.settings;
  state.status = await readStatusValue();
  renderSettings();
  notify(response.value.message);
}

async function registerSettingsModel(): Promise<void> {
  const response = await client.registerModel({
    path: elements.settingsModelPath.value.trim(),
    id: elements.settingsModelId.value.trim(),
    name: elements.settingsModelName.value.trim() || undefined,
    dim: Number(elements.settingsModelDim.value),
    maxTokens: Number(elements.settingsModelMaxTokens.value),
    pooling: elements.settingsModelPooling.value as "mean" | "last_token",
    dtype: elements.settingsModelDtype.value as "fp32" | "fp16" | "q4" | "q4f16" | "q8" | "int8" | "uint8" | "bnb4",
    queryInstruction: elements.settingsModelQueryInstruction.value.trim() || undefined,
  });
  if (!response.ok) {
    elements.settingsModelMessage.textContent = response.error.message;
    notify(response.error.message, true);
    return;
  }
  state.settings = response.value.settings;
  elements.settingsModelId.value = "";
  elements.settingsModelName.value = "";
  renderSettings();
  notify(response.value.message);
}

async function toggleSemanticService(): Promise<void> {
  const enabled = state.settings?.repository.semantic ?? state.status?.semantic ?? false;
  if (!enabled && !window.confirm("启用语义服务可能需要初始化本地模型或访问模型仓库，是否继续？")) return;
  const response = await client.setSemantic({ enabled });
  if (!response.ok) {
    elements.settingsModelMessage.textContent = response.error.message;
    notify(response.error.message, true);
    return;
  }
  state.settings = response.value.settings;
  state.status = await readStatusValue();
  renderSettings();
  notify(response.value.message);
}

async function toggleReranker(): Promise<void> {
  const enabled = elements.settingsRerankerToggle.checked;
  elements.settingsRerankerToggle.disabled = true;
  const response = await client.setReranker({ enabled });
  elements.settingsRerankerToggle.disabled = false;
  if (!response.ok) {
    renderRerankerControl();
    notify(response.error.message, true);
    return;
  }
  state.settings = response.value.settings;
  state.status = await readStatusValue();
  renderRerankerControl();
  renderSettings();
  notify(response.value.message);
}

function renderRerankerControl(): void {
  const reranker = state.settings?.repository.reranker ?? state.status?.reranker;
  const enabled = reranker?.enabled ?? false;
  elements.settingsRerankerToggle.checked = enabled;
  elements.settingsRerankerToggle.disabled = state.settings ? !state.settings.sourceManagement : false;
  elements.settingsRerankerBadge.textContent = enabled ? "已开启" : "默认关闭";
  elements.settingsRerankerState.textContent = reranker?.loaded
    ? `已加载 ${reranker.runtimeModel ?? reranker.model}`
    : enabled
      ? "启用后首次混合搜索时加载模型"
      : "默认关闭，保持基础搜索稳定";
}

async function readStatusValue(): Promise<ApiStatus | undefined> {
  const response = await client.status();
  if (!response.ok) return undefined;
  return response.value;
}

async function addSettingsSource(): Promise<void> {
  const path = elements.settingsSourcePath.value.trim();
  if (!path) {
    elements.settingsSourceMessage.textContent = "请输入本地目录绝对路径。";
    return;
  }
  const revision = navigationRevision;
  const response = await client.addSource({ path });
  if (!response.ok) {
    elements.settingsSourceMessage.textContent = response.error.message;
    notify(response.error.message, true);
    return;
  }
  elements.settingsSourcePath.value = "";
  elements.settingsSourceMessage.textContent = `已加载 ${response.value.source.name} · ${response.value.files} 个 Markdown 文件。`;
  await loadSources(response.value.source.id, revision);
  await loadSettings();
}

async function refreshSource(sourceId: string): Promise<void> {
  const response = await client.refresh({ source: sourceId });
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  if (state.selectedSource?.id === sourceId) await loadSources(sourceId);
  await loadStatus();
  await loadSettings();
  notify(`已刷新 ${sourceId} · ${response.value.files} 个 Markdown 文件`);
}

async function removeSettingsSource(sourceId: string): Promise<void> {
  const source = state.sources.find((candidate) => candidate.id === sourceId);
  if (!source) return;
  const discardsDraft = state.entry?.sourceId === sourceId && state.dirty;
  if (!window.confirm(`确认移除数据源“${source.name}”吗？\n这只会移除 Pwiki 索引，不会删除磁盘文件。${discardsDraft ? "\n同时会放弃当前未保存的草稿。" : ""}`)) return;
  const revision = navigationRevision;
  const response = await client.removeSource(sourceId);
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  if (state.selectedSource?.id === sourceId) {
    state.selectedSource = undefined;
    // If the user typed again while removal ran, retain the now-detached draft for copying.
    if (!state.dirty || revision === navigationRevision) {
      state.entry = null;
      state.draftContent = "";
      state.activeWindowId = undefined;
      state.dirty = false;
      state.viewMode = "preview";
    }
    navigationRevision++;
    resetFileState();
  }
  await loadSources();
  await loadSettings();
  notify(`已移除数据源 ${source.name}`);
}

function renderSettings(): void {
  const settings = state.settings;
  if (!settings) {
    elements.settingsRepositoryStats.innerHTML = `<div class="settings-loading">正在读取仓库信息…</div>`;
    elements.settingsSourceList.innerHTML = "";
    return;
  }
  const repository = settings.repository;
  elements.settingsStorageBadge.textContent = repository.storage === "local" ? "本地仓库" : repository.storage;
  elements.settingsRepositoryStats.innerHTML = [
    ["数据源", `${repository.sourceCount} 个`],
    ["Markdown", repository.fileCount.toLocaleString()],
    ["嵌入向量", repository.embeddings.toLocaleString()],
    ["已编译", repository.compiled.toLocaleString()],
  ].map(([label, value]) => `<div class="settings-stat"><span>${label}</span><strong>${value}</strong></div>`).join("");
  elements.settingsLastScan.textContent = repository.lastScan ? formatDate(repository.lastScan) : "尚未扫描";
  const queue = repository.backgroundVectors;
  elements.settingsVectorState.textContent = queue.running
    ? `运行中 · 队列 ${queue.queued}`
    : `空闲 · 完成 ${queue.completed} · 失败 ${queue.failed}`;
  elements.settingsSemanticBadge.textContent = repository.semantic ? "语义就绪" : "关键词模式";
  elements.settingsSemanticButton.textContent = repository.semantic ? "关闭语义服务" : "启用语义服务";
  elements.settingsSemanticButton.disabled = !settings.sourceManagement;
  elements.settingsModelRegisterForm
    .querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")
    .forEach((control) => { control.disabled = !settings.sourceManagement; });
  elements.settingsModelList.innerHTML = settings.models.map((model) => `
    <button class="model-option${model.id === settings.currentModelId ? " active" : ""}" type="button" data-model-id="${escapeHtml(model.id)}" ${settings.sourceManagement ? "" : "disabled"}>
      <span class="model-option-main"><strong>${escapeHtml(model.name)}</strong><small>${escapeHtml(model.id)} · ${model.dim}d · ${escapeHtml(model.pooling ?? "mean")} · ${escapeHtml(model.dtype ?? "legacy")}${model.local ? " · local" : ""}</small></span>
      <span class="model-option-check">${model.id === settings.currentModelId ? "当前" : "选择"}</span>
    </button>`).join("");
  elements.settingsModelMessage.textContent = `当前模型：${settings.currentModelId} · ${repository.modelDim} 维`;
  elements.settingsLlmBase.textContent = settings.llm.apiBase || "未配置";
  elements.settingsLlmModel.textContent = settings.llm.model || "未配置";
  elements.settingsLlmKey.textContent = settings.llm.hasKey ? "已配置（不显示）" : "未配置";
  elements.settingsLlmBadge.textContent = settings.llm.hasKey ? "已连接配置" : "未配置";
  renderRerankerControl();
  elements.settingsSourceCount.textContent = `${settings.sources.length} 个`;
  elements.settingsSourcePath.disabled = !settings.sourceManagement;
  elements.settingsSourceForm.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled = !settings.sourceManagement;
  elements.settingsSourceMessage.textContent = settings.sourceManagement ? "路径只在本地服务端使用，页面不会回显物理路径。" : "当前服务实例已关闭数据源管理。";
  elements.settingsSourceList.innerHTML = settings.sources.length
    ? settings.sources.map((source) => `<div class="settings-source-row">
        <button class="settings-source-select${source.id === state.selectedSource?.id ? " active" : ""}" type="button" data-settings-source="select" data-source-id="${escapeHtml(source.id)}">
          <span><strong>${escapeHtml(source.name)}</strong><small>${escapeHtml(source.id)}</small></span><em>${source.fileCount.toLocaleString()} 文件</em>
        </button>
        <button class="small-icon-button" type="button" title="刷新数据源" data-settings-source="refresh" data-source-id="${escapeHtml(source.id)}">↻</button>
        <button class="small-icon-button source-remove-button" type="button" title="移除数据源" data-settings-source="remove" data-source-id="${escapeHtml(source.id)}" ${settings.sourceManagement ? "" : "disabled"}>×</button>
      </div>`).join("")
    : `<div class="settings-empty">还没有加载 Markdown 数据源。</div>`;
}

function setViewMode(mode: ViewMode): void {
  if (mode !== "preview" && !repositoryWritable) return;
  if (mode !== "preview" && !state.entry) {
    notify("请先打开一篇 Markdown 文件。", true);
    return;
  }
  state.viewMode = mode;
  renderWorkspace();
  if (mode === "live") window.setTimeout(() => elements.liveEntryEditor.focus(), 0);
  if (mode === "source") window.setTimeout(() => elements.entryEditor.focus(), 0);
}

const pendingEntrySaves = new WeakSet<ApiEntry>();
let pendingEntryManagement = false;

function hasEntrySource(entry: ApiEntry): boolean {
  if (entry.sourceId === state.selectedSource?.id) return true;
  notify("当前数据源与打开的原文不一致，未执行写入。请先复制草稿，再重新打开原文。", true);
  return false;
}

function canManageEntry(entry: ApiEntry): boolean {
  if (!hasEntrySource(entry)) return false;
  if (pendingEntryManagement || pendingEntrySaves.has(entry)) {
    notify("文件操作还没完成，请稍后再试。", true);
    return false;
  }
  if (state.dirty || !entry.contentHash) {
    notify("请先保存并核对当前文档；不会丢弃未保存的草稿。", true);
    return false;
  }
  return true;
}

async function runEntryManagement<T>(work: () => Promise<T>): Promise<T> {
  pendingEntryManagement = true;
  const editors = [elements.entryEditor, elements.liveEntryEditor];
  const previous = editors.map(editor => editor.readOnly);
  editors.forEach(editor => { editor.readOnly = true; });
  try { return await work(); }
  finally {
    editors.forEach((editor, index) => { editor.readOnly = previous[index]; });
    pendingEntryManagement = false;
  }
}

function notifyEntryManagementFailure(error: { code: string; message: string }): void {
  notify(error.code === "ENTRY_CHANGED" ? "文件已变更、移动或删除，未执行操作。请重新打开原文核对。" : error.message, true);
}

async function saveEntry(): Promise<void> {
  if (!repositoryWritable) return;
  const entry = state.entry;
  if (!entry || !hasEntrySource(entry) || pendingEntryManagement || pendingEntrySaves.has(entry)) return;
  if (entry.truncated || !entry.contentHash) {
    notify("当前只读到了部分内容或缺少版本标记。不能覆盖保存。", true);
    return;
  }
  const content = currentDraftContent();
  pendingEntrySaves.add(entry);
  const response = await client.modifyEntry({
    source: entry.sourceId,
    relPath: entry.relPath,
    content,
    expectedContentHash: entry.contentHash,
  }).finally(() => pendingEntrySaves.delete(entry));
  if (!response.ok) {
    notify(response.error.code === "ENTRY_CHANGED"
      ? "文件已变更、移动或删除。未覆盖原文，当前草稿保留；请先复制草稿，再核对最新原文。"
      : response.error.message, true);
    return;
  }
  if (state.entry !== entry || state.selectedSource?.id !== entry.sourceId) return;
  // Keystrokes that landed while the save was in flight are not part of that write.
  const newerDraft = currentDraftContent();
  state.entry = response.value;
  state.dirty = newerDraft !== content;
  state.draftContent = state.dirty ? newerDraft : response.value.content;
  if (!state.dirty) state.viewMode = "preview";
  await refreshAfterMutation();
  renderWorkspace();
  notify("已保存 Markdown，关键词索引已更新，语义索引按变更 chunk 维护。" );
}

async function renameEntry(): Promise<void> {
  const entry = state.entry;
  const title = valueFromInput("rename-title");
  if (!entry || !title || !canManageEntry(entry)) return;
  const response = await runEntryManagement(() => client.renameEntry({
    source: entry.sourceId, relPath: entry.relPath, title, expectedContentHash: entry.contentHash,
  }));
  if (!response.ok) {
    notifyEntryManagementFailure(response.error);
    return;
  }
  if (state.entry !== entry) { await refreshAfterMutation(); return; }
  updateWindowPath(state.activeWindowId, response.value);
  state.entry = response.value;
  state.draftContent = response.value.content;
  state.dirty = false;
  await refreshAfterMutation();
  renderWorkspace();
  notify("文件标题已更新。" );
}

async function moveEntry(): Promise<void> {
  const entry = state.entry;
  const newRelPath = valueFromInput("move-path");
  if (!entry || !newRelPath || !canManageEntry(entry)) return;
  const response = await runEntryManagement(() => client.moveEntry({
    source: entry.sourceId, relPath: entry.relPath, newRelPath, expectedContentHash: entry.contentHash,
  }));
  if (!response.ok) {
    notifyEntryManagementFailure(response.error);
    return;
  }
  if (state.entry !== entry) { await refreshAfterMutation(); return; }
  updateWindowPath(state.activeWindowId, response.value);
  state.entry = response.value;
  state.draftContent = response.value.content;
  state.dirty = false;
  state.currentFolder = parentPath(response.value.relPath);
  expandFolderState(state.currentFolder);
  await refreshAfterMutation();
  await loadFolderPath(state.currentFolder);
  renderWorkspace();
  notify(`文件已移动到 ${response.value.relPath}`);
}

async function deleteEntry(): Promise<void> {
  const entry = state.entry;
  if (!entry || !canManageEntry(entry)) return;
  if (!window.confirm(`确认删除“${entry.relPath}”吗？\n这会删除磁盘上的 Markdown 文件。`)) return;
  const response = await runEntryManagement(() => client.deleteEntry({
    source: entry.sourceId, relPath: entry.relPath, expectedContentHash: entry.contentHash,
  }));
  if (!response.ok) {
    notifyEntryManagementFailure(response.error);
    return;
  }
  removeWindow(windowKey(entry.sourceId, entry.relPath));
  if (state.entry !== entry) { await refreshAfterMutation(); renderWorkspace(); return; }
  state.currentFolder = parentPath(entry.relPath);
  state.entry = null;
  state.draftContent = "";
  state.viewMode = "preview";
  state.dirty = false;
  await refreshAfterMutation();
  await loadFolderPath(state.currentFolder);
  renderWorkspace();
  notify(`已删除 ${entry.relPath}`);
}

async function refreshWorkspace(): Promise<void> {
  const source = state.selectedSource;
  const response = await client.refresh(source ? { source: source.id } : {});
  if (!response.ok) {
    notify(response.error.message, true);
    return;
  }
  await loadStatus();
  await refreshAfterMutation();
  notify(`索引已刷新 · ${response.value.files} 个 Markdown 文件`);
}

async function refreshAfterMutation(): Promise<void> {
  await refreshSourceList();
  const paths = [...state.expandedFolders];
  state.folders.clear();
  await Promise.all(paths.map((path) => loadFolder(path, true)));
  if (!state.folders.has("")) await loadFolder("", true);
}

function resetFileState(): void {
  fileTreeRevision++;
  state.filterRequest++;
  state.folders.clear();
  state.loadingFolders.clear();
  state.expandedFolders.clear();
  state.expandedFolders.add("");
  state.currentFolder = "";
  state.filterResults = null;
  state.filterTotal = 0;
  state.filterLoading = false;
}

function expandFolderState(path: string): void {
  state.expandedFolders.add("");
  let prefix = "";
  for (const part of path.split("/").filter(Boolean)) {
    prefix = prefix ? `${prefix}/${part}` : part;
    state.expandedFolders.add(prefix);
  }
}

function renderWorkspace(): void {
  renderTabs();
  setSidebarMode(state.sidebarMode);
  applyWorkspaceLayout();
  renderSourcePicker();
  renderFileTree();
  renderBreadcrumb();
  renderDocumentActions();
  renderEntryView();
  renderRecentlyClosed();
  renderOutline();
  renderDetails();
  renderRerankerControl();
  if (state.windowManagerOpen) renderWindowManager();
  updateEditorCount();
}

function renderSourcePicker(): void {
  localConsole.setSources(state.sources);
  if (state.sources.length === 0) {
    elements.sourceSelect.innerHTML = `<option value="">未加载知识库</option>`;
    elements.sourceSelect.disabled = true;
    elements.sourcePopoverName.textContent = "未加载";
    elements.sourcePopoverMeta.textContent = "从设置页添加或移除 Markdown 数据源。";
    renderBrand();
    return;
  }
  elements.sourceSelect.disabled = false;
  const selected = state.sources.find((source) => source.id === state.selectedSource?.id);
  elements.sourceSelect.innerHTML = (selected ? "" : '<option value="">请选择数据源</option>') +
    state.sources.map((source) => `<option value="${escapeHtml(source.id)}">${escapeHtml(source.name)} · ${source.fileCount}</option>`).join("");
  elements.sourceSelect.value = selected?.id ?? "";
  if (!selected) {
    elements.sourcePopoverName.textContent = "未选择";
    elements.sourcePopoverMeta.textContent = "选择数据源以查看 Markdown 文件。";
    renderBrand();
    return;
  }
  elements.sourcePopoverName.textContent = selected.name;
  elements.sourcePopoverMeta.textContent = `${selected.fileCount.toLocaleString()} 个 Markdown 文件 · ${selected.id}`;
  renderBrand(selected);
}

function renderBrand(source = state.selectedSource): void {
  const repositoryName = source?.name?.trim() || "知识库";
  elements.brandRepositoryName.textContent = repositoryName;
  elements.brandProductName.textContent = "pwiki";
  document.title = `${repositoryName} · pwiki`;
}

function renderFileTree(): void {
  const source = state.selectedSource;
  const rootItems = state.folders.get("") ?? [];
  elements.treeCount.textContent = source ? String(source.fileCount) : "0";
  if (!source) {
    elements.fileTree.innerHTML = `<div class="tree-empty"><span class="empty-tree-icon">＋</span><strong>还没有知识库</strong><span>加载一个本地 Markdown 目录开始。</span><button class="secondary-button" data-tree-load="true" type="button">加载目录</button></div>`;
    elements.fileTree.querySelector("[data-tree-load]")?.addEventListener("click", () => openSourceDialog());
    return;
  }
  if (state.loadingFolders.has("") && rootItems.length === 0) {
    elements.fileTree.innerHTML = `<div class="tree-loading"><span class="loading-spinner"></span>正在读取文件树…</div>`;
    return;
  }
  if (state.filter) {
    if (state.filterLoading) {
      elements.fileTree.innerHTML = `<div class="tree-loading"><span class="loading-spinner"></span>正在搜索整个知识库…</div>`;
      return;
    }
    const matches = state.filterResults ?? [];
    elements.treeCount.textContent = String(state.filterTotal);
    elements.fileTree.innerHTML = matches.length
      ? `<div class="tree-filter-label">匹配 ${state.filterTotal} 个文件 · 显示前 ${matches.length} 个</div>${matches.map((file) => renderFileRow(file, 0, true)).join("")}`
      : `<div class="tree-empty compact-tree-empty">没有匹配“${escapeHtml(state.filter)}”的文件</div>`;
    bindFileTreeActions();
    return;
  }
  elements.fileTree.innerHTML = rootItems.length
    ? renderTreeItems(rootItems, 0)
    : `<div class="tree-empty compact-tree-empty">当前知识库还没有 Markdown 文件</div>`;
  bindFileTreeActions();
}

function renderTreeItems(items: ApiFile[], depth: number): string {
  return items.map((file) => {
    if (file.kind === "directory") {
      const expanded = state.expandedFolders.has(file.relPath);
      const children = expanded ? state.folders.get(file.relPath) : undefined;
      return `<div class="tree-branch" role="treeitem" aria-expanded="${expanded}" data-depth="${depth}">
        <button class="tree-row folder-row" type="button" data-folder-path="${escapeHtml(file.relPath)}" style="--depth:${depth}">
          <span class="tree-caret">${expanded ? "⌄" : "›"}</span><span class="tree-icon folder-icon">${expanded ? "▾" : "▸"}</span><span class="tree-label">${escapeHtml(file.name)}</span>
        </button>
        ${expanded ? `<div class="tree-children">${children?.length ? renderTreeItems(children, depth + 1) : (state.loadingFolders.has(file.relPath) ? `<div class="tree-loading nested"><span class="loading-spinner"></span>读取中…</div>` : `<div class="tree-empty nested-empty">空目录</div>`)}</div>` : ""}
      </div>`;
    }
    return renderFileRow(file, depth);
  }).join("");
}

function renderFileRow(file: ApiFile, depth: number, showPath = false): string {
  const active = state.entry?.relPath === file.relPath && state.entry.sourceId === file.sourceId;
  const label = file.title || file.name.replace(/\.md$/i, "");
  return `<button class="tree-row file-row${active ? " active" : ""}" type="button" data-file-path="${escapeHtml(file.relPath)}" style="--depth:${depth}">
    <span class="tree-caret"></span><span class="tree-icon file-icon">·</span><span class="tree-label">${escapeHtml(label)}${showPath ? `<small class="tree-match-path">${escapeHtml(file.relPath)}</small>` : ""}</span><span class="tree-extension">md</span>
  </button>`;
}

function bindFileTreeActions(): void {
  elements.fileTree.querySelectorAll<HTMLButtonElement>("[data-folder-path]").forEach((button) => {
    button.addEventListener("click", () => { void toggleFolder(button.dataset.folderPath ?? ""); });
  });
  elements.fileTree.querySelectorAll<HTMLButtonElement>("[data-file-path]").forEach((button) => {
    button.addEventListener("click", () => { void openEntry(button.dataset.filePath ?? ""); });
  });
}

function allLoadedFiles(): ApiFile[] {
  const files = new Map<string, ApiFile>();
  for (const items of state.folders.values()) {
    for (const file of items) if (file.kind === "file") files.set(file.relPath, file);
  }
  return [...files.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function renderBreadcrumb(): void {
  const source = state.selectedSource;
  if (!source) {
    elements.breadcrumb.innerHTML = `<span class="muted">选择左侧 Markdown 文件</span>`;
    return;
  }
  const location = state.entry ? state.entry.relPath : state.currentFolder || "根目录";
  elements.breadcrumb.innerHTML = `<span class="crumb-source">${escapeHtml(source.name)}</span><span class="crumb-divider">/</span><span>${escapeHtml(location)}</span>`;
}

function renderDocumentActions(): void {
  for (const button of [elements.newNoteButton, elements.emptyNewButton, elements.liveModeButton,
    elements.sourceModeButton, elements.documentMoreButton]) button.classList.toggle("hidden", !repositoryWritable);
  for (const button of [elements.emptySourceButton, elements.loadSourceButton]) button.classList.toggle("hidden", !sourcesManageable);
  elements.previewModeButton.classList.toggle("active", state.viewMode === "preview");
  elements.liveModeButton.classList.toggle("active", state.viewMode === "live");
  elements.sourceModeButton.classList.toggle("active", state.viewMode === "source");
  elements.saveEntryButton.classList.toggle("hidden", !repositoryWritable || !state.entry || (!state.dirty && state.viewMode === "preview"));
}

function renderEntryView(): void {
  const entry = state.entry;
  const showPreview = Boolean(entry) && state.viewMode === "preview";
  const showLiveEditor = Boolean(entry) && state.viewMode === "live";
  const showSourceEditor = Boolean(entry) && state.viewMode === "source";
  elements.emptyState.classList.toggle("hidden", Boolean(entry));
  elements.entryView.classList.toggle("hidden", !showPreview);
  elements.liveEditorView.classList.toggle("hidden", !showLiveEditor);
  elements.editorView.classList.toggle("hidden", !showSourceEditor);
  if (!entry) {
    return;
  }
  const content = currentDraftContent();
  elements.entryPath.textContent = `${state.selectedSource?.name ?? entry.sourceId} / ${entry.relPath}`;
  elements.entryTitle.textContent = entry.title;
  const tags = entry.tags.filter(Boolean);
  elements.entryTags.innerHTML = tags.length
    ? tags.map((tag) => `<span class="tag">#${escapeHtml(tag)}</span>`).join("")
    : `<span class="muted">无标签</span>`;
  elements.entryMeta.textContent = entry.truncated ? "内容已截断" : `${content.length.toLocaleString()} 字符`;
  elements.markdownView.innerHTML = renderMarkdown(content);
  elements.editorPath.textContent = `${state.selectedSource?.name ?? entry.sourceId} / ${entry.relPath}`;
  elements.liveEditorPath.textContent = `${state.selectedSource?.name ?? entry.sourceId} / ${entry.relPath}`;
  elements.entryEditor.value = content;
  elements.liveEntryEditor.value = content;
  elements.liveMarkdownView.innerHTML = renderMarkdown(content);
  for (const indicator of [elements.dirtyIndicator, elements.liveDirtyIndicator]) {
    indicator.textContent = state.dirty ? "未保存" : "已加载";
    indicator.classList.toggle("dirty", state.dirty);
  }
}

function renderOutline(): void {
  const headings = state.entry ? extractHeadings(currentDraftContent()) : [];
  elements.outlineList.innerHTML = headings.map((heading) => `<button class="outline-item level-${heading.level}" type="button" data-heading-id="${escapeHtml(heading.id)}"><span>${escapeHtml(heading.text)}</span><small>${heading.line}</small></button>`).join("");
  elements.outlineEmpty.classList.toggle("hidden", headings.length > 0);
  elements.outlineList.classList.toggle("hidden", headings.length === 0);
  elements.outlineList.querySelectorAll<HTMLButtonElement>("[data-heading-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const container = state.viewMode === "live" ? elements.liveMarkdownView : elements.markdownView;
      const target = document.getElementById(button.dataset.headingId ?? "");
      if (target && container.contains(target)) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

function renderDetails(): void {
  const entry = state.entry;
  const source = state.selectedSource;
  if (!repositoryWritable || !entry || !source || !state.detailsOpen) {
    elements.detailsCard.classList.add("hidden");
    if (!entry || !source) elements.detailsCard.innerHTML = "";
    return;
  }
  elements.detailsCard.classList.remove("hidden");
  elements.detailsCard.innerHTML = `<div class="details-heading"><span class="panel-eyebrow">File actions</span><strong>文件属性</strong></div>
    <div class="details-source"><span>知识库</span><strong>${escapeHtml(source.name)}</strong></div>
    <form class="details-form" id="rename-form"><label>显示标题<input id="rename-title" value="${escapeHtml(entry.title)}" /></label><button class="secondary-button" type="submit">更新标题</button></form>
    <form class="details-form" id="move-form"><label>文件路径<input id="move-path" value="${escapeHtml(entry.relPath)}" spellcheck="false" /></label><button class="secondary-button" type="submit">移动文件</button></form>
    <div class="details-tags"><span>标签</span><div class="tag-row">${entry.tags.filter(Boolean).length ? entry.tags.filter(Boolean).map((tag) => `<span class="tag">#${escapeHtml(tag)}</span>`).join("") : `<em>暂无标签</em>`}</div></div>
    <button class="danger-button delete-button" id="delete-entry-button" type="button">删除 Markdown 文件</button>`;
  elements.detailsCard.querySelector("#rename-form")?.addEventListener("submit", (event) => { event.preventDefault(); void renameEntry(); });
  elements.detailsCard.querySelector("#move-form")?.addEventListener("submit", (event) => { event.preventDefault(); void moveEntry(); });
  elements.detailsCard.querySelector("#delete-entry-button")?.addEventListener("click", () => { void deleteEntry(); });
}

function renderThemeOptions(): void {
  const current = document.documentElement.dataset.theme as ThemeId | undefined;
  elements.themeOptions.innerHTML = themes.map((theme) => `<button class="theme-option${theme.id === current ? " active" : ""}" type="button" data-theme-id="${theme.id}">
    <span class="theme-swatch" style="--swatch:${theme.swatch}"></span><span><strong>${theme.label}</strong><small>${theme.description}</small></span><span class="theme-check">✓</span>
  </button>`).join("");
  elements.themeOptions.querySelectorAll<HTMLButtonElement>("[data-theme-id]").forEach((button) => {
    button.addEventListener("click", () => {
      applyTheme(button.dataset.themeId as ThemeId);
      elements.themePopover.classList.add("hidden");
    });
  });
}

function applyTheme(theme: ThemeId): void {
  if (!themes.some((option) => option.id === theme)) return;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("pwiki-theme", theme);
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColor) themeColor.content = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
  renderThemeOptions();
}

function applyStoredTheme(): void {
  const stored = localStorage.getItem("pwiki-theme") as ThemeId | null;
  applyTheme(themes.some((theme) => theme.id === stored) ? stored! : "midnight");
}

function setConnectionState(ready: boolean, label: string): void {
  elements.statusPill.classList.toggle("ready", ready);
  elements.statusPill.classList.toggle("error", !ready);
  const text = elements.statusPill.querySelector("span:last-child");
  if (text) text.textContent = label;
}

function currentDraftContent(): string {
  return state.entry ? state.draftContent : "";
}

function handleDraftInput(content: string): void {
  if (!state.entry) return;
  navigationRevision++;
  state.draftContent = content;
  state.dirty = content !== state.entry.content;
  for (const indicator of [elements.dirtyIndicator, elements.liveDirtyIndicator]) {
    indicator.textContent = state.dirty ? "未保存" : "已加载";
    indicator.classList.toggle("dirty", state.dirty);
  }
  updateEditorCount();
  renderLivePreview();
  renderOutline();
  renderDocumentActions();
}

function renderLivePreview(): void {
  elements.liveMarkdownView.innerHTML = renderMarkdown(currentDraftContent());
}

function updateEditorCount(): void {
  const count = currentDraftContent().length.toLocaleString();
  elements.editorCount.textContent = `${count} 字符`;
  elements.liveEditorCount.textContent = `${count} 字符`;
}

function updateEditorCountIfVisible(): void {
  if (state.viewMode !== "preview") updateEditorCount();
}

function notify(message: string, error = false): void {
  elements.toast.textContent = message;
  elements.toast.classList.toggle("error", error);
  elements.toast.classList.add("show");
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => elements.toast.classList.remove("show"), 3400);
}

function valueFromInput(id: string): string {
  return (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? "";
}

function parentPath(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

function titleFromPath(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  return name.replace(/\.md$/i, "") || "未命名笔记";
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }).format(date);
}

function formatScore(score: number): string {
  return Number.isFinite(score) ? score.toFixed(2) : "—";
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return element?.tagName === "INPUT" || element?.tagName === "TEXTAREA" || element?.tagName === "SELECT";
}

function extractHeadings(value: string): HeadingItem[] {
  const headings: HeadingItem[] = [];
  const lines = stripFrontmatter(value).replace(/\r\n/g, "\n").split("\n");
  let headingIndex = 0;
  lines.forEach((line, index) => {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) return;
    headingIndex++;
    const text = match[2].trim();
    headings.push({ id: headingId(text, headingIndex), level: match[1].length, text, line: index + 1 });
  });
  return headings;
}

function headingId(text: string, index: number): string {
  const slug = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return `heading-${index}-${slug || "section"}`;
}

function renderMarkdown(value: string): string {
  const lines = stripFrontmatter(value).replace(/\r\n/g, "\n").split("\n");
  const output: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let headingIndex = 0;

  const closeList = () => {
    if (listType) output.push(`</${listType}>`);
    listType = null;
  };

  lines.forEach((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (inCode) {
        output.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        codeLines = [];
      }
      inCode = !inCode;
      return;
    }
    if (inCode) {
      codeLines.push(line);
      return;
    }
    if (!trimmed) {
      closeList();
      return;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      closeList();
      headingIndex++;
      const text = heading[2].trim();
      const level = heading[1].length;
      output.push(`<h${level} id="${headingId(text, headingIndex)}">${inlineMarkdown(text)}</h${level}>`);
      return;
    }
    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (unordered || ordered) {
      const nextList: "ul" | "ol" = unordered ? "ul" : "ol";
      if (listType !== nextList) {
        closeList();
        output.push(`<${nextList}>`);
        listType = nextList;
      }
      const item = (unordered ?? ordered)?.[1] ?? "";
      output.push(`<li>${inlineMarkdown(item)}</li>`);
      return;
    }
    closeList();
    if (/^\s*>\s?/.test(line)) {
      output.push(`<blockquote>${inlineMarkdown(line.replace(/^\s*>\s?/, ""))}</blockquote>`);
      return;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      output.push("<hr>");
      return;
    }
    output.push(`<p>${inlineMarkdown(line)}</p>`);
  });

  closeList();
  if (inCode) output.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  return output.join("");
}

function inlineMarkdown(value: string): string {
  const escaped = escapeHtml(value);
  const code: string[] = [];
  let result = escaped.replace(/`([^`]+)`/g, (_, content: string) => {
    const marker = `\u0000CODE${code.length}\u0000`;
    code.push(`<code>${content}</code>`);
    return marker;
  });
  result = result.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  result = result.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  result = result.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return result.replace(/\u0000CODE(\d+)\u0000/g, (_, index: string) => code[Number(index)] ?? "");
}

function stripFrontmatter(value: string): string {
  return value.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, "");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>\'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character] ?? character);
}

void boot().catch((error) => {
  setConnectionState(false, "连接失败");
  notify(error instanceof Error ? error.message : "页面初始化失败", true);
});
