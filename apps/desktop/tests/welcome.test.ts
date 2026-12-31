import type {
  GitHubDevicePoll, GitHubPull, GitHubPullCatalog, GitHubPullUpdate, GitHubReview,
} from "../src/lib/github.js";
import type { GitFetchSettings } from "../src/lib/project-fetch.js";
import type { CommitHistoryPage, WorktreePatch } from "../src/lib/revisions.js";
import type { DownloadEvent } from "@tauri-apps/plugin-updater";
import { Channel, invoke } from "@tauri-apps/api/core";
import { flushSync, mount, tick, unmount } from "svelte";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { parseReviewPatch } from "../src/lib/patch.js";
import { ssr } from "../src/routes/+layout.js";
import Page from "../src/routes/+page.svelte";
import tauriConfig from "../src-tauri/tauri.conf.json" with { type: "json" };

it("renders on the client for Tauri's static frontend", () => {
  expect(ssr).toBe(false);
});

it("keeps the target diff for a symlink with an image extension", () => {
  const result = parseReviewPatch({
    status      : "M",
    path        : "current.png",
    previousPath: null,
    patch       : [
      "diff --git a/current.png b/current.png",
      "index 1234567..89abcde 120000",
      "--- a/current.png",
      "+++ b/current.png",
      "@@ -1 +1 @@",
      "-old.png",
      "+new.png",
      "",
    ].join("\n"),
  });
  expect(result).toMatchObject({
    binary : false,
    removed: 1,
    added  : 1,
    item   : { type: "diff" },
  });
});

const closeResource = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  Resource: class MockResource {

    public constructor(private readonly id: number) {}

    public async close(): Promise<void> {
      closeResource(this.id);
    }

  },
  invoke : vi.fn(),
  Channel: class MockChannel {

    public constructor(onmessage: (message: null) => void) {
      Object.defineProperty(this, "onmessage", { value: onmessage });
    }

  },
}));
const windowControls = vi.hoisted(() => ({
  minimize        : vi.fn(),
  toggleMaximize  : vi.fn(),
  close           : vi.fn(),
  isMaximized     : vi.fn().mockResolvedValue(false),
  onCloseRequested: vi.fn<(handler: () => Promise<void>) => Promise<() => void>>().mockResolvedValue(vi.fn()),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => windowControls }));
const checkUpdate = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-updater", () => ({ check: checkUpdate }));

const revisionCommands = vi.fn();
const projectIcons = vi.fn();
const githubProjectIdOffset = 100;
const githubCommands = vi.fn();
const fixtureCategories = new Map<unknown, string>([["after.txt", "Tests"], ["pnpm-lock.yaml", "Generated"]]);
const layoutCommands = vi.fn();
let defaultDiffLayout = "unified";
let fileSidebarLayout = "hierarchy";
let pendingCategorization = Promise.resolve(null);
const comparisonStatus = vi.fn();
const diffContext = vi.fn();
const worktreeStatus = vi.fn();
const worktreeWatchCommands = vi.fn();
let loadWorktreePatches = false;
let updatesEnabled = false;
let checkoutHomePrefix: string | null;
const gitFetchSettings = vi.fn();
const reviewSessionWrites = vi.fn();
const defaultViewportHeight = 700;
let viewportHeight = defaultViewportHeight;
let sidebarViewportHeight = defaultViewportHeight;
beforeEach(() => {
  globalThis.localStorage.clear();
  githubCommands.mockReset().mockResolvedValue(null);
  windowControls.onCloseRequested.mockClear();
  reviewSessionWrites.mockReset().mockResolvedValue(null);
  const storedReviews = new Map<number, unknown>();
  let lastReviewProject: number | null = null;

  // Happy DOM does not lay out the scroll viewport.
  const width = 900;
  const sidebarWidth = 272;
  const rowMargin = 8;
  const sidebarRowWidth = 256;
  viewportHeight = defaultViewportHeight;
  sidebarViewportHeight = defaultViewportHeight;
  const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  measure.mockImplementation(function measureViewport(this: HTMLElement) {
    if (this.classList.contains("file-stream")) return new DOMRect(0, 0, width, viewportHeight);
    const fileTreeViewport = this.hasAttribute("data-file-tree-virtualized-scroll");
    if (fileTreeViewport) return new DOMRect(0, 0, sidebarWidth, sidebarViewportHeight);

    if (this.matches("button[role=treeitem]")) {
      const rowHeight = 32;
      const index = [...this.parentElement?.children ?? []].indexOf(this);
      return new DOMRect(rowMargin, Math.max(index, 0) * rowHeight, sidebarRowWidth, rowHeight);
    }
    return new DOMRect();
  });
  onTestFinished(() => measure.mockRestore());

  vi.mocked(invoke).mockClear();
  revisionCommands.mockReset();
  projectIcons.mockReset().mockResolvedValue({
    files : [],
    choice: null,
  });
  layoutCommands.mockReset().mockResolvedValue(null);
  defaultDiffLayout = "unified";
  fileSidebarLayout = "hierarchy";
  pendingCategorization = Promise.resolve(null);
  comparisonStatus.mockReset().mockResolvedValue("current");
  diffContext.mockReset().mockResolvedValue(null);
  worktreeStatus.mockReset().mockResolvedValue(false);
  worktreeWatchCommands.mockReset().mockResolvedValue(null);
  const retention = new Map<unknown, number>([[null, 7]]);
  const settingProjects = new Map<unknown, number>();
  let theme = "system";
  let fetchSettings: GitFetchSettings = {
    globalSeconds : 0,
    projectSeconds: {},
  };
  loadWorktreePatches = false;
  updatesEnabled = false;
  checkUpdate.mockReset();
  checkoutHomePrefix = null;
  gitFetchSettings.mockReset().mockResolvedValue({
    globalSeconds : 0,
    projectSeconds: {},
  });
  vi.mocked(invoke).mockImplementation(async (command, parameters) => {
    const iconCommands = ["project_icons", "save_project_icon", "choose_project_icon"];
    if (iconCommands.includes(command)) return projectIcons(command, parameters);
    if (command === "github_add_project") {
      await githubCommands(command, parameters);
      const repository: unknown = parameters && "repository" in parameters ? parameters.repository : null;
      const accountId: unknown = parameters && "accountId" in parameters ? parameters.accountId : null;
      if (!repository || typeof repository !== "object") throw new Error("Missing GitHub repository");
      if (!("id" in repository) || typeof repository.id !== "number") throw new Error("Missing repository ID");
      if (!("fullName" in repository) || typeof repository.fullName !== "string") throw new Error("Missing name");
      const isPublic = "public" in repository && repository.public === true;
      if (!isPublic && typeof accountId !== "number") throw new TypeError("Missing GitHub account ID");
      return {
        id              : repository.id + githubProjectIdOffset,
        name            : repository.fullName.split("/").at(-1),
        githubRepository: {
          ...!isPublic && { accountId },
          id      : repository.id,
          fullName: repository.fullName,
        },
        mainCheckout : null,
        worktrees    : [],
        worktreeError: null,
        pinPosition  : null,
      };
    }
    if (command.startsWith("github_")) return githubCommands(command, parameters);
    if (command === "load_markdown_image" && parameters && "url" in parameters
      && String(parameters.url).startsWith("https://avatars.githubusercontent.com/")) return "data:image/png;base64,AAAA";
    if (command === "desktop_updates_enabled") return updatesEnabled;
    if (command === "restart_after_update" || command === "show_after_failed_update") return null;
    if (command === "checkout_home_prefix") return checkoutHomePrefix;
    if (command === "read_review_sessions") {
      return {
        lastProjectId: lastReviewProject,
        sessions     : Object.fromEntries(storedReviews),
      };
    }
    if (command === "remember_review_project") {
      if (!parameters || !("projectId" in parameters)) throw new Error("Missing review project ID");

      lastReviewProject = Number(parameters.projectId);
      return null;
    }
    if (command === "save_review_session") {
      if (!parameters || !("projectId" in parameters)) throw new Error("Missing review project ID");
      if (!("session" in parameters)) throw new Error("Missing review session");

      await reviewSessionWrites(parameters);
      storedReviews.set(Number(parameters.projectId), parameters.session);
      return null;
    }
    if (command === "list_projects") {
      const loaded = await revisionCommands(command, parameters);
      const registered = Array.isArray(loaded) ? loaded : [];
      for (const project of registered) settingProjects.set(project.mainCheckout, project.id);
      return loaded;
    }
    if (command === "read_git_fetch_settings" || command === "save_git_fetch_interval") {
      fetchSettings = await gitFetchSettings(command, parameters);
      return fetchSettings;
    }
    if (command === "save_theme") {
      if (parameters && "theme" in parameters) theme = String(parameters.theme);
      return null;
    }

    if (command === "read_review_layout" || command === "set_review_layout") return layoutCommands(command, parameters);

    if (command === "save_default_diff_layout") {
      if (parameters && "layout" in parameters) defaultDiffLayout = String(parameters.layout);
      return null;
    }
    if (command === "save_file_sidebar_layout") {
      if (parameters && "layout" in parameters) fileSidebarLayout = String(parameters.layout);
      return null;
    }
    if (command === "read_diff_context") return diffContext(parameters);
    if (command === "read_file_details") {
      const source = parameters && "source" in parameters ? parameters.source : null;
      if (source && typeof source === "object" && "path" in source) {
        if (source.path === "mode.png" || source.path === "photo.png") {
          const image = {
            path    : source.path,
            format  : "PNG",
            byteSize: 48,
            preview : "data:image/png;base64,iVBORw0KGgo=",
          };
          return {
            before: image,
            after : source.path === "photo.png"
              ? {
                  ...image,
                  byteSize: 120,
                }
              : image,
          };
        }
        if (source.path === "report.pdf") {
          return {
            before: null,
            after : { byteSize: 1432 },
          };
        }
        if (source.path === "archive.dat") {
          return {
            before: { byteSize: 440 },
            after : { byteSize: 120 },
          };
        }
      }
      return {
        before: null,
        after : null,
      };
    }

    if (command === "open_worktree_review" && !loadWorktreePatches) return [];
    if (command === "leave_comparison_review") return null;
    if (command === "comparison_update") return comparisonStatus(parameters);
    if (command === "worktree_update") return worktreeStatus(parameters);
    const watchesHead = command === "watch_worktree" || command === "refresh_worktree_head";
    if (watchesHead) return worktreeWatchCommands(command, parameters);
    if (command === "save_review_retention") {
      const mainCheckout = parameters && "mainCheckout" in parameters ? parameters.mainCheckout : null;
      const days = parameters && "days" in parameters ? parameters.days : null;
      if (typeof days === "number") retention.set(mainCheckout, days);
      else retention.delete(mainCheckout);
      const overrideDays = retention.get(mainCheckout) ?? null;
      return {
        days: overrideDays ?? retention.get(null),
        overrideDays,
      };
    }
    if (command !== "read_category_settings") return revisionCommands(command, parameters);

    const filePaths = parameters && "paths" in parameters ? parameters.paths : null;
    const paths: unknown[] = Array.isArray(filePaths) ? filePaths : [];
    if (paths.includes("pnpm-lock.yaml")) await pendingCategorization;
    const checkout = parameters && "mainCheckout" in parameters ? parameters.mainCheckout : null;
    const settingsProject = settingProjects.get(checkout);
    const fetchOverride = typeof settingsProject === "number" ? fetchSettings.projectSeconds[settingsProject] : null;
    const global = {
      path                   : "/home/demo/.diffest/settings.json",
      version                : "missing",
      error                  : null,
      custom                 : false,
      rules                  : [],
      reviewInactivityDays   : retention.get(null),
      gitFetchIntervalSeconds: fetchSettings.globalSeconds,
    };
    const project = {
      ...global,
      reviewInactivityDays   : retention.get(checkout) ?? null,
      gitFetchIntervalSeconds: fetchOverride ?? null,
    };
    return {
      global,
      theme,
      defaultDiffLayout,
      fileSidebarLayout,
      project   : checkout === null ? null : project,
      categories: paths.map(path => ({
        category   : fixtureCategories.get(path) ?? "Source",
        subcategory: path === "after.txt" ? "Unit" : null,
      })),
    };
  });
});

async function nextFrame(): Promise<number> {
  return new Promise((resolve) => {
    globalThis.requestAnimationFrame(resolve);
  });
}

function render(): HTMLDivElement {
  const target = document.createElement("div");
  document.body.append(target);
  const page = mount(Page, { target });
  onTestFinished(async () => {
    await unmount(page);
    target.remove();
  });
  flushSync();
  return target;
}

function element(target: ParentNode, selector: string): HTMLElement {
  const item = target.querySelector<HTMLElement>(selector);
  if (!item) throw new Error(`Missing ${ selector }`);

  return item;
}

function sidebarTree(target: HTMLElement): ShadowRoot | null {
  return target.querySelector("#changed-files file-tree-container")?.shadowRoot ?? null;
}

function sidebarRow(target: HTMLElement, selector: string): HTMLElement {
  const tree = sidebarTree(target);
  if (!tree) throw new Error("Missing Files tree");
  return element(tree, `[role=treeitem]${ selector }`);
}

it("restores the theme from settings after reopening Diffest", async () => {
  revisionCommands.mockResolvedValue([]);
  const target = document.createElement("div");
  document.body.append(target);
  const page = mount(Page, { target });
  onTestFinished(() => target.remove());

  async function themeChoices(container: HTMLElement): Promise<HTMLElement> {
    element(container, "#projects button[title=Settings]").click();
    flushSync();
    return vi.waitFor(() => element(container, "main[aria-label=Settings] [role=group][aria-label=Theme]"));
  }

  try {
    flushSync();
    const choices = await themeChoices(target);
    expect(element(choices, "[aria-pressed=true]").textContent).toBe("System");
    const dark = [...choices.querySelectorAll("button")].find(button => button.textContent === "Dark");
    expect(dark).toBeDefined();
    dark?.click();
    await vi.waitFor(() => expect(element(choices, "[aria-pressed=true]").textContent).toBe("Dark"));
    expect(invoke).toHaveBeenCalledWith("save_theme", {
      version: "missing",
      theme  : "dark",
    });
  } finally {
    await unmount(page);
  }

  const restarted = render();
  expect(element(await themeChoices(restarted), "[aria-pressed=true]").textContent).toBe("Dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
});

it("labels the docked Projects sidebar and keeps the app identity in its footer", () => {
  revisionCommands.mockResolvedValue([]);
  const target = render();
  const titleBar = element(target, "[aria-label='Window title bar']");
  const toggle = element(titleBar, "[aria-controls='projects']");
  const projects = element(target, "#projects");

  expect(toggle.nextElementSibling?.textContent).toBe("Projects");
  expect(element(projects, "footer h1").closest("button, a")).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  toggle.click();
  flushSync();
  expect(projects.inert).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(titleBar.contains(toggle)).toBe(true);
  expect(titleBar.textContent.trim()).toBe("");
  expect(titleBar.querySelector("[title=Settings]")).toBeNull();

  toggle.click();
  flushSync();
  expect(projects.inert).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.nextElementSibling?.textContent).toBe("Projects");
});

it("previews a collapsed sidebar and lets the reviewer dismiss or pin it", async () => {
  revisionCommands.mockResolvedValue([]);
  const target = render();
  const toggle = element(target, "button[aria-controls=projects]");
  const projects = element(target, "#projects");
  toggle.click();
  flushSync();
  const peek = async (): Promise<void> => {
    toggle.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    await vi.waitFor(() => expect(projects.inert).toBe(false));
    expect(toggle.getAttribute("aria-label")).toBe("Pin Projects sidebar");
    expect(target.querySelector("[role=separator][aria-controls=projects]")).toBeNull();
  };

  await peek();
  globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  flushSync();
  expect(projects.inert).toBe(true);
  await peek();
  const identity = element(projects, "footer h1 img");
  identity.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  identity.click();
  projects.dispatchEvent(new PointerEvent("pointerleave"));
  await vi.waitFor(() => expect(projects.inert).toBe(true));
  expect(target.querySelector("main[aria-label=Settings]")).toBeNull();
  await peek();
  element(target, "button[aria-label='Keep projects open']").click();
  flushSync();
  expect(toggle.getAttribute("aria-label")).toBe("Collapse Projects sidebar");
  expect(projects.inert).toBe(false);
  expect(target.querySelector("[role=separator][aria-controls=projects]")).toBeTruthy();
});

it.each([{}, { metaKey: true }, { ctrlKey: true }])("opens Settings with comma and %o", async (modifier) => {
  revisionCommands.mockResolvedValue([]);
  const target = render();
  const toggle = element(target, "button[aria-controls=projects]");
  toggle.click();
  flushSync();
  globalThis.dispatchEvent(new KeyboardEvent("keydown", {
    key: ",",
    ...modifier,
  }));
  flushSync();
  const sheet = element(target, "main[aria-label=Settings]");
  expect(element(sheet, "h1").textContent).toBe("General");
  globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await vi.waitFor(() => expect(sheet.isConnected).toBe(false));
  expect(document.activeElement).toBe(toggle);
});

it("uses native traffic lights on macOS and delegates custom window buttons to Tauri", async () => {
  revisionCommands.mockResolvedValue([]);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  vi.stubGlobal("diffestWindowChrome", "macos");
  const macTitleBar = element(render(), "[aria-label='Window title bar']");
  expect(macTitleBar.querySelector("[aria-label='Close window']")).toBeNull();

  vi.stubGlobal("diffestWindowChrome", "gnome");
  const gnomeTitleBar = element(render(), "[aria-label='Window title bar']");
  expect(gnomeTitleBar.querySelector("[aria-label='Minimize window']")).toBeNull();
  expect(gnomeTitleBar.querySelector("[aria-label='Close window']")).not.toBeNull();

  vi.stubGlobal("diffestWindowChrome", "windows");
  const titleBar = element(render(), "[aria-label='Window title bar']");
  element(titleBar, "[aria-label='Minimize window']").click();
  element(titleBar, "[aria-label='Maximize window']").click();
  expect(windowControls.minimize).toHaveBeenCalledOnce();
  expect(windowControls.toggleMaximize).toHaveBeenCalledOnce();
  windowControls.isMaximized.mockResolvedValueOnce(true);
  globalThis.dispatchEvent(new Event("resize"));
  await vi.waitFor(() => expect(titleBar.querySelector("[aria-label='Restore window']")).not.toBeNull());

  vi.stubGlobal("diffestWindowChrome", "linux");
  const linuxTitleBar = element(render(), "[aria-label='Window title bar']");
  windowControls.close.mockRejectedValueOnce(new Error("Close failed"));
  element(linuxTitleBar, "[aria-label='Close window']").click();
  expect(windowControls.close).toHaveBeenCalledOnce();
  await vi.waitFor(() => {
    expect(element(linuxTitleBar, "[role='alert']").textContent).toBe("Could not change the window state.");
  });
});

function diffPanes(target: HTMLElement, selector = "pre"): Element[] {
  const files = target.matches("diffs-container") ? [target] : [...target.querySelectorAll("diffs-container")];
  return files.flatMap((file) => {
    const pane = file.shadowRoot?.querySelector(selector);
    return pane ? [pane] : [];
  });
}

function displayedPatch(target: HTMLElement, file?: string): string | null {
  const host = file ? target.querySelector<HTMLElement>(file) : target;
  const pane = host && diffPanes(host).at(0);
  if (!pane) return null;

  const lines = [...pane.querySelectorAll("[data-line]")];
  return lines.map(line => line.textContent).join("\n")
    .trimEnd();
}

function githubButton(target: ParentNode, label: string): HTMLButtonElement {
  const button = [...target.querySelectorAll("button")].find(item => item.textContent.trim() === label);
  if (!button) throw new Error(`Missing button ${ label }`);
  return button;
}

async function closeGitHubProject(target: HTMLElement): Promise<void> {
  element(target, "#project-actions-110").click();
  const menu = await vi.waitFor(() => element(target, "#project-actions-110-options:not([hidden])"));
  githubButton(menu, "Close project").click();
}

async function chooseAddProject(target: HTMLElement, value: string): Promise<void> {
  const trigger = await vi.waitFor(() => {
    const button = element(target, '#projects button[aria-label="Add Project"]');
    expect(button.getAttribute("aria-disabled")).toBe("false");
    return button;
  });
  trigger.click();
  const option = await vi.waitFor(() => element(target, `#add-project-options:not([hidden]) button[value='${ value }']`));
  option.click();
}

async function returnToReview(settings: HTMLElement): Promise<void> {
  githubButton(settings, "Return to review").click();
  await vi.waitFor(() => expect(settings.isConnected).toBe(false));
}

async function openSettingsSection(target: HTMLElement, section: "GitHub" | "About"): Promise<HTMLElement> {
  element(target, "#projects button[title=Settings]").click();
  const settings = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  githubButton(settings, section).click();
  await vi.waitFor(() => expect(element(settings, "h1").textContent).toBe(section));
  return settings;
}

const githubAccount = {
  id                 : 451,
  login              : "reviewer",
  privateRepositories: true,
};
const publicGithubAccount = {
  ...githubAccount,
  privateRepositories: false,
};
const githubRepository = {
  id      : 10,
  public  : false,
  fullName: "acme/widgets",
};
const publicGithubRepository = {
  ...githubRepository,
  public: true,
};
const otherGithubRepository = {
  id      : 11,
  public  : false,
  fullName: "acme/gadgets",
};
const githubPull = {
  number: 42,
  title : "Fix the widget",
  draft : false,
};
const anotherPull = {
  number: 43,
  title : "Fix the gadget",
  draft : true,
};
function pullCatalog(pulls: GitHubPull[], requested: number[] | null = []): GitHubPullCatalog {
  return {
    pulls,
    requested,
    nextPage         : null,
    nextRequestedPage: null,
  };
}

const firstRevision = {
  base: "b555555555",
  head: "a777777777",
};
const secondRevision = {
  base: "b555555555",
  head: "c666666666",
};
const syncInterval = 45_000;
const githubReview: GitHubReview = {
  ...githubPull,
  revision    : firstRevision,
  viewed      : [],
  id          : "PR_1",
  description : "Update the widget and its documentation.",
  author      : "contributor",
  baseBranch  : "main",
  headBranch  : "contributor:fix-widget",
  state       : "open",
  changedFiles: 3,
  files       : [
    {
      status      : "M",
      path        : "widget.png",
      previousPath: null,
      patch       : "@@ -1 +1 @@\n-old widget\n+new widget\n",
      additions   : 1,
      deletions   : 1,
    },
    {
      status      : "A",
      path        : "docs.txt",
      previousPath: null,
      patch       : "",
      additions   : 1,
      deletions   : 0,
    },
  ],
};
const publicGithubReview = {
  ...githubReview,
  viewed: null,
};
const syncedGithubViewed = {
  revision: firstRevision,
  viewed  : ["widget.png"],
};
const unavailableGithubViewed: GitHubPullUpdate = {
  revision       : firstRevision,
  revisionChecked: true,
  viewed         : null,
  syncError      : null,
  overview       : githubReview,
};

async function browseGitHub(target: HTMLElement): Promise<void> {
  await chooseAddProject(target, "github");
  await vi.waitFor(() => element(target, "[aria-label='Authorized repositories']"));
}

async function openGitHubRepository(target: HTMLElement, name = githubRepository.fullName): Promise<void> {
  await browseGitHub(target);
  element(target, `[aria-label='Authorized repositories'] label[title='${ name }'] input`).click();
  flushSync();
  githubButton(element(target, "dialog"), "Add repository").click();
  await vi.waitFor(() => {
    expect(target.querySelector("dialog")).toBeNull();
    element(target, "#pull-request-picker");
  });
}

async function openPullPicker(target: HTMLElement): Promise<HTMLElement> {
  const trigger = await vi.waitFor(() => element(target, "#pull-request-picker"));
  if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
  return vi.waitFor(() => element(target, "#pull-request-picker-options:not([hidden])"));
}

async function chooseGitHubPull(target: HTMLElement, number: number): Promise<void> {
  const menu = await openPullPicker(target);
  await vi.waitFor(() => element(menu, `button[value='${ number }']`)).then(option => option.click());
}

function fillField(target: HTMLElement, label: string, value: string): void {
  const field = target.querySelector<HTMLInputElement>(`input[aria-label='${ label }']`)
    ?? [...target.querySelectorAll("label")].find(item => item.textContent.trim() === label)?.querySelector("input");
  if (!field) throw new Error(`Missing field ${ label }`);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

async function openPullOverview(review: GitHubReview): Promise<HTMLElement> {
  revisionCommands.mockResolvedValue([]);
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") return review;
    return null;
  });
  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, review.number);
  await vi.waitFor(() => element(target, "#pr-overview-panel"));
  return target;
}

it("shows a verified patch and rename while a GitHub-only review is still being indexed", async () => {
  const opening = Promise.withResolvers<GitHubReview>();
  const files = ["first.txt", "second.txt"].map(path => ({
    status      : path === "second.txt" ? "R" : "A",
    path,
    previousPath: path === "second.txt" ? "old.txt" : null,
    patch       : `@@ -0,0 +1 @@\n+contents of ${ path }\n`,
    additions   : 1,
    deletions   : 0,
  }));
  revisionCommands.mockResolvedValue([]);
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") {
      parameters.onPaths.onmessage({ files });
      return opening.promise;
    }
    return null;
  });
  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  const title = "old.txt → second.txt";
  const second = await vi.waitFor(() => sidebarRow(target, `[title='${ title }']`));
  expect(element(target, "#review-progress").textContent).toBe("Indexing changes…");
  second.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("contents of second.txt"));
  opening.resolve({
    ...githubReview,
    changedFiles: files.length,
    files       : files.toReversed(),
  });
  await vi.waitFor(() => {
    expect(displayedPatch(target, "#file-review-0")).toContain("contents of second.txt");
    expect(sidebarRow(target, "[aria-selected=true]").title).toBe(title);
  });
});

it("recovers omitted paths in a GitHub-only review without replacing the pinned revision", async () => {
  const review = {
    ...githubReview,
    changedFiles: 2,
    files       : githubReview.files.slice(0, 1),
  };
  const target = await openPullOverview(review);
  element(target, "#pr-diff-tab").click();
  const panel = await vi.waitFor(() => element(target, "#pr-diff-panel"));
  expect(panel.textContent).toContain("1 of 2 changed files");
  expect(panel.textContent).not.toContain("linked checkout");

  const resource = 413;
  const key = "omitted";

  // More than 16 MiB of changed text, served a page at a time.
  const pageCount = 300;
  const rows = 512;
  const width = 114;
  const line = `+${ "x".repeat(width) }\n`;
  const additions = pageCount * rows;
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command !== "github_open_pull" || parameters.checkout
      || parameters.loadMissing?.head !== firstRevision.head) return null;
    return {
      ...review,
      pageResource: resource,
      files       : [
        ...review.files,
        {
          ...githubReview.files[1],
          status: "M",
          additions,
          pages : {
            key,
            rows   : Array.from({ length: pageCount }, () => rows),
            added  : additions,
            removed: 0,
          },
        },
      ],
    };
  });
  const requested = new Set<number>();
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command !== "read_patch_page" || parameters.resource !== resource || parameters.key !== key) return [];
    const page = Number(parameters.page);
    requested.add(page);
    if (!page) {
      return {
        old : 0,
        new : 0,
        text: `@@ -4,0 +5,${ additions } @@\n+restored from Git\n${ line.repeat(rows - 1) }`,
      };
    }
    const start = 5;
    const offset = page * rows;
    return {
      old : start - 1,
      new : start + offset,
      text: line.repeat(rows - 1) + (page === pageCount - 1 ? "+end of recovered file\n" : line),
    };
  });
  githubButton(panel, "Load missing changes").click();
  await vi.waitFor(() => expect(displayedPatch(target, "#file-review-1")).toContain("restored from Git"));
  expect(panel.querySelector("summary")).toBeNull();
  expect(requested.has(pageCount - 1)).toBe(false);
  expect(element(target, "#file-review-1").textContent).toContain("Full file context unavailable");
  const stream = element(panel, ".file-stream");
  const height = Number.parseFloat(element(stream, ":scope > div").style.height);
  stream.scrollTop = height - viewportHeight;
  stream.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => {
    expect(diffPanes(target).some(pane => pane.textContent.includes("end of recovered file"))).toBe(true);
  });
  expect(requested.size).toBeLessThan(pageCount);
});

it("keeps GitHub-only context pinned until Refresh and identifies missing changes", async () => {
  const shaLength = 40;
  const mergeBase = "1".repeat(shaLength);
  const original = {
    base: "2".repeat(shaLength),
    head: "3".repeat(shaLength),
  };
  const refreshed = {
    ...original,
    head: "4".repeat(shaLength),
  };
  const old = "old";
  const before = `unchanged on the original branch\nline two\nline three\n${ old }\n`;
  const changed = (text: string): GitHubReview["files"][number] => ({
    path        : "renamed.txt",
    previousPath: "original.txt",
    status      : "R",
    patch       : `@@ -3,2 +3,2 @@\n line three\n-${ old }\n+${ text }`,
    additions   : 1,
    deletions   : 1,
  });
  const resource = 714;
  const target = await openPullOverview({
    ...githubReview,
    revision    : original,
    mergeBase,
    pageResource: resource,
    changedFiles: 4,
    files       : [
      changed("first version"),
      {
        ...changed("patch without context"),
        path        : "context.txt",
        previousPath: null,
        status      : "M",
      },
      {
        path        : "missing.txt",
        previousPath: null,
        status      : "A",
        additions   : 0,
        deletions   : 0,
        patch       : "",
        unavailable : true,
      },
      {
        ...changed("trunc"),
        path        : "partial.txt",
        previousPath: null,
        status      : "M",
        unavailable : true,
      },
    ],
  });
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_viewed") {
      return {
        ...unavailableGithubViewed,
        revision: refreshed,
      };
    }
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        revision    : refreshed,
        mergeBase,
        pageResource: resource + 1,
        changedFiles: 1,
        files       : [changed("second version")],
      };
    }
    if (command !== "github_read_file" || parameters.checkout || !parameters.text) return null;
    const { source } = parameters;
    if (source.pageResource !== resource || source.revision.head !== original.head || source.mergeBase !== mergeBase
      || source.previousPath !== "original.txt") return null;
    return {
      before: {
        path: source.previousPath,
        text: before,
      },
      after: {
        path: source.path,
        text: before.replace(old, "first version"),
      },
    };
  });
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#github-refresh-review"));
  element(target, "#pr-diff-tab").click();
  await vi.waitFor(() => {
    const pane = diffPanes(element(target, "#file-review-0")).at(0);
    if (!pane) throw new Error("Missing renamed file");
    element(pane, "[data-expand-button]").click();
  });
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("unchanged on the original branch"));
  expect(displayedPatch(target, "#file-review-1")).toContain("patch without context");
  expect(element(target, "#file-review-1").textContent).toContain("Full file context unavailable");
  const omissions = element(target, "#pr-diff-panel details");
  expect(omissions.textContent).toContain("missing.txt");
  expect(omissions.textContent).not.toContain("context.txt");
  expect(omissions.textContent).toContain("partial.txt");
  expect(omissions.textContent).toContain("Could not verify the end of the patch");
  expect(closeResource).not.toHaveBeenCalledWith(resource);
  refresh.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("second version"));
  expect(closeResource).toHaveBeenCalledWith(resource);
  expect(target.querySelector("#pr-diff-panel details")).toBeNull();
});

it("offers the pinned comparison when tree indexing was deferred but the GitHub patch is complete", async () => {
  const review = {
    ...githubReview,
    changedFiles: 1,
    files       : githubReview.files.slice(0, 1),
  };
  const target = await openPullOverview({
    ...review,
    comparisonDeferred: true,
  });
  element(target, "#pr-diff-tab").click();
  const panel = await vi.waitFor(() => element(target, "#pr-diff-panel"));
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("new widget"));
  githubCommands.mockResolvedValue(review);
  githubButton(panel, "Load missing changes").click();
  await vi.waitFor(() => expect(panel.querySelector("summary")).toBeNull());
  expect(githubCommands).toHaveBeenCalledWith("github_open_pull", expect.objectContaining({
    loadMissing: firstRevision,
  }));
});

it("requests missing changes only for the revision the reviewer chose to download", async () => {
  const target = await openPullOverview({
    ...githubReview,
    changedFiles: 2,
  });
  element(target, "#pr-diff-tab").click();
  const panel = await vi.waitFor(() => element(target, "#pr-diff-panel"));
  expect(githubCommands).toHaveBeenCalledWith("github_open_pull", expect.objectContaining({ loadMissing: null }));
  githubCommands.mockImplementation(async (command) => {
    if (command !== "github_open_pull") return null;
    const restored = {
      ...githubReview.files[1],
      patch: "@@ -0,0 +1 @@\n+restored\n",
    };
    return {
      ...githubReview,
      changedFiles: 2,
      files       : [githubReview.files[0], restored],
    };
  });
  githubButton(panel, "Load missing changes").click();
  await vi.waitFor(() => expect(displayedPatch(target, "#file-review-1")).toContain("restored"));
  expect(panel.querySelector("summary")).toBeNull();
  expect(githubCommands).toHaveBeenCalledWith("github_open_pull", expect.objectContaining({
    loadMissing: firstRevision,
  }));
});

it("updates the PR label and distinct status icon on both Overview and Diff", async () => {
  const target = await openPullOverview(githubReview);
  const status = element(target, "[data-pr-center] > header p");
  expect(status.textContent).toContain("Open");
  const icons = new Set([element(status, "svg").innerHTML]);

  async function update(state: GitHubReview["state"], draft: boolean, label: string): Promise<void> {
    githubCommands.mockImplementation(async (command) => {
      if (command !== "github_viewed") return null;
      return {
        ...syncedGithubViewed,
        overview: {
          ...githubReview,
          state,
          draft,
        },
      };
    });
    globalThis.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(status.textContent).toContain(label));
    icons.add(element(status, "svg").innerHTML);
  }

  await update("open", true, "Draft");
  element(target, "#pr-diff-tab").click();
  await update("closed", true, "Closed");
  await update("merged", false, "Merged");
  expect(icons.size).toBe(4);
});

it("keeps the author avatar visible when focus refreshes the PR overview", async () => {
  const review = {
    ...githubReview,
    authorAvatarUrl: "https://avatars.githubusercontent.com/u/123?v=4",
  };
  const target = await openPullOverview(review);
  const overview = element(target, "#pr-overview-panel");
  const avatar = await vi.waitFor(() => element(overview, "article > p img"));
  const description = "Updated during review.";
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_viewed") {
      return {
        ...syncedGithubViewed,
        overview: {
          ...review,
          description,
        },
      };
    }
    return null;
  });
  vi.mocked(invoke).mockClear();
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(overview.textContent).toContain(description));
  expect(element(overview, "article > p img")).toBe(avatar);
  expect(invoke).not.toHaveBeenCalledWith("load_markdown_image", expect.anything());

  avatar.dispatchEvent(new Event("error"));
  flushSync();
  expect(element(overview, "article > p").textContent).toContain("C @contributor");
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => element(overview, "article > p img"));
});

it("formats PR totals consistently while distinguishing all changed files from loaded files", async () => {
  const target = await openPullOverview({
    ...githubReview,
    additions: 3749,
    deletions: 1286,
  });
  const overview = element(target, "#pr-overview-panel footer");
  const files = element(target, "#changed-files header");
  expect(overview.textContent).toContain("Files 3");
  expect(files.textContent).toContain("Files 2");
  for (const summary of [overview, files]) {
    expect(summary.textContent).toContain("+3,749");
    expect(summary.textContent).toContain("-1,286");
  }
});

it("starts a pull request review at the first unviewed file from the overview", async () => {
  const target = await openPullOverview({
    ...githubReview,
    viewed: ["widget.png"],
  });
  const overview = element(target, "#pr-overview-panel");
  await vi.waitFor(() => sidebarRow(target, "[title='widget.png']"));
  expect(sidebarTree(target)?.querySelector("[aria-selected=true]")).toBeNull();
  githubButton(overview, "Review changes").click();
  await vi.waitFor(() => {
    expect(element(target, "#pr-diff-tab").getAttribute("aria-selected")).toBe("true");
    expect(element(target, "#file-review-1").contains(document.activeElement)).toBe(true);
  });
});

it("opens an authorized GitHub repository in PRs without a checkout", async () => {
  revisionCommands.mockResolvedValue([]);
  let authorized = true;
  let requested: number[] | null = null;
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_project_repository") {
      if (!authorized) throw new Error("Cannot access this repository with the current GitHub account.");
      return githubRepository;
    }
    if (command === "github_pulls") return pullCatalog([anotherPull], requested);
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  const sidebar = element(target, "#changed-files");
  expect(sidebar.textContent).toContain("Review requests unavailable.");
  const picker = await openPullPicker(target);
  expect(element(picker, "[role=group][aria-label='Open pull requests']").textContent).toContain("Fix the gadget");
  expect(picker.textContent).toContain("Draft");
  element(picker, "input").dispatchEvent(new KeyboardEvent("keydown", {
    key    : "Escape",
    bubbles: true,
  }));
  requested = [];
  githubButton(await openPullPicker(target), "Reload pull requests").click();
  await vi.waitFor(() => expect(sidebar.textContent).not.toContain("Review requests unavailable."));
  const row = "#projects #project-open-110";
  expect(element(target, row).getAttribute("aria-current")).toBe("true");
  expect(element(target, `${ row } small`).textContent).toBe("acme/widgets");
  const badge = element(target, "#projects [role=img][aria-label='GitHub repository']");
  expect(badge.title).toBe("acme/widgets");
  expect(target.textContent).not.toContain("Browse GitHub");
  expect(revisionCommands.mock.calls.some(([command]) => command === "open_worktree")).toBe(false);

  await closeGitHubProject(target);
  await vi.waitFor(() => expect(target.querySelector("#changed-files")).toBeNull());
  element(target, row).click();
  await vi.waitFor(() => expect(element(target, "#changed-files").textContent).toContain("Fix the gadget"));
  await closeGitHubProject(target);
  await vi.waitFor(() => expect(target.querySelector("#changed-files")).toBeNull());
  authorized = false;
  element(target, row).click();
  await vi.waitFor(() => {
    expect(element(target, "[role=alert]").textContent).toContain("Cannot access this repository");
  });
  expect(element(target, row).textContent).toContain("widgets");
});

it("reuses a PR image when scrolling away and back without a checkout", async () => {
  revisionCommands.mockResolvedValue([]);
  const imageResponse = Promise.withResolvers<null>();
  let imageReads = 0;
  const fillerLines = 850;
  const offscreenTop = 6500;
  const files = ["icon.png", "report.pdf"].map(path => ({
    path,
    previousPath: null,
    status      : "M",
    patch       : "",
    additions   : 0,
    deletions   : 0,
  }));
  files.push({
    path        : "zz-filler.txt",
    previousPath: null,
    status      : "A",
    patch       : [
      `@@ -0,0 +1,${ fillerLines } @@`,
      ...Array.from({ length: fillerLines }, (_, index) => `+line ${ index }`),
    ].join("\n"),
    additions: fillerLines,
    deletions: 0,
  });
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        files,
        changedFiles: files.length,
      };
    }
    if (command === "github_read_file") {
      const path = parameters.source.path;
      if (path === "icon.png") {
        imageReads++;
        await imageResponse.promise;
      }
      const version = path === "icon.png"
        ? {
            path,
            format : "PNG",
            preview: "data:image/png;base64,iVBORw0KGgo=",
          }
        : {
            path,
            format : "PDF",
            preview: null,
          };
      return {
        before: {
          ...version,
          byteSize: 48,
        },
        after: {
          ...version,
          byteSize: 120,
        },
      };
    }
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  const diffTab = await vi.waitFor(() => element(target, "#pr-diff-tab"));
  await nextFrame();
  expect(githubCommands.mock.calls.map(([command]) => command)).not.toContain("github_read_file");
  diffTab.click();
  const imageFileSelector = "#file-review-0";
  const imageComparison = `${ imageFileSelector } [aria-label='Image comparison'] img`;
  const stream = await vi.waitFor(() => element(target, "#pr-diff-panel .file-stream"));
  const scrollTo = (top: number): void => {
    stream.scrollTop = top;
    stream.dispatchEvent(new Event("scroll"));
  };
  await vi.waitFor(() => expect(imageReads).toBe(1));
  scrollTo(offscreenTop);
  await vi.waitFor(() => expect(target.querySelector(imageFileSelector)).toBeNull());
  scrollTo(0);
  await vi.waitFor(() => expect(element(target, imageFileSelector).textContent).toContain("Loading file…"));
  expect(imageReads).toBe(1);
  imageResponse.resolve(null);
  await vi.waitFor(() => {
    expect(target.querySelectorAll(imageComparison)).toHaveLength(2);
    const report = element(target, "#file-review-1 [aria-label='File comparison']");
    expect(report.textContent).toContain("48 B");
    expect(report.textContent).toContain("120 B");
  });
  scrollTo(offscreenTop);
  await vi.waitFor(() => expect(target.querySelector(imageFileSelector)).toBeNull());
  scrollTo(0);
  await vi.waitFor(() => expect(target.querySelectorAll(imageComparison)).toHaveLength(2));
  expect(imageReads).toBe(1);
  expect(element(target, "#pr-diff-panel").textContent).not.toContain("unavailable from GitHub");
});

it.each([false, true])("expands PR context without a final newline (paged=%s)", async (paged) => {
  const path = "workspace-brand.svelte";
  const before = [
    "<script>",
    "import desktopPackage from './package.json';",
    "const name = 'Diffest';",
    "</script>",
    "<span>{name}</span>",
    "",
  ].join("\n");
  const after = before.replace("<span>{name}</span>", "<strong>{name}</strong>");
  const file = {
    path,
    previousPath: null,
    status      : "M",
    patch       : [
      "@@ -3,3 +3,3 @@",
      " const name = 'Diffest';",
      " </script>",
      "-<span>{name}</span>",
      "+<strong>{name}</strong>",
    ].join("\n"),
    additions: 1,
    deletions: 1,
  };
  const truncated = {
    ...file,
    path     : "workspace-truncated.svelte",
    additions: 2,
    deletions: 2,
  };
  revisionCommands.mockResolvedValue([]);
  const patch = {
    text: file.patch,
    old : 0,
    new : 0,
  };
  const pageResource = 123;
  const pagedFile = {
    ...file,
    patch: "",
    pages: {
      key    : "example",
      rows   : [5],
      added  : 1,
      removed: 1,
    },
  };
  if (paged) {
    revisionCommands.mockImplementation(async (command) => {
      if (command === "read_patch_page") return patch;
      return [];
    });
  }
  const context = Promise.withResolvers<unknown>();
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        ...paged && { pageResource },
        files       : [paged ? pagedFile : file, truncated],
        changedFiles: 2,
      };
    }
    if (command === "github_snapshot_pages") return { example: [patch] };
    if (command === "github_read_file" && parameters.text) return context.promise;
    return null;
  });
  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  const diffTab = await vi.waitFor(() => element(target, "#pr-diff-tab"));
  diffTab.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("<strong>{name}</strong>"));
  expect(displayedPatch(target)).not.toContain("import desktopPackage");
  if (paged) {
    expect(revisionCommands).toHaveBeenCalledWith("read_patch_page", {
      resource: pageResource,
      key     : "example",
      page    : 0,
    });
    const key = Object.keys(globalThis.localStorage).find(name => name.endsWith("/diff"));
    const snapshot = globalThis.localStorage.getItem(key ?? "");
    expect(snapshot).toContain("<strong>{name}</strong>");
    expect(snapshot).not.toContain("pageResource");
    expect(snapshot).not.toContain('"resource"');
  }
  context.resolve({
    before: {
      path,
      text: before,
    },
    after: {
      path,
      text: after,
    },
  });

  const expand = await vi.waitFor(() => {
    const button = diffPanes(target).at(0)
      ?.querySelector<HTMLElement>("[data-expand-button]");
    if (!button) throw new Error("Missing context expansion button");
    return button;
  });
  expand.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("import desktopPackage"));
  const partial = diffPanes(element(target, "#file-review-1")).at(0);
  expect(partial?.textContent).toContain("2 unmodified lines");
  expect(partial?.querySelector("[data-expand-button]")).toBeNull();
});

it("manages GitHub in Settings and browses repositories from Projects", async () => {
  revisionCommands.mockResolvedValue([]);
  let account: typeof githubAccount | null = null;
  let attempt = 0;
  let waiting = true;
  const authorize = Promise.withResolvers<null>();
  const nextAccount = {
    id                 : 452,
    login              : "work-reviewer",
    privateRepositories: true,
  };
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") {
      const expired = new Error("Your GitHub session expired. Connect GitHub again.");
      throw Object.assign(expired, { kind: "session_expired" });
    }
    if (command === "github_begin_sign_in") {
      return {
        attempt : ++attempt,
        userCode: "ABCD-1234",
        interval: 0.04,
      };
    }
    if (command === "github_poll_sign_in") {
      if (waiting) {
        waiting = false;
        return {
          status  : "pending",
          interval: 0.04,
        };
      }
      if (attempt === 1) await authorize.promise;
      account = attempt === 1 ? githubAccount : nextAccount;
      return {
        status: "connected",
        account,
      };
    }
    if (command === "github_repositories") {
      const repository = account?.id === nextAccount.id ? otherGithubRepository : githubRepository;
      return [repository];
    }
    if (command === "github_pulls") return pullCatalog([]);
    if (command === "github_sign_out") account = null;
    return null;
  });

  const target = render();
  const projects = element(target, "#projects");
  expect(projects.textContent).not.toContain("Connect GitHub");
  const settings = await openSettingsSection(target, "GitHub");
  await vi.waitFor(() => expect(settings.textContent).toContain("Your GitHub session expired"));
  element(settings, "input[type=checkbox]").click();
  githubButton(settings, "Connect GitHub").click();
  await vi.waitFor(() => {
    expect(githubCommands).toHaveBeenCalledWith("github_begin_sign_in", { privateRepositories: true });
  });
  await vi.waitFor(() => expect(element(settings, "[aria-label='GitHub device code']").textContent).toBe("ABCD-1234"));
  await returnToReview(settings);
  authorize.resolve(null);
  await browseGitHub(target);
  expect(projects.textContent).not.toContain("Switch account");
  expect(projects.textContent).not.toContain("Sign out");
  element(target, "[aria-label='Authorized repositories'] label[title='acme/widgets'] input").click();
  flushSync();
  githubButton(element(target, "dialog"), "Add repository").click();
  await vi.waitFor(() => expect(element(projects, "#project-open-110").textContent).toContain("acme/widgets"));

  const accountSettings = await openSettingsSection(target, "GitHub");
  expect(accountSettings.textContent).toContain("@reviewer");
  expect(accountSettings.textContent).toContain("This account applies to all projects.");
  githubButton(accountSettings, "Switch account").click();
  await vi.waitFor(() => expect(accountSettings.textContent).toContain("@work-reviewer"));
  expect(projects.querySelector("#project-open-110")).toBeNull();
  await returnToReview(accountSettings);
  await browseGitHub(target);
  const catalog = element(target, "[aria-label='Authorized repositories']");
  expect(catalog.textContent).toContain(otherGithubRepository.fullName);
  expect(target.textContent).not.toContain(githubRepository.fullName);
  githubButton(element(target, "dialog"), "Cancel").click();

  const signOutSettings = await openSettingsSection(target, "GitHub");
  githubButton(signOutSettings, "Sign out").click();
  await vi.waitFor(() => expect(githubButton(signOutSettings, "Connect GitHub")).toBeTruthy());
  expect(signOutSettings.textContent).not.toContain("@work-reviewer");
  await returnToReview(signOutSettings);
  await chooseAddProject(target, "github");
  githubButton(element(target, "dialog"), "Open GitHub Settings").click();
  await vi.waitFor(() => expect(element(target, "main[aria-label=Settings] h1").textContent).toBe("GitHub"));
});

it("keeps a newly connected account when a previous account's add fails late", async () => {
  revisionCommands.mockResolvedValue([]);
  const nextAccount = {
    id                 : 457,
    login              : "next-reviewer",
    privateRepositories: true,
  };
  const authorize = Promise.withResolvers<GitHubDevicePoll>();
  const adding = Promise.withResolvers<null>();
  const device = {
    attempt : 1,
    userCode: "ABCD-1234",
    interval: 0.01,
  };
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_begin_sign_in") return device;
    if (command === "github_poll_sign_in") return authorize.promise;
    if (command === "github_repositories") {
      const repository = parameters.accountId === nextAccount.id ? otherGithubRepository : githubRepository;
      return [repository];
    }
    if (command === "github_add_project") return adding.promise;
    return null;
  });

  const target = render();
  const settings = await openSettingsSection(target, "GitHub");
  await vi.waitFor(() => expect(settings.textContent).toContain("@reviewer"));
  githubButton(settings, "Switch account").click();
  await vi.waitFor(() => element(settings, "[aria-label='GitHub device code']"));
  await returnToReview(settings);
  await browseGitHub(target);

  const dialog = element(target, "dialog");
  element(dialog, "label[title='acme/widgets'] input").click();
  flushSync();
  githubButton(dialog, "Add repository").click();
  await vi.waitFor(() => expect(githubCommands).toHaveBeenCalledWith("github_add_project", expect.anything()));
  authorize.resolve({
    status : "connected",
    account: nextAccount,
  });
  await vi.waitFor(() => element(dialog, "label[title='acme/gadgets'] input"));
  adding.reject(Object.assign(new Error("GitHub session expired"), { kind: "session_expired" }));
  await vi.waitFor(() => expect(githubButton(dialog, "Cancel").disabled).toBe(false));
  expect(dialog.textContent).toContain(otherGithubRepository.fullName);
  expect(dialog.textContent).not.toContain("Open GitHub Settings");
});

it("reloads authorized repositories without losing the search or opening the selected project", async () => {
  revisionCommands.mockResolvedValue([]);
  let repositories = [githubRepository];
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return repositories;
    return null;
  });
  const target = render();
  await browseGitHub(target);
  const dialog = element(target, "dialog");
  expect(dialog.textContent).toContain("Authorized repositories");
  fillField(dialog, "Search repositories or paste a GitHub URL", "acme/");
  element(dialog, "[aria-label='Authorized repositories'] input").click();
  repositories = [githubRepository, otherGithubRepository];
  githubButton(dialog, "Reload repositories").click();
  await vi.waitFor(() => {
    const catalog = element(target, "[aria-label='Authorized repositories']");
    expect(catalog.textContent).toContain(otherGithubRepository.fullName);
  });
  expect(dialog.querySelector<HTMLInputElement>("input[type=search]")?.value).toBe("acme/");
  expect(dialog.querySelector<HTMLInputElement>("input[type=radio]:checked")?.value).toBe(String(githubRepository.id));
});

it("searches authorized repositories and opens a pull request from its GitHub URL", async () => {
  revisionCommands.mockResolvedValue([]);
  const publicMissing = "GitHub could not find a public repository at this address.";
  const description = [
    "Closes #55. See #52, acme/gadgets#67 and GH-71.",
    "",
    "Keep `#18`, \\#19, and widget#20 literal.",
    '[Existing link #21](https://example.com/help) and <a href="https://example.com/docs">#22</a>.',
    "<code>#23</code>",
  ].join("\n");
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [otherGithubRepository];
    if (command === "github_repository") {
      const directRepository = parameters.accountId === githubAccount.id && parameters.fullName === "ACME/widgets";
      if (directRepository) return githubRepository;

      throw new Error(publicMissing);
    }
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        description,
        authorAvatarUrl: "https://avatars.githubusercontent.com/u/123?v=4",
        descriptionHtml: '<p><a href="https://github.com/acme/widgets/pull/52">#52</a></p>',
      };
    }
    return null;
  });
  const target = render();
  await browseGitHub(target);
  const searchLabel = "Search repositories or paste a GitHub URL";
  fillField(target, searchLabel, "ACME/gadg");
  const catalog = element(target, "[aria-label='Authorized repositories']");
  expect(catalog.textContent).toContain(otherGithubRepository.fullName);
  expect(catalog.textContent).not.toContain(githubRepository.fullName);

  fillField(target, searchLabel, "https://github.com/acme/gadgets?tab=readme-ov-file#example");
  expect(githubButton(element(target, "dialog"), "Add repository").disabled).toBe(false);
  fillField(target, searchLabel, "https://github.com/acme/private/pull/42");
  githubButton(element(target, "dialog"), "Add and open pull request").click();
  await vi.waitFor(() => {
    expect(element(target, "[role='alert']").textContent).toContain("could not find a public repository");
  });
  fillField(target, searchLabel, "https://github.com/ACME/widgets/pull/42/files#diff-1");
  githubButton(element(target, "dialog"), "Add and open pull request").click();
  const renderedDescription = await vi.waitFor(() => element(target, "#pr-overview-panel .markdown-document"));
  const links = [...renderedDescription.querySelectorAll<HTMLAnchorElement>("a[href]")];
  expect(links.map(link => [link.textContent, link.href])).toEqual([
    ["#55", "https://github.com/acme/widgets/issues/55"],
    ["#52", "https://github.com/acme/widgets/pull/52"],
    ["acme/gadgets#67", "https://github.com/acme/gadgets/issues/67"],
    ["GH-71", "https://github.com/acme/widgets/issues/71"],
    ["Existing link #21", "https://example.com/help"],
    ["#22", "https://example.com/docs"],
  ]);
  expect(renderedDescription.textContent).toContain("Keep #18, #19, and widget#20 literal.");
  element(renderedDescription, "a[href='https://github.com/acme/widgets/pull/52']").click();
  expect(invoke).toHaveBeenCalledWith("open_external_url", { url: "https://github.com/acme/widgets/pull/52" });
  githubButton(target, "Markdown source").click();
  flushSync();
  expect(element(target, "#pr-overview-panel pre").textContent).toBe(description);
  githubButton(target, "Show preview").click();
  expect(element(target, "a[href='https://github.com/acme/widgets/pull/42']").textContent).toBe("Open on GitHub");
  expect(target.textContent).toContain("@contributor");
  const avatar = await vi.waitFor(() => element(target, "#pr-overview-panel img[alt='']"));
  expect(avatar.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  avatar.dispatchEvent(new Event("error"));
  flushSync();
  expect(element(target, "#pr-overview-panel article > p").textContent).toContain("C @contributor");
  expect(target.textContent).toContain("contributor:fix-widget → main");
  expect(target.textContent).toContain("GitHub returned 2 of 3 changed files.");
  expect(element(target, "details[open], details").textContent).toContain("docs.txt");
  expect(element(target, "#pr-diff-panel").textContent).not.toMatch(/Base b555555|Head a777777/u);
  element(target, "#pr-diff-tab").click();
  await vi.waitFor(() => expect(displayedPatch(target, "#file-review-0")).toContain("new widget"));
  expect(githubButton(target, "Unified").title).toBe("Unified");
  expect(githubButton(target, "Split").title).toBe("Split");
  githubButton(target, "Split").click();
  await vi.waitFor(() => expect(githubButton(target, "Split").getAttribute("aria-pressed")).toBe("true"));
  expect(githubCommands).toHaveBeenCalledWith("github_open_pull", expect.objectContaining({
    number    : 42,
    repository: githubRepository,
  }));
});

it("searches both PR groups and keeps a diff pinned while GitHub updates viewed marks and commits", async () => {
  revisionCommands.mockResolvedValue([]);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let remoteRevision = firstRevision;
  let remoteViewed: string[] = [];
  let remoteDescription = githubReview.description;
  const failedWrite = Promise.withResolvers<null>();
  const failedRetry = Promise.withResolvers<null>();
  const finalRetry = Promise.withResolvers<null>();
  const writes = [failedWrite, failedRetry, finalRetry];
  onTestFinished(() => {
    failedWrite.resolve(null);
    failedRetry.resolve(null);
    finalRetry.resolve(null);
  });
  const similarNumber = {
    number: 143,
    title : "Update 43 widgets",
    draft : false,
  };
  const addedFile: GitHubReview["files"][number] = {
    path        : "worktree.test.ts",
    previousPath: null,
    status      : "A",
    patch       : "@@ -0,0 +1 @@\n+expect(worktrees).toHaveLength(2);\n",
    additions   : 1,
    deletions   : 0,
  };
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull, anotherPull, similarNumber], [githubPull.number]);
    if (command === "github_open_pull") {
      const files = githubReview.files.map(entry => ({
        ...entry,
        patch: remoteRevision === firstRevision ? entry.patch : entry.patch.replace("new widget", "newer widget"),
      }));
      if (remoteRevision === secondRevision) files.push(addedFile);
      return {
        ...githubReview,
        description : remoteDescription,
        changedFiles: files.length + 1,
        revision    : remoteRevision,
        viewed      : remoteViewed,
        files,
      };
    }
    if (command === "github_viewed") {
      return {
        revision: remoteRevision,
        viewed  : remoteViewed,
        overview: {
          ...githubReview,
          description : remoteDescription,
          changedFiles: remoteRevision === firstRevision ? 3 : 4,
        },
      };
    }
    if (command === "github_set_viewed") {
      await writes.shift()?.promise;
      const changed = new Set<string>(parameters.paths);
      remoteViewed = [
        ...remoteViewed.filter(path => !changed.has(path)),
        ...parameters.viewed ? changed : [],
      ];
      return {
        revision: remoteRevision,
        viewed  : remoteViewed,
      };
    }
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  const sidebar = element(target, "#changed-files");
  const popup = await openPullPicker(target);
  fillField(popup, "Title or number", "43");
  expect(popup.textContent).toContain("Fix the gadget");
  expect(popup.textContent).not.toContain("Fix the widget");
  expect(popup.textContent).not.toContain(similarNumber.title);
  fillField(popup, "Title or number", "fix the widget");
  expect(popup.textContent).toContain("Review requested");
  expect(popup.textContent).not.toContain("Other open PRs");
  element(popup, "button[title='#42 Fix the widget']").click();
  const progress = await vi.waitFor(() => element(sidebar, "progress"));
  expect(progress.getAttribute("value")).toBe("0");
  expect(target.querySelector("#github-refresh-review")).toBeNull();
  const overview = element(target, "[role=tab]#pr-overview-tab");
  const diff = element(target, "[role=tab]#pr-diff-tab");
  expect(overview.getAttribute("aria-selected")).toBe("true");
  diff.click();
  expect(element(target, "#changed-files")).toBe(sidebar);

  await vi.waitFor(() => {
    expect(element(target, "#file-review-1").textContent).toContain("Diff unavailable from GitHub");
  });
  expect(target.querySelectorAll("a[href$='/pull/42']")).toHaveLength(1);

  overview.click();
  remoteDescription = "Updated testing instructions.";
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(element(target, "#pr-overview-panel").textContent).toContain(remoteDescription));
  expect(target.querySelector("#github-refresh-review")).toBeNull();
  expect(element(target, "#changed-files")).toBe(sidebar);
  diff.click();
  remoteViewed = ["widget.png", "docs.txt"];
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(sidebar.textContent).toContain("2 of 2 available files viewed · 1 file unavailable"));
  remoteViewed = [];
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(progress.getAttribute("value")).toBe("0"));

  const widgetDiff = "#file-review-0 input[type='checkbox']";
  const widgetTree = "input[aria-label='Viewed: widget.png']";
  const initialWidget = await vi.waitFor(() => element(target, widgetDiff));
  initialWidget.click();
  await vi.waitFor(() => expect(progress.getAttribute("value")).toBe("1"));
  expect(element(target, widgetDiff)).toHaveProperty("checked", true);
  expect(element(sidebar, widgetTree)).toHaveProperty("checked", true);
  expect(sidebar.textContent).not.toContain("Syncing to GitHub");
  expect(sidebar.textContent).not.toContain("Saved on this device");
  expect(remoteViewed).toEqual([]);
  failedWrite.reject(new Error("GitHub is unavailable"));

  const retry = await vi.waitFor(() => githubButton(sidebar, "Retry sync"));
  expect(sidebar.textContent).toContain("Couldn’t sync with GitHub");
  expect(sidebar.textContent).toContain("Saved on this device");
  expect(progress.getAttribute("value")).toBe("1");

  overview.click();
  remoteDescription = "Updated during a sync failure.";
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(element(target, "#pr-overview-panel").textContent).toContain(remoteDescription));
  expect(retry.disabled).toBe(false);
  diff.click();

  retry.click();
  await vi.waitFor(() => expect(sidebar.textContent).toContain("Syncing to GitHub…"));
  expect(retry.disabled).toBe(true);
  failedRetry.reject(new Error("GitHub is still unavailable"));
  await vi.waitFor(() => expect(retry.disabled).toBe(false));
  expect(sidebar.textContent).toContain("Couldn’t sync with GitHub");
  expect(githubButton(sidebar, "Retry sync")).toBe(retry);
  expect(progress.getAttribute("value")).toBe("1");

  retry.click();
  await vi.waitFor(() => expect(sidebar.textContent).toContain("Syncing to GitHub…"));
  element(sidebar, widgetTree).click();
  element(sidebar, "input[aria-label='Viewed: docs.txt']").click();
  await vi.waitFor(() => expect(element(target, widgetDiff)).toHaveProperty("checked", false));
  expect(element(sidebar, "input[aria-label='Viewed: docs.txt']")).toHaveProperty("checked", true);
  expect(remoteViewed).toEqual([]);
  finalRetry.resolve(null);
  await vi.waitFor(() => {
    expect(sidebar.textContent).not.toContain("Saved on this device");
    expect(sidebar.textContent).not.toContain("Syncing to GitHub");
    expect(remoteViewed).toEqual(["docs.txt"]);
  });

  element(sidebar, "input[aria-label='Viewed: docs.txt']").click();
  await vi.waitFor(() => expect(remoteViewed).toEqual([]));
  element(target, widgetDiff).click();
  await vi.waitFor(() => expect(remoteViewed).toEqual(["widget.png"]));

  element(target, widgetDiff).click();
  await vi.waitFor(() => expect(progress.getAttribute("value")).toBe("0"));
  expect(remoteViewed).toEqual([]);

  remoteViewed = ["widget.png"];
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(progress.getAttribute("value")).toBe("1"));
  remoteViewed = [];
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(progress.getAttribute("value")).toBe("0"));
  remoteViewed = ["docs.txt"];
  await vi.advanceTimersByTimeAsync(syncInterval);
  await vi.waitFor(() => expect(progress.getAttribute("value")).toBe("1"));
  expect(sidebar.textContent).not.toContain("Unviewed only");
  expect(sidebarTree(target)?.querySelector("[role='treeitem'][title='docs.txt']")).toBeTruthy();

  remoteRevision = secondRevision;
  remoteViewed = [];
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(target.textContent).toContain("New changes available"));
  await vi.waitFor(() => expect(displayedPatch(target, "#file-review-0")).toContain("new widget"));
  expect(progress.getAttribute("value")).toBe("1");
  expect(sidebarTree(target)?.querySelector("[title='worktree.test.ts']")).toBeNull();
  overview.click();
  expect(element(target, "#pr-overview-panel footer").textContent).toContain("Files 4");
  expect(sidebarTree(target)?.querySelector("[title='worktree.test.ts']")).toBeNull();
  diff.click();
  const listRequests = githubCommands.mock.calls.filter(([command]) => command === "github_pulls").length;
  const refresh = element(target, "#github-refresh-review");
  expect(refresh.nextElementSibling?.getAttribute("aria-label")).toBe("Diff layout");
  remoteDescription = "Testing instructions for the latest revision.";
  refresh.click();
  await vi.waitFor(() => expect(displayedPatch(target, "#file-review-0")).toContain("newer widget"));
  expect(githubCommands.mock.calls.filter(([command]) => command === "github_pulls")).toHaveLength(listRequests);
  expect(target.textContent).not.toContain("New changes available");
  expect(progress.getAttribute("value")).toBe("0");
  await vi.waitFor(() => expect(sidebarRow(target, "[title='worktree.test.ts']")).toBeTruthy());
  overview.click();
  await vi.waitFor(() => expect(element(target, "#pr-overview-panel").textContent).toContain(remoteDescription));
});

const refreshSelector = "#github-refresh-review";
const updatedGithubReview = {
  ...githubReview,
  revision: secondRevision,
  files   : githubReview.files.map(file => ({
    ...file,
    patch: file.patch.replace("new widget", "newer widget"),
  })),
};

async function beginPullRefresh(repository = githubRepository): Promise<{
  target: HTMLElement;
  checks: ReturnType<typeof vi.fn>;
  reload: PromiseWithResolvers<GitHubReview>;
}> {
  revisionCommands.mockResolvedValue([]);
  const reload = Promise.withResolvers<GitHubReview>();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    reload.resolve(updatedGithubReview);
    vi.useRealTimers();
  });
  const opens = vi.fn().mockResolvedValue(updatedGithubReview);
  opens.mockResolvedValueOnce(githubReview).mockReturnValueOnce(reload.promise);
  const checks = vi.fn().mockResolvedValueOnce({
    revision: secondRevision,
    viewed  : null,
    overview: updatedGithubReview,
  });
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [repository];
    if (command === "github_pulls") return pullCatalog([githubPull, anotherPull]);
    if (command === "github_open_pull") {
      if (parameters.number === anotherPull.number) {
        return {
          ...githubReview,
          ...anotherPull,
          id         : "PR_2",
          description: "Second pull request",
        };
      }
      return opens();
    }
    if (command === "github_viewed") return checks(parameters);
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  const diff = await vi.waitFor(() => element(target, "#pr-diff-tab"));
  diff.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("new widget"));

  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, refreshSelector));
  refresh.focus();
  refresh.click();
  flushSync();
  expect(refresh.textContent.trim()).toBe("Refreshing…");
  expect(refresh.getAttribute("aria-busy")).toBe("true");
  expect(refresh).toHaveProperty("disabled", true);
  expect(target.textContent).not.toContain("New changes available");
  return {
    target,
    checks,
    reload,
  };
}

async function expectRefreshedPull(target: HTMLElement): Promise<void> {
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("newer widget"));
  expect(target.querySelector(refreshSelector)).toBeNull();
}

it("shows refresh progress only for the active pull request", async () => {
  const { target, reload } = await beginPullRefresh();
  await chooseGitHubPull(target, anotherPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain("Second pull request"));
  expect(target.querySelector(refreshSelector)).toBeNull();
  reload.resolve(updatedGithubReview);
  await vi.advanceTimersByTimeAsync(0);
  expect(target.textContent).toContain("Second pull request");
  expect(target.querySelector(refreshSelector)).toBeNull();
});

it("allows retry after a failed PR refresh without losing the original diff", async () => {
  const { target, reload } = await beginPullRefresh();
  reload.reject(new Error("Could not load the changes"));
  await vi.waitFor(() => expect(element(target, "[role=alert]").textContent).toContain("Could not load the changes"));
  expect(displayedPatch(target)).toContain("new widget");
  const refresh = element(target, refreshSelector);
  expect(refresh.textContent.trim()).toBe("Refresh");
  expect(refresh).toHaveProperty("disabled", false);
  refresh.click();
  await expectRefreshedPull(target);
  expect(target.textContent).not.toContain("Could not load the changes");
});

async function openRefreshedPull(repository = githubRepository): Promise<{
  target: HTMLElement;
  checks: ReturnType<typeof vi.fn>;
}> {
  const { target, checks, reload } = await beginPullRefresh(repository);
  reload.resolve(updatedGithubReview);
  await expectRefreshedPull(target);
  expect(document.activeElement).toBe(element(target, "[aria-label='Window title bar'] [aria-controls=changed-files]"));
  return {
    target,
    checks,
  };
}

const previousPullUpdate = {
  revision       : firstRevision,
  revisionChecked: true,
  viewed         : null,
  overview       : githubReview,
};

it("confirms a return to the previous PR revision before showing Refresh again", async () => {
  const { target, checks } = await openRefreshedPull();
  checks.mockResolvedValueOnce(previousPullUpdate).mockResolvedValue({
    revision: secondRevision,
    viewed  : ["docs.txt"],
    overview: updatedGithubReview,
  });
  await vi.advanceTimersByTimeAsync(syncInterval);
  expect(target.querySelector(refreshSelector)).toBeNull();
  expect(element(target, "progress").getAttribute("value")).toBe("1");
  expect(displayedPatch(target)).toContain("newer widget");

  // A real force-push back to the original commit still needs a refresh.
  checks.mockResolvedValue(previousPullUpdate);
  await vi.advanceTimersByTimeAsync(syncInterval);
  expect(element(target, refreshSelector).textContent.trim()).toBe("Refresh");
  expect(displayedPatch(target)).toContain("newer widget");
});

it("keeps Refresh hidden when a stale public PR check also reports session expiry", async () => {
  const { target, checks } = await openRefreshedPull(publicGithubRepository);
  const signedOut = {
    revision       : secondRevision,
    revisionChecked: true,
    viewed         : null,
    overview       : updatedGithubReview,
  };
  checks.mockResolvedValueOnce({
    ...previousPullUpdate,
    sessionExpired: true,
  }).mockResolvedValue(signedOut);
  await vi.advanceTimersByTimeAsync(syncInterval);
  expect(target.textContent).toContain("Reconnect GitHub");
  expect(target.querySelector(refreshSelector)).toBeNull();
  expect(displayedPatch(target)).toContain("newer widget");
  expect(checks).toHaveBeenLastCalledWith(expect.objectContaining({
    accountId  : null,
    checkPublic: true,
  }));
});

async function openViewedPull(
  respond: (command: string) => unknown,
  session: () => typeof githubAccount | null = () => publicGithubAccount,
): Promise<HTMLElement> {
  revisionCommands.mockResolvedValue([]);
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return session();
    if (command === "github_repositories") return [publicGithubRepository];
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull]);
    return respond(command);
  });
  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  return target;
}

function reopenViewedPull(): HTMLElement {
  const savedProject = {
    id              : githubProjectIdOffset + githubRepository.id,
    name            : "widgets",
    mainCheckout    : null,
    worktrees       : [],
    worktreeError   : null,
    pinPosition     : null,
    githubRepository: {
      id      : githubRepository.id,
      fullName: githubRepository.fullName,
    },
  };
  revisionCommands.mockResolvedValue([savedProject]);
  return render();
}

async function reopenOutdatedPull(): Promise<HTMLElement> {
  const reopened = reopenViewedPull();
  await vi.waitFor(() => element(reopened, refreshSelector));
  return reopened;
}

const viewedGithubReview = {
  ...githubReview,
  ...syncedGithubViewed,
};
const emptyGithubViewed: GitHubPullUpdate = {
  ...unavailableGithubViewed,
  viewed: [],
};
const outdatedGithubPull = {
  ...unavailableGithubViewed,
  revision: secondRevision,
};

it("restores viewed files and progress after restarting on an outdated PR until Refresh", async () => {
  let updated = false;
  const target = await openViewedPull((command) => {
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        revision: updated ? secondRevision : firstRevision,
        viewed  : updated ? ["docs.txt"] : ["widget.png"],
      };
    }
    if (command === "github_viewed") return updated ? outdatedGithubPull : unavailableGithubViewed;
    return null;
  });
  const widget = "input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", true));

  updated = true;
  const reopened = await reopenOutdatedPull();
  const refresh = element(reopened, refreshSelector);
  const sidebar = element(reopened, "#changed-files");
  expect(element(sidebar, widget)).toHaveProperty("checked", true);
  expect(element(sidebar, widget).getAttribute("aria-disabled")).toBe("true");
  expect(element(sidebar, "progress").getAttribute("value")).toBe("1");

  refresh.click();
  await vi.waitFor(() => expect(reopened.querySelector(refreshSelector)).toBeNull());
  expect(element(sidebar, widget)).toHaveProperty("checked", false);
  expect(element(sidebar, "input[aria-label='Viewed: docs.txt']")).toHaveProperty("checked", true);
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());
});

it.each(["inline", "paged", "exporting"])("restores confirmed marks with a %s PR patch", async (patch) => {
  const widgetFile = githubReview.files.at(0);
  if (!widgetFile) throw new Error("Missing widget patch");
  const pages = {
    widget: [
      {
        text: widgetFile.patch,
        old : 0,
        new : 0,
      },
    ],
  };
  const snapshot = Promise.withResolvers<typeof pages>();
  onTestFinished(() => snapshot.resolve(pages));
  const target = await openViewedPull(async (command) => {
    if (command === "github_open_pull" && patch !== "inline") {
      const file = {
        ...widgetFile,
        patch: "",
        pages: {
          key    : "widget",
          rows   : [2],
          added  : 1,
          removed: 1,
        },
      };
      return {
        ...githubReview,
        pageResource: 123,
        files       : [file, githubReview.files[1]],
      };
    }
    if (command === "github_open_pull") return githubReview;
    if (command === "github_snapshot_pages") return patch === "exporting" ? snapshot.promise : pages;
    if (command === "github_set_viewed") {
      return {
        revision: firstRevision,
        viewed  : ["widget.png", "docs.txt"],
      };
    }
    if (command === "github_viewed") return outdatedGithubPull;
    return null;
  });
  const widget = "input[aria-label='Viewed: widget.png']";
  const checkbox = await vi.waitFor(() => element(target, widget));
  checkbox.click();
  const documentation = "input[aria-label='Viewed: docs.txt']";
  await vi.waitFor(() => expect(element(target, documentation)).toHaveProperty("checked", true));

  // The initial patch export can finish after the viewed write has already been confirmed.
  snapshot.resolve(pages);
  const reopened = await reopenOutdatedPull();
  expect(element(reopened, widget)).toHaveProperty("checked", true);
  expect(element(reopened, "#changed-files progress").getAttribute("value")).toBe("2");
  element(reopened, "#pr-diff-tab").click();
  const disclosure = await vi.waitFor(() => element(reopened, "#file-review-0 [data-review-disclosure]"));
  disclosure.click();
  await vi.waitFor(() => expect(displayedPatch(reopened)).toContain("new widget"));
});

it("remembers an empty viewed list from GitHub after restarting on an outdated PR", async () => {
  let latest = emptyGithubViewed;
  const target = await openViewedPull((command) => {
    if (command === "github_open_pull") return viewedGithubReview;
    if (command === "github_viewed") return latest;
    return null;
  });
  const widget = "input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", true));
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", false));

  latest = outdatedGithubPull;
  const reopened = await reopenOutdatedPull();
  expect(element(reopened, widget)).toHaveProperty("checked", false);
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());
});

it("keeps local changes over restored marks without enabling writes when the GitHub check fails", async () => {
  let updated = false;
  const target = await openViewedPull((command) => {
    if (command === "github_open_pull") return viewedGithubReview;
    if (command === "github_viewed") {
      if (updated) return outdatedGithubPull;
      throw new Error("Cannot reach GitHub");
    }
    return null;
  });
  const widget = "input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", true));

  const offline = reopenViewedPull();
  await vi.waitFor(() => expect(offline.textContent).toContain("Cannot reach GitHub"));
  expect(element(offline, widget)).toHaveProperty("checked", true);
  element(offline, widget).click();
  await vi.waitFor(() => expect(element(offline, widget)).toHaveProperty("checked", false));

  updated = true;
  const reopened = await reopenOutdatedPull();
  expect(element(reopened, widget)).toHaveProperty("checked", false);
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());
});

it.each([
  null,
  {
    ...publicGithubAccount,
    id   : 452,
    login: "another-reviewer",
  },
])("keeps a public diff without sharing viewed marks when reopening as %j", async (other) => {
  let account: typeof githubAccount | null = publicGithubAccount;
  const target = await openViewedPull((command) => {
    if (command === "github_open_pull") return viewedGithubReview;
    if (command === "github_viewed") return outdatedGithubPull;
    return null;
  }, () => account);
  const widget = "input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", true));

  account = other;
  const reopened = await reopenOutdatedPull();
  expect(element(reopened, widget)).toHaveProperty("checked", false);
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());
});

it.each([
  {
    result  : "new marks",
    revision: secondRevision,
    viewed  : ["docs.txt"],
    expected: ["docs.txt"],
  },
  {
    result  : "a new revision without viewed data",
    revision: secondRevision,
    viewed  : null,
    expected: [],
  },
  {
    result  : "the original revision without viewed data",
    revision: firstRevision,
    viewed  : null,
    expected: ["widget.png"],
  },
])("keeps the pinned PR's viewed marks until Refresh returns $result", async ({ revision, viewed, expected }) => {
  let updated = false;
  const target = await openViewedPull((command) => {
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        revision: updated ? revision : firstRevision,
        viewed  : updated ? viewed : ["widget.png"],
      };
    }
    if (command === "github_viewed") {
      return {
        ...unavailableGithubViewed,
        revision: updated ? secondRevision : firstRevision,
      };
    }
    return null;
  });

  const sidebar = element(target, "#changed-files");
  const widget = "input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(sidebar, widget)).toHaveProperty("checked", true));

  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(sidebar.textContent).toContain("Saved on this device"));
  expect(element(sidebar, "progress").getAttribute("value")).toBe("1");
  expect(element(sidebar, widget)).toHaveProperty("checked", true);

  updated = true;
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, refreshSelector));
  expect(element(sidebar, "progress").getAttribute("value")).toBe("1");
  expect(element(sidebar, widget)).toHaveProperty("checked", true);
  expect(element(sidebar, widget).getAttribute("aria-disabled")).toBe("true");
  element(sidebar, widget).click();
  expect(element(sidebar, widget)).toHaveProperty("checked", true);

  refresh.click();
  await vi.waitFor(() => expect(target.querySelector(refreshSelector)).toBeNull());
  expect(element(sidebar, widget).getAttribute("aria-disabled")).toBe("false");
  expect(element(sidebar, widget)).toHaveProperty("checked", expected.includes("widget.png"));
  const documentation = element(sidebar, "input[aria-label='Viewed: docs.txt']");
  expect(documentation).toHaveProperty("checked", expected.includes("docs.txt"));
  expect(sidebar.textContent.includes("Saved on this device")).toBe(viewed === null);
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());
});

it("queues local marks while viewed data is unavailable and accepts an empty list on recovery", async () => {
  let available = false;
  const write = Promise.withResolvers<typeof syncedGithubViewed>();
  onTestFinished(() => write.resolve(syncedGithubViewed));
  const target = await openViewedPull(async (command) => {
    if (command === "github_open_pull") {
      return {
        ...githubReview,
        viewed: ["docs.txt"],
      };
    }
    if (command === "github_viewed") {
      return {
        ...unavailableGithubViewed,
        viewed: available ? [] : null,
      };
    }
    if (command === "github_set_viewed") return write.promise;
    return null;
  });

  const sidebar = element(target, "#changed-files");
  const documentation = "input[aria-label='Viewed: docs.txt']";
  const widget = "input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(sidebar, documentation)).toHaveProperty("checked", true));
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(sidebar.textContent).toContain("Saved on this device"));
  element(sidebar, widget).click();
  await vi.waitFor(() => expect(element(sidebar, "progress").getAttribute("value")).toBe("2"));
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());

  available = true;
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(element(sidebar, documentation)).toHaveProperty("checked", false));
  expect(element(sidebar, widget)).toHaveProperty("checked", true);
  expect(githubCommands).toHaveBeenCalledWith("github_set_viewed", expect.objectContaining({
    revision: firstRevision,
    paths   : ["widget.png"],
    viewed  : true,
  }));
  write.resolve(syncedGithubViewed);
  await vi.waitFor(() => expect(sidebar.textContent).not.toContain("Saved on this device"));
});

it.each([
  {
    result : "an empty viewed list",
    update : emptyGithubViewed,
    checked: false,
  },
  {
    result : "a newer revision",
    update : outdatedGithubPull,
    checked: true,
  },
])("keeps marks on access upgrade, clears them on sign-out and handles $result on reconnect", async ({
  update, checked,
}) => {
  let latest = unavailableGithubViewed;
  const target = await openViewedPull((command) => {
    if (command === "github_open_pull") return viewedGithubReview;
    if (command === "github_viewed") return latest;
    if (command === "github_begin_sign_in") {
      return {
        attempt : 1,
        userCode: "ABCD-1234",
        interval: 0.01,
      };
    }
    if (command === "github_poll_sign_in") {
      return {
        status : "connected",
        account: githubAccount,
      };
    }
    return null;
  });
  const widget = "#changed-files input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", true));
  const settings = await openSettingsSection(target, "GitHub");
  githubButton(settings, "Enable private repository access").click();
  await vi.waitFor(() => expect(settings.textContent).toContain("Public and private repositories"));
  await returnToReview(settings);
  await vi.waitFor(() => expect(target.textContent).toContain("Saved on this device"));
  expect(element(target, widget)).toHaveProperty("checked", true);

  const upgraded = await openSettingsSection(target, "GitHub");
  githubButton(upgraded, "Sign out").click();
  await vi.waitFor(() => githubButton(upgraded, "Connect GitHub"));
  await returnToReview(upgraded);
  await vi.waitFor(() => expect(element(target, widget)).toHaveProperty("checked", false));

  latest = update;
  const signedOut = await openSettingsSection(target, "GitHub");
  githubButton(signedOut, "Connect GitHub").click();
  await vi.waitFor(() => expect(signedOut.textContent).toContain("@reviewer"));
  await returnToReview(signedOut);
  await vi.waitFor(() => {
    expect(element(target, widget)).toHaveProperty("checked", checked);
    if (update === outdatedGithubPull) element(target, refreshSelector);
    else expect(target.textContent).not.toContain("Saved on this device");
  });

  latest = outdatedGithubPull;
  const reopened = await reopenOutdatedPull();
  expect(element(reopened, widget)).toHaveProperty("checked", checked);
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());
});

it("syncs the newest viewed mark after reopening a PR with a write in flight", async () => {
  revisionCommands.mockResolvedValue([]);
  const firstWrite = Promise.withResolvers<null>();
  onTestFinished(() => firstWrite.resolve(null));
  let remoteViewed: string[] = [];
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_project_repository") return githubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull" || command === "github_viewed") {
      return {
        ...githubReview,
        viewed: remoteViewed,
      };
    }
    if (command === "github_set_viewed") {
      if (parameters.viewed) await firstWrite.promise;
      remoteViewed = parameters.viewed ? ["widget.png"] : [];
      return {
        revision: firstRevision,
        viewed  : remoteViewed,
      };
    }
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  const widgetBox = "#changed-files input[aria-label='Viewed: widget.png']";
  const initial = await vi.waitFor(() => element(target, widgetBox));
  initial.click();
  await vi.waitFor(() => {
    expect(githubCommands).toHaveBeenCalledWith("github_set_viewed", expect.objectContaining({ viewed: true }));
  });
  await closeGitHubProject(target);
  await vi.waitFor(() => expect(target.querySelector(widgetBox)).toBeNull());
  element(target, "#projects #project-open-110").click();
  const reopened = await vi.waitFor(() => element(target, widgetBox));
  expect(reopened).toHaveProperty("checked", true);
  reopened.click();
  await vi.waitFor(() => expect(element(target, widgetBox)).toHaveProperty("checked", false));
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.objectContaining({ viewed: false }));

  firstWrite.resolve(null);
  await vi.waitFor(() => {
    expect(githubCommands).toHaveBeenCalledWith("github_set_viewed", expect.objectContaining({ viewed: false }));
    expect(remoteViewed).toEqual([]);
    expect(element(target, widgetBox)).toHaveProperty("checked", false);
  });
});

it("ignores stale pull request results after changing pull requests, repositories and accounts", async () => {
  revisionCommands.mockResolvedValue([]);
  const first = Promise.withResolvers<GitHubReview>();
  const second = Promise.withResolvers<GitHubReview>();
  const third = Promise.withResolvers<GitHubReview>();
  const pending = vi.fn().mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({
      ...githubReview,
      ...anotherPull,
      id         : "PR_2",
      description: "Current work",
    })
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise);
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") {
      const isOriginalAccount = parameters.accountId === githubAccount.id;
      return isOriginalAccount ? [githubRepository, otherGithubRepository] : [];
    }
    if (command === "github_pulls") return pullCatalog([githubPull, anotherPull]);
    if (command === "github_open_pull") return pending();
    if (command === "github_begin_sign_in") {
      return {
        attempt : 1,
        userCode: "NEW-1234",
        interval: 0.01,
      };
    }
    if (command === "github_poll_sign_in") {
      return {
        status : "connected",
        account: {
          id                 : 453,
          login              : "new-reviewer",
          privateRepositories: true,
        },
      };
    }
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  await chooseGitHubPull(target, anotherPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain("Current work"));
  const staleResource = 912;
  first.resolve({
    ...githubReview,
    pageResource: staleResource,
  });
  await vi.waitFor(() => expect(closeResource).toHaveBeenCalledWith(staleResource));
  expect(target.textContent).not.toContain(githubReview.description);

  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(pending).toHaveBeenCalledTimes(3));
  await openGitHubRepository(target, otherGithubRepository.fullName);
  second.resolve(githubReview);
  await second.promise;
  flushSync();
  expect(target.textContent).not.toContain(githubReview.description);

  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(pending).toHaveBeenCalledTimes(4));
  const settings = await openSettingsSection(target, "GitHub");
  githubButton(settings, "Switch account").click();
  await vi.waitFor(() => expect(settings.textContent).toContain("@new-reviewer"));
  third.resolve(githubReview);
  await third.promise;
  flushSync();
  expect(target.querySelector("#changed-files")).toBeNull();
  expect(target.textContent).not.toContain(githubReview.description);
});

function pressFocusedKey(key: string): void {
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", {
    key,
    bubbles   : true,
    cancelable: true,
  }));
  flushSync();
}

function selectPickerOption(target: HTMLElement, selector: string, branch: string): void {
  const picker = element(target, selector);
  const options = picker.getAttribute("aria-controls");
  if (picker.getAttribute("aria-expanded") !== "true") picker.click();
  flushSync();
  const option = [...target.querySelectorAll<HTMLButtonElement>(`#${ options } button[value]`)]
    .find(item => item.value === branch);
  if (!option) throw new Error(`Missing option ${ branch } in ${ selector }`);

  option.click();
  flushSync();
}

async function chooseBase(target: HTMLElement, branch: string): Promise<void> {
  const range = await vi.waitFor(() => {
    const tab = element(target, "#review-tab-range");
    expect(tab.getAttribute("aria-disabled")).toBe("false");
    return tab;
  });
  range.click();
  flushSync();
  await vi.waitFor(() => expect(element(target, "#base").getAttribute("aria-disabled")).toBe("false"));
  selectPickerOption(target, "#base", branch);
}

const projectRow = "#projects .project-list .ui-button-row";

async function openWorktreePicker(target: HTMLElement): Promise<HTMLElement> {
  const picker = await vi.waitFor(() => {
    const button = element(target, "#worktree-picker");
    expect(button.getAttribute("aria-disabled")).toBe("false");
    return button;
  });
  picker.click();
  flushSync();
  return picker;
}

async function chooseWorktree(target: HTMLElement, path: string): Promise<void> {
  await openWorktreePicker(target);
  element(target, `#worktree-picker-options button[title="${ path }"]`).click();
}

const main = {
  path  : "/tmp/demo",
  branch: "main",
};
const linked = {
  path  : "/tmp/demo-worktree",
  branch: "topic",
};
const project = {
  id           : 1,
  name         : "demo",
  mainCheckout : main.path,
  worktrees    : [main, linked],
  worktreeError: null,
};
const revisions = {
  defaultBranch : null,
  currentBranch : null,
  remoteBranches: [] as string[],
  branches      : ["main", "topic"],
  hasHead       : true,
};
const mainRevisions = {
  ...revisions,
  defaultBranch: "refs/heads/main",
  currentBranch: "refs/heads/main",
};

it("updates the branch header after an external checkout of the same commit", async () => {
  const initial = {
    ...revisions,
    currentBranch: "refs/heads/main",
    headCommit   : "same-tip",
  };
  const changed = {
    ...initial,
    branches     : [...initial.branches, "external"],
    currentBranch: "refs/heads/external",
  };
  let watcher: Channel<null> | undefined;
  let switched = false;
  worktreeWatchCommands.mockImplementation(async (command, parameters) => {
    if (command === "watch_worktree" && parameters.checkout === main.path) {
      const onChange: unknown = parameters.onChange;
      if (onChange instanceof Channel) watcher = onChange;
    }
    if (command === "refresh_worktree_head") return switched ? changed : null;
    return null;
  });
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValue(initial);

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const branch = await vi.waitFor(() => {
    const picker = element(target, "#branch-picker");
    expect(picker.title).toBe("main");
    expect(watcher).toBeDefined();
    expect(worktreeWatchCommands).toHaveBeenCalledWith("refresh_worktree_head", {
      checkout     : main.path,
      currentBranch: initial.currentBranch,
      headCommit   : initial.headCommit,
    });
    return picker;
  });
  switched = true;
  watcher?.onmessage(null);
  await vi.waitFor(() => expect(branch.title).toBe("external"));
  expect(branch.textContent).toContain("external");
  expect(revisionCommands).not.toHaveBeenCalledWith("fetch_revisions", expect.anything());
});

it("checks HEAD on focus only for the active worktree even when the watcher fails", async () => {
  const initial = {
    ...revisions,
    currentBranch: "refs/heads/topic",
    headCommit   : "1234567890",
  };
  let oldWatcher: Channel<null> | undefined;
  let detached = false;
  worktreeWatchCommands.mockImplementation(async (command, parameters) => {
    if (command === "watch_worktree" && parameters.checkout === main.path) {
      const onChange: unknown = parameters.onChange;
      if (onChange instanceof Channel) oldWatcher = onChange;
    }
    if (command === "watch_worktree" && parameters.checkout === linked.path) throw new Error("Watcher unavailable");
    if (command === "refresh_worktree_head" && detached && parameters.checkout === linked.path) {
      return {
        ...initial,
        currentBranch: null,
      };
    }
    return null;
  });
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValue(initial);

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  await vi.waitFor(() => expect(oldWatcher).toBeDefined());
  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => expect(worktreeWatchCommands).toHaveBeenCalledWith("refresh_worktree_head", {
    checkout     : linked.path,
    currentBranch: initial.currentBranch,
    headCommit   : initial.headCommit,
  }));
  worktreeWatchCommands.mockClear();
  oldWatcher?.onmessage(null);
  detached = true;
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(element(target, "#branch-picker").title).toContain("Detached HEAD"));
  expect(worktreeWatchCommands).toHaveBeenCalledExactlyOnceWith("refresh_worktree_head", {
    checkout     : linked.path,
    currentBranch: initial.currentBranch,
    headCommit   : initial.headCommit,
  });
});

it("opens a project during its background fetch and ignores results after switching projects", async () => {
  const otherPath = "/tmp/another";
  const other = {
    ...project,
    id          : 2,
    name        : "another",
    mainCheckout: otherPath,
    worktrees   : [
      {
        path  : otherPath,
        branch: "main",
      },
    ],
  };
  const interval = 60;
  gitFetchSettings.mockResolvedValue({
    globalSeconds : interval,
    projectSeconds: { [other.id]: 0 },
  });
  const opening = Promise.withResolvers<typeof mainRevisions>();
  const fetched = Promise.withResolvers<typeof mainRevisions>();
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project, other];
    if (command === "fetch_revisions") return fetched.promise;
    if (command === "open_worktree") return parameters.checkout === main.path ? opening.promise : mainRevisions;
    return null;
  });

  const target = render();
  const first = await vi.waitFor(() => element(target, `${ projectRow }[title="${ main.path }"]`));
  const second = element(target, `${ projectRow }[title="${ otherPath }"]`);
  first.click();
  await vi.waitFor(() => expect(revisionCommands).toHaveBeenCalledWith("fetch_revisions", {
    checkout  : main.path,
    background: true,
  }));
  opening.resolve(mainRevisions);
  await vi.waitFor(() => expect(element(target, "#fetch-branches")).not.toHaveProperty("disabled", true));
  second.click();
  await vi.waitFor(() => expect(second.getAttribute("aria-current")).toBe("true"));

  fetched.resolve({
    ...mainRevisions,
    remoteBranches: ["origin/from-first-project"],
  });

  // The application chains multiple promises after invoke resolves.
  await new Promise((resolve) => {
    globalThis.setTimeout(resolve, 0);
  });
  flushSync();
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "fetch_revisions")).toHaveLength(1);
  expect(target.querySelector("button[value='refs/remotes/origin/from-first-project']")).toBeNull();
});

it("reports a background fetch failure by the Git controls and clears it on the next tick", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const interval = 60;
  gitFetchSettings.mockResolvedValue({
    globalSeconds : interval,
    projectSeconds: {},
  });
  const result = {
    ...mainRevisions,
    remoteBranches: ["origin/recovered"],
  };
  const fetch = vi.fn()
    .mockRejectedValueOnce("Credentials unavailable")
    .mockResolvedValue(result);
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") return mainRevisions;
    if (command === "fetch_revisions") return fetch();
    return null;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const button = await vi.waitFor(() => {
    const control = element(target, "#fetch-branches");
    expect(control.title).toContain("Credentials unavailable");
    return control;
  });
  expect(element(target, "#git-action-status").textContent).toBe("");
  expect(fetch).toHaveBeenCalledOnce();

  const tickMilliseconds = 60_000;
  await vi.advanceTimersByTimeAsync(tickMilliseconds);
  await vi.waitFor(() => expect(button.title).toBe(""));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(target.querySelector("button[value='refs/remotes/origin/recovered']")).toBeTruthy();
});

it("promotes Pull when auto-fetch finds incoming commits and restores Fetch after pulling", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  gitFetchSettings.mockResolvedValue({
    globalSeconds : 60,
    projectSeconds: {},
  });
  const initial = {
    ...mainRevisions,
    upstreamBehind: 0,
  };
  const fetching = Promise.withResolvers<typeof initial>();
  const fetch = vi.fn().mockReturnValueOnce(fetching.promise)
    .mockRejectedValueOnce("Offline")
    .mockResolvedValue({
      ...initial,
      upstreamBehind: 3,
    });
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project];
    if (command === "fetch_revisions") return fetch();
    return initial;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const primary = await vi.waitFor(() => element(target, "#fetch-branches"));
  fetching.resolve({
    ...initial,
    upstreamBehind: 1,
  });
  await vi.waitFor(() => expect(primary.textContent.trim()).toBe("Pull 1 commit"));
  expect(primary.title).toBe("Pull 1 commit");
  element(target, "#git-actions").click();
  flushSync();
  expect(element(target, "#git-actions-options [value=fetch]").textContent).toContain("Fetch");
  element(target, "#git-actions").click();

  const tickMilliseconds = 60_000;
  await vi.advanceTimersByTimeAsync(tickMilliseconds);
  await vi.waitFor(() => expect(primary.title).toContain("Automatic fetch failed: Offline"));
  expect(primary.title).toContain("Pull 1 commit");
  await vi.advanceTimersByTimeAsync(tickMilliseconds);
  await vi.waitFor(() => expect(primary.textContent.trim()).toBe("Pull 3 commits"));
  expect(primary.title).toBe("Pull 3 commits");
  primary.click();
  await vi.waitFor(() => expect(primary.textContent.trim()).toBe("Fetch"));
  expect(revisionCommands).toHaveBeenCalledWith("pull_revisions", {
    checkout: main.path,
    rebase  : false,
  });
});

it("uses the active worktree's incoming count when HEAD changes as a shared fetch finishes", async () => {
  gitFetchSettings.mockResolvedValue({
    globalSeconds : 60,
    projectSeconds: {},
  });
  const initial = {
    ...mainRevisions,
    upstreamBehind: 0,
  };
  const topic = {
    ...initial,
    currentBranch: "refs/heads/topic",
  };
  const switched = {
    ...topic,
    currentBranch: "refs/heads/other-topic",
  };
  const updated = {
    ...switched,
    upstreamBehind: 2,
  };
  let watcher: Channel<null> | undefined;
  let changedHead = false;
  worktreeWatchCommands.mockImplementation(async (command, parameters) => {
    if (command === "watch_worktree" && parameters.checkout === linked.path) {
      const onChange: unknown = parameters.onChange;
      if (onChange instanceof Channel) watcher = onChange;
    }
    if (command === "refresh_worktree_head" && changedHead) return switched;
    return null;
  });
  const fetching = Promise.withResolvers<typeof initial>();
  const reading = Promise.withResolvers<typeof topic>();
  const readTopic = vi.fn().mockReturnValueOnce(topic)
    .mockReturnValueOnce(reading.promise)
    .mockReturnValue(updated);
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project];
    if (command === "fetch_revisions") return fetching.promise;
    if (command === "open_worktree" && parameters.checkout === linked.path) return readTopic();
    return initial;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => expect(element(target, "#branch-picker").title).toBe("topic"));
  fetching.resolve({
    ...initial,
    upstreamBehind: 5,
  });
  await vi.waitFor(() => {
    expect(readTopic).toHaveBeenCalledTimes(2);
    expect(watcher).toBeDefined();
  });
  changedHead = true;
  watcher?.onmessage(null);
  await vi.waitFor(() => expect(element(target, "#branch-picker").title).toBe("other-topic"));
  reading.resolve(updated);
  await vi.waitFor(() => expect(element(target, "#pull-branch").textContent.trim()).toBe("Pull 2 commits"));
  expect(revisionCommands.mock.calls.filter(([command]) => command === "fetch_revisions")).toHaveLength(1);
});

it("retries manually when a shared background fetch fails", async () => {
  const interval = 60;
  gitFetchSettings.mockResolvedValue({
    globalSeconds : interval,
    projectSeconds: {},
  });
  const background = Promise.withResolvers<typeof mainRevisions>();
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") return mainRevisions;
    if (command === "fetch_revisions") return parameters.background ? background.promise : mainRevisions;
    return null;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const fetch = await vi.waitFor(() => {
    const button = element(target, "#fetch-branches");
    expect(button).not.toHaveProperty("disabled", true);
    return button;
  });
  fetch.click();
  background.reject(new Error("An interactive credential is required"));
  await vi.waitFor(() => expect(element(target, "#git-action-status").textContent).toContain("Branches updated."));
  expect(revisionCommands).toHaveBeenCalledWith("fetch_revisions", { checkout: main.path });
  expect(fetch.title).toBe("");
});

it("fetches from the working checkout when the preferred checkout is unavailable", async () => {
  const interval = 60;
  gitFetchSettings.mockResolvedValue({
    globalSeconds : interval,
    projectSeconds: {},
  });
  const unavailable = Promise.withResolvers<typeof mainRevisions>();
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") {
      if (parameters.checkout === main.path) throw new Error("Checkout missing");
      return mainRevisions;
    }
    if (command === "fetch_revisions") return parameters.checkout === main.path ? unavailable.promise : mainRevisions;
    return null;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  await vi.waitFor(() => element(target, "#fetch-branches"));
  unavailable.reject(new Error("Checkout missing"));
  await vi.waitFor(() => expect(revisionCommands).toHaveBeenCalledWith("fetch_revisions", {
    checkout  : linked.path,
    background: true,
  }));
});

it("returns control to the PR review while a Settings animation is still pending", async () => {
  const target = await openPullOverview(githubReview);
  const gear = element(target, "#projects button[title=Settings]");
  const toggle = element(target, "button[aria-controls=projects]");
  gear.click();
  const settings = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  const dismiss = element(target, "button[aria-label='Dismiss settings']");
  const duration = 150;
  const animation = settings.animate({ opacity: [1, 0] }, duration);
  animation.pause();
  onTestFinished(() => animation.finish());

  githubButton(settings, "Return to review").click();
  await tick();
  expect(element(target, "main:has(#projects)").inert).toBe(false);
  expect(settings.inert).toBe(true);
  expect(dismiss.closest("[inert]")).not.toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(gear));
  toggle.click();
  flushSync();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await vi.waitFor(() => expect(settings.isConnected).toBe(false));
});

it("reopens Settings during dismissal with a fresh, focused General page", async () => {
  revisionCommands.mockResolvedValue([]);
  const target = render();
  const settings = await openSettingsSection(target, "About");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  element(settings, "button[aria-label='Close settings']").click();
  await tick();
  element(target, "#projects button[title=Settings]").click();
  flushSync();
  await vi.runOnlyPendingTimersAsync();

  const reopened = element(target, "main[aria-label=Settings]:not([inert])");
  expect(element(reopened, "h1").textContent).toBe("General");
  expect(document.activeElement).toBe(githubButton(reopened, "General"));
  await returnToReview(reopened);
});

it("dismisses Settings from outside the sheet after the active field saves", async () => {
  revisionCommands.mockResolvedValueOnce([]);
  const saved = Promise.withResolvers<GitFetchSettings>();
  const target = render();
  const gear = element(target, "#projects button[title=Settings]");
  gear.click();
  const settings = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  const field = await vi.waitFor(() => {
    const input = settings.querySelector<HTMLInputElement>("#git-fetch-interval");
    if (!input) throw new Error("Missing Git fetch interval");
    return input;
  });
  gitFetchSettings.mockReturnValueOnce(saved.promise);
  field.focus();
  field.value = "60";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.blur();
  flushSync();
  element(target, "button[aria-label='Dismiss settings']").click();
  await tick();
  expect(settings.isConnected).toBe(true);
  saved.resolve({
    globalSeconds : 60,
    projectSeconds: {},
  });
  await vi.waitFor(() => expect(settings.isConnected).toBe(false));
  expect(document.activeElement).toBe(gear);
});

it("keeps GitHub and About in Global settings and returns to General when choosing a project", async () => {
  revisionCommands.mockResolvedValueOnce([project]);
  const target = render();
  await vi.waitFor(() => element(target, projectRow));
  const settings = await openSettingsSection(target, "GitHub");
  const sidebar = element(settings, "aside");
  const sections = element(sidebar, "nav");

  for (const section of ["GitHub", "About"]) {
    githubButton(sections, section).click();
    flushSync();
    expect(element(settings, "h1").textContent).toBe(section);
    if (section === "About") {
      expect(settings.textContent).toContain(`Version ${ tauriConfig.version }`);
      expect(githubButton(settings, "Check for Updates").disabled).toBe(true);
      expect(settings.textContent).toContain("Updates are unavailable");
    }

    selectPickerOption(sidebar, "#settings-scope", String(project.id));
    expect(element(settings, "h1").textContent).toBe("General");
    expect(sections.textContent).not.toContain("GitHub");
    expect(sections.textContent).not.toContain("About");
    githubButton(sections, "File categories").click();
    selectPickerOption(sidebar, "#settings-scope", "");
    expect(element(settings, "h1").textContent).toBe("File categories");
    expect(sections.textContent).toContain("GitHub");
    expect(sections.textContent).toContain("About");
  }
});

it("saves an interval override of zero and can restore inheritance", async () => {
  const interval = 60;
  const inherited = {
    globalSeconds : interval,
    projectSeconds: {},
  };
  gitFetchSettings.mockResolvedValueOnce(inherited)
    .mockResolvedValueOnce({
      ...inherited,
      projectSeconds: { [project.id]: 0 },
    })
    .mockResolvedValueOnce(inherited);
  revisionCommands.mockResolvedValueOnce([project]);
  const target = render();
  await vi.waitFor(() => element(target, projectRow));
  element(target, "#projects button[title=Settings]").click();
  const screen = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  selectPickerOption(screen, "#settings-scope", String(project.id));
  const field = await vi.waitFor(() => {
    const input = screen.querySelector<HTMLInputElement>("#git-fetch-interval");
    expect(input?.value).toBe(String(interval));
    if (!input) throw new Error("Missing Git fetch interval");
    return input;
  });
  field.value = "29";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new FocusEvent("blur"));
  await vi.waitFor(() => expect(screen.textContent).toContain("Enter 0 or a whole number"));
  expect(gitFetchSettings).toHaveBeenCalledTimes(1);

  field.value = "0";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new FocusEvent("blur"));
  await vi.waitFor(() => expect(screen.textContent).toContain("Auto-fetch is off for this project."));
  expect(gitFetchSettings).toHaveBeenCalledWith("save_git_fetch_interval", {
    projectId: project.id,
    seconds  : 0,
    version  : "missing",
  });
  element(screen, "form:has(#git-fetch-interval) button").click();
  await vi.waitFor(() => expect(field.value).toBe(String(interval)));
  expect(gitFetchSettings).toHaveBeenLastCalledWith("save_git_fetch_interval", {
    projectId: project.id,
    seconds  : null,
    version  : "missing",
  });
});

const websiteProject = {
  ...project,
  id          : 2,
  name        : "website",
  mainCheckout: "/tmp/website",
  worktrees   : [
    {
      path  : "/tmp/website",
      branch: "main",
    },
  ],
};

it("reopens the last project and worktree in its previous review mode", async () => {
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project, websiteProject];
    if (command === "open_worktree") return mainRevisions;
    return null;
  });
  const first = render();
  const row = await vi.waitFor(() => element(first, "#project-open-1"));
  row.click();
  await chooseWorktree(first, linked.path);
  const worktreeTab = "#review-tab-worktree";
  await vi.waitFor(() => expect(element(first, worktreeTab).getAttribute("aria-disabled")).toBe("false"));
  element(first, worktreeTab).click();
  await vi.waitFor(() => expect(element(first, worktreeTab).getAttribute("aria-selected")).toBe("true"));

  const reopened = render();
  await vi.waitFor(() => {
    expect(element(reopened, "#project-open-1").getAttribute("aria-current")).toBe("true");
    expect(element(reopened, "#worktree-picker").textContent).toContain("demo-worktree");
    expect(element(reopened, worktreeTab).getAttribute("aria-selected")).toBe("true");
  });
});

it("waits for the SQLite review write before closing the window", async () => {
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") return mainRevisions;
    return null;
  });
  const pending = Promise.withResolvers<null>();
  reviewSessionWrites.mockReturnValueOnce(pending.promise);
  const target = render();
  const row = await vi.waitFor(() => element(target, "#project-open-1"));
  row.click();
  await vi.waitFor(() => expect(reviewSessionWrites).toHaveBeenCalledWith(expect.objectContaining({
    projectId: project.id,
    session  : expect.objectContaining({ checkout: main.path }),
  })));

  const closeRequested = windowControls.onCloseRequested.mock.calls.at(0)?.[0];
  if (!closeRequested) throw new Error("Window close handler is missing");

  let finished = false;
  const closing = closeRequested().then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(finished).toBe(false);
  pending.resolve(null);
  await closing;
  expect(finished).toBe(true);
});

function projectAction(target: HTMLElement, name: string, action: string): void {
  const trigger = element(target, `button[aria-label="Actions for ${ name }"]`);
  trigger.click();
  flushSync();
  element(target, `#${ trigger.getAttribute("aria-controls") } button[value="${ action }"]`).click();
}

it("keeps each project's Range review when switching, closing, and relaunching", async () => {
  const second = "#project-open-2";
  const targetBranch = "refs/heads/topic";
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project, websiteProject];
    if (command === "open_worktree") return mainRevisions;
    if (command === "compare_revisions") {
      return {
        baseLabel  : "HEAD",
        targetLabel: parameters?.target,
        base       : "current",
        start      : "current",
        end        : "topic",
        files      : [],
        update     : "current",
      };
    }
    return null;
  });
  const target = render();
  const first = await vi.waitFor(() => element(target, "#project-open-1"));
  first.click();
  await vi.waitFor(() => expect(element(target, "#target").getAttribute("aria-disabled")).toBe("false"));
  selectPickerOption(target, "#target", targetBranch);
  await vi.waitFor(() => expect(element(target, "#target").textContent).toContain("topic"));
  element(target, second).click();
  await vi.waitFor(() => {
    expect(element(target, second).getAttribute("aria-current")).toBe("true");
    expect(element(target, "#target").textContent).toContain("Choose a branch");
  });
  first.click();
  await vi.waitFor(() => expect(element(target, "#target").textContent).toContain("topic"));

  projectAction(target, "demo", "close");
  await vi.waitFor(() => expect(target.querySelector("#worktree-picker")).toBeNull());
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "save_project_sidebar")).toBe(false);
  first.click();
  await vi.waitFor(() => expect(element(target, "#target").textContent).toContain("topic"));

  element(target, second).click();
  await vi.waitFor(() => expect(element(target, second).getAttribute("aria-current")).toBe("true"));
  projectAction(target, "website", "close");
  await vi.waitFor(() => expect(target.querySelector("#worktree-picker")).toBeNull());
  const reopened = render();
  await vi.waitFor(() => {
    expect(element(reopened, second).getAttribute("aria-current")).toBe("true");
    expect(element(reopened, "#target").textContent).toContain("Choose a branch");
  });
});

it("resumes saving the Work tree review after a successful refresh retry", async () => {
  loadWorktreePatches = true;
  let worktreeError: string | null = null;
  const patches = ["first.txt", "second.txt"].map(path => ({
    status      : "A",
    path,
    previousPath: null,
    patch       : "@@ -0,0 +1 @@\n+new\n",
    side        : "unstaged",
    fingerprint : path,
    reviewed    : false,
  }));
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") return mainRevisions;
    if (command === "open_worktree_review") {
      if (worktreeError !== null) throw new Error(worktreeError);

      return patches;
    }
    return null;
  });
  const first = render();
  const row = await vi.waitFor(() => element(first, "#project-open-1"));
  row.click();
  const file = "[title='second.txt']";
  const second = await vi.waitFor(() => sidebarRow(first, `${ file }:not(:disabled)`));
  second.click();
  await vi.waitFor(() => expect(reviewSessionWrites).toHaveBeenLastCalledWith(expect.objectContaining({
    session: expect.objectContaining({ file: expect.stringContaining("second.txt") }),
  })));
  projectAction(first, "demo", "close");
  await vi.waitFor(() => expect(sidebarTree(first)?.querySelector(file) ?? null).toBeNull());
  const writesBeforeRetry = reviewSessionWrites.mock.calls.length;

  worktreeError = "Could not restore Work tree";
  const reopened = render();
  const alert = "[role=alert]";
  await vi.waitFor(() => expect(element(reopened, alert).textContent).toContain("Could not restore Work tree"));
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(reopened, "#worktree-review:not(:disabled)"));
  worktreeError = "Git is still unavailable";
  refresh.click();
  await vi.waitFor(() => expect(element(reopened, alert).textContent).toContain("Git is still unavailable"));
  expect(reviewSessionWrites).toHaveBeenCalledTimes(writesBeforeRetry);

  worktreeError = null;
  refresh.click();
  const splitSelector = "[aria-label='Diff layout'] button:last-child:not(:disabled)";
  const split = await vi.waitFor(() => element(reopened, splitSelector));
  split.click();
  await vi.waitFor(() => expect(reviewSessionWrites).toHaveBeenLastCalledWith(expect.objectContaining({
    session: expect.objectContaining({
      layout: "split",
      file  : expect.stringContaining("second.txt"),
    }),
  })));
  expect(sidebarRow(reopened, file).getAttribute("aria-selected")).toBe("true");
});

const comparisonReviewTabs = ["commit", "range"];
it.each(comparisonReviewTabs)("resumes saving a %s review after a successful refresh retry", async (tab) => {
  let gitError: string | null = "Git is temporarily unavailable";
  let headCommit = "recent";
  const older = {
    id       : "older",
    subject  : "Earlier changes",
    author   : "Alex Rivera",
    timestamp: null,
  };
  const file = {
    status      : "A",
    path        : "notes.txt",
    previousPath: null,
    patch       : "@@ -0,0 +1 @@\n+new\n",
  };
  const session = {
    checkout: main.path,
    tab,
    commit  : tab === "commit" ? older.id : "",
    range   : {
      base  : "refs/heads/main",
      target: "HEAD",
      mode  : "between",
    },
    layout   : "split",
    file     : null,
    offset   : 0,
    collapsed: null,
  };
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") {
      return {
        ...revisions,
        headCommit,
      };
    }
    if (command === "open_commit_history") {
      const latest = {
        ...older,
        id: headCommit,
      };
      return {
        tip          : headCommit,
        total        : 2,
        offset       : 0,
        pageSize     : 100,
        selectedIndex: parameters?.selected === older.id ? 1 : null,
        commits      : [latest, older],
      };
    }
    if (command === "open_commit" || command === "compare_revisions") {
      if (gitError !== null) throw new Error(gitError);

      return {
        files : [file],
        update: "current",
      };
    }
    return null;
  });
  await invoke("remember_review_project", { projectId: project.id });
  await invoke("save_review_session", {
    projectId: project.id,
    session,
  });
  reviewSessionWrites.mockClear();
  const target = render();
  const alert = "[role=alert]";
  await vi.waitFor(() => expect(element(target, alert).textContent).toContain("Git is temporarily unavailable"));
  headCommit = "new-tip";
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#worktree-review:not(:disabled)"));
  gitError = "Git is still unavailable";
  refresh.click();
  await vi.waitFor(() => expect(element(target, alert).textContent).toContain("Git is still unavailable"));
  expect(reviewSessionWrites).not.toHaveBeenCalled();

  gitError = null;
  refresh.click();
  const unifiedSelector = "[aria-label='Diff layout'] button:first-child:not(:disabled)";
  const unified = await vi.waitFor(() => element(target, unifiedSelector));
  unified.click();
  await vi.waitFor(() => expect(reviewSessionWrites).toHaveBeenLastCalledWith(expect.objectContaining({
    session: expect.objectContaining({
      tab,
      commit: session.commit,
      range : session.range,
      layout: "unified",
    }),
  })));
});

const branchDeletionScenarios = ["on disk", "during the startup fetch"];
it.each(branchDeletionScenarios)("reopens Range when its saved target disappears %s", async (deletion) => {
  let branchExists = true;
  const remote = "origin/release";
  const fetch = Promise.withResolvers<typeof mainRevisions>();
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") {
      return {
        ...mainRevisions,
        remoteBranches: branchExists || deletion === "during the startup fetch" ? [remote] : [],
      };
    }
    if (command === "fetch_revisions") return fetch.promise;
    if (command === "compare_revisions") {
      return {
        baseLabel  : "HEAD",
        targetLabel: remote,
        files      : [],
        update     : "current",
      };
    }
    return null;
  });
  const target = render();
  const row = await vi.waitFor(() => element(target, "#project-open-1"));
  row.click();
  await vi.waitFor(() => expect(element(target, "#target").getAttribute("aria-disabled")).toBe("false"));
  selectPickerOption(target, "#target", `refs/remotes/${ remote }`);
  await vi.waitFor(() => expect(element(target, "#target").textContent).toContain(remote));
  projectAction(target, "demo", "close");
  await vi.waitFor(() => expect(target.querySelector("#target")).toBeNull());

  branchExists = false;
  if (deletion === "during the startup fetch") {
    const fetchSeconds = 60;
    gitFetchSettings.mockResolvedValue({
      globalSeconds : fetchSeconds,
      projectSeconds: {},
    });
  }
  const reopened = render();
  if (deletion === "during the startup fetch") {
    await vi.waitFor(() => expect(element(reopened, "#target").textContent).toContain(remote));
    fetch.resolve(mainRevisions);
  }
  await vi.waitFor(() => {
    expect(element(reopened, "#review-tab-range").getAttribute("aria-selected")).toBe("true");
    expect(element(reopened, "#base").textContent).toContain("HEAD");
    expect(element(reopened, "#target").textContent).toContain("Choose a branch");
    expect(element(reopened, "[role=alert]").textContent).toContain("saved comparison branch is unavailable");
  });
  const comparisons = revisionCommands.mock.calls.filter(([command]) => command === "compare_revisions");
  expect(comparisons).toHaveLength(deletion === "on disk" ? 1 : 2);
});

it("returns to the same commit, diff layout, file, and scroll position after reopening", async () => {
  const shortViewport = 120;
  viewportHeight = shortViewport;
  const latest = {
    id       : "recent",
    subject  : "Recent changes",
    author   : "Alex Rivera",
    timestamp: null,
  };
  const older = {
    ...latest,
    id     : "older",
    subject: "Older changes",
  };
  const lineCount = 60;
  const added = Array.from({ length: lineCount }, (_, index) => `+ line ${ index }`).join("\n");
  let canReadCommit = true;
  const changedFiles = ["first.txt", "pnpm-lock.yaml"].map(path => ({
    status      : "A",
    path,
    previousPath: null,
    patch       : `@@ -0,0 +1,${ lineCount } @@\n${ added }\n`,
  }));
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") return revisions;
    if (command === "open_commit_history") {
      return {
        tip          : latest.id,
        total        : 2,
        offset       : 0,
        pageSize     : 100,
        selectedIndex: parameters?.selected === older.id ? 1 : null,
        commits      : [latest, older],
      };
    }
    if (command === "open_commit") {
      if (!canReadCommit) throw new Error("Git is temporarily unavailable");

      return {
        baseLabel  : "Parent",
        targetLabel: "Commit",
        mode       : "between",
        start      : "parent",
        end        : parameters?.commit,
        files      : changedFiles,
        update     : "current",
      };
    }
    return null;
  });
  const target = render();
  const projectButton = await vi.waitFor(() => element(target, "#project-open-1"));
  projectButton.click();
  const commitTab = await vi.waitFor(() => element(target, "#review-tab-commit:not([aria-disabled=true])"));
  commitTab.click();
  const commit = await vi.waitFor(() => element(target, "#review-panel-commit button[title='Older changes']"));
  commit.click();
  await vi.waitFor(() => expect(commit.getAttribute("aria-checked")).toBe("true"));
  const split = "[aria-label='Diff layout'] button:last-child";
  const splitButton = await vi.waitFor(() => element(target, `${ split }:not(:disabled)`));
  splitButton.click();
  const file = "[title='pnpm-lock.yaml']";
  const streamSelector = "[aria-label='File diffs']";
  const stream = element(target, streamSelector);
  const fileButton = await vi.waitFor(() => {
    expect(diffPanes(target, "[data-diff-type=split]").length).toBeGreaterThan(0);
    return sidebarRow(target, `${ file }:not(:disabled)`);
  });
  fileButton.click();
  await vi.waitFor(() => expect(stream.scrollTop).toBeGreaterThan(0));
  const disclosure = "#file-review-1 [data-review-disclosure]";
  element(target, disclosure).click();
  await vi.waitFor(() => expect(element(target, disclosure).getAttribute("aria-expanded")).toBe("true"));
  const fileOffset = 45;
  const scrollTop = stream.scrollTop + fileOffset;
  stream.scrollTop = scrollTop;
  stream.dispatchEvent(new Event("scroll"));
  projectAction(target, "demo", "close");
  await vi.waitFor(() => expect(target.querySelector(streamSelector)).toBeNull());

  canReadCommit = false;
  const unavailable = render();
  await vi.waitFor(() => {
    expect(element(unavailable, "[role=alert]").textContent).toContain("Git is temporarily unavailable");
  });
  canReadCommit = true;

  const reopened = render();
  await vi.waitFor(() => {
    const reopenedCommit = element(reopened, "#review-panel-commit button[title='Older changes']");
    expect(reopenedCommit.getAttribute("aria-checked")).toBe("true");
    expect(element(reopened, split).getAttribute("aria-pressed")).toBe("true");
    expect(sidebarRow(reopened, file).getAttribute("aria-selected")).toBe("true");
    expect(element(reopened, streamSelector).scrollTop).toBe(scrollTop);
    expect(element(reopened, disclosure).getAttribute("aria-expanded")).toBe("true");
  });
});

function pinnedNames(target: HTMLElement): string[] {
  return [...target.querySelectorAll('[aria-label="Pinned projects"] .ui-button-row strong')]
    .map(row => row.textContent);
}

it("finds projects by display name or checkout path without filtering the pinned list", async () => {
  checkoutHomePrefix = "/tmp/";
  const pinned = {
    ...project,
    pinPosition: 0,
    worktrees  : [
      ...project.worktrees,
      {
        path  : "/tmp/worktrees/topic",
        branch: "topic",
      },
    ],
  };
  const unavailable = {
    ...websiteProject,
    id               : 3,
    name             : "Archive",
    mainCheckout     : null,
    lastKnownCheckout: "/media/removable/archive",
    worktrees        : [],
  };
  revisionCommands.mockResolvedValueOnce([pinned, websiteProject, unavailable]).mockResolvedValue(null);
  const target = render();
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["demo"]));
  const search = target.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
  search.focus();
  const press = (key: string): void => {
    target.ownerDocument.activeElement?.dispatchEvent(new KeyboardEvent("keydown", {
      key,
      bubbles: true,
    }));
    flushSync();
  };
  const query = (value: string): void => {
    search.value = value;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  const results = (): HTMLElement => element(target, '[aria-label="Project search results"]');

  query(" WEBSITE ");
  expect(results().textContent).toContain("website");
  expect(results().textContent).not.toContain("demo");
  query("~/worktrees/topic");
  expect(results().textContent).toContain("demo");
  expect(results().textContent).toContain("~/worktrees/topic");
  expect(pinnedNames(target)).toEqual(["demo"]);
  expect(element(target, '[aria-label="Other projects"]').textContent).toContain("website");
  press("ArrowDown");
  expect(document.activeElement?.textContent).toContain("demo");
  press("ArrowUp");
  expect(document.activeElement).toBe(search);
  search.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  flushSync();
  expect(results().textContent).toContain("demo");
  query("/media/removable");
  expect(results().textContent).toContain("Archive");
  expect(results().querySelector("button")?.disabled).toBe(true);
  query("nothing-here");
  expect(results().textContent).toContain("No matching projects");
  press("Escape");
  expect(search.value).toBe("");
  expect(target.querySelector('[aria-label="Project search results"]')).toBeNull();
});

it("renames an open project inline and keeps its checkout path searchable", async () => {
  const saveName = vi.fn()
    .mockRejectedValueOnce("Could not save the display name")
    .mockResolvedValue("Demo Workspace");
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project, websiteProject];
    if (command === "rename_project") return saveName();
    if (command === "open_worktree") return revisions;
    return null;
  });
  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  const search = target.querySelector<HTMLInputElement>('input[aria-label="Search projects"]')!;
  search.value = "demo";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  element(target, '[aria-label="Project search results"] button').click();
  await vi.waitFor(() => expect(document.activeElement?.id).toBe(row.id));
  expect(target.querySelector("#worktree-picker")).toBeTruthy();

  projectAction(target, "demo", "rename");
  flushSync();
  const field = target.querySelector<HTMLInputElement>("#project-display-name")!;
  expect(field.value).toBe("demo");
  await vi.waitFor(() => expect(document.activeElement?.id).toBe(field.id));
  expect(field.form?.textContent).toContain(project.mainCheckout);
  field.value = "  Demo Workspace  ";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const submit = (): void => {
    field.form?.dispatchEvent(new Event("submit", {
      bubbles   : true,
      cancelable: true,
    }));
  };
  submit();
  await vi.waitFor(() => expect(field.form?.querySelector('[role="alert"]')?.textContent).toContain("Could not save"));
  expect(field.value).toBe("  Demo Workspace  ");
  submit();
  await vi.waitFor(() => expect(element(target, projectRow).textContent).toContain("Demo Workspace"));
  expect(invoke).toHaveBeenCalledWith("rename_project", {
    projectId: project.id,
    name     : "Demo Workspace",
  });
  expect(element(target, ".app-bar").textContent).toContain("Demo Workspace");
  expect(element(target, projectRow).getAttribute("title")).toBe(project.mainCheckout);
  search.value = project.mainCheckout;
  search.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  expect(element(target, '[aria-label="Project search results"]').textContent).toContain("Demo Workspace");
});

function dragProject(item: HTMLElement, type: string, dataTransfer: DataTransfer): void {
  // Happy DOM exposes DragEvent as Event without the drag coordinates or payload.
  const event = new MouseEvent(type, {
    bubbles   : true,
    cancelable: true,
    clientY   : 1,
  });
  item.dispatchEvent(Object.assign(event, { dataTransfer }));
}

it("pins projects into their own section and saves the order chosen from the menu", async () => {
  revisionCommands.mockResolvedValueOnce([project, websiteProject]).mockResolvedValue(null);
  const target = render();
  await vi.waitFor(() => element(target, projectRow));

  projectAction(target, "demo", "pin");
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["demo"]));
  projectAction(target, "website", "pin");
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["demo", "website"]));

  projectAction(target, "website", "up");
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["website", "demo"]));
  expect(invoke).toHaveBeenCalledWith("save_project_sidebar", {
    previousPinnedProjectIds: [1, 2],
    pinnedProjectIds        : [2, 1],
    visibility              : null,
  });

  const grip = element(target, 'button[aria-label="Reorder website"]');
  grip.focus();
  grip.dispatchEvent(new KeyboardEvent("keydown", {
    key       : "ArrowDown",
    altKey    : true,
    bubbles   : true,
    cancelable: true,
  }));
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["demo", "website"]));
  expect(document.activeElement).toBe(grip);
  projectAction(target, "demo", "unpin");
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["website"]));
  expect(element(target, '#projects [aria-label="Other projects"]').textContent).toContain("demo");
});

it("skips a stale checkout when removing the active project and restores the pin with Undo", async () => {
  const stale = "/tmp/stale-checkout";
  revisionCommands.mockImplementation(async (command, parameters) => {
    if (command === "list_projects") {
      return [
        {
          ...project,
          pinPosition: 0,
        },
        {
          id          : 3,
          name        : "stale",
          mainCheckout: stale,
          worktrees   : [
            {
              path  : stale,
              branch: "main",
            },
          ],
          worktreeError: null,
          pinPosition  : 1,
        },
        {
          ...websiteProject,
          pinPosition: 2,
        },
      ];
    }
    if (command === "open_worktree") {
      if (parameters?.checkout === stale) throw new Error("Checkout is missing");
      return revisions;
    }
    return null;
  });
  const target = render();
  const demo = `${ projectRow }[title="${ main.path }"]`;
  const fallback = `${ projectRow }[title="${ websiteProject.mainCheckout }"]`;
  const row = await vi.waitFor(() => element(target, demo));
  row.click();
  await vi.waitFor(() => expect(element(target, demo).getAttribute("aria-current")).toBe("true"));

  projectAction(target, "demo", "remove");
  const undo = await vi.waitFor(() => {
    expect(element(target, fallback).getAttribute("aria-current")).toBe("true");
    return element(target, 'button[aria-label="Undo project removal"]');
  });
  expect(target.querySelector(demo)).toBeNull();

  undo.click();
  await vi.waitFor(() => expect(element(target, demo).getAttribute("aria-current")).toBe("true"));
  expect(pinnedNames(target)).toEqual(["demo", "stale", "website"]);
});

it("keeps a project in place when saving a removal fails", async () => {
  revisionCommands.mockResolvedValueOnce([
    {
      ...project,
      pinPosition: 0,
    },
  ]).mockRejectedValue("Database busy");
  const target = render();
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["demo"]));

  projectAction(target, "demo", "remove");
  await vi.waitFor(() => expect(element(target, '[role="alert"]').textContent).toBe("Database busy"));
  expect(pinnedNames(target)).toEqual(["demo"]);
  expect(target.querySelector('button[aria-label="Undo project removal"]')).toBeNull();
});

it("returns to the welcome screen after removing the last project and lets it be added again", async () => {
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project];
    if (command === "open_worktree") return revisions;
    if (command === "register_project") {
      return {
        project,
        checkout: main.path,
      };
    }
    return null;
  });
  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  await vi.waitFor(() => expect(row.getAttribute("aria-current")).toBe("true"));

  projectAction(target, "demo", "remove");
  await vi.waitFor(() => {
    expect(target.querySelector(projectRow)).toBeNull();
    expect(target.querySelector("#worktree-picker")).toBeNull();
  });

  await chooseAddProject(target, "local");
  await vi.waitFor(() => expect(element(target, projectRow).getAttribute("aria-current")).toBe("true"));
  expect(target.querySelector('button[aria-label="Undo project removal"]')).toBeNull();
});

it("keeps the current review open when removing and restoring a different project", async () => {
  revisionCommands.mockResolvedValueOnce([project, websiteProject])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValue(null);
  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  await vi.waitFor(() => expect(row.getAttribute("aria-current")).toBe("true"));

  projectAction(target, "website", "remove");
  const undo = await vi.waitFor(() => element(target, 'button[aria-label="Undo project removal"]'));
  expect(target.querySelectorAll(projectRow)).toHaveLength(1);
  expect(row.getAttribute("aria-current")).toBe("true");

  undo.click();
  await vi.waitFor(() => expect(target.querySelectorAll(projectRow)).toHaveLength(2));
  expect(row.getAttribute("aria-current")).toBe("true");
});

it("opens the GitHub mark in the browser without selecting the project", async () => {
  revisionCommands.mockResolvedValueOnce([
    project,
    {
      ...websiteProject,
      githubRepository: { fullName: "acme/website" },
    },
  ]);
  const target = render();
  const button = await vi.waitFor(() => element(target, "button[aria-label='Open acme/website on GitHub']"));
  expect(target.querySelectorAll(".project-row .github-indicator")).toHaveLength(1);
  button.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("open_external_url", {
    url: "https://github.com/acme/website",
  }));
  expect(revisionCommands.mock.calls.some(([command]) => command === "open_worktree")).toBe(false);
  expect(target.querySelector(".project-open[aria-current]")).toBeNull();
});

it("shows the saved icon and repository link in the collapsed toolbar for a GitHub-only project", async () => {
  projectIcons.mockResolvedValue({
    files : [],
    choice: {
      kind : "letters",
      text : "AW",
      color: "Violet",
    },
  });
  const target = await openPullOverview(githubReview);
  const toolbar = element(target, ".app-bar");
  const toggle = element(target, "button[aria-controls=projects]");
  const link = "button[aria-label='Open acme/widgets on GitHub']";
  expect(toolbar.textContent).not.toContain("AW");
  expect(toolbar.querySelector(link)).toBeNull();
  toggle.click();
  flushSync();
  expect(toolbar.textContent).toContain("AW");
  expect(toolbar.textContent).toContain("acme/widgets");
  revisionCommands.mockRejectedValueOnce(new Error("Browser unavailable"));
  element(toolbar, link).click();
  expect(invoke).toHaveBeenCalledWith("open_external_url", { url: "https://github.com/acme/widgets" });
  const error = "Couldn’t open GitHub in your browser.";
  await vi.waitFor(() => expect(target.textContent).toContain(error));
  element(toolbar, link).click();
  await vi.waitFor(() => expect(target.textContent).not.toContain(error));
  toggle.click();
  flushSync();
  expect(toolbar.textContent).not.toContain("AW");
  expect(toolbar.querySelector(link)).toBeNull();
  expect(projectIcons).toHaveBeenCalledTimes(1);
});

it("keeps a local project's detected icon without a GitHub button when collapsing Projects mid-rename", async () => {
  const source = "data:image/png;base64,AAAA";
  projectIcons.mockResolvedValue({
    files: [
      {
        path: "favicon.png",
        src : source,
      },
    ],
    choice: null,
  });
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValue(mainRevisions);
  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  await vi.waitFor(() => element(target, "#branch-picker"));
  projectAction(target, "demo", "rename");
  await vi.waitFor(() => element(target, "#project-display-name"));
  element(target, "button[aria-controls=projects]").click();
  flushSync();
  const toolbar = element(target, ".app-bar");
  expect(element(toolbar, "img").getAttribute("src")).toBe(source);
  expect(toolbar.querySelector("button[aria-label$='on GitHub']")).toBeNull();
});

async function openProjectIconPicker(target: HTMLElement, button: HTMLElement): Promise<HTMLElement> {
  button.click();
  return vi.waitFor(() => element(target, "dialog[open]"));
}

it("uses the current image when choosing a detected path again", async () => {
  const path = "public/favicon.png";
  const updated = "data:image/png;base64,AAAB";
  projectIcons.mockImplementation(async (command) => {
    if (command === "choose_project_icon") {
      return {
        path,
        src: updated,
      };
    }
    return {
      choice: null,
      files : [
        {
          path,
          src: "data:image/png;base64,AAAA",
        },
      ],
    };
  });
  revisionCommands.mockResolvedValueOnce([project]);
  const target = render();
  const button = await vi.waitFor(() => element(target, "button[aria-label='Change icon for demo']"));
  const picker = await openProjectIconPicker(target, button);
  githubButton(picker, "Choose image…").click();
  await vi.waitFor(() => expect(element(button, "img").getAttribute("src")).toBe(updated));
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(target.querySelector("dialog")).toBeNull());
  expect(element(button, "img").getAttribute("src")).toBe(updated);
});

it("uses a detected project icon on a separate control without opening the project", async () => {
  const file = {
    path: "public/favicon.png",
    src : "data:image/png;base64,AAAA",
  };
  projectIcons.mockResolvedValue({
    files : [file],
    choice: null,
  });
  revisionCommands.mockResolvedValueOnce([project]);
  const target = render();
  const icon = await vi.waitFor(() => element(target, "button[aria-label='Change icon for demo'] img"));
  expect(icon.getAttribute("src")).toBe(file.src);
  expect(icon.getAttribute("draggable")).toBe("false");
  expect(element(target, "#project-open-1").contains(icon)).toBe(false);
});

it("previews a project file, saves it across relaunch, and returns to automatic detection", async () => {
  const files = [
    {
      path: "favicon.png",
      src : "data:image/png;base64,AAAA",
    },
    {
      path: "public/logo.svg",
      src : "data:image/svg+xml;base64,AAAB",
    },
  ] as const;
  let choice: unknown = null;
  projectIcons.mockImplementation(async (command, parameters) => {
    if (command === "save_project_icon") choice = parameters.choice;
    return {
      files,
      choice,
    };
  });
  revisionCommands.mockResolvedValue([project]);
  const trigger = "button[aria-label='Change icon for demo']";
  const source = (target: HTMLElement): string | null => element(target, `${ trigger } img`).getAttribute("src");
  const target = render();
  await vi.waitFor(() => expect(source(target)).toBe(files[0].src));
  let picker = await openProjectIconPicker(target, element(target, trigger));
  element(picker, "button[title='public/logo.svg']").click();
  flushSync();
  expect(source(target)).toBe(files[1].src);
  githubButton(picker, "Cancel").click();
  await vi.waitFor(() => expect(source(target)).toBe(files[0].src));
  projectAction(target, "demo", "icon");
  picker = await vi.waitFor(() => element(target, "dialog[open]"));
  element(picker, "button[title='public/logo.svg']").click();
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(target.querySelector("dialog")).toBeNull());
  const reopened = render();
  await vi.waitFor(() => expect(source(reopened)).toBe(files[1].src));
  picker = await openProjectIconPicker(reopened, element(reopened, trigger));
  githubButton(picker, "Automatic").click();
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(source(reopened)).toBe(files[0].src));
  expect(choice).toBeNull();
});

it("follows a manually selected image inside the checkout and keeps failed saves editable", async () => {
  const file = {
    path: "branding/product.png",
    src : "data:image/png;base64,AAAA",
  };
  projectIcons.mockImplementation(async (command) => {
    if (command === "choose_project_icon") return file;
    if (command === "save_project_icon") throw new Error("Cannot save project icon");
    return {
      choice: null,
      files : [],
    };
  });
  revisionCommands.mockResolvedValueOnce([project]);
  const target = render();
  const button = await vi.waitFor(() => element(target, "button[aria-label='Change icon for demo']"));
  const picker = await openProjectIconPicker(target, button);
  githubButton(picker, "Choose image…").click();
  await vi.waitFor(() => expect(element(button, "img").getAttribute("src")).toBe(file.src));
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(element(picker, "[role=alert]").textContent).toContain("Cannot save project icon"));
  expect(projectIcons).toHaveBeenCalledWith("save_project_icon", {
    projectId: project.id,
    choice   : {
      kind: "file",
      path: file.path,
    },
  });
  githubButton(picker, "Cancel").click();
  flushSync();
  expect(button.querySelector("img")).toBeNull();
});

it("rejects an unreadable copy and saves a replacement image for a GitHub-only project", async () => {
  const file = {
    path    : "badge.png",
    src     : "data:image/png;base64,AAAA",
    external: true,
  };
  projectIcons.mockImplementation(async (command) => {
    if (command === "choose_project_icon") return file;
    return {
      choice: {
        kind: "image",
        name: "broken.png",
        src : "data:image/png;base64,AAAAAA",
      },
      files: [],
    };
  });
  revisionCommands.mockResolvedValueOnce([
    {
      ...project,
      githubRepository,
      mainCheckout: null,
      worktrees   : [],
    },
  ]);
  const target = render();
  const button = await vi.waitFor(() => element(target, "button[aria-label='Change icon for demo']"));
  const broken = await vi.waitFor(() => element(button, "img"));
  expect(invoke).not.toHaveBeenCalledWith("load_markdown_image", expect.anything());
  broken.dispatchEvent(new Event("error"));
  const picker = await openProjectIconPicker(target, button);
  expect(githubButton(picker, "Done").disabled).toBe(true);
  githubButton(picker, "Choose image…").click();
  await vi.waitFor(() => expect(githubButton(picker, "Done").disabled).toBe(false));
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(projectIcons).toHaveBeenCalledWith("save_project_icon", {
    projectId: project.id,
    choice   : {
      kind: "image",
      name: file.path,
      src : file.src,
    },
  }));
});

it("keeps a colored Lucide icon on a pinned project across reordering", async () => {
  revisionCommands.mockResolvedValueOnce([
    {
      ...project,
      pinPosition: 0,
    },
    {
      ...websiteProject,
      pinPosition: 1,
    },
  ]);
  const target = render();
  const button = await vi.waitFor(() => element(target, "button[aria-label='Change icon for demo']"));
  const picker = await openProjectIconPicker(target, button);
  githubButton(picker, "Lucide").click();
  flushSync();
  fillField(picker, "Search Lucide icons", "rocket");
  const rocket = await vi.waitFor(() => element(picker, "button[title='rocket']"));
  rocket.click();
  element(picker, "button[title='Teal']").click();
  flushSync();
  githubButton(picker, "Emoji").click();
  flushSync();
  githubButton(picker, "Lucide").click();
  flushSync();
  expect(element(picker, "button[title='rocket']").getAttribute("aria-pressed")).toBe("true");
  expect(element(picker, "button[title='Teal']").getAttribute("aria-pressed")).toBe("true");
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(target.querySelector("dialog")).toBeNull());
  projectAction(target, "demo", "down");
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["website", "demo"]));
  const reopened = await openProjectIconPicker(target, button);
  expect(element(reopened, "button[title='Teal']").getAttribute("aria-pressed")).toBe("true");
  expect(element(reopened, "button[title='rocket']").getAttribute("aria-pressed")).toBe("true");
});

it("saves initials and can cancel an emoji preview without changing them", async () => {
  revisionCommands.mockResolvedValueOnce([project]);
  const target = render();
  const button = await vi.waitFor(() => element(target, "button[aria-label='Change icon for demo']"));
  const picker = await openProjectIconPicker(target, button);
  githubButton(picker, "Letters").click();
  flushSync();
  fillField(picker, "Letters", "DF");
  githubButton(picker, "Done").click();
  await vi.waitFor(() => expect(target.querySelector("dialog")).toBeNull());
  expect(button.textContent.trim()).toBe("DF");
  const reopened = await openProjectIconPicker(target, button);
  githubButton(reopened, "Emoji").click();
  flushSync();
  const rocket = githubButton(reopened, "🚀");
  rocket.focus();
  pressFocusedKey("ArrowDown");
  expect(document.activeElement).toBe(githubButton(reopened, "🤖"));
  pressFocusedKey("ArrowRight");
  expect(document.activeElement).toBe(githubButton(reopened, "🧪"));
  expect(reopened.querySelectorAll("[aria-label=Emoji] button[tabindex='0']")).toHaveLength(1);
  githubButton(reopened, "🧩").click();
  flushSync();
  expect(button.textContent.trim()).toBe("🧩");
  githubButton(reopened, "Cancel").click();
  flushSync();
  expect(button.textContent.trim()).toBe("DF");
});

it("moves a dragged project only when it is dropped within the pinned section", async () => {
  const dragImage = vi.spyOn(DataTransfer.prototype, "setDragImage").mockImplementation(vi.fn());
  onTestFinished(() => dragImage.mockRestore());
  const documentationProject = {
    ...project,
    id          : 3,
    name        : "docs",
    mainCheckout: "/tmp/docs",
  };
  revisionCommands.mockResolvedValueOnce([
    {
      ...project,
      pinPosition: 0,
    },
    {
      ...websiteProject,
      pinPosition: 1,
    },
    documentationProject,
  ]).mockResolvedValue(null);
  const target = render();
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["demo", "website"]));
  const row = (name: string): HTMLElement => element(target, `li:has(button[aria-label="Actions for ${ name }"])`);
  const handle = element(row("demo"), '[draggable="true"]');

  const rejected = new DataTransfer();
  dragProject(handle, "dragstart", rejected);
  dragProject(row("docs"), "dragover", rejected);
  dragProject(row("docs"), "drop", rejected);
  dragProject(handle, "dragend", rejected);
  expect(pinnedNames(target)).toEqual(["demo", "website"]);

  const accepted = new DataTransfer();
  dragProject(handle, "dragstart", accepted);
  dragProject(row("website"), "dragover", accepted);
  dragProject(row("website"), "drop", accepted);
  await vi.waitFor(() => expect(pinnedNames(target)).toEqual(["website", "demo"]));
  expect(invoke).toHaveBeenCalledWith("save_project_sidebar", {
    previousPinnedProjectIds: [1, 2],
    pinnedProjectIds        : [2, 1],
    visibility              : null,
  });
});

it("opens the About links in the system browser", async () => {
  revisionCommands.mockResolvedValue([]);
  const about = await openSettingsSection(render(), "About");
  const repository = "https://github.com/ardalanaminidotcom/diffest";
  for (const path of ["/releases", "#readme", "/issues"]) {
    const url = repository + path;
    element(about, `a[href="${ url }"]`).click();
    expect(invoke).toHaveBeenCalledWith("open_external_url", { url });
  }
});

it("shares manual checks, download progress and the separate install action between About and Projects", async () => {
  updatesEnabled = true;
  revisionCommands.mockResolvedValueOnce([]);
  const download = Promise.withResolvers<null>();
  const update = {
    version : "0.2.0",
    download: vi.fn(async (progress: (event: DownloadEvent) => void) => {
      progress({
        event: "Started",
        data : { contentLength: 100 },
      });
      progress({
        event: "Progress",
        data : { chunkLength: 42 },
      });
      await download.promise;
    }),
    install: vi.fn().mockResolvedValue(null),
  };
  checkUpdate.mockResolvedValueOnce(null).mockResolvedValueOnce(update);
  const target = render();
  const about = await openSettingsSection(target, "About");
  const footer = element(target, "#projects footer");
  expect(footer.querySelectorAll("button")).toHaveLength(1);
  githubButton(about, "Check for Updates").click();
  const start = await vi.waitFor(() => githubButton(about, "Download 0.2.0"));
  expect(about.textContent).toContain("Version 0.2.0 is available.");
  start.click();
  flushSync();
  expect(element(about, "progress").getAttribute("value")).toBe("42");
  expect(githubButton(about, "Downloading 42%").disabled).toBe(true);
  await returnToReview(about);
  expect(element(footer, "button[aria-label='Downloading update (42%)']").hasAttribute("disabled")).toBe(true);
  download.resolve(null);
  await vi.waitFor(() => element(footer, "button[aria-label='Install and Restart']"));
  const reopened = await openSettingsSection(target, "About");
  expect(update.install).not.toHaveBeenCalled();
  githubButton(reopened, "Install and Restart").click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("restart_after_update"));
  expect(update.install).toHaveBeenCalledOnce();
  expect(checkUpdate).toHaveBeenCalledTimes(2);
});

it("retries an unsuccessful manual check in About without showing a spurious footer update", async () => {
  updatesEnabled = true;
  revisionCommands.mockResolvedValueOnce([]);
  checkUpdate.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(null);
  const target = render();
  const about = await openSettingsSection(target, "About");
  githubButton(about, "Check for Updates").click();
  const retry = await vi.waitFor(() => githubButton(about, "Try Again"));
  expect(about.textContent).toContain("Could not check for updates.");
  retry.click();
  await vi.waitFor(() => expect(about.textContent).toContain("Diffest is up to date."));
  expect(target.querySelectorAll("#projects footer button")).toHaveLength(1);
  expect(githubButton(about, "Check for Updates").disabled).toBe(false);
});

it("downloads an offered update and waits for a separate install and restart action", async () => {
  updatesEnabled = true;
  revisionCommands.mockResolvedValueOnce([]);
  const download = Promise.withResolvers<null>();
  const update = {
    version : "0.2.0",
    download: vi.fn(async () => download.promise),
    install : vi.fn().mockResolvedValue(null),
  };
  checkUpdate.mockResolvedValue(update);

  const target = render();
  const downloadButton = await vi.waitFor(() => element(target, 'button[aria-label="Download Diffest 0.2.0"]'));
  downloadButton.click();
  await vi.waitFor(() => element(target, 'button[aria-label="Downloading update"]'));
  expect(update.install).not.toHaveBeenCalled();
  download.resolve(null);
  const installButton = await vi.waitFor(() => element(target, 'button[aria-label="Install and Restart"]'));
  expect(update.install).not.toHaveBeenCalled();
  installButton.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("restart_after_update"));
  expect(update.install).toHaveBeenCalledOnce();
});

it("recovers the window and offers a fresh check after an installer fails", async () => {
  updatesEnabled = true;
  revisionCommands.mockResolvedValueOnce([]);
  const update = {
    version : "0.2.0",
    download: vi.fn().mockResolvedValue(null),
    install : vi.fn().mockRejectedValue(new Error("Installer launch failed")),
    close   : vi.fn().mockRejectedValue(new Error("Updater resource is gone")),
  };
  checkUpdate.mockResolvedValue(update);

  const target = render();
  const downloadButton = await vi.waitFor(() => element(target, 'button[aria-label="Download Diffest 0.2.0"]'));
  downloadButton.click();
  const installButton = await vi.waitFor(() => element(target, 'button[aria-label="Install and Restart"]'));
  installButton.click();
  const retryButton = await vi.waitFor(() => element(target, 'button[aria-label^="Check for Updates Again"]'));
  expect(invoke).toHaveBeenCalledWith("show_after_failed_update");
  expect(invoke).not.toHaveBeenCalledWith("restart_after_update");
  retryButton.click();
  await vi.waitFor(() => element(target, 'button[aria-label="Download Diffest 0.2.0"]'));
});

it("highlights a Svelte script and expands unchanged lines using Pierre’s separator", async () => {
  const path = "src/+page.svelte";
  const between = Array.from({ length: 8 }, (_, index) => `const context${ index } = 0;\n`).join("");
  const before = `<script lang="ts">\nlet first = false;\n${ between }let second = false;\n</script>\n`;
  const after = before.replaceAll("false", "true");
  const patch = [
    "diff --git a/src/+page.svelte b/src/+page.svelte",
    "--- a/src/+page.svelte",
    "+++ b/src/+page.svelte",
    "@@ -2 +2 @@",
    "-let first = false;",
    "+let first = true;",
    "@@ -11 +11 @@",
    "-let second = false;",
    "+let second = true;",
    "",
  ].join("\n");
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({
      start: "abc123",
      end  : "def456",
      files: [
        {
          path,
          status      : "M",
          previousPath: null,
          patch,
        },
      ],
    });
  diffContext.mockResolvedValueOnce({
    before: {
      path,
      text: before,
    },
    after: {
      path,
      text: after,
    },
  });

  const target = render();
  await vi.waitFor(() => expect(element(target, projectRow).textContent).toContain(main.path));
  element(target, projectRow).click();
  await chooseBase(target, "refs/heads/main");
  const expand = await vi.waitFor(() => {
    const pane = diffPanes(target).at(0);
    expect(pane?.textContent).toContain("8 unmodified lines");
    expect(pane?.querySelectorAll("[data-line='2'][data-line-type='change-addition'] span").length)
      .toBeGreaterThan(1);
    const button = pane?.querySelector<HTMLElement>("[data-expand-index='1'] [data-expand-button]");
    if (!button) throw new Error("Missing Pierre expansion button");
    return button;
  });
  expect(diffContext).toHaveBeenCalledExactlyOnceWith({
    checkout: main.path,
    source  : expect.objectContaining({
      kind : "comparison",
      start: "abc123",
      end  : "def456",
      path,
    }),
  });
  expect(displayedPatch(target)).not.toContain("const context0");
  expand.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("const context0 = 0;"));
});

it("shortens home checkout labels and opens the worktree using its full path", async () => {
  checkoutHomePrefix = "/home/demo/";
  const homeCheckout = {
    ...main,
    path: "/home/demo/projects/demo",
  };
  const linkedCheckout = {
    ...linked,
    path: "/home/demo/worktrees/demo",
  };
  const otherCheckout = {
    path  : "/home/demo-other/demo",
    branch: "other",
  };
  const homeRoot = {
    path  : "/home/demo",
    branch: "home",
  };
  const homeProject = {
    ...project,
    mainCheckout: homeCheckout.path,
    worktrees   : [homeCheckout, linkedCheckout, otherCheckout, homeRoot],
  };
  revisionCommands.mockResolvedValueOnce([homeProject]).mockResolvedValue(revisions);

  const target = render();
  const row = await vi.waitFor(() => element(target, `${ projectRow }[title="${ homeCheckout.path }"]`));
  expect(row.querySelector("small")?.textContent).toBe("~/projects/demo");
  row.click();

  await openWorktreePicker(target);
  expect(element(target, '#worktree-picker-options button[title="/home/demo"] small').textContent).toBe("~");
  expect(element(target, `#worktree-picker-options button[title="${ linkedCheckout.path }"] small`).textContent).toBe("~/worktrees/demo");
  expect(element(target, `#worktree-picker-options button[title="${ otherCheckout.path }"] small`).textContent).toBe(otherCheckout.path);
  element(target, `#worktree-picker-options button[title="${ linkedCheckout.path }"]`).click();
  await vi.waitFor(() => {
    expect(revisionCommands).toHaveBeenCalledWith("open_worktree", { checkout: linkedCheckout.path });
  });
});

it("loads the selected worktree when pressing its option blurs the picker", async () => {
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce({
    ...revisions,
    currentBranch: "refs/heads/main",
  })
    .mockResolvedValue({
      ...revisions,
      currentBranch: "refs/heads/topic",
    });
  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();

  const trigger = await openWorktreePicker(target);
  const options = element(target, "#worktree-picker-options");
  const linkedOption = element(options, `button[title="${ linked.path }"]`);
  linkedOption.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));

  // A pointer click can blur the trigger without focusing the option.
  trigger.blur();
  flushSync();
  expect(options.hidden).toBe(false);
  linkedOption.click();
  await vi.waitFor(() => {
    expect(trigger.textContent).toContain("demo-worktree");
    expect(invoke).toHaveBeenCalledWith("open_worktree_review", { checkout: linked.path });
  });
  expect(options.hidden).toBe(true);

  pressFocusedKey("ArrowDown");
  await vi.waitFor(() => expect(document.activeElement).toBe(linkedOption));
  const mainOption = element(options, `button[title="${ main.path }"]`);
  pressFocusedKey("Home");
  expect(document.activeElement).toBe(mainOption);
  pressFocusedKey("End");
  expect(document.activeElement).toBe(linkedOption);
  pressFocusedKey("m");
  expect(document.activeElement).toBe(mainOption);
  pressFocusedKey("ArrowDown");
  expect(document.activeElement).toBe(linkedOption);
  pressFocusedKey("Tab");
  expect(options.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);

  await openWorktreePicker(target);
  row.focus();
  flushSync();
  expect(options.hidden).toBe(true);

  await openWorktreePicker(target);
  row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  flushSync();
  expect(options.hidden).toBe(true);
});

it("lists projects by main checkout and switches their worktrees from the header", async () => {
  const remaining = {
    path  : "/tmp/demo-remaining",
    branch: "remaining",
  };
  const otherCheckout = "/tmp/another";
  const otherProject = {
    id          : 2,
    name        : "another",
    mainCheckout: otherCheckout,
    worktrees   : [
      {
        path  : otherCheckout,
        branch: "stable",
      },
    ],
    worktreeError: null,
  };
  revisionCommands.mockResolvedValueOnce([
    {
      ...project,
      worktrees: [main, linked, remaining],
    }, otherProject,
  ]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(revisions)
    .mockResolvedValue({
      ...revisions,
      branches     : ["release"],
      currentBranch: "refs/heads/release",
    });
  const target = render();
  const projectButton = (path: string): HTMLElement => element(target, `${ projectRow }[title="${ path }"]`);
  const first = await vi.waitFor(() => projectButton(main.path));
  expect(first.textContent).toContain(main.path);
  expect(target.querySelector("#projects .project-list")?.textContent).not.toContain(linked.path);
  first.click();
  await vi.waitFor(() => expect(revisionCommands).toHaveBeenLastCalledWith("open_worktree", { checkout: main.path }));

  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => expect(element(target, "#worktree-picker").textContent).toContain("demo-worktree"));
  expect(element(target, "#worktree-picker").getAttribute("aria-expanded")).toBe("false");

  projectButton(otherCheckout).click();
  await vi.waitFor(() => expect(element(target, "#worktree-picker-value").textContent).toBe("main"));
  const picker = await openWorktreePicker(target);
  const choices = element(target, "#worktree-picker-options");
  expect([...choices.querySelectorAll("button")].map(button => button.title)).toEqual([otherCheckout]);
  expect(choices.querySelector("[aria-selected=true]")?.textContent).toContain("release");
  expect(element(target, "#branch-picker").title).toBe("release");

  expect(choices.textContent).toContain("Main worktree");
  picker.dispatchEvent(new KeyboardEvent("keydown", {
    key    : "ArrowDown",
    bubbles: true,
  }));
  await vi.waitFor(() => expect(document.activeElement).toBe(element(choices, "button")));
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", {
    key    : "Escape",
    bubbles: true,
  }));
  flushSync();
  expect(picker.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(picker);

  first.click();
  await vi.waitFor(() => expect(element(target, "#worktree-picker").textContent).toContain("demo-worktree"));

  projectButton(otherCheckout).click();
  await vi.waitFor(() => expect(element(target, "#worktree-picker-value").textContent).toBe("main"));
  revisionCommands.mockRejectedValueOnce("Remembered checkout is missing")
    .mockRejectedValueOnce("Main checkout is missing");
  first.click();
  await vi.waitFor(() => expect(element(target, "#worktree-picker").textContent).toContain("remaining"));
  expect(revisionCommands.mock.calls.slice(-3)).toEqual([
    ["open_worktree", { checkout: linked.path }],
    ["open_worktree", { checkout: main.path }],
    ["open_worktree", { checkout: remaining.path }],
  ]);
});

it("resizes and resets each sidebar independently of the other sidebar's visibility", async () => {
  const desktopWidth = 1200;
  vi.stubGlobal("innerWidth", desktopWidth);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions);
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  await vi.waitFor(() => element(target, "[role=separator][aria-controls=changed-files]"));

  const handle = (id: string): HTMLElement => element(target, `[role=separator][aria-controls=${ id }]`);
  const measure = (id: string): string | null => {
    const divider = handle(id);
    const width = divider.getAttribute("aria-valuenow");
    const property = id === "projects" ? "--projects-width" : "--files-width";
    expect(divider.closest<HTMLElement>(`[style*="${ property }"]`)?.style.getPropertyValue(property)).toBe(`${ width }px`);
    return width;
  };
  const toggle = (id: string): void => {
    element(target, `button[aria-controls=${ id }]`).click();
    flushSync();
  };
  const drag = (id: string, distance: number): void => {
    const divider = handle(id);

    // Happy DOM does not route pointer events through native pointer capture.
    divider.setPointerCapture = vi.fn();
    divider.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles  : true,
      pointerId: 1,
    }));
    divider.dispatchEvent(new PointerEvent("pointermove", {
      bubbles  : true,
      pointerId: 1,
      clientX  : distance,
    }));
    divider.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }));
    flushSync();
  };
  const step = 24;
  drag("projects", step);
  drag("changed-files", -step);
  expect(measure("projects")).toBe("258");
  expect(measure("changed-files")).toBe("324");

  toggle("projects");
  expect(target.querySelector("[role=separator][aria-controls=projects]")).toBeNull();
  expect(measure("changed-files")).toBe("324");
  toggle("projects");
  expect(measure("projects")).toBe("258");
  toggle("changed-files");
  expect(target.querySelector("[role=separator][aria-controls=changed-files]")).toBeNull();
  expect(measure("projects")).toBe("258");
  toggle("changed-files");
  expect(measure("changed-files")).toBe("324");

  const beyondLimit = 600;
  drag("projects", -beyondLimit);
  drag("changed-files", beyondLimit);
  expect(measure("projects")).toBe("160");
  expect(measure("changed-files")).toBe("208");
  drag("projects", beyondLimit);
  expect(measure("projects")).toBe(handle("projects").getAttribute("aria-valuemax"));
  handle("projects").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  handle("changed-files").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  flushSync();
  expect(measure("projects")).toBe("234");
  expect(measure("changed-files")).toBe("300");

  const key = (name: string): void => {
    handle("changed-files").dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true,
      key    : name,
    }));
    flushSync();
  };
  key("ArrowLeft");
  expect(measure("changed-files")).toBe("316");
  key("Enter");
  expect(measure("changed-files")).toBe("300");
});

it("starts generated diffs collapsed and keeps their review checkbox independent", async () => {
  const patch = {
    path        : "pnpm-lock.yaml",
    status      : "M",
    previousPath: null,
    patch       : "@@ -1 +1 @@\n-old\n+new\n",
    side        : "unstaged",
    fingerprint : "lockfile",
    reviewed    : false,
  };
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce([patch]);
  loadWorktreePatches = true;
  const categorization = Promise.withResolvers<null>();
  pendingCategorization = categorization.promise;
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();

  const file = await vi.waitFor(() => element(target, "#file-review-0"));
  const diff = (): Element | undefined => diffPanes(file, "[data-diff-type=single]").at(0);
  expect(diff()).toBeFalsy();
  categorization.resolve(null);
  await vi.waitFor(() => expect(file.textContent).toContain("Generated"));
  const toggle = element(file, "h2 button");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(diff()).toBeFalsy();
  toggle.focus();
  toggle.click();
  await vi.waitFor(() => {
    expect(diff()?.textContent).toContain("new");
    expect(document.activeElement).toBe(toggle);
  });
  expect(file.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked).toBe(false);
});

it("keeps a category header separate from its compact folder chain", async () => {
  const path = "src/lib/ui/button.svelte";
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce([
      {
        path,
        status      : "M",
        previousPath: null,
        patch       : "@@ -1 +1 @@\n-old\n+new\n",
        side        : "unstaged",
        fingerprint : path,
        reviewed    : false,
      },
    ]);
  loadWorktreePatches = true;
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();

  await vi.waitFor(() => {
    const rows = sidebarTree(target)?.querySelectorAll("[role=treeitem]");
    expect(Array.from(rows ?? [], row => row.getAttribute("aria-label"))).toEqual([
      "Source",
      "src/lib/ui",
      "button.svelte",
    ]);
  });
});

async function openPatchReview(paths: string[], reviewed: string[] = [], updated?: string[]): Promise<HTMLElement> {
  const patches: WorktreePatch[] = paths.map(path => ({
    path,
    status      : "M",
    previousPath: null,
    patch       : "@@ -1 +1 @@\n-old\n+new\n",
    side        : "unstaged",
    fingerprint : path,
    reviewed    : reviewed.includes(path),
  }));
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(patches);
  if (updated) {
    revisionCommands.mockResolvedValueOnce(patches.map(file => ({
      ...file,
      reviewed: updated.includes(file.path),
    })));
  }
  loadWorktreePatches = true;
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  await vi.waitFor(() => element(target, "#file-review-0"));
  return target;
}

it("uses the Files sidebar's file type colors in diff headers", async () => {
  const target = await openPatchReview(["app.css", "view.svelte"]);
  await vi.waitFor(() => {
    for (const [index, path] of ["app.css", "view.svelte"].entries()) {
      const row = sidebarRow(target, `[title="${ path }"]`);
      const token = row.querySelector("[data-icon-token]")?.getAttribute("data-icon-token");
      expect(token).toBe(path.split(".").at(-1));
      expect(target.querySelector(`#file-review-${ index } svg[data-icon-token="${ token }"]`)).not.toBeNull();
    }
  });
});

it.each(["hierarchy", "flat"])("places viewed checkboxes in the scrolling file rows in %s", async (layout) => {
  fileSidebarLayout = layout;
  const target = await openPatchReview(["a.ts", "b.ts", "c.ts"]);
  const row = await vi.waitFor(() => sidebarRow(target, "[title='b.ts']"));
  const checkbox = element(target, "#changed-files input[aria-label^='Viewed: b.ts']");
  const rows = row.parentElement;
  if (!rows) throw new Error("Missing Files rows");

  // Happy DOM has no layout. Check the scrolling content, excluding the sticky folder overlay.
  const group = element(rows, "[role=group][aria-label='Mark files and groups as viewed']");
  const slot = group.querySelector("slot");
  if (!slot) throw new Error("Missing viewed controls slot");
  const content = slot.assignedElements().find(node => node.contains(checkbox));
  expect(content).toBeDefined();

  // Changing the slot assignment while rows are recycled interrupts WebKit scrollbar drags.
  sidebarRow(target, "[aria-label=Source]").click();
  await vi.waitFor(() => expect(checkbox.isConnected).toBe(false));
  expect(slot.assignedElements()).toContain(content);
});

it("keeps keyboard focus on a folder checkbox when the folder pins and unpins", async () => {
  const target = await openPatchReview(["b/first.ts", "a/one.ts", "a/two.ts"]);
  const folder = await vi.waitFor(() => sidebarRow(target, "[aria-label=a]"));
  const checkbox = (): HTMLElement => element(target, "#changed-files input[aria-label='Viewed: folder a in Source']");
  expect(checkbox().closest("[slot]")?.slot).toBe("viewed-rows");
  checkbox().focus();

  // Simulate Pierre adding the pinned copy ahead of the scrolling row.
  const pinned = folder.cloneNode(true);
  if (!(pinned instanceof HTMLElement)) throw new TypeError("Missing pinned folder");
  pinned.setAttribute("data-file-tree-sticky-row", "");
  folder.before(pinned);
  await vi.waitFor(() => expect(checkbox().closest("[slot]")?.slot).toBe("viewed-sticky"));
  expect(document.activeElement === checkbox()).toBe(true);

  pinned.remove();
  await vi.waitFor(() => expect(checkbox().closest("[slot]")?.slot).toBe("viewed-rows"));
  expect(document.activeElement === checkbox()).toBe(true);
});

it("applies WebKit wheel movement in one diff frame, including small steps up from the bottom", async () => {
  vi.stubGlobal("diffestWindowChrome", "macos");
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const shortViewport = 110;
  viewportHeight = shortViewport;
  const target = await openPatchReview(["a.txt", "b.txt", "after.txt"]);
  const stream = element(target, "[aria-label='File diffs']");
  function dispatchWheel(deltaY: number, options: WheelEventInit = {}): boolean {
    const event = new WheelEvent("wheel", {
      bubbles   : true,
      cancelable: true,
      deltaY,
      ...options,
    });

    // Happy DOM's WheelEvent omits modifier keys.
    Object.defineProperty(event, "ctrlKey", { value: options.ctrlKey });
    Object.defineProperty(event, "shiftKey", { value: options.shiftKey });
    stream.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const beyondEnd = 10_000.5;
  expect(dispatchWheel(beyondEnd)).toBe(true);
  await nextFrame();
  const bottom = stream.scrollTop;
  expect(bottom).toBeGreaterThan(0);

  const halfPixel = -0.5;
  expect(dispatchWheel(halfPixel)).toBe(true);
  expect(dispatchWheel(halfPixel)).toBe(true);
  expect(stream.scrollTop).toBe(bottom);
  await nextFrame();
  expect(stream.scrollTop).toBe(bottom - 1);
  expect(dispatchWheel(-1, { ctrlKey: true })).toBe(false);
  expect(dispatchWheel(-1, { shiftKey: true })).toBe(false);
  expect(dispatchWheel(-1, { deltaX: 2 })).toBe(false);
  expect(dispatchWheel(-1, { deltaMode: WheelEvent.DOM_DELTA_LINE })).toBe(false);
  await nextFrame();
  expect(stream.scrollTop).toBe(bottom - 1);
});

it("previews full Markdown and SVG files inline and returns to their diffs", async () => {
  const markdown = "# Full heading\n\n**new**\n";
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2" /></svg>';
  diffContext.mockImplementation(async ({ source }) => ({
    before: null,
    after : {
      path: source.path,
      text: source.path === "README.md" ? markdown : svg,
    },
  }));
  const target = await openPatchReview(["README.md", "marker.svg", "app.ts"]);
  const file = (index: number): HTMLElement => element(target, `#file-review-${ index }`);
  const preview = await vi.waitFor(() => githubButton(file(0), "Preview"));
  preview.click();
  await vi.waitFor(() => expect(element(file(0), ".markdown-document strong").textContent).toBe("new"));
  expect(file(0).textContent).toContain("Full heading");
  expect(document.activeElement === githubButton(file(0), "Source")).toBe(true);
  githubButton(file(0), "Source").click();
  await vi.waitFor(() => expect(displayedPatch(file(0))).toContain("old"));
  expect(file(0).querySelector(".markdown-document")).toBeNull();
  githubButton(file(1), "Preview").click();
  await vi.waitFor(() => expect(element(file(1), "img").getAttribute("src")).toContain("data:image/svg+xml"));
  expect(file(1).querySelector("circle")).toBeNull();
  element(file(1), "button[aria-label='Expand SVG']").click();
  expect(file(1).querySelector("dialog[open]")).toBeTruthy();
  expect(file(2).textContent).not.toContain("Preview");
});

it("copies a file path relative to the project from the diff header", async () => {
  const path = "src/feature one/index.ts";
  const target = await openPatchReview([path]);
  const copy = await vi.waitFor(() => element(target, "#file-review-0 button[aria-label='Copy file path']"));
  copy.click();
  await vi.waitFor(async () => expect(await globalThis.navigator.clipboard.readText()).toBe(path));
  expect(copy.title).toBe("Path copied");
});

it("navigates and reviews files with shortcuts without intercepting text entry", async () => {
  const target = await openPatchReview(["first.ts", "second.ts"], [], ["second.ts"]);
  function key(keyName: string, origin: EventTarget = target): void {
    origin.dispatchEvent(new KeyboardEvent("keydown", {
      key    : keyName,
      bubbles: true,
    }));
    flushSync();
  }
  key("]", element(target, "input[aria-label='Search projects']"));
  expect(element(target, "#changed-files").inert).toBe(false);
  key("]");
  expect(element(target, "#changed-files").inert).toBe(true);
  key("j");
  expect(element(target, "#file-review-1").contains(document.activeElement)).toBe(true);
  key("v");
  await vi.waitFor(() => expect(element(target, "#review-progress").textContent).toBe("1 of 2 reviewed"));
  key("k");
  expect(element(target, "#file-review-0").contains(document.activeElement)).toBe(true);
  key("?");
  expect(target.querySelector("dialog[open][aria-label='Keyboard shortcuts']")).toBeTruthy();
});

it("summarizes matching files and lines in categories, subcategories and nested folders", async () => {
  const target = await openPatchReview(["a/nested/one.txt", "a/two.txt", "three.txt", "after.txt"], ["a/two.txt"]);
  function expectSummary(label: string, count: string, description: string): void {
    const row = sidebarRow(target, `[aria-label='${ label }']`);
    expect(element(row, "[data-file-count]").getAttribute("data-file-count")).toBe(count);
    expect(row.getAttribute("aria-description")).toBe(description);
  }
  await vi.waitFor(() => {
    expectSummary("Source", "3", "3 changed files, +3 -3");
    expectSummary("a", "2", "2 changed files, +2 -2");
    expectSummary("nested", "1", "1 changed file, +1 -1");
    expectSummary("Unit", "1", "1 changed file, +1 -1");
  });

  sidebarRow(target, "[aria-label=a]").click();
  await vi.waitFor(() => expect(sidebarRow(target, "[aria-label=a]").getAttribute("aria-expanded")).toBe("false"));
  expectSummary("a", "2", "2 changed files, +2 -2");

  element(target, "button[aria-label='Unreviewed only']").click();
  await vi.waitFor(() => {
    expectSummary("Source", "2", "2 changed files, +2 -2");
    expectSummary("a/nested", "1", "1 changed file, +1 -1");
    expectSummary("Unit", "1", "1 changed file, +1 -1");
  });
  expect(element(target, "#review-progress").textContent).toBe("1 of 4 reviewed");
});

it("filters the sidebar by path and review state while keeping original file and group targets", async () => {
  const paths = ["a/one.txt", "a/two.txt", "b/two.txt"];
  const target = await openPatchReview(paths, ["a/two.txt"], ["a/two.txt", "b/two.txt"]);
  const search = await vi.waitFor(() => element(target, "button[aria-label='Search files']"));
  search.click();
  const field = await vi.waitFor(() => element(target, "input[aria-label='Filter by file path']"));
  expect(document.activeElement).toBe(field);
  fillField(target, "Filter by file path", "TWO");
  element(target, "button[aria-label='Unreviewed only']").click();
  flushSync();
  function matches(): string[] {
    const selector = "[role=treeitem]:not([aria-expanded])";
    const rows = sidebarTree(target)?.querySelectorAll<HTMLButtonElement>(selector);
    return Array.from(rows ?? [], row => row.title);
  }
  await vi.waitFor(() => expect(matches()).toEqual(["b/two.txt"]));
  sidebarRow(target, "[title='b/two.txt']").click();
  expect(element(target, "#file-review-2").contains(document.activeElement)).toBe(true);
  expect(element(target, "#review-progress").textContent).toBe("1 of 3 reviewed");
  element(target, "input[aria-label='Viewed: Source']").click();
  await vi.waitFor(() => expect(element(target, "#review-progress").textContent).toBe("2 of 3 reviewed"));
  expect(revisionCommands).toHaveBeenLastCalledWith("set_worktree_patch_reviewed", {
    checkout   : project.mainCheckout,
    fingerprint: "b/two.txt",
    reviewed   : true,
  });
  element(target, "button[aria-label='Clear file filters']").click();
  await vi.waitFor(() => expect(matches()).toEqual(paths));
});

it("reviews a continuous file stream in sidebar order and jumps to a collapsed file", async () => {
  const patches = ["a/nested/one.txt", "after.txt", "a/two.txt"].map(path => ({
    path,
    status      : "M",
    previousPath: null,
    patch       : `@@ -1 +1 @@\n-old content\n+${ path } content\n`,
    side        : "unstaged",
    fingerprint : path,
    reviewed    : false,
  }));
  const reviewed = patches.map(patch => ({
    ...patch,
    reviewed: patch.path === "after.txt",
  }));
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(patches)
    .mockResolvedValueOnce(reviewed)
    .mockResolvedValueOnce(patches);
  loadWorktreePatches = true;
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();

  const headings = "[aria-label='File diffs'] diffs-container";
  function displayedNames(selector: string): string[] {
    const names = target.querySelectorAll(selector);
    return Array.from(names, name => name.getAttribute("aria-label") ?? name.textContent.trim());
  }
  await vi.waitFor(() => {
    expect(displayedNames(headings)).toEqual(["a/nested/one.txt", "a/two.txt", "after.txt"]);
    const titles = diffPanes(target, "[data-title]").map(title => title.textContent);
    expect(titles).toEqual(["one.txt", "two.txt", "after.txt"]);
    const sidebarFiles = sidebarTree(target)?.querySelectorAll("[role=treeitem]:not([aria-expanded])");
    expect(titles).toEqual(Array.from(sidebarFiles ?? [], row => row.getAttribute("aria-label")));
    const header = diffPanes(target, "[data-metadata]").at(0);
    expect(Array.from(header?.querySelectorAll("span") ?? [], count => count.textContent)).toEqual(["+1", "-1"]);
    const folder = sidebarRow(target, "[title='a']");
    expect(folder.textContent).toContain("+2-2");
    expect(element(target, "#file-review-0 [slot='header-filename-suffix']").textContent).toBe("a/nested");
    expect(element(target, "#file-review-1").querySelector("[slot='header-filename-suffix']")).toBeNull();
    expect(sidebarRow(target, "[aria-label=Source]").textContent).toContain("+2-2");
    expect(sidebarRow(target, "[title='a/nested/one.txt']").textContent).toContain("+1-1");
  });
  const totalsSelector = "#changed-files header [aria-label='Total lines added 3, lines removed 3']";
  const totals = element(target, totalsSelector);
  expect([...totals.children].map(count => count.textContent)).toEqual(["+3", "-3"]);
  expect(diffPanes(target, "[data-diff-type=single]")).toHaveLength(3);
  expect(target.textContent).not.toContain("@@");

  const file = element(target, "#file-review-1");
  const disclosure = element(file, "h2 button");
  const viewed = element(file, "input[type=checkbox]");
  viewed.click();
  await vi.waitFor(() => expect(disclosure.getAttribute("aria-expanded")).toBe("false"));
  const testCategory = sidebarRow(target, "[aria-label=Tests]");
  testCategory.click();
  await vi.waitFor(() => expect(sidebarRow(target, "[aria-label=Tests]").getAttribute("aria-expanded")).toBe("false"));
  expect(testCategory.textContent).toContain("+1");
  expect(testCategory.textContent).toContain("-1");
  expect(element(target, totalsSelector)).toBe(totals);
  testCategory.click();
  expect(diffPanes(file)).toHaveLength(0);
  expect(diffPanes(target, "[data-diff-type=single]")).toHaveLength(2);

  const after = await vi.waitFor(() => sidebarRow(target, "[title='after.txt']"));
  after.click();
  expect(document.activeElement).toBe(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");

  disclosure.click();
  flushSync();
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(file.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked).toBe(true);
  disclosure.click();
  flushSync();
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  viewed.click();
  await vi.waitFor(() => expect(disclosure.getAttribute("aria-expanded")).toBe("true"));
  await vi.waitFor(() => expect(diffPanes(target, "[data-diff-type=single]")).toHaveLength(3));

  const folder = sidebarRow(target, "[title='a']");
  folder.click();
  await vi.waitFor(() => expect(sidebarRow(target, "[title='a']").getAttribute("aria-expanded")).toBe("false"));
  const bulk = "input[aria-label='Viewed: folder a in Source']";
  revisionCommands.mockResolvedValueOnce(patches.map(patch => ({
    ...patch,
    reviewed: patch.path.startsWith("a/"),
  })));
  element(target, bulk).click();
  await vi.waitFor(() => expect(target.querySelector<HTMLInputElement>(bulk)?.checked).toBe(true));
  expect(sidebarRow(target, "[title='a']").getAttribute("aria-expanded")).toBe("false");
  expect(revisionCommands).toHaveBeenLastCalledWith("set_worktree_patch_reviewed", {
    checkout    : project.mainCheckout,
    fingerprints: ["a/nested/one.txt", "a/two.txt"],
    reviewed    : true,
  });
  expect(target.querySelector<HTMLInputElement>("#file-review-0 input[type=checkbox]")?.checked).toBe(true);

  element(target, "#projects footer button[title=Settings]").click();
  const flat = "[aria-label='Files sidebar layout'] button:last-child";
  await vi.waitFor(() => expect(element(target, flat).getAttribute("aria-pressed")).toBe("false"));
  element(target, flat).click();
  await vi.waitFor(() => expect(element(target, flat).getAttribute("aria-pressed")).toBe("true"));
  await returnToReview(element(target, "main[aria-label=Settings]"));
  await vi.waitFor(() => {
    const nestedFile = sidebarRow(target, "[title='a/nested/one.txt']");
    expect(nestedFile.querySelector("[data-review-directory]")?.getAttribute("data-review-directory"))
      .toBe("Unstaged · a/nested");
    expect(sidebarTree(target)?.querySelector("[role=treeitem][title='a']")).toBeNull();
  });
  const sourceViewed = target.querySelector<HTMLInputElement>("input[aria-label='Viewed: Source']");
  expect(sourceViewed?.checked).toBe(true);
  revisionCommands.mockResolvedValueOnce(patches.map(patch => ({
    ...patch,
    reviewed: patch.path === "a/two.txt",
  })));
  element(target, "input[aria-label='Viewed: a/nested/one.txt (Unstaged)']").click();
  await vi.waitFor(() => expect(sourceViewed?.indeterminate).toBe(true));
  expect(revisionCommands).toHaveBeenLastCalledWith("set_worktree_patch_reviewed", {
    checkout   : project.mainCheckout,
    fingerprint: "a/nested/one.txt",
    reviewed   : false,
  });

  sidebarRow(target, "[aria-label=Source]").click();
  await vi.waitFor(() => {
    expect(sidebarRow(target, "[aria-label=Source]").getAttribute("aria-expanded")).toBe("false");
    expect(sidebarRow(target, "[aria-label=Tests]").querySelector("[data-review-directory]")).toBeNull();
    expect(sidebarRow(target, "[title='after.txt']").querySelector("[data-review-directory]")).toBeNull();
  });
});

it("saves public PR marks and syncs the same revision when GitHub sync becomes available", async () => {
  globalThis.localStorage.clear();
  onTestFinished(() => globalThis.localStorage.clear());
  revisionCommands.mockResolvedValue([]);
  let granted = false;
  let latestRevision = firstRevision;
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return publicGithubAccount;
    if (command === "github_repositories") return [];
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull], null);
    const review = {
      ...githubReview,
      revision: latestRevision,
      viewed  : granted ? [] : null,
    };
    if (command === "github_open_pull" || command === "github_viewed") return review;
    if (command === "github_set_viewed") return syncedGithubViewed;
    return null;
  });

  const target = render();
  await chooseAddProject(target, "github");
  const dialog = await vi.waitFor(() => element(target, "dialog"));
  fillField(dialog, "Search repositories or paste a GitHub URL", "https://github.com/acme/widgets/pull/42");
  const add = githubButton(dialog, "Add and open pull request");
  await vi.waitFor(() => expect(add.disabled).toBe(false));
  add.click();
  const progress = "progress[aria-label='Review progress']";
  await vi.waitFor(() => element(target, progress));
  element(target, "#pr-diff-tab").click();
  const center = "#pr-diff-panel input[aria-label='Reviewed: widget.png']";
  const sidebar = "#changed-files input[aria-label='Viewed: widget.png']";
  await vi.waitFor(() => element(target, center));

  function clickViewed(selector: string): void {
    // A real pointer click can flush rendering before the browser finishes checkbox activation.
    globalThis.addEventListener("click", () => flushSync(), { once: true });
    element(target, selector).click();
  }

  function expectViewed(checked: boolean): void {
    expect(target.querySelector<HTMLInputElement>(sidebar)?.checked).toBe(checked);
    expect(target.querySelector<HTMLInputElement>(center)?.checked).toBe(checked);
  }

  expectViewed(false);
  clickViewed(center);
  await vi.waitFor(() => expect(element(target, progress).getAttribute("value")).toBe("1"));
  expectViewed(true);
  clickViewed(sidebar);
  await vi.waitFor(() => expectViewed(false));
  clickViewed(sidebar);
  await vi.waitFor(() => expectViewed(true));
  expect(target.textContent).toContain("Saved on this device");
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());

  await closeGitHubProject(target);
  await vi.waitFor(() => expect(target.querySelector("#changed-files")).toBeNull());
  element(target, "#projects #project-open-110").click();
  await vi.waitFor(() => expect(element(target, progress).getAttribute("value")).toBe("1"));

  granted = true;
  latestRevision = secondRevision;
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(target.textContent).toContain("New changes available"));
  expect(githubCommands).not.toHaveBeenCalledWith("github_set_viewed", expect.anything());

  // GitHub may return to an earlier revision after a force push.
  latestRevision = firstRevision;
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => {
    expect(githubCommands).toHaveBeenCalledWith("github_set_viewed", {
      accountId : githubAccount.id,
      repository: publicGithubRepository,
      number    : githubPull.number,
      revision  : firstRevision,
      paths     : ["widget.png"],
      viewed    : true,
    });
    expect(target.textContent).not.toContain("Saved on this device");
  });
});

it.each(["read", "write"])("explains organization approval after a blocked viewed-state %s", async (blocked) => {
  globalThis.localStorage.clear();
  onTestFinished(() => globalThis.localStorage.clear());
  revisionCommands.mockResolvedValue([]);
  let approved = false;
  const approvalError = Object.assign(new Error("GitHub requires organization approval for the Diffest OAuth app."), {
    kind: "organization_approval_required",
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return publicGithubAccount;
    if (command === "github_repositories") return [];
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull], null);
    if (command === "github_open_pull" || command === "github_viewed") {
      if (!approved && blocked === "read") {
        return {
          ...githubReview,
          viewed   : null,
          syncError: approvalError,
        };
      }
      return githubReview;
    }
    if (command === "github_set_viewed") {
      if (approved) return syncedGithubViewed;
      throw approvalError;
    }
    return null;
  });

  const target = render();
  await chooseAddProject(target, "github");
  const dialog = await vi.waitFor(() => element(target, "dialog"));
  fillField(dialog, "Search repositories or paste a GitHub URL", "https://github.com/acme/widgets/pull/42");
  const add = githubButton(dialog, "Add and open pull request");
  await vi.waitFor(() => expect(add.disabled).toBe(false));
  add.click();
  const sidebar = await vi.waitFor(() => element(target, "#changed-files"));
  const viewed = await vi.waitFor(() => element(sidebar, "input[aria-label='Viewed: widget.png']"));
  viewed.click();
  await vi.waitFor(() => {
    expect(sidebar.textContent).toContain("GitHub organization approval required");
    expect(sidebar.textContent).toContain("An owner of acme must approve the Diffest OAuth app");
    expect(sidebar.textContent).toContain("Once it’s approved, select Retry sync.");
    expect(sidebar.textContent).toContain("Saved on this device");
  });
  expect(sidebar.textContent).not.toContain("Could not save the viewed change");
  expect(element(sidebar, "progress").getAttribute("value")).toBe("1");
  githubButton(sidebar, "How to get approval").click();
  expect(vi.mocked(invoke)).toHaveBeenCalledWith("github_open_organization_approval_help");

  approved = true;
  githubCommands.mockClear();
  githubButton(sidebar, "Retry sync").click();
  await vi.waitFor(() => {
    expect(githubCommands).toHaveBeenCalledWith("github_set_viewed", {
      accountId : publicGithubAccount.id,
      repository: publicGithubRepository,
      number    : githubPull.number,
      revision  : firstRevision,
      paths     : ["widget.png"],
      viewed    : true,
    });
    expect(sidebar.textContent).not.toContain("GitHub organization approval required");
    expect(sidebar.textContent).not.toContain("Saved on this device");
  });
  expect(element(sidebar, "progress").getAttribute("value")).toBe("1");
});

it("explains required private access and opens the saved repository after authorization", async () => {
  const remoteProject = {
    ...project,
    id              : githubProjectIdOffset + githubRepository.id,
    mainCheckout    : null,
    worktrees       : [],
    githubRepository: {
      accountId: githubAccount.id,
      id       : githubRepository.id,
      fullName : githubRepository.fullName,
    },
  };
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [remoteProject];
    return null;
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return publicGithubAccount;
    const missing = new Error("GitHub could not find a public repository.");
    if (command === "github_repository") throw Object.assign(missing, { kind: "public_repository_missing" });
    if (command === "github_begin_sign_in") {
      return {
        attempt : 1,
        userCode: "ABCD-1234",
        interval: 0.01,
      };
    }
    if (command === "github_poll_sign_in") {
      return {
        status : "connected",
        account: githubAccount,
      };
    }
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") return githubReview;
    return null;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, "#projects #project-open-110"));
  row.click();
  await vi.waitFor(() => expect(target.textContent).toContain("Private repository access required"));
  expect(githubCommands).not.toHaveBeenCalledWith("github_pulls", expect.anything());
  githubButton(target, "Open GitHub Settings").click();

  const settings = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  expect(settings.textContent).toContain("Repository access");
  githubButton(settings, "Enable private repository access").click();
  await vi.waitFor(() => expect(settings.textContent).toContain("Public and private repositories"));
  expect(settings.textContent).not.toContain("Repository access");
  expect(settings.textContent).not.toContain("Enable private repository access");
  await returnToReview(settings);
  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
});

it("preserves GitHub viewed marks when a public OAuth write is denied and retries the queued mark", async () => {
  globalThis.localStorage.clear();
  onTestFinished(() => globalThis.localStorage.clear());
  revisionCommands.mockResolvedValue([]);
  let canWrite = false;
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return publicGithubAccount;
    if (command === "github_repositories") return [];
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull" || command === "github_viewed") {
      return {
        ...githubReview,
        viewed: ["docs.txt"],
      };
    }
    if (command === "github_set_viewed") {
      const denied = Object.assign(new Error("GitHub rejected the viewed change."), { kind: "viewed_unavailable" });
      if (!canWrite) throw denied;

      return {
        revision: firstRevision,
        viewed  : ["docs.txt", "widget.png"],
      };
    }
    return null;
  });

  const target = render();
  await chooseAddProject(target, "github");
  const dialog = await vi.waitFor(() => element(target, "dialog"));
  fillField(dialog, "Search repositories or paste a GitHub URL", "https://github.com/acme/widgets/pull/42");
  const add = githubButton(dialog, "Add and open pull request");
  await vi.waitFor(() => expect(add.disabled).toBe(false));
  add.click();
  const progress = "progress[aria-label='Review progress']";
  await vi.waitFor(() => expect(element(target, progress).getAttribute("value")).toBe("1"));
  element(target, "input[aria-label='Viewed: widget.png']").click();
  await vi.waitFor(() => {
    expect(target.textContent).toContain("Saved on this device");
    expect(target.textContent).toContain("GitHub denied viewed-mark sync");
    expect(element(target, progress).getAttribute("value")).toBe("2");
  });

  canWrite = true;
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(target.textContent).not.toContain("Saved on this device"));
  expect(element(target, progress).getAttribute("value")).toBe("2");
});

it("keeps the OAuth session when an older public PR load reports expiration after upgrading access", async () => {
  revisionCommands.mockResolvedValue([]);
  const opening = Promise.withResolvers<GitHubReview>();
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return publicGithubAccount;
    if (command === "github_repositories") return [publicGithubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull") return opening.promise;
    if (command === "github_viewed") return syncedGithubViewed;
    if (command === "github_begin_sign_in") {
      return {
        attempt : 1,
        userCode: "ABCD-1234",
        interval: 0.01,
      };
    }
    if (command === "github_poll_sign_in") {
      return {
        status : "connected",
        account: githubAccount,
      };
    }
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  const settings = await openSettingsSection(target, "GitHub");
  githubButton(settings, "Enable private repository access").click();
  await vi.waitFor(() => expect(settings.textContent).toContain("Public and private repositories"));
  expect(githubCommands).toHaveBeenCalledWith("github_begin_sign_in", { privateRepositories: true });
  await returnToReview(settings);

  opening.resolve({
    ...githubReview,
    sessionExpired: true,
  });
  await vi.waitFor(() => {
    expect(element(target, "input[aria-label='Viewed: widget.png']")).toHaveProperty("checked", true);
  });
  const updatedSettings = await openSettingsSection(target, "GitHub");
  expect(updatedSettings.textContent).toContain("@reviewer");
});

it("opens a public checkout while signed out and syncs local marks after connecting GitHub", async () => {
  globalThis.localStorage.clear();
  onTestFinished(() => globalThis.localStorage.clear());
  let connected = false;
  const device = {
    attempt : 1,
    userCode: "ABCD-1234",
    interval: 0.01,
  };
  const checkout = {
    ...project,
    githubRepository: { fullName: githubRepository.fullName },
  };
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout];
    if (command === "open_worktree") return revisions;
    return null;
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull], null);
    const review = connected ? githubReview : publicGithubReview;
    if (command === "github_open_pull" || command === "github_viewed") return review;
    if (command === "github_set_viewed") return syncedGithubViewed;
    if (command === "github_begin_sign_in") return device;
    if (command === "github_poll_sign_in") {
      connected = true;
      return {
        status : "connected",
        account: publicGithubAccount,
      };
    }
    return null;
  });

  const target = render();
  await vi.waitFor(() => element(target, projectRow)).then(row => row.click());
  await vi.waitFor(() => element(target, "#review-tab-pulls")).then(tab => tab.click());
  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
  expect(target.querySelector("main[aria-label=Settings]")).toBeNull();
  expect(githubCommands).not.toHaveBeenCalledWith("github_repositories", expect.anything());
  element(target, "input[aria-label='Viewed: widget.png']").click();
  await vi.waitFor(() => expect(element(target, "progress").getAttribute("value")).toBe("1"));

  const settings = await openSettingsSection(target, "GitHub");
  githubButton(settings, "Connect GitHub").click();
  await vi.waitFor(() => expect(settings.textContent).toContain("@reviewer"));
  expect(githubCommands).toHaveBeenCalledWith("github_begin_sign_in", { privateRepositories: false });
  await returnToReview(settings);
  await vi.waitFor(() => {
    expect(githubCommands).toHaveBeenCalledWith("github_set_viewed", expect.objectContaining({
      accountId: githubAccount.id,
      paths    : ["widget.png"],
      viewed   : true,
    }));
    expect(target.textContent).not.toContain("Saved on this device");
  });
});

it("keeps the pinned public PR revision and local marks when connecting GitHub", async () => {
  globalThis.localStorage.clear();
  onTestFinished(() => globalThis.localStorage.clear());
  let connected = false;
  let latestRevision = secondRevision;
  const device = {
    attempt : 1,
    userCode: "ABCD-1234",
    interval: 0.01,
  };
  const checkout = {
    ...project,
    githubRepository: { fullName: githubRepository.fullName },
  };
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout];
    if (command === "open_worktree") return revisions;
    return null;
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull], null);
    const review = connected
      ? {
          ...githubReview,
          revision: latestRevision,
          viewed  : ["docs.txt"],
        }
      : publicGithubReview;
    if (command === "github_open_pull" || command === "github_viewed") return review;
    if (command === "github_set_viewed") {
      return {
        revision: firstRevision,
        viewed  : ["widget.png", "docs.txt"],
      };
    }
    if (command === "github_begin_sign_in") return device;
    if (command === "github_poll_sign_in") {
      connected = true;
      return {
        status : "connected",
        account: publicGithubAccount,
      };
    }
    return null;
  });

  const target = render();
  await vi.waitFor(() => element(target, projectRow)).then(row => row.click());
  await vi.waitFor(() => element(target, "#review-tab-pulls")).then(tab => tab.click());
  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
  expect(target.querySelector("main[aria-label=Settings]")).toBeNull();
  expect(githubCommands).not.toHaveBeenCalledWith("github_repositories", expect.anything());
  element(target, "input[aria-label='Viewed: widget.png']").click();
  await vi.waitFor(() => expect(element(target, "progress").getAttribute("value")).toBe("1"));

  const disclosure = "#file-review-1 [data-review-disclosure]";
  element(target, "#pr-diff-tab").click();
  await vi.waitFor(() => expect(element(target, disclosure).getAttribute("aria-expanded")).toBe("true"));

  const settings = await openSettingsSection(target, "GitHub");
  githubButton(settings, "Connect GitHub").click();
  await vi.waitFor(() => expect(settings.textContent).toContain("@reviewer"));
  await returnToReview(settings);
  await vi.waitFor(() => expect(target.textContent).toContain("New changes available"));
  expect(element(target, "progress").getAttribute("value")).toBe("1");
  expect(element(target, disclosure).getAttribute("aria-expanded")).toBe("true");
  latestRevision = firstRevision;
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(element(target, "progress").getAttribute("value")).toBe("2"));
  expect(element(target, disclosure).getAttribute("aria-expanded")).toBe("true");
  expect(githubCommands.mock.calls.filter(([command]) => command === "github_open_pull")).toHaveLength(1);
});

it("restores the checkout PR tab, closed PR, and split layout at its pinned revision", async () => {
  const checkout = {
    ...project,
    githubRepository: { fullName: githubRepository.fullName },
  };
  const closed = {
    ...publicGithubReview,
    headBranch: "ACME:fix-widget",
    state     : "closed",
  };
  const latestFiles = closed.files.map(file => ({
    ...file,
    patch: file.patch.replace("new widget", "newer widget"),
  }));
  let latest = firstRevision;
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout];
    if (command === "open_worktree") return revisions;
    return null;
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([], null);
    if (command === "github_open_pull" || command === "github_viewed") {
      return {
        ...closed,
        revision: latest,
        files   : latest === firstRevision ? closed.files : latestFiles,
      };
    }
    return null;
  });

  const target = render();
  await chooseAddProject(target, "github");
  const dialog = await vi.waitFor(() => element(target, "dialog"));
  fillField(dialog, "Search repositories or paste a GitHub URL", "https://github.com/acme/widgets/pull/42");
  githubButton(dialog, "Open PR in existing project").click();
  const split = ".app-bar [aria-label='Diff layout'] button:last-child";
  await vi.waitFor(() => expect(element(target, "#pull-request-picker").textContent).toContain("· Closed"));
  element(target, split).click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("remember_review_project", { projectId: project.id }));

  latest = secondRevision;
  const reopened = render();
  await vi.waitFor(() => expect(reopened.textContent).toContain("New changes available"));
  expect(element(reopened, "#review-tab-pulls").getAttribute("aria-selected")).toBe("true");
  expect(element(reopened, "#pull-request-picker").textContent).toContain("· Closed");
  expect(element(reopened, split).getAttribute("aria-pressed")).toBe("true");
  const byline = element(reopened, "#pr-overview-panel").textContent;
  expect(byline).toContain("@contributor");
  expect(byline).toContain("fix-widget → main");
  element(reopened, "#pr-diff-tab").click();
  await vi.waitFor(() => expect(displayedPatch(reopened, "#file-review-0")).toContain("new widget"));
  expect(githubCommands.mock.calls.filter(([command]) => command === "github_open_pull")).toHaveLength(1);
  expect(githubCommands).toHaveBeenCalledWith("github_viewed", expect.objectContaining({
    accountId  : null,
    checkPublic: true,
  }));

  const patchKey = Object.keys(globalThis.localStorage).find(key => key.endsWith("/diff"));
  if (!patchKey) throw new Error("Missing the saved PR patch");
  globalThis.localStorage.removeItem(patchKey);
  const withoutPatch = render();
  const unavailable = await vi.waitFor(() => githubButton(withoutPatch, "Open latest revision"));
  expect(withoutPatch.querySelector("#pr-diff-panel")).toBeNull();
  unavailable.click();
  const latestDiff = await vi.waitFor(() => element(withoutPatch, "#pr-diff-tab"));
  latestDiff.click();
  await vi.waitFor(() => expect(displayedPatch(withoutPatch, "#file-review-0")).toContain("newer widget"));
});

it("loads older open pull requests on demand and searches across the repository", async () => {
  revisionCommands.mockResolvedValue([]);
  const older = {
    number: 12,
    title : "Restore the checkout",
    draft : false,
  };
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_open_pull") return githubReview;
    if (command === "github_pulls") {
      if (parameters.query === "restore") return pullCatalog([older]);
      if (parameters.page === 2 && parameters.requestedPage === 2) return pullCatalog([older]);
      return {
        ...pullCatalog([githubPull], [githubPull.number]),
        nextPage         : 2,
        nextRequestedPage: 2,
      };
    }
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
  const picker = await openPullPicker(target);
  expect(picker.textContent).not.toContain(older.title);
  githubButton(picker, "Load more").click();
  await vi.waitFor(() => expect(picker.textContent).toContain(older.title));
  expect(picker.textContent).toContain("Review requested");
  expect(picker.textContent).toContain(githubPull.title);
  expect(target.textContent).toContain(githubReview.description);

  githubButton(picker, "Reload pull requests").click();
  await vi.waitFor(() => expect(picker.textContent).not.toContain(older.title));
  fillField(picker, "Title or number", "restore");
  await vi.waitFor(() => expect(picker.textContent).toContain(older.title));
  expect(picker.textContent).not.toContain(githubPull.title);
  const diff = element(target, "#pr-diff-tab");
  diff.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  diff.focus();
  diff.click();
  expect(picker.hasAttribute("hidden")).toBe(false);
  expect(element(picker, "input")).toHaveProperty("value", "restore");
  expect(picker.textContent).toContain(older.title);
});

it("keeps the picker search and cached PRs while manually reloading the list", async () => {
  revisionCommands.mockResolvedValue([]);
  let refresh = false;
  const pending = Promise.withResolvers<ReturnType<typeof pullCatalog>>();
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls" && refresh) return pending.promise;
    if (command === "github_pulls") return pullCatalog([githubPull, anotherPull], [githubPull.number]);

    if (command === "github_open_pull") return githubReview;
    return null;
  });

  const target = render();
  await openGitHubRepository(target);
  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
  const picker = await openPullPicker(target);
  fillField(picker, "Title or number", "widget");
  refresh = true;
  pressFocusedKey("Tab");
  expect(document.activeElement).toBe(githubButton(picker, "Reload pull requests"));
  githubButton(picker, "Reload pull requests").click();
  await vi.waitFor(() => expect(picker.textContent).toContain("Reloading"));
  expect(element(picker, `button[value='${ githubPull.number }']`)).toBeTruthy();
  expect(target.textContent).toContain(githubReview.description);
  pending.resolve(pullCatalog([anotherPull]));

  await vi.waitFor(() => expect(picker.textContent).toContain("No matching open pull requests"));
  expect(element(picker, "input")).toHaveProperty("value", "widget");
  expect(githubCommands.mock.calls.filter(([command]) => command === "github_open_pull")).toHaveLength(1);
});

async function openCheckoutPulls(checkout: typeof project): Promise<HTMLDivElement> {
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout];
    if (command === "open_worktree") return revisions;
    return null;
  });
  const target = render();
  await vi.waitFor(() => element(target, projectRow)).then(row => row.click());
  await vi.waitFor(() => element(target, "#review-tab-pulls")).then(tab => tab.click());
  return target;
}

it("expands the pinned rename from a private fork and keeps the patch if context is missing", async () => {
  const checkout = {
    ...project,
    githubRepository: { fullName: githubRepository.fullName },
  };
  const headRepository = {
    ...otherGithubRepository,
    fullName: "contributor/widgets",
  };
  const shaLength = 40;
  const pageResource = 123;
  const mergeBase = "1".repeat(shaLength);
  const revision = {
    base: "2".repeat(shaLength),
    head: "3".repeat(shaLength),
  };
  const file = {
    path        : "src/now.ts",
    previousPath: "src/then.ts",
    status      : "R",
    patch       : "@@ -4,2 +4,2 @@\n  */\n-export const value = 1;\n+export const value = 2;",
    additions   : 1,
    deletions   : 1,
  };
  const before = "/*\n * expanded comment\n * unchanged\n */\nexport const value = 1;\n";
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repository") return githubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull]);
    if (command === "github_open_pull" && parameters.checkout === main.path) {
      return {
        ...githubReview,
        revision,
        headRepository,
        mergeBase,
        pageResource,
        files: [
          file,
          {
            ...file,
            path        : "other.ts",
            previousPath: null,
            status      : "M",
          },
          {
            path        : "added.ts",
            previousPath: null,
            status      : "A",
            patch       : "@@ -0,0 +1 @@\n+export const added = true;",
            additions   : 1,
            deletions   : 0,
          },
        ],
        changedFiles: 3,
      };
    }
    if (command === "github_read_file" && parameters.text) {
      const { source } = parameters;
      if (source.path === "other.ts") throw new Error("Missing blob");
      if (parameters.checkout === main.path && source.pageResource === pageResource && source.mergeBase === mergeBase
        && source.revision.head === revision.head && source.headRepository.id === headRepository.id) {
        return {
          before: {
            path: source.previousPath,
            text: source.previousPath === file.previousPath ? before : null,
          },
          after: {
            path: source.path,
            text: before.replace("1;", "2;"),
          },
        };
      }
    }
    return null;
  });

  const target = await openCheckoutPulls(checkout);
  await chooseGitHubPull(target, githubPull.number);
  await vi.waitFor(() => element(target, "#pr-diff-tab")).then(tab => tab.click());
  await vi.waitFor(() => {
    const pane = diffPanes(element(target, "#file-review-0")).at(0);
    if (!pane) throw new Error("Missing renamed file");
    element(pane, "[data-expand-button]").click();
  });
  await vi.waitFor(() => expect(displayedPatch(target, "#file-review-0")).toContain("expanded comment"));
  expect(displayedPatch(target, "#file-review-1")).toContain("export const value = 2;");
  expect(element(target, "#file-review-1").textContent).toContain("Full file context unavailable");
  expect(element(target, "#file-review-0").textContent).not.toContain("unavailable");
  expect(displayedPatch(target, "#file-review-2")).toContain("export const added = true;");
  expect(element(target, "#file-review-2").textContent).not.toContain("unavailable");
});

it("opens grouped GitHub pull requests from a checkout and returns to its local review", async () => {
  const checkout = {
    ...project,
    githubRepository: { fullName: githubRepository.fullName },
  };
  const checkoutRevisions = {
    ...revisions,
    branches: [...revisions.branches, "release"],
  };
  const switched = {
    ...checkoutRevisions,
    currentBranch: "refs/heads/release",
  };
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout];
    if (command === "open_worktree") return checkoutRevisions;
    if (command === "switch_branch" || command === "fetch_revisions") return switched;
    return null;
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repository") return githubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull, anotherPull], [githubPull.number]);
    if (command === "github_open_pull") return githubReview;
    return null;
  });

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const pullsTab = "#review-tab-pulls";
  const worktreeTab = "#review-tab-worktree";
  const worktree = await vi.waitFor(() => element(target, worktreeTab));
  worktree.focus();
  pressFocusedKey("End");
  await vi.waitFor(() => {
    expect(element(target, pullsTab).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(element(target, pullsTab));
  });
  const toolbar = element(target, ".app-bar");
  expect(element(toolbar, "#worktree-picker").getAttribute("title")).toBe(main.path);
  expect(element(toolbar, "#branch-picker")).toBeTruthy();
  expect(element(toolbar, "#git-actions")).toBeTruthy();
  const picker = await openPullPicker(target);
  const requested = await vi.waitFor(() => element(target, "[role=group][aria-label='Review requested']"));
  expect(requested.textContent).toContain(githubPull.title);
  expect(element(target, "[role=group][aria-label='Other open PRs']").textContent).toContain(anotherPull.title);
  element(picker, "input").focus();
  pressFocusedKey("Enter");
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
  expect(row.getAttribute("aria-current")).toBe("true");
  const split = element(toolbar, "[aria-label='Diff layout'] button:last-child");
  split.click();
  element(target, "#pr-diff-tab").click();
  await vi.waitFor(() => expect(diffPanes(target, "[data-diff-type=split]").length).toBeGreaterThan(0));

  element(target, pullsTab).focus();
  pressFocusedKey("Home");
  await vi.waitFor(() => {
    expect(element(target, worktreeTab).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(element(target, worktreeTab));
  });
  expect(target.textContent).not.toContain(githubReview.description);
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(revisionCommands.mock.calls.filter(([command]) => command === "open_worktree")).toHaveLength(1);

  element(target, pullsTab).click();
  await vi.waitFor(() => expect(target.textContent).toContain(githubReview.description));
  expect(element(toolbar, "[aria-label='Diff layout'] button:last-child").getAttribute("aria-pressed")).toBe("true");

  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => expect(element(toolbar, "#worktree-picker").getAttribute("title")).toBe(linked.path));
  await vi.waitFor(() => expect(element(toolbar, "#branch-picker").getAttribute("aria-disabled")).toBe("false"));
  selectPickerOption(target, "#branch-picker", "refs/heads/release");
  await vi.waitFor(() => expect(element(toolbar, "#branch-picker").title).toBe("release"));
  await vi.waitFor(() => expect(element(toolbar, "#fetch-branches").hasAttribute("disabled")).toBe(false));
  element(toolbar, "#fetch-branches").click();
  await vi.waitFor(() => expect(element(target, "#git-action-status").textContent).toContain("Branches updated."));
  expect(revisionCommands).toHaveBeenCalledWith("fetch_revisions", { checkout: linked.path });
  expect(element(target, pullsTab).getAttribute("aria-selected")).toBe("true");
  expect(target.textContent).toContain(githubReview.description);
  expect(githubCommands.mock.calls.filter(([command]) => command === "github_open_pull")).toHaveLength(1);
});

it("asks which repository to review when a checkout has multiple distinct GitHub remotes", async () => {
  const checkout = {
    ...project,
    githubRepository: { fullName: "fork/widgets" },
    githubRemotes   : [
      {
        name    : "origin",
        fullName: "fork/widgets",
      },
      {
        name    : "mirror",
        fullName: "FORK/Widgets",
      },
      {
        name    : "upstream",
        fullName: githubRepository.fullName,
      },
    ],
  };
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repository" && parameters.fullName === githubRepository.fullName) return githubRepository;
    if (command === "github_pulls") return pullCatalog([githubPull]);
    return null;
  });

  const target = await openCheckoutPulls(checkout);
  const dialog = await vi.waitFor(() => element(target, "dialog[open]"));
  expect(dialog.textContent).toContain("fork/widgets");
  expect(dialog.textContent).not.toContain("FORK/Widgets");
  expect(githubCommands).not.toHaveBeenCalledWith("github_repository", expect.anything());
  selectPickerOption(dialog, "#pull-repository-picker", githubRepository.fullName);
  const pulls = await openPullPicker(target);
  expect(pulls.textContent).toContain(githubPull.title);

  const reopened = render();
  await vi.waitFor(() => {
    expect(element(reopened, "#pull-repository-picker").textContent).toContain(githubRepository.fullName);
  });
  expect(reopened.querySelector("dialog[open]")).toBeNull();
});

it("defaults a fork's PRs to its configured parent and remembers an explicit remote", async () => {
  const origin = {
    ...publicGithubRepository,
    fullName: "contributor/widgets",
    id      : 12,
  };
  const checkout = {
    ...project,
    githubRepository: { fullName: origin.fullName },
    githubRemotes   : [
      {
        name    : "origin",
        fullName: origin.fullName,
      },
      {
        name    : "upstream",
        fullName: publicGithubRepository.fullName,
      },
    ],
  };
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_repository_parent") return publicGithubRepository.fullName;
    if (command === "github_repository" && parameters.fullName === origin.fullName) return origin;
    if (command === "github_repository") return publicGithubRepository;
    if (command === "github_pulls") return pullCatalog([], null);
    return null;
  });

  const target = await openCheckoutPulls(checkout);
  const selector = "#pull-repository-picker";
  await vi.waitFor(() => expect(element(target, selector).textContent).toContain(publicGithubRepository.fullName));
  selectPickerOption(target, selector, origin.fullName);
  await vi.waitFor(() => expect(element(target, selector).textContent).toContain(origin.fullName));

  const reopened = render();
  await vi.waitFor(() => expect(element(reopened, selector).textContent).toContain(origin.fullName));
  expect(githubCommands.mock.calls.filter(([command]) => command === "github_repository_parent")).toHaveLength(1);
});

it("offers to open the matching checkout instead of adding a second project", async () => {
  const checkout = {
    ...project,
    githubRepository: { fullName: "ACME/Widgets" },
  };
  const oldRemote = {
    ...project,
    id              : githubProjectIdOffset + githubRepository.id,
    name            : "Previously saved remote project",
    mainCheckout    : null,
    worktrees       : [],
    githubRepository: {
      id       : githubRepository.id,
      accountId: githubAccount.id,
      fullName : githubRepository.fullName,
    },
  };
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout, oldRemote];
    if (command === "open_worktree") return revisions;
    return null;
  });
  githubCommands.mockImplementation(async (command) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_repositories") return [githubRepository];
    if (command === "github_pulls") return pullCatalog([githubPull]);
    return null;
  });

  const target = render();
  await browseGitHub(target);
  expect(target.querySelectorAll(projectRow)).toHaveLength(1);
  fillField(target, "Search repositories or paste a GitHub URL", "https://github.com/acme/widgets");
  const dialog = element(target, "dialog");
  expect(dialog.textContent).toContain(`Already added · ${ main.path }`);
  githubButton(dialog, "Open existing project").click();
  await vi.waitFor(() => expect(element(target, "#review-tab-pulls").getAttribute("aria-selected")).toBe("true"));
  expect(target.querySelectorAll(projectRow)).toHaveLength(1);
  expect(element(target, projectRow).textContent).toContain(main.path);
  expect(githubCommands).not.toHaveBeenCalledWith("github_add_project", expect.anything());
});

it("tries the next pinned repository when the first is inaccessible after removing a checkout", async () => {
  const remoteProjects = [githubRepository, otherGithubRepository].map((repository, pinPosition) => ({
    id              : repository.id,
    name            : repository.fullName.split("/").at(-1),
    githubRepository: {
      accountId: githubAccount.id,
      id       : repository.id,
      fullName : repository.fullName,
    },
    pinPosition,
    mainCheckout : null,
    worktrees    : [],
    worktreeError: null,
  }));
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [project, ...remoteProjects];
    if (command === "open_worktree") return revisions;
    return null;
  });
  githubCommands.mockImplementation(async (command, parameters) => {
    if (command === "github_session") return githubAccount;
    if (command === "github_project_repository") {
      if (parameters.repositoryId === githubRepository.id) throw new Error("No GitHub access");
      return otherGithubRepository;
    }
    if (command === "github_pulls") return pullCatalog([anotherPull]);
    return null;
  });

  const target = render();
  const checkout = await vi.waitFor(() => element(target, "#project-open-1"));
  checkout.click();
  await vi.waitFor(() => expect(checkout.getAttribute("aria-current")).toBe("true"));
  projectAction(target, "demo", "remove");
  const next = `#project-open-${ otherGithubRepository.id }`;
  await vi.waitFor(() => expect(element(target, next).getAttribute("aria-current")).toBe("true"));
  expect(target.querySelector("#project-open-1")).toBeNull();
  expect(githubCommands).toHaveBeenCalledWith("github_project_repository", {
    accountId   : githubAccount.id,
    repositoryId: githubRepository.id,
  });
});

it("shows new Git results after a toolbar repository link fails", async () => {
  const checkout = {
    ...project,
    githubRepository: { fullName: "acme/demo" },
  };
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [checkout];
    if (command === "open_external_url") throw new Error("Browser unavailable");
    if (command === "fetch_revisions") throw new Error("Remote unavailable");
    return mainRevisions;
  });
  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const fetch = await vi.waitFor(() => element(target, "#fetch-branches"));
  element(target, "button[aria-controls=projects]").click();
  flushSync();
  element(target, ".app-bar button[aria-label='Open acme/demo on GitHub']").click();
  const status = element(target, "#git-action-status");
  await vi.waitFor(() => expect(status.textContent).toContain("Couldn’t open GitHub"));
  fetch.click();
  await vi.waitFor(() => expect(status.textContent).toContain("Remote unavailable"));
});

it("clones into the chosen folder and adds the checkout to the Projects list", async () => {
  const registered = {
    ...project,
    githubRepository: { fullName: "acme/demo" },
  };
  const source = "https://github.com/acme/demo.git";
  let failClone = true;
  revisionCommands.mockImplementation(async (command) => {
    if (command === "list_projects") return [];
    if (command === "pick_clone_destination") return "/tmp";
    if (command === "clone_project") {
      if (failClone) throw new Error("Could not clone repository");
      return {
        project : registered,
        checkout: main.path,
      };
    }
    if (command === "open_worktree") return revisions;
    return null;
  });

  const target = render();
  await chooseAddProject(target, "clone");
  const dialog = await vi.waitFor(() => element(target, "dialog"));
  fillField(dialog, "Git URL", source);
  expect(githubButton(dialog, "Clone and add").disabled).toBe(true);
  githubButton(dialog, "Choose folder…").click();
  await vi.waitFor(() => expect(element(dialog, "code").textContent).toBe("/tmp/demo"));
  githubButton(dialog, "Clone and add").click();
  await vi.waitFor(() => expect(element(dialog, "[role=alert]").textContent).toContain("Could not clone repository"));
  expect(target.querySelector(projectRow)).toBeNull();

  failClone = false;
  githubButton(dialog, "Clone and add").click();
  await vi.waitFor(() => expect(element(target, projectRow).getAttribute("aria-current")).toBe("true"));
  expect(revisionCommands).toHaveBeenCalledWith("clone_project", {
    source,
    parent: "/tmp",
    name  : "demo",
  });
  expect(revisionCommands).toHaveBeenCalledWith("open_worktree", { checkout: main.path });
  expect(element(target, `${ projectRow } small`).textContent).toBe(main.path);
  const badge = element(target, "#projects [role=img][aria-label='GitHub repository']");
  expect(badge.title).toBe("acme/demo");
  const toolbarBadge = ".app-bar [aria-label='GitHub repository']";
  expect(target.querySelector(toolbarBadge)).toBeNull();
  element(target, "button[aria-controls=projects]").click();
  flushSync();
  expect(element(target, toolbarBadge).title).toBe("acme/demo");
  element(target, ".app-bar button[aria-label='Open acme/demo on GitHub']").click();
  expect(invoke).toHaveBeenCalledWith("open_external_url", { url: "https://github.com/acme/demo" });
});

it("opens the added checkout, switches worktrees, and shows size changes only for binary patches", async () => {
  const previousPathBytes = Array.from("beforeÿ.txt", character => character.codePointAt(0));
  const commands = revisionCommands;
  commands
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      project,
      checkout: linked.path,
    })
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({
      start: "abc123",
      end  : "def456",
      files: [
        {
          status      : "A",
          path        : "new.txt",
          previousPath: null,
          patch       : "+new content\n",
        },
        {
          status      : "R",
          path        : "after.txt",
          previousPath: String.raw`before\xff.txt`,
          previousPathBytes,
          patch       : "-old\n+new\n",
        },
        {
          status      : "R",
          path        : "archive.dat",
          previousPath: String.raw`before\xff.dat`,
          previousPathBytes,
          patch       : "Binary files a/before.dat and b/archive.dat differ\n",
        },
      ],
    })
    .mockResolvedValueOnce({
      start: "first",
      end  : "def456",
      files: [],
    })
    .mockResolvedValueOnce({
      start: "abc123",
      end  : "def456",
      files: [],
    });

  const target = render();
  const addProjectButton = "#projects button[aria-label='Add Project']";
  expect(element(target, "#projects footer h1").textContent.trim()).toBe(`Diffest v${ tauriConfig.version }`);
  await vi.waitFor(() => {
    expect(target.querySelector<HTMLButtonElement>(addProjectButton)?.disabled).toBe(false);
  });

  await chooseAddProject(target, "local");
  flushSync();
  await vi.waitFor(() => {
    expect(commands).toHaveBeenCalledTimes(2);
    expect(target.querySelector<HTMLButtonElement>(addProjectButton)?.disabled).toBe(false);
  });
  expect(invoke).toHaveBeenLastCalledWith("register_project");
  expect(target.querySelector(projectRow)).toBeNull();
  expect(target.querySelector("[role='alert']")).toBeNull();
  await chooseAddProject(target, "local");
  await vi.waitFor(() => {
    expect(element(target, "#worktree-picker").textContent).toContain("demo-worktree");
  });
  expect(commands).toHaveBeenCalledWith("open_worktree", { checkout: linked.path });
  expect(invoke).toHaveBeenCalledWith("read_category_settings", {
    mainCheckout: main.path,
    paths       : [],
  });

  await chooseWorktree(target, main.path);
  await vi.waitFor(() => expect(element(target, "#worktree-picker-value").textContent).toBe("main"));
  expect(commands).toHaveBeenCalledWith("open_worktree", { checkout: main.path });

  await chooseBase(target, "refs/heads/main");
  await vi.waitFor(() => {
    expect(displayedPatch(target)).toBe("+new content");
    expect(target.querySelector("#file-review-0 .size-change")).toBeNull();
    const archive = sidebarRow(target, "[title$=' → archive.dat']");
    expect(archive.textContent).toContain("−320 B");
    const delta = [...archive.querySelectorAll<HTMLElement>("span[style]")].find(span => span.textContent === "−320 B");
    expect(delta?.style.color).toBe("var(--ui-added-ink)");
  });
  expect(commands).toHaveBeenCalledWith("compare_revisions", {
    onPaths : expect.any(Channel),
    checkout: main.path,
    base    : "refs/heads/main",
    target  : "HEAD",
    mode    : "between",
  });
  await vi.waitFor(() => {
    const rowGroups = sidebarTree(target)?.querySelectorAll("[role=treeitem][aria-expanded]");
    expect(Array.from(rowGroups ?? [], row => row.getAttribute("aria-label"))).toEqual(["Source", "Tests", "Unit"]);
  });
  const rename = sidebarRow(target, "[title$=' → after.txt']");
  expect(rename.title).toContain(String.raw`before\xff.txt`);
  expect(rename.getAttribute("aria-description")).toContain(String.raw`before\xff.txt`);
  expect(rename.querySelector("[title='Git status: renamed']")).toBeTruthy();
  rename.click();
  flushSync();
  const renamedFile = element(target, "#file-review-1");
  expect(displayedPatch(renamedFile)).toBe("-old\n+new");
  expect(renamedFile.querySelector(".size-change")).toBeNull();
  expect(invoke).toHaveBeenCalledWith("read_file_details", {
    checkout      : main.path,
    includePreview: false,
    source        : expect.objectContaining({
      kind: "comparison",
      path: "archive.dat",
      previousPathBytes,
    }),
  });

  await chooseBase(target, "refs/heads/topic");
  await vi.waitFor(() => {
    expect(target.textContent).toContain("No differences.");
  });
  expect(commands).toHaveBeenLastCalledWith("compare_revisions", expect.objectContaining({ mode: "between" }));

  element(target, "#review-panel-range input[type=checkbox]").click();
  await vi.waitFor(() => {
    expect(commands).toHaveBeenLastCalledWith("compare_revisions", expect.objectContaining({ mode: "divergence" }));
  });
});

it("reopens a registered project and reports a comparison error", async () => {
  const offline = {
    id           : 2,
    name         : "offline",
    mainCheckout : "/tmp/offline",
    worktrees    : [],
    worktreeError: "Checkout is missing",
  };
  const detached = {
    path  : linked.path,
    branch: null,
  };
  const registered = {
    ...project,
    worktrees: [main, detached],
  };
  revisionCommands
    .mockResolvedValueOnce([registered, offline])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({
      project : registered,
      checkout: detached.path,
    })
    .mockResolvedValueOnce(revisions)
    .mockRejectedValueOnce("Unknown revision");
  const target = render();
  await vi.waitFor(() => {
    expect(element(target, projectRow).textContent).toContain(main.path);
  });
  element(target, projectRow).click();
  await vi.waitFor(() => {
    expect(target.querySelector("#base")).toBeTruthy();
  });
  expect(target.textContent).toContain("Checkout is missing");
  await chooseAddProject(target, "local");
  await vi.waitFor(() => {
    expect(element(target, "#branch-picker").textContent).toContain("Detached HEAD");
  });
  expect(target.querySelectorAll(projectRow)).toHaveLength(2);
  await chooseBase(target, "refs/heads/topic");
  await vi.waitFor(() => {
    expect(target.querySelector("[role=alert]")?.textContent).toBe("Unknown revision");
  });
});

it("opens a clean default branch as the source of a divergence comparison", async () => {
  const nextRevisions = {
    ...mainRevisions,
    branches: [...mainRevisions.branches, "external"],
  };
  const selection = {
    base  : "HEAD",
    target: "refs/heads/topic",
    mode  : "divergence",
  };
  const comparison = {
    selection,
    baseLabel  : selection.base,
    targetLabel: selection.target,
    mode       : selection.mode,
    base       : "main-tip",
    start      : "ancestor",
    end        : "topic-tip",
    progress   : null,
    layout     : null,
    update     : "current",
    files      : [],
  };
  const swapped = {
    ...selection,
    base  : selection.target,
    target: selection.base,
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(mainRevisions)
    .mockResolvedValueOnce(nextRevisions)
    .mockResolvedValueOnce(nextRevisions)
    .mockResolvedValueOnce(comparison)
    .mockResolvedValueOnce({
      ...comparison,
      selection  : swapped,
      baseLabel  : swapped.base,
      targetLabel: swapped.target,
      base       : "topic-tip",
      end        : "main-tip",
    });
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();

  await vi.waitFor(() => {
    expect(element(target, "#review-tab-range").getAttribute("aria-selected")).toBe("true");
    expect(element(target, "#target").getAttribute("aria-disabled")).toBe("false");
    expect(element(target, "#base").textContent).toContain("HEAD");
    expect(element(target, "#target").textContent).toContain("Choose a branch");
    expect(target.querySelector<HTMLInputElement>("#review-panel-range input[type=checkbox]")?.checked).toBe(true);
    expect(target.textContent).toContain("Choose a target branch to compare.");
  });
  const swap = element(target, "button[aria-label='Swap source and target']");
  expect(swap.hasAttribute("disabled")).toBe(true);
  expect(target.querySelector("#worktree-review")).toBeNull();
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#worktree-review"));
  refresh.click();
  await vi.waitFor(() => expect(target.querySelector("#worktree-review")).toBeNull());
  expect(revisionCommands).not.toHaveBeenCalledWith("compare_revisions", expect.anything());

  element(target, "#target").click();
  flushSync();
  expect(target.querySelector("#target-options [value='refs/heads/external']")).toBeTruthy();
  element(target, "#target").click();
  flushSync();
  selectPickerOption(target, "#target", "refs/heads/topic");
  await vi.waitFor(() => {
    expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", {
      onPaths : expect.any(Channel),
      checkout: main.path,
      ...selection,
    });
    expect(element(target, "#target").textContent).toContain("topic");
    expect(target.textContent).toContain("No differences.");
  });
  swap.click();
  await vi.waitFor(() => {
    expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", {
      onPaths : expect.any(Channel),
      checkout: main.path,
      ...swapped,
    });
    expect(element(target, "#target").textContent).toContain("HEAD");
    expect(element(target, "#base").textContent).toContain("topic");
  });
});

it("opens the default branch comparison and saves its first review mark", async () => {
  const comparison = {
    baseLabel  : "refs/heads/main",
    targetLabel: "HEAD",
    mode       : "divergence",
    base       : "main-tip",
    start      : "ancestor",
    end        : "topic-tip",
    files      : [
      {
        status      : "A",
        path        : "new.txt",
        previousPath: null,
        patch       : "+new\n",
      },
    ],
    progress: null,
  };
  const checkoutRevisions = {
    ...revisions,
    defaultBranch: "refs/heads/main",
    currentBranch: "refs/heads/topic",
  };
  const progress = {
    summary: {
      id           : 7,
      baseLabel    : comparison.baseLabel,
      targetLabel  : comparison.targetLabel,
      start        : comparison.start,
      end          : comparison.end,
      fileCount    : 1,
      reviewedCount: 1,
    },
    reviewedFiles: [0],
  };
  const resumedComparison = {
    ...comparison,
    progress,
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(checkoutRevisions)
    .mockResolvedValueOnce(comparison)
    .mockResolvedValueOnce(progress)
    .mockResolvedValueOnce(checkoutRevisions)
    .mockResolvedValueOnce(resumedComparison);
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  await chooseWorktree(target, linked.path);
  const mark = ".file-stream input[type=checkbox]";
  await vi.waitFor(() => expect(target.querySelector(mark)).toBeTruthy());
  expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", {
    onPaths : expect.any(Channel),
    checkout: linked.path,
    base    : "refs/heads/main",
    target  : "HEAD",
    mode    : "divergence",
  });
  element(target, mark).click();
  await vi.waitFor(() => expect(target.querySelector("#review-progress")?.textContent).toBe("Reviewed"));
  expect(revisionCommands).toHaveBeenLastCalledWith("start_commit_review", expect.objectContaining({ fileIndex: 0 }));
  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => {
    expect(target.querySelector<HTMLInputElement>(mark)?.checked).toBe(true);
    expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", expect.objectContaining({ target: "HEAD" }));
  });
});

it("switches from a clean worktree to a range and reviews a single commit", async () => {
  const references = {
    ...revisions,
    remoteBranches: ["origin/main"],
  };
  const history = {
    tip          : "def456",
    total        : 2,
    offset       : 0,
    pageSize     : 100,
    selectedIndex: null,
    commits      : [
      {
        id       : "def456",
        subject  : "Follow-up",
        author   : "Sam Chen",
        timestamp: Number.MAX_SAFE_INTEGER,
      },
      {
        id       : "abc123",
        subject  : "Initial commit",
        author   : "Alex Rivera",
        timestamp: 1_765_000_000,
      },
    ],
  };
  const comparison = {
    baseLabel  : "refs/remotes/origin/main",
    targetLabel: "HEAD",
    mode       : "between",
    base       : "upstream-tip",
    start      : "upstream-tip",
    end        : "local-tip",
    files      : [],
    update     : "current",
  };
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce({
    ...revisions,
    branches: [],
    hasHead : false,
  })
    .mockResolvedValueOnce(references)
    .mockResolvedValueOnce(comparison)
    .mockResolvedValueOnce(references)
    .mockResolvedValueOnce(history)
    .mockResolvedValueOnce(comparison)
    .mockResolvedValueOnce({
      ...comparison,
      files: [
        {
          status      : "A",
          path        : "initial.txt",
          previousPath: null,
          patch       : "+initial\n",
        },
      ],
    });
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  await vi.waitFor(() => {
    expect(target.textContent).toContain("No uncommitted changes.");
    expect(element(target, "#review-tab-worktree").getAttribute("aria-selected")).toBe("true");
  });
  const tabs = target.querySelectorAll("[role='tablist'] [role='tab']");
  expect(Array.from(tabs, tab => tab.textContent.trim())).toEqual(["Worktree", "Commit", "Range"]);

  await chooseBase(target, "refs/remotes/origin/main");
  await vi.waitFor(() => {
    expect(target.textContent).toContain("No differences.");
    expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", {
      onPaths : expect.any(Channel),
      checkout: main.path,
      base    : "refs/remotes/origin/main",
      target  : "HEAD",
      mode    : "between",
    });
  });
  expect(target.querySelector("#base-options [role=option][value='abc123']")).toBeNull();
  expect(target.querySelector("#target-options [role=option][value='Working tree']")).toBeNull();

  element(target, "#review-tab-commit").click();
  const latest = await vi.waitFor(() => {
    const button = element(target, "#review-panel-commit button[title='Follow-up']");
    expect(button.getAttribute("aria-checked")).toBe("true");
    const hash = button.querySelector("code");
    expect(hash?.textContent).toBe("def456");
    const separator = hash?.nextElementSibling;
    expect(separator?.textContent).toBe("·");
    expect(separator?.nextElementSibling?.textContent).toBe("Sam Chen");
    expect(separator?.nextElementSibling?.nextElementSibling).toBeNull();
    return button;
  });
  latest.focus();
  latest.dispatchEvent(new KeyboardEvent("keydown", {
    key    : "ArrowDown",
    bubbles: true,
  }));
  await vi.waitFor(() => expect(displayedPatch(target)).toBe("+initial"));
  const initial = element(target, "#review-panel-commit button[title='Initial commit']");
  expect(document.activeElement).toBe(initial);
  const author = initial.querySelector("code")?.nextElementSibling?.nextElementSibling;
  expect(author?.textContent).toBe("Alex Rivera");
  const initialCommitTimestampMs = 1_765_000_000_000;
  const date = new Intl.DateTimeFormat([], { dateStyle: "medium" }).format(new Date(initialCommitTimestampMs));
  expect(author?.nextElementSibling?.lastElementChild?.textContent).toBe(date);
  expect(revisionCommands).toHaveBeenLastCalledWith("open_commit", {
    onPaths : expect.any(Channel),
    checkout: main.path,
    commit  : "abc123",
  });
  expect(sidebarRow(target, "[title='initial.txt']")).toBeTruthy();

  expect(target.querySelector("#worktree-review")).toBeNull();
  const newTip = "ghi789";
  const newReferences = {
    ...references,
    headCommit: newTip,
  };
  revisionCommands
    .mockResolvedValueOnce(newReferences)
    .mockResolvedValueOnce(newReferences)
    .mockResolvedValueOnce({
      ...history,
      tip          : newTip,
      total        : 3,
      selectedIndex: 2,
      commits      : [
        {
          id       : newTip,
          subject  : "New commit",
          author   : "Sam Chen",
          timestamp: null,
        },
        ...history.commits,
      ],
    })
    .mockResolvedValueOnce({
      ...comparison,
      end: "abc123",
    });
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#worktree-review"));
  expect(target.querySelector("#review-panel-commit button[title='New commit']")).toBeNull();
  refresh.click();
  await vi.waitFor(() => expect(element(target, "#review-panel-commit button[title='New commit']")).toBeTruthy());
  const selected = element(target, "#review-panel-commit button[title='Initial commit']");
  expect(selected.getAttribute("aria-checked")).toBe("true");
  expect(target.querySelector("#worktree-review")).toBeNull();

  element(target, "#review-tab-worktree").click();
  await vi.waitFor(() => expect(target.textContent).toContain("No uncommitted changes."));
  expect(element(target, "#review-panel-commit").hidden).toBe(true);
});

it("loads older commits while scrolling and restores the first rows when scrolling back", async () => {
  const total = 520;
  const pageSize = 100;
  const tip = "branch-tip";
  const history = (offset: number): CommitHistoryPage => ({
    tip,
    total,
    offset,
    pageSize,
    selectedIndex: null,
    commits      : Array.from({ length: Math.min(pageSize, total - offset) }, (_, index) => ({
      id       : `commit-${ offset + index }`,
      subject  : `Commit ${ offset + index }`,
      author   : "Alex Rivera",
      timestamp: null,
    })),
  });
  const comparison = {
    baseLabel  : "Parent",
    targetLabel: "Commit",
    mode       : "between",
    base       : "parent",
    start      : "parent",
    end        : tip,
    files      : [],
    update     : "current",
  };
  const farOffset = 400;
  const adjacentOffset = 500;
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(history(0))
    .mockResolvedValueOnce(comparison)
    .mockResolvedValueOnce(history(farOffset))
    .mockResolvedValueOnce(history(adjacentOffset))
    .mockResolvedValueOnce(history(0));
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  await vi.waitFor(() => expect(target.textContent).toContain("No uncommitted changes."));
  element(target, "#review-tab-commit").click();

  const group = await vi.waitFor(() => element(target, "[role=radiogroup]"));
  await vi.waitFor(() => expect(element(group, '[title="Commit 0"]').getAttribute("aria-checked")).toBe("true"));
  const rowHeight = 42;
  const farIndex = 405;
  group.scrollTop = rowHeight * farIndex;
  group.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => {
    expect(element(group, '[title="Commit 405"]')).toBeTruthy();
    expect(group.querySelector('[title="Commit 0"]')).toBeNull();
    expect(revisionCommands).toHaveBeenLastCalledWith("commit_history_page", {
      checkout: main.path,
      tip,
      offset  : farOffset,
    });
  });
  const maxRenderedRows = 12;
  expect(group.querySelectorAll("[role=radio]").length).toBeLessThan(maxRenderedRows);

  group.scrollTop = rowHeight * (adjacentOffset - 1);
  group.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(element(group, '[title="Commit 500"]')).toBeTruthy());
  expect(revisionCommands).toHaveBeenLastCalledWith("commit_history_page", {
    checkout: main.path,
    tip,
    offset  : adjacentOffset,
  });
  const requests = revisionCommands.mock.calls.length;
  group.scrollTop = rowHeight * farIndex;
  group.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(element(group, '[title="Commit 405"]')).toBeTruthy());
  expect(revisionCommands.mock.calls).toHaveLength(requests);

  group.scrollTop = 0;
  group.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => {
    expect(element(group, '[title="Commit 0"]').getAttribute("aria-checked")).toBe("true");
    expect(group.querySelector('[title="Commit 405"]')).toBeNull();
    expect(revisionCommands).toHaveBeenLastCalledWith("commit_history_page", {
      checkout: main.path,
      tip,
      offset  : 0,
    });
  });
});

it("fetches remote branches in Range without rerunning the current comparison", async () => {
  const comparison = {
    baseLabel  : "refs/heads/main",
    targetLabel: "HEAD",
    mode       : "divergence",
    base       : "base",
    start      : "base",
    end        : "head",
    files      : [],
    progress   : null,
  };
  const references = {
    ...revisions,
    defaultBranch: "refs/heads/main",
    currentBranch: "refs/heads/topic",
  };
  const fetched = {
    ...references,
    remoteBranches: ["origin/release"],
  };
  const releaseComparison = {
    ...comparison,
    targetLabel: "refs/remotes/origin/release",
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(references)
    .mockResolvedValueOnce(comparison)
    .mockRejectedValueOnce("One remote could not be reached")
    .mockResolvedValueOnce(fetched)
    .mockResolvedValueOnce(fetched)
    .mockResolvedValueOnce(releaseComparison);
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();
  const status = "#git-action-status";
  await vi.waitFor(() => expect(element(target, "#target").textContent.trim()).toBe("HEAD"));
  const fetch = element(target, "#fetch-branches");
  const release = "#target-options [role=option][value='refs/remotes/origin/release']";
  fetch.click();
  await vi.waitFor(() => expect(target.querySelector(release)).toBeTruthy());
  expect(revisionCommands).toHaveBeenLastCalledWith("open_worktree", { checkout: main.path });
  expect(element(target, status).textContent).toContain("One remote could not be reached");
  expect(element(target, status).closest(".app-bar")).toBeNull();
  element(target, "[aria-label='Dismiss Git notification']").click();
  flushSync();
  expect(element(target, status).textContent).toBe("");
  fetch.click();
  await vi.waitFor(() => expect(element(target, status).textContent).toContain("Branches updated."));
  expect(revisionCommands).toHaveBeenLastCalledWith("fetch_revisions", { checkout: main.path });
  expect(element(target, "#target").textContent.trim()).toBe("HEAD");
  selectPickerOption(target, "#target", "refs/remotes/origin/release");
  await vi.waitFor(() => expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", {
    onPaths : expect.any(Channel),
    checkout: main.path,
    base    : "refs/heads/main",
    target  : "refs/remotes/origin/release",
    mode    : "divergence",
  }));
});

it("shows detached HEAD, switches branches, and pulls the checked-out branch", async () => {
  const attached = {
    ...revisions,
    currentBranch: "refs/heads/topic",
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce({
      ...revisions,
      headCommit    : "7ac91d2b5f",
      remoteBranches: ["origin/topic"],
    })
    .mockResolvedValue(attached);

  const target = render();
  const row = await vi.waitFor(() => element(target, projectRow));
  row.click();
  const branch = await vi.waitFor(() => {
    const picker = element(target, "#branch-picker");
    expect(picker.textContent.trim()).toBe("7ac91d2");
    expect(picker.getAttribute("aria-disabled")).toBe("false");
    return picker;
  });
  const actions = "#git-actions-options";
  element(target, "#git-actions").click();
  for (const option of ["pull", "rebase"]) {
    const button = element(target, `${ actions } [value="${ option }"]`);
    expect(button.hasAttribute("disabled")).toBe(true);
  }
  flushSync();
  element(target, "#git-actions").click();
  flushSync();
  const filesToggle = element(target, "[aria-label='Window title bar'] [aria-controls=changed-files]");
  filesToggle.click();
  selectPickerOption(target, "#branch-picker", "refs/remotes/origin/topic");
  await vi.waitFor(() => {
    expect(branch.textContent.trim()).toBe("topic");
    expect(branch.getAttribute("aria-disabled")).toBe("false");
  });
  expect(revisionCommands).toHaveBeenCalledWith("switch_branch", {
    checkout: main.path,
    branch  : "refs/remotes/origin/topic",
  });
  expect(filesToggle.getAttribute("aria-expanded")).toBe("false");

  for (const rebase of [false, true]) {
    element(target, "#git-actions").click();
    flushSync();
    element(target, `${ actions } [value="${ rebase ? "rebase" : "pull" }"]`).click();
    flushSync();
    // eslint-disable-next-line no-await-in-loop -- Wait for each action to finish before opening the menu again.
    await vi.waitFor(() => {
      expect(revisionCommands).toHaveBeenLastCalledWith("pull_revisions", {
        checkout: main.path,
        rebase,
      });
      expect(element(target, "#git-actions").getAttribute("aria-disabled")).toBe("false");
    });
  }
  expect(element(target, "#fetch-branches").textContent.trim()).toBe("Fetch");
});

it("saves the displayed comparison and resumes shared review progress from another worktree", async () => {
  const comparison = {
    baseLabel  : "refs/heads/main",
    targetLabel: "HEAD",
    mode       : "divergence",
    base       : "basetip",
    start      : "ancestor",
    end        : "topictip",
    files      : [
      {
        status      : "A",
        path        : "one.txt",
        previousPath: null,
        patch       : "+first\n",
      },
      {
        status      : "A",
        path        : "two.txt",
        previousPath: null,
        patch       : "+second\n",
      },
    ],
  };
  const summary = {
    id           : 7,
    baseLabel    : comparison.baseLabel,
    targetLabel  : comparison.targetLabel,
    start        : comparison.start,
    end          : comparison.end,
    fileCount    : 2,
    reviewedCount: 0,
  };
  const partialSummary = {
    ...summary,
    reviewedCount: 1,
  };
  const completeSummary = {
    ...summary,
    reviewedCount: 2,
  };
  const partial = {
    summary      : partialSummary,
    reviewedFiles: [0],
  };
  const selection = {
    base  : "refs/heads/main",
    target: "refs/heads/main",
    mode  : "between",
  };
  const session = {
    ...comparison,
    selection,
    update: "current",
  };
  const commands = revisionCommands;
  commands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(session)
    .mockResolvedValueOnce(partial)
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({
      ...session,
      progress: partial,
    })
    .mockResolvedValueOnce({
      summary      : completeSummary,
      reviewedFiles: [0, 1],
    })
    .mockResolvedValueOnce(partial);

  const target = render();
  await vi.waitFor(() => {
    expect(element(target, projectRow).textContent).toContain(main.path);
  });
  element(target, projectRow).click();
  await vi.waitFor(() => {
    expect(target.querySelector("#base")).toBeTruthy();
  });

  await chooseBase(target, "refs/heads/main");
  await vi.waitFor(() => {
    expect(displayedPatch(target)).toBe("+first");
  });

  const secondFileToggle = element(target, "#file-review-1 h2 button");
  secondFileToggle.click();
  flushSync();
  expect(secondFileToggle.getAttribute("aria-expanded")).toBe("false");
  expect(target.querySelector("[aria-label='Saved commit reviews']")).toBeNull();

  const firstMark = "#file-review-0 input[type=checkbox]";
  const secondMark = "#file-review-1 input[type=checkbox]";
  element(target, firstMark).click();
  await vi.waitFor(() => {
    expect(target.querySelector("#review-progress")?.textContent).toBe("1 of 2 reviewed");
  });
  expect(commands).toHaveBeenLastCalledWith("start_commit_review", {
    checkout : main.path,
    comparison,
    selection,
    layout   : null,
    fileIndex: 0,
  });
  expect(secondFileToggle.getAttribute("aria-expanded")).toBe("false");
  const file = "[aria-label='Changed files'] input[aria-label='Viewed: one.txt']";
  expect(target.querySelector<HTMLInputElement>(file)?.checked).toBe(true);

  expect(element(target, "#projects").hidden).toBe(false);
  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => {
    expect(target.querySelector("[aria-label='File diffs']")).toBeNull();
  });
  await chooseBase(target, "refs/heads/main");
  await vi.waitFor(() => {
    expect(displayedPatch(target, "#file-review-0")).toBeNull();
    expect(displayedPatch(target, "#file-review-1")).toBe("+second");
  });
  expect(commands).toHaveBeenLastCalledWith("compare_revisions", {
    onPaths : expect.any(Channel),
    checkout: linked.path,
    base    : "refs/heads/main",
    target  : "HEAD",
    mode    : "between",
  });
  expect(target.querySelector<HTMLInputElement>(firstMark)?.checked).toBe(true);
  expect(element(target, "#review-progress").textContent).toBe("1 of 2 reviewed");

  sidebarRow(target, "[title='two.txt']").click();
  flushSync();
  element(target, secondMark).click();
  await vi.waitFor(() => {
    expect(target.querySelector("#review-progress")?.textContent).toBe("Reviewed");
  });
  expect(target.textContent).not.toContain("Saved reviews");
  expect(commands).toHaveBeenLastCalledWith("set_commit_file_reviewed", {
    checkout : linked.path,
    id       : 7,
    fileIndex: 1,
    reviewed : true,
  });

  element(target, secondMark).click();
  await vi.waitFor(() => {
    expect(target.querySelector("#review-progress")?.textContent).toBe("1 of 2 reviewed");
  });
  expect(target.querySelector<HTMLInputElement>("input[aria-label='Viewed: two.txt']")?.checked).toBe(false);
});

it("reviews separate staged and unstaged patches and refreshes the active worktree", async () => {
  const staged = {
    status      : "M",
    path        : "shared.txt",
    previousPath: null,
    patch       : "-committed\n+index\n",
    side        : "staged",
    fingerprint : "staged",
    reviewed    : false,
  };
  const unstaged = {
    ...staged,
    patch      : "-index\n+worktree\n",
    side       : "unstaged",
    fingerprint: "unstaged",
  };
  const conflict = {
    ...unstaged,
    status     : "U",
    fingerprint: "changed",
    patch      : "diff --cc shared.txt\n@@@ -1,1 -1,1 +1,1 @@@\n++<strong data-patch-probe>updated</strong> & text\n",
  };
  const reviewedConflict = {
    ...conflict,
    reviewed: true,
  };
  const refreshedConflict = {
    ...reviewedConflict,
    fingerprint: "refreshed",
    patch      : "+refreshed\n",
    reviewed   : false,
  };
  const commands = revisionCommands;
  commands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(mainRevisions)
    .mockResolvedValueOnce([staged, unstaged])
    .mockRejectedValueOnce("Unable to save the review mark.")
    .mockResolvedValueOnce([
      staged,
      {
        ...unstaged,
        reviewed: true,
      },
    ])
    .mockResolvedValueOnce({
      patches: [staged, conflict],
      error  : "Review the current patch before staging.",
    })
    .mockResolvedValueOnce([staged, reviewedConflict])
    .mockResolvedValueOnce([staged, refreshedConflict])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(mainRevisions)
    .mockResolvedValueOnce([staged]);

  const target = render();
  loadWorktreePatches = true;
  const unstagedFile = "#file-review-1";
  const mark = `${ unstagedFile } input[type=checkbox]`;
  const stage = `${ unstagedFile } button:not([data-review-disclosure])`;
  await vi.waitFor(() => {
    expect(target.querySelector(projectRow)?.textContent).toContain(main.path);
  });
  expect(sidebarTree(target)).toBeNull();
  element(target, projectRow).click();
  await vi.waitFor(() => {
    expect(displayedPatch(target)).toBe(staged.patch.trimEnd());
    expect(element(target, "#changed-files").inert).toBe(false);
  });
  const sharedRows = sidebarTree(target)?.querySelectorAll<HTMLElement>("[role=treeitem][title='shared.txt']");
  const stagedEntry = sharedRows?.item(0);
  const unstagedEntry = sharedRows?.item(1);
  if (!stagedEntry || !unstagedEntry) throw new Error("Missing staged or unstaged patch");
  expect(stagedEntry.textContent).toContain("Staged");
  expect(unstagedEntry.textContent).toContain("Unstaged");
  unstagedEntry.click();
  flushSync();
  expect(displayedPatch(target, unstagedFile)).toBe(unstaged.patch.trimEnd());
  expect(invoke).not.toHaveBeenCalledWith("read_file_details", expect.anything());
  expect(element(target, stage).hasAttribute("disabled")).toBe(true);
  expect(target.querySelector<HTMLInputElement>(mark)?.checked).toBe(false);
  element(target, mark).click();
  await vi.waitFor(() => {
    expect(target.querySelector("[role='alert']")?.textContent).toBe("Unable to save the review mark.");
  });
  expect(target.querySelector<HTMLInputElement>(mark)?.checked).toBe(false);
  expect(element(target, stage).hasAttribute("disabled")).toBe(true);
  element(target, mark).click();
  await vi.waitFor(() => {
    expect(element(target, "#review-progress").textContent).toBe("1 of 2 reviewed");
  });
  expect(commands).toHaveBeenLastCalledWith("set_worktree_patch_reviewed", {
    checkout   : main.path,
    fingerprint: "unstaged",
    reviewed   : true,
  });

  expect(target.querySelector<HTMLInputElement>(mark)?.checked).toBe(true);
  expect(displayedPatch(target, unstagedFile)).toBeNull();
  expect(element(target, stage).hasAttribute("disabled")).toBe(false);
  element(target, stage).click();
  await vi.waitFor(() => {
    expect(element(target, "#review-progress").textContent).toBe("0 of 2 reviewed");
  });
  expect(commands).toHaveBeenLastCalledWith("stage_worktree_patch", {
    checkout   : main.path,
    fingerprint: "unstaged",
  });
  expect(element(target, "[role='alert']").textContent).toBe("Review the current patch before staging.");
  expect(sidebarTree(target)?.querySelector("[role=treeitem][title='shared.txt'] [title=Conflicted]")).toBeTruthy();
  expect(displayedPatch(target, unstagedFile))
    .toBe("diff --cc shared.txt\n++<strong data-patch-probe>updated</strong> & text");
  const rawPane = diffPanes(element(target, unstagedFile)).at(0);
  expect(rawPane?.querySelector("[data-patch-probe]")).toBeNull();
  element(target, mark).click();
  await vi.waitFor(() => {
    expect(target.querySelector<HTMLInputElement>(mark)?.checked).toBe(true);
  });
  expect(element(target, stage).hasAttribute("disabled")).toBe(true);

  expect(target.querySelector("#worktree-review")).toBeNull();
  worktreeStatus.mockResolvedValueOnce(true);
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#worktree-review"));
  expect(target.querySelector<HTMLInputElement>(mark)?.checked).toBe(true);
  refresh.click();
  await vi.waitFor(() => {
    expect(commands).toHaveBeenLastCalledWith("open_worktree_review", { checkout: main.path });
    expect(displayedPatch(target, unstagedFile)).toBe(refreshedConflict.patch.trimEnd());
    expect(target.querySelector("#worktree-review")).toBeNull();
  });
  expect(element(target, "#projects").hidden).toBe(false);
  element(target, "[aria-label='Window title bar'] [aria-controls=changed-files]").click();
  flushSync();
  expect(element(target, "#changed-files").inert).toBe(true);
  await chooseWorktree(target, linked.path);
  await vi.waitFor(() => {
    expect(target.textContent).toContain("No uncommitted changes.");
    expect(sidebarTree(target)).toBeNull();
  });
  expect(commands).toHaveBeenLastCalledWith("open_worktree_review", { checkout: linked.path });
  await chooseWorktree(target, main.path);
  await vi.waitFor(() => {
    expect(element(target, "#changed-files").inert).toBe(false);
    expect(displayedPatch(target)).toBe(staged.patch.trimEnd());
  });
});

it("shows numbered changes and file counts, and restores the chosen split layout on refresh", async () => {
  const file = {
    status      : "M",
    path        : "shared.ts",
    previousPath: null,
    patch       : [
      "diff --git shared.ts shared.ts",
      "old mode 100644",
      "new mode 100755",
      "--- shared.ts",
      "+++ shared.ts",
      "@@ -3,4 +3,5 @@",
      " same",
      "-old",
      '+const value = "<img>";',
      "+extra",
      "",
      " end",
      "@@ -15 +16,0 @@",
      "-last",
      String.raw`\ No newline at end of file`,
      "",
    ].join("\n"),
    side       : "unstaged",
    fingerprint: "shared",
    reviewed   : true,
  };
  const typeChange = {
    ...file,
    status     : "T",
    path       : "link.png",
    fingerprint: "type-change",
    patch      : [
      "diff --git a/link.png b/link.png",
      "deleted file mode 100644",
      "--- a/link.png",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-ordinary file",
      "diff --git a/link.png b/link.png",
      "new file mode 120000",
      "--- /dev/null",
      "+++ b/link.png",
      "@@ -0,0 +1 @@",
      "+symlink target",
      "",
    ].join("\n"),
  };
  const generatedLineCount = 5000;
  const largePatch = {
    ...file,
    path       : "generated.txt",
    fingerprint: "large-patch",
    patch      : `@@ -0,0 +1,${ generatedLineCount } @@\n`.concat("+generated\n".repeat(generatedLineCount)),
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce([file, typeChange, largePatch])
    .mockResolvedValueOnce([file, typeChange, largePatch]);
  layoutCommands.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    .mockResolvedValueOnce("split");

  loadWorktreePatches = true;
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();
  await vi.waitFor(() => expect(element(target, "#review-tab-worktree").getAttribute("aria-selected")).toBe("true"));
  const sharedFile = "#file-review-0";
  await vi.waitFor(() => expect(element(target, `${ sharedFile } h2 button`).getAttribute("aria-expanded")).toBe("false"));
  element(target, `${ sharedFile } h2 button`).click();
  await vi.waitFor(() => {
    const unified = diffPanes(element(target, sharedFile), "[data-diff-type=single]").at(0);
    if (!unified) throw new Error("Expected a unified diff");
    expect(element(target, `${ sharedFile } [aria-label='File mode change']`).textContent)
      .toBe("old mode 100644\nnew mode 100755");
    expect(unified.textContent).not.toContain("@@");
    const tokens = [...unified.querySelectorAll("[data-line] span[style]")];
    expect(tokens.some(token => token.textContent === "const")).toBe(true);
    expect(unified.querySelector("img")).toBeNull();
    expect(unified.textContent).toContain('const value = "<img>";');
    expect(unified.querySelector("[data-line='3']")?.textContent).toBe("same");
    const row = sidebarRow(target, `[title='${ file.path }']`);
    expect(row.textContent).toContain("+2");
    expect(row.textContent).toContain("-2");
  });
  expect(target.querySelector(".app-bar [aria-label='Diff layout']")).toBeTruthy();
  expect(target.querySelector(`${ sharedFile } input[type=checkbox]`)).toBeTruthy();
  expect(target.textContent).not.toContain("Patch headers");
  expect(target.textContent).not.toContain("File details");
  const split = (): Element | undefined => diffPanes(element(target, sharedFile), "[data-diff-type=split]").at(0);
  element(target, "[aria-label='Diff layout'] button:last-child").click();
  await vi.waitFor(() => expect(split()).toBeTruthy());
  expect(element(target, `${ sharedFile } [aria-label='File mode change']`).textContent)
    .toBe("old mode 100644\nnew mode 100755");
  const projectsToggle = "[aria-label='Window title bar'] button[aria-controls=projects]";
  element(target, projectsToggle).click();
  flushSync();
  expect(element(target, projectsToggle).getAttribute("aria-expanded")).toBe("false");
  expect(element(target, "#projects").inert).toBe(true);
  expect(split()).toBeTruthy();
  element(target, projectsToggle).click();
  flushSync();
  expect(element(target, projectsToggle).getAttribute("aria-expanded")).toBe("true");
  expect(element(target, "#projects").inert).toBe(false);
  expect(split()?.querySelector("[data-deletions] [data-line='4']")?.textContent).toBe("old");
  expect(split()?.querySelector("[data-additions] [data-line='4']")?.textContent).toBe('const value = "<img>";');
  expect(split()?.querySelector("[data-additions] [data-line='5']")?.textContent).toBe("extra");
  expect(split()?.textContent).toContain("No newline at end of file");
  expect(target.querySelector<HTMLInputElement>(`${ sharedFile } input[type=checkbox]`)?.checked).toBe(true);
  expect(sidebarRow(target, "[aria-selected=true]").title).toBe(file.path);
  const filesToggle = "[aria-label='Window title bar'] [aria-controls=changed-files]";
  const filesButton = element(target, filesToggle);
  filesButton.click();
  flushSync();
  expect(element(target, "#changed-files").inert).toBe(true);
  expect(filesButton.getAttribute("aria-expanded")).toBe("false");
  expect(target.querySelector(".file-header [aria-controls=changed-files]")).toBeNull();
  expect(split()).toBeTruthy();
  expect(element(target, filesToggle)).toBe(filesButton);
  filesButton.click();
  flushSync();
  expect(element(target, "#changed-files").inert).toBe(false);
  expect(filesButton.getAttribute("aria-expanded")).toBe("true");
  expect(layoutCommands).toHaveBeenLastCalledWith("set_review_layout", {
    checkout: main.path,
    id      : null,
    layout  : "split",
  });

  worktreeStatus.mockResolvedValueOnce(true);
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#worktree-review"));
  refresh.click();
  await vi.waitFor(() => {
    expect(layoutCommands).toHaveBeenLastCalledWith("read_review_layout", {
      checkout: main.path,
      id      : null,
    });
    expect(target.querySelector("#worktree-review")).toBeNull();
  });
  await vi.waitFor(() => expect(split()).toBeTruthy());

  const typeEntry = sidebarRow(target, "[title='link.png']");
  expect(typeEntry.textContent).toContain("+1");
  expect(typeEntry.textContent).toContain("-1");
  typeEntry.click();
  element(target, "#file-review-1 h2 button").click();
  flushSync();
  await vi.waitFor(() => {
    const typePatch = displayedPatch(target, "#file-review-1");
    expect(typePatch).toContain("ordinary file");
    expect(typePatch).toContain("symlink target");
  });

  sidebarRow(target, "[title='generated.txt']").click();
  element(target, "#file-review-2 h2 button").click();
  flushSync();
  await vi.waitFor(() => {
    const largeFile = element(target, "#file-review-2");
    const pane = diffPanes(largeFile).at(0);
    if (!pane) throw new Error("Expected the large diff to render");
    const visibleLines = pane.querySelectorAll("[data-line]");
    expect(visibleLines[0]?.textContent).toBe("generated");
    expect(visibleLines.length).toBeLessThan(generatedLineCount);
  });
});

it("switches image previews with the review layout after using an image picker", async () => {
  const photo = {
    status      : "M",
    path        : "photo.png",
    previousPath: null,
    patch       : "Binary files a/photo.png and b/photo.png differ\n",
    side        : "unstaged",
    fingerprint : "new-photo",
    reviewed    : false,
  };
  loadWorktreePatches = true;
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce([photo]);
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();

  const picker = "#file-review-0 button[aria-label='Image layout']";
  const swipe = "#file-review-0 input[type='range']";
  await vi.waitFor(() => expect(target.querySelector(swipe)).toBeTruthy());
  element(target, "[aria-label='Diff layout'] button:last-child").click();
  await vi.waitFor(() => {
    expect(element(target, picker).textContent).toContain("Side by side");
    expect(target.querySelector(swipe)).toBeNull();
  });

  const imageLayout = element(target, picker);
  imageLayout.focus();
  imageLayout.click();
  const focusOption = "[aria-label='Image layout'][role='listbox']:not([hidden]) button[value='focus']";
  const focus = await vi.waitFor(() => element(document.body, focusOption));
  focus.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  focus.click();
  await vi.waitFor(() => expect(element(target, picker).textContent).toContain("Focus"));
  element(target, "[aria-label='Diff layout'] button:first-child").click();
  await vi.waitFor(() => {
    expect(element(target, picker).textContent).toContain("Swipe");
    expect(target.querySelector(swipe)).toBeTruthy();
  });
});

it("shows binary sizes for expanded and collapsed files and keeps image previews lazy", async () => {
  const file = {
    status      : "M",
    path        : "mode.png",
    previousPath: null,
    patch       : "diff --git a/mode.png b/mode.png\nold mode 100644\nnew mode 100755\n",
    side        : "unstaged",
    fingerprint : "changed-mode",
    reviewed    : false,
  };
  const photo = {
    ...file,
    path       : "photo.png",
    patch      : "Binary files a/photo.png and b/photo.png differ\n",
    fingerprint: "new-photo",
  };
  const report = {
    ...file,
    status     : "A",
    path       : "report.pdf",
    patch      : "@@ -0,0 +1 @@\n+%PDF-1.5\n",
    fingerprint: "new-report",
    reviewed   : true,
  };
  loadWorktreePatches = true;
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce([file, photo, report]);
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();
  await vi.waitFor(() => {
    expect(element(target, "#file-review-0 .size-change").textContent).toBe("0 B");
    const preview = element(target, "#file-review-1 [aria-label='Image comparison']");
    expect(preview.querySelectorAll("img")).toHaveLength(2);
    expect(preview.textContent).toContain("48 B");
    expect(preview.textContent).toContain("120 B");
    const delta = element(target, "#file-review-1 .size-change");
    expect(delta.textContent).toBe("+72 B");
    expect(delta.classList.contains("text-removed-ink")).toBe(true);
    const photoRow = sidebarRow(target, "[title='photo.png']");
    const sidebarDeltas = [...photoRow.querySelectorAll<HTMLElement>("span[style]")];
    const sidebarDelta = sidebarDeltas.find(span => span.textContent === "+72 B");
    expect(sidebarDelta?.style.color).toBe("var(--ui-removed-ink)");
    expect(sidebarRow(target, "[title='report.pdf']").textContent).toContain("+1.4 KB");
  });
  const modeChange = element(target, "#file-review-0 [aria-label='File mode change']");
  expect(modeChange.textContent).toBe("old mode 100644\nnew mode 100755");
  expect(target.querySelector("#file-review-2 [aria-label='File comparison']")).toBeNull();

  const imageFile = element(target, "#file-review-0");
  const imageToggle = element(imageFile, "h2 button");
  const calls = vi.mocked(invoke).mock.calls;
  const modePreviewReads = (): number => calls.filter(([command, arguments_]) => {
    if (command !== "read_file_details" || !arguments_ || !("source" in arguments_)) return false;
    const { source } = arguments_;
    return !("includePreview" in arguments_) && source !== null && typeof source === "object"
      && "path" in source && source.path === "mode.png";
  }).length;
  expect(modePreviewReads()).toBe(1);
  imageToggle.click();
  await vi.waitFor(() => expect(imageFile.querySelector("[aria-label='Image comparison']")).toBeNull());
  expect(imageFile.querySelector(".size-change")?.textContent.trim()).toBe("0 B");
  expect(modePreviewReads()).toBe(1);

  imageToggle.click();
  await vi.waitFor(() => {
    expect(imageFile.querySelector("[aria-label='Image comparison'] img")).toBeTruthy();
    expect(modePreviewReads()).toBe(1);
  });

  element(target, "#file-review-2 h2 button").click();
  await vi.waitFor(() => {
    const comparison = element(target, "#file-review-2 [aria-label='File comparison']");
    expect(comparison.textContent).toContain("File absent");
    expect(comparison.textContent).toContain("1.4 KB");
  });
});

it("scopes the dedicated settings screen and returns to the same review position", async () => {
  const otherProject = {
    ...project,
    id          : 2,
    name        : "another",
    mainCheckout: "/tmp/another",
    worktrees   : [],
  };
  const comparison = {
    baseLabel  : "main",
    targetLabel: "HEAD",
    mode       : "between",
    base       : "abc123",
    start      : "abc123",
    end        : "def456",
    files      : ["one.txt", "two.txt"].map(path => ({
      status      : "A",
      path,
      previousPath: null,
      patch       : "@@ -0,0 +1 @@\n+new\n",
    })),
  };
  revisionCommands.mockResolvedValueOnce([project, otherProject]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(comparison);
  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();
  await vi.waitFor(() => expect(target.querySelector("#base")).toBeTruthy());
  await chooseBase(target, "refs/heads/main");
  const secondFile = await vi.waitFor(() => sidebarRow(target, "[title='two.txt']"));
  secondFile.click();
  const stream = element(target, "[aria-label='File diffs']");
  const scrollPosition = 230;
  stream.scrollTop = scrollPosition;

  const gear = element(target, "#projects footer button[title=Settings]");
  gear.click();
  const screen = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  expect(screen.querySelector("h1")?.textContent).toBe("General");
  const footer = element(screen, "[aria-label='Settings sidebar'] footer");
  expect(footer.textContent.trim()).toBe("Return to review");
  expect(footer.querySelectorAll("button")).toHaveLength(1);
  expect(document.activeElement).toBe(element(screen, "button[aria-current=page]"));
  expect(element(target, "main:has(#projects)").inert).toBe(true);

  expect(element(screen, "#settings-scope").textContent.trim()).toBe("Global");
  selectPickerOption(screen, "#settings-scope", "");
  element(screen, "nav button:first-child").click();
  await vi.waitFor(() => expect(screen.textContent).toContain("Default diff layout"));
  selectPickerOption(screen, "#settings-scope", String(otherProject.id));
  expect(screen.querySelector("h1")?.textContent).toBe("General");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("read_category_settings", {
    mainCheckout: otherProject.mainCheckout,
    paths       : [],
  }));

  const days = "#review-retention-days";
  await vi.waitFor(() => expect(screen.querySelector<HTMLInputElement>(days)?.value).toBe("7"));
  expect(screen.textContent).not.toContain("Default diff layout");
  const limit = screen.querySelector<HTMLInputElement>(days);
  if (!limit) throw new Error("Missing review inactivity limit");
  limit.focus();
  limit.value = "0";
  limit.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  limit.blur();
  await vi.waitFor(() => expect(screen.querySelector("[role='alert']")?.textContent).toContain("Enter a whole number"));
  expect(invoke).not.toHaveBeenCalledWith("save_review_retention", expect.anything());

  limit.focus();
  limit.value = "14";
  limit.dispatchEvent(new Event("input", { bubbles: true }));
  expect(invoke).not.toHaveBeenCalledWith("save_review_retention", expect.anything());
  limit.blur();
  await vi.waitFor(() => expect(screen.textContent).toContain("Use global setting"));
  limit.focus();
  limit.value = "21";
  limit.dispatchEvent(new Event("input", { bubbles: true }));
  element(screen, `form:has(${ days })`).dispatchEvent(new SubmitEvent("submit", {
    bubbles   : true,
    cancelable: true,
  }));
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("save_review_retention", {
    mainCheckout: otherProject.mainCheckout,
    days        : 21,
    version     : "missing",
  }));
  const reset = [...screen.querySelectorAll("button")]
    .find(button => button.textContent.trim() === "Use global setting");
  if (!reset) throw new Error("Missing use global setting button");
  await vi.waitFor(() => expect(reset.disabled).toBe(false));
  reset.click();
  await vi.waitFor(() => expect(limit.value).toBe("7"));

  await returnToReview(screen);
  expect(element(target, "[aria-label='File diffs']")).toBe(stream);
  expect(stream.scrollTop).toBe(scrollPosition);
  expect(sidebarRow(target, "[title='two.txt']").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(gear);
});

it("shows Refresh only while the pinned comparison has an update", async () => {
  const selection = {
    base  : "refs/heads/main",
    target: "refs/heads/topic",
    mode  : "divergence",
  };
  const pinned = {
    baseLabel  : "main",
    targetLabel: "HEAD",
    mode       : "divergence",
    base       : "mainsha",
    start      : "mainsha",
    end        : "oldsha",
    layout     : null,
    update     : "current",
    progress   : null,
    selection,
    files      : [
      {
        status      : "A",
        path        : "one.txt",
        previousPath: null,
        patch       : "+pinned\n",
      },
    ],
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce({
      ...revisions,
      defaultBranch: selection.base,
      currentBranch: selection.target,
    })
    .mockResolvedValueOnce(pinned)
    .mockResolvedValueOnce({
      ...pinned,
      end  : "newsha",
      files: [
        {
          ...pinned.files[0],
          patch: "+latest\n",
        },
      ],
    });
  comparisonStatus.mockResolvedValueOnce("available");

  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("pinned"));
  expect(target.querySelector("#worktree-review")).toBeNull();
  globalThis.dispatchEvent(new Event("focus"));
  const refresh = await vi.waitFor(() => element(target, "#worktree-review"));
  expect(refresh.textContent.trim()).toBe("Refresh");
  expect(target.textContent).not.toContain("Update available");
  expect(displayedPatch(target)).toContain("pinned");
  refresh.focus();
  refresh.click();
  flushSync();
  expect(refresh.textContent.trim()).toBe("Refreshing…");
  expect(refresh.hasAttribute("disabled")).toBe(true);
  await vi.waitFor(() => expect(displayedPatch(target)).toContain("latest"));
  expect(target.querySelector("#worktree-review")).toBeNull();
  expect(document.activeElement).toBe(element(target, "[aria-label='Window title bar'] [aria-controls=changed-files]"));
  expect(revisionCommands).toHaveBeenLastCalledWith("compare_revisions", {
    onPaths : expect.any(Channel),
    checkout: main.path,
    base    : selection.base,
    target  : selection.target,
    mode    : selection.mode,
    refresh : true,
  });
  comparisonStatus.mockResolvedValueOnce("branch_deleted");
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(target.textContent).toContain("Branch deleted"));
  expect(target.querySelector("#worktree-review")).toBeNull();
});

it("applies global layout changes to an inherited review and reopens an explicit saved choice", async () => {
  const comparison = {
    baseLabel  : "main",
    targetLabel: "HEAD",
    mode       : "between",
    base       : "abc123",
    start      : "abc123",
    end        : "def456",
    files      : [
      {
        status      : "A",
        path        : "added.txt",
        previousPath: null,
        patch       : "@@ -0,0 +1 @@\n+new\n",
      },
    ],
  };
  const summary = {
    id           : 7,
    baseLabel    : comparison.baseLabel,
    targetLabel  : comparison.targetLabel,
    start        : comparison.start,
    end          : comparison.end,
    fileCount    : 1,
    reviewedCount: 1,
  };
  revisionCommands
    .mockResolvedValueOnce([project])
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(comparison)
    .mockResolvedValueOnce({
      summary,
      reviewedFiles: [0],
    })
    .mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({
      ...comparison,
      layout  : "unified",
      progress: {
        summary,
        reviewedFiles: [0],
      },
    });

  const target = render();
  await vi.waitFor(() => expect(target.querySelector(projectRow)).toBeTruthy());
  element(target, projectRow).click();
  await vi.waitFor(() => expect(target.querySelector("#base")).toBeTruthy());
  await chooseBase(target, "refs/heads/main");
  const unified = (): Element | undefined => diffPanes(target, "[data-diff-type=single]").at(0);
  const split = (): Element | undefined => diffPanes(target, "[data-diff-type=split]").at(0);
  await vi.waitFor(() => expect(unified()).toBeTruthy());

  element(target, ".file-stream input[type=checkbox]").click();
  await vi.waitFor(() => expect(target.querySelector("#review-progress")?.textContent).toBe("Reviewed"));
  element(target, "#file-review-0 h2 button").click();
  element(target, "#projects footer button[title=Settings]").click();
  const screen = await vi.waitFor(() => element(target, "main[aria-label=Settings]"));
  selectPickerOption(screen, "#settings-scope", "");
  element(screen, "nav button:first-child").click();
  const splitDefault = "[aria-label='Default diff layout'] button:last-child";
  await vi.waitFor(() => expect(element(screen, splitDefault).getAttribute("aria-pressed")).toBe("false"));
  element(screen, splitDefault).click();
  await vi.waitFor(() => expect(split()?.textContent).toContain("new"));
  expect(element(screen, splitDefault).getAttribute("aria-pressed")).toBe("true");
  await returnToReview(screen);
  expect(element(target, "main:has(#projects)").inert).toBe(false);

  const unifiedButton = "[aria-label='Diff layout'] button:first-child";
  element(target, unifiedButton).click();
  await vi.waitFor(() => expect(unified()).toBeTruthy());
  expect(layoutCommands).toHaveBeenLastCalledWith("set_review_layout", {
    checkout: main.path,
    id      : 7,
    layout  : "unified",
  });

  await chooseWorktree(target, main.path);
  await vi.waitFor(() => expect(unified()).toBeUndefined());
  await chooseBase(target, "refs/heads/main");
  await vi.waitFor(() => expect(target.querySelector("#file-review-0 h2 button")).toBeTruthy());
  element(target, "#file-review-0 h2 button").click();
  await vi.waitFor(() => expect(unified()).toBeTruthy());
});

it.each([
  {
    layout: "hierarchy",
    first : "one.txt",
    second: "two.txt",
  },
  {
    layout: "flat",
    first : "a/one.ts",
    second: "b/one.ts",
  },
])("reveals the active file in $layout when scrolling the diff pane", async ({ layout, first, second }) => {
  const shortViewportHeight = 110;
  const shortSidebarHeight = 96;
  viewportHeight = shortViewportHeight;
  sidebarViewportHeight = shortSidebarHeight;
  fileSidebarLayout = layout;
  const patches = [first, "after.txt", second].map(path => ({
    path,
    status      : "M",
    previousPath: null,
    patch       : `@@ -1 +1 @@\n-old content\n+${ path } content\n`,
    side        : "unstaged",
    fingerprint : path,
    reviewed    : false,
  }));
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce(patches);
  loadWorktreePatches = true;
  const target = render();
  const checkout = await vi.waitFor(() => element(target, projectRow));
  checkout.click();
  const activeFile = (): string | null => sidebarTree(target)?.querySelector("[role=treeitem][aria-selected=true]")
    ?.getAttribute("title") ?? null;
  await vi.waitFor(() => expect(activeFile()).toBe(first));
  sidebarRow(target, `[title="${ first }"]`).dispatchEvent(new KeyboardEvent("keydown", {
    key    : "a",
    ctrlKey: true,
    bubbles: true,
  }));
  flushSync();
  expect(activeFile()).toBe(first);

  const stream = element(target, "[aria-label='File diffs']");
  const tree = sidebarTree(target);
  if (!tree) throw new Error("Missing Files tree");
  const sidebar = element(tree, "[data-file-tree-virtualized-scroll]");
  stream.focus();
  function scroll(top: number): void {
    stream.scrollTop = top;
    stream.dispatchEvent(new Event("scroll"));
    flushSync();
  }

  const middle = 100;
  const beyondEnd = 10_000;
  expect(sidebar.scrollTop).toBe(0);
  scroll(middle);
  await vi.waitFor(() => {
    expect(activeFile()).toBe(second);
    if (layout === "flat") {
      const row = sidebarRow(target, `[title="${ second }"]`);
      expect(row.getAttribute("aria-label")).toBe("one.ts");
      expect(row.querySelector("[data-icon-token='typescript']")).not.toBeNull();
    }
  });
  scroll(beyondEnd);
  await vi.waitFor(() => expect(activeFile()).toBe("after.txt"));
  await vi.waitFor(() => expect(sidebar.scrollTop).toBeGreaterThan(0));
  expect(document.activeElement).toBe(stream);
  scroll(0);
  await vi.waitFor(() => expect(activeFile()).toBe(first));
});

it("keeps a single review control when switching between a paged patch and its preview", async () => {
  const file = {
    status      : "A",
    path        : "large.md",
    previousPath: null,
    patch       : "diff --git a/large.md b/large.md\n",
    pages       : {
      key    : "snapshot",
      rows   : [3, 2],
      added  : 4,
      removed: 0,
    },
  };
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({
      base : "base",
      start: "start",
      end  : "end",
      files: [file],
    })
    .mockImplementation((command: string, parameters: { page: number; }) => {
      if (command !== "read_patch_page") throw new Error(command);
      return parameters.page === 0
        ? { text: "@@ -0,0 +1,4 @@\n+first\n+second\n" }
        : {
            text: "+third\n+last\n",
            old : 0,
            new : 3,
          };
    });
  const target = render();
  await vi.waitFor(() => element(target, projectRow)).then(row => row.click());
  await vi.waitFor(() => element(target, "#base"));
  await chooseBase(target, "refs/heads/main");
  await vi.waitFor(() => {
    expect(displayedPatch(target, "#file-review-0")).toContain("first");
    expect(diffPanes(target).some(pane => pane.textContent.includes("last"))).toBe(true);
  });
  expect(diffPanes(target).some(pane => pane.textContent.includes("unmodified lines"))).toBe(false);
  expect(element(target, "#file-review-0").shadowRoot?.textContent).not.toContain("a/file");
  expect(target.querySelectorAll("[aria-label='Reviewed: large.md']")).toHaveLength(1);
  expect(element(target, "#file-review-0").textContent).toContain("+4");
  expect(diffContext).not.toHaveBeenCalled();
  diffContext.mockResolvedValueOnce({
    before: null,
    after : {
      path: file.path,
      text: "first\nsecond\nthird\nlast\n",
    },
  });
  githubButton(element(target, "#file-review-0"), "Preview").click();
  await vi.waitFor(() => expect(element(target, "#file-review-0 .markdown-document").textContent).toContain("last"));
  expect(target.querySelectorAll("diffs-container")).toHaveLength(1);
  expect(element(target, "#file-review-0").hasAttribute("data-inline-preview")).toBe(true);
  githubButton(element(target, "#file-review-0"), "Source").click();
  await vi.waitFor(() => expect(diffPanes(target).some(pane => pane.textContent.includes("last"))).toBe(true));
  expect(element(target, "#file-review-0").hasAttribute("data-inline-preview")).toBe(false);
  expect(target.querySelectorAll("[aria-label='Reviewed: large.md']")).toHaveLength(1);
  element(target, "#file-review-0 h2 button").click();
  await vi.waitFor(() => expect(diffPanes(target)).toHaveLength(0));
  element(target, "#file-review-0 h2 button").click();
  await vi.waitFor(() => expect(diffPanes(target).some(pane => pane.textContent.includes("last"))).toBe(true));
  expect(revisionCommands.mock.calls.filter(([name]) => name === "read_patch_page")).toHaveLength(2);
});

it("shows a multi-page line once and reads more text as it scrolls horizontally", async () => {
  const file = {
    status      : "A",
    path        : "wide.txt",
    previousPath: null,
    patch       : "",
    pages       : {
      key      : "wide",
      rows     : [0, 1, 1, 1, 1],
      added    : 1,
      removed  : 0,
      longLines: [
        {
          start : 1,
          count : 4,
          prefix: "+",
          number: 1,
        },
      ],
    },
  };
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions)
    .mockResolvedValueOnce({ files: [file] })
    .mockImplementation((command: string, parameters: { page: number; }) => {
      if (command !== "read_patch_page") throw new Error(command);
      return { text: ["", "+begin", "ning", "middle", "end\n"][parameters.page] };
    });
  const target = render();
  await vi.waitFor(() => element(target, projectRow)).then(row => row.click());
  await vi.waitFor(() => element(target, "#base"));
  await chooseBase(target, "refs/heads/main");
  const row = await vi.waitFor(() => element(target, "[aria-label='Line 1 of wide.txt']"));
  await vi.waitFor(() => expect(row.textContent).toBe("beginning"));
  Object.defineProperties(row, {
    scrollWidth: { value: 1000 },
    clientWidth: { value: 100 },
  });
  row.scrollLeft = 900;
  row.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(row.textContent).toContain("middle"));
  row.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(row.textContent).toContain("middleend"));
  expect(target.querySelectorAll("[aria-label='Reviewed: wide.txt']")).toHaveLength(1);
});

it("keeps a file selected while the rest of the comparison is being indexed", async () => {
  const opening = Promise.withResolvers<unknown>();
  const paths = ["first.txt", "second.txt"];
  revisionCommands.mockResolvedValueOnce([project]).mockResolvedValueOnce(revisions)
    .mockImplementationOnce(async (command: string, input: { onPaths: Channel<string[]>; }) => {
      expect(command).toBe("compare_revisions");
      input.onPaths.onmessage(paths);
      return opening.promise;
    });
  const target = render();
  await vi.waitFor(() => element(target, projectRow)).then(row => row.click());
  await vi.waitFor(() => element(target, "#base"));
  await chooseBase(target, "refs/heads/main");
  const second = await vi.waitFor(() => sidebarRow(target, "[title='second.txt']"));
  expect(element(target, "#review-progress").textContent).toBe("Indexing changes…");
  second.click();
  await vi.waitFor(() => expect(target.textContent).toContain("Loading diff for second.txt"));
  opening.resolve({
    files: paths.map(path => ({
      status      : "A",
      path,
      previousPath: null,
      patch       : "@@ -0,0 +1 @@\n+added\n",
    })),
  });
  await vi.waitFor(() => {
    expect(displayedPatch(target, "#file-review-1")).toContain("added");
    expect(sidebarRow(target, "[aria-selected=true]").title).toBe("second.txt");
  });
});
