import { invoke } from "@tauri-apps/api/core";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import CategorySettings from "../src/lib/category-settings.svelte";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const globalPath = "/home/demo/.diffest/settings.json";
const projectPath = "/repos/main/.diffest/settings.json";
const rules = [
  {
    glob       : "**/*.rs",
    category   : "Rust",
    subcategory: null,
  },
  {
    glob       : "**/tests/**",
    category   : "Tests",
    subcategory: "Unit",
  },
] as const;

function render(onback = vi.fn()): HTMLDivElement {
  const target = document.createElement("div");
  document.body.append(target);
  const settings = mount(CategorySettings, {
    target,
    props: {
      projects: [
        {
          id           : 1,
          name         : "demo",
          mainCheckout : "/repos/main",
          worktrees    : [],
          worktreeError: null,
          pinPosition  : null,
        },
        {
          id           : 2,
          name         : "demo",
          mainCheckout : "/repos/other",
          worktrees    : [],
          worktreeError: null,
          pinPosition  : null,
        },
      ],
      drafts          : {},
      sidebarWidth    : 256,
      onback,
      onsaved         : vi.fn().mockResolvedValue(null),
      gitFetchSettings: {
        globalSeconds : 60,
        projectSeconds: {},
      },
      gitFetchSettingsError : "",
      savingGitFetchInterval: false,
      onsavefetchinterval   : vi.fn().mockResolvedValue(null),
      theme                 : "system",
      themeError            : "",
      onchangetheme         : vi.fn(),
    },
  });
  onTestFinished(async () => {
    await unmount(settings);
    target.remove();
  });
  flushSync();
  return target;
}

function labelText(element: Element): string {
  return element.textContent.trim().replaceAll(/\s+/gu, " ");
}

function button(target: HTMLElement, label: string): HTMLButtonElement {
  const result = [...target.querySelectorAll("button")]
    .find(item => labelText(item) === label || item.getAttribute("aria-label") === label);
  if (!result) throw new Error(`Missing button ${ label }`);

  return result;
}

function fill(target: HTMLElement, label: string, value: string): void {
  const input = target.querySelector<HTMLInputElement>(`input[aria-label="${ label }"]`);
  if (!input) throw new Error(`Missing input ${ label }`);

  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

it("keeps Global available while searching project names and checkout paths", async () => {
  const retention = {
    days        : 7,
    overrideDays: null,
  };
  const categorization = {
    global: {
      path   : globalPath,
      version: "global",
      error  : null,
      custom : false,
      rules,
    },
    project   : null,
    categories: [],
  };
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "read_review_retention") return retention;

    return categorization;
  });
  const target = render();
  const trigger = button(target, "Settings scope");
  trigger.click();
  const search = await vi.waitFor(() => {
    const input = target.querySelector<HTMLInputElement>("input[aria-label='Find a project']");
    expect(input).toBe(document.activeElement);
    return input!;
  });
  const options = (): string[] => [...target.querySelectorAll("button[value]")].map(labelText);
  const filter = (query: string): void => {
    search.value = query;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  filter("DEMO");
  expect(options()).toEqual(["Global", "demo /repos/main", "demo /repos/other"]);
  filter("(");
  expect(options()).toEqual(["Global"]);
  expect(target.textContent).toContain("No matching projects.");
  filter("/repos/other");
  expect(options()).toEqual(["Global", "demo /repos/other"]);
  search.dispatchEvent(new KeyboardEvent("keydown", {
    key       : "ArrowDown",
    bubbles   : true,
    cancelable: true,
  }));
  const result = button(target, "demo /repos/other");
  expect(document.activeElement).toBe(result);
  result.click();
  flushSync();
  expect(document.activeElement).toBe(trigger);
  expect(trigger.textContent.trim()).toBe("demo");
  const descriptionIds = trigger.getAttribute("aria-describedby")?.split(" ");
  const description = descriptionIds?.map(id => document.querySelector(`#${ id }`)?.textContent);
  expect(description).toContain("/repos/other");
  expect(invoke).toHaveBeenCalledWith("read_category_settings", {
    mainCheckout: "/repos/other",
    paths       : [],
  });
  trigger.click();
  await vi.waitFor(() => expect(document.activeElement).toBe(search));
  expect(search.value).toBe("");
  search.dispatchEvent(new KeyboardEvent("keydown", {
    key       : "Tab",
    shiftKey  : true,
    bubbles   : true,
    cancelable: true,
  }));
  flushSync();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  trigger.click();
  await vi.waitFor(() => expect(document.activeElement).toBe(search));
  search.dispatchEvent(new KeyboardEvent("keydown", {
    key       : "Escape",
    bubbles   : true,
    cancelable: true,
  }));
  flushSync();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});

it.each(["General", "File categories"])("keeps %s selected when changing scope", async (section) => {
  const global = {
    path   : globalPath,
    version: "global",
    custom : false,
    error  : null,
    rules,
  };
  vi.mocked(invoke).mockImplementation(async (command, parameters) => {
    if (command === "read_review_retention") {
      return {
        days        : 7,
        overrideDays: null,
      };
    }
    return {
      global,
      project: parameters && "mainCheckout" in parameters && parameters.mainCheckout
        ? {
            ...global,
            path: projectPath,
          }
        : null,
      categories: [],
    };
  });
  const target = render();
  button(target, section).click();
  flushSync();
  const scope = button(target, "Settings scope");
  for (const [label, checkout] of [
    ["demo /repos/main", "/repos/main"],
    ["demo /repos/other", "/repos/other"],
    ["Global", null],
  ] as const) {
    scope.click();
    flushSync();
    button(target, label).click();
    flushSync();
    expect(target.querySelector("h1")?.textContent).toBe(section);
    expect(button(target, section).getAttribute("aria-current")).toBe("page");
    expect(invoke).toHaveBeenCalledWith("read_category_settings", {
      mainCheckout: checkout,
      paths       : [],
    });
  }
});

it("keeps Settings open when an inactivity limit fails to save and allows retrying", async () => {
  const failedSave = Promise.withResolvers<never>();
  const save = vi.fn()
    .mockReturnValueOnce(failedSave.promise)
    .mockResolvedValueOnce({
      days        : 14,
      overrideDays: 14,
    });
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "save_review_retention") return save();
    if (command === "read_review_retention") {
      return {
        days        : 7,
        overrideDays: null,
      };
    }
    return {
      global: {
        path   : globalPath,
        version: "global",
        error  : null,
        custom : false,
        rules,
      },
      project   : null,
      categories: [],
    };
  });

  const onback = vi.fn();
  const target = render(onback);
  const input = await vi.waitFor(() => {
    const field = target.querySelector<HTMLInputElement>("#review-retention-days");
    if (!field) throw new Error("Missing review inactivity limit");

    return field;
  });
  input.focus();
  input.blur();
  expect(save).not.toHaveBeenCalled();
  input.focus();
  fill(target, "Review inactivity limit in days", "14");
  input.blur();
  globalThis.dispatchEvent(new Event("focus"));
  globalThis.dispatchEvent(new Event("focus"));
  button(target, "Back to Review").click();
  expect(onback).not.toHaveBeenCalled();
  failedSave.reject(new Error("Unable to save the inactivity limit."));
  await vi.waitFor(() => expect(target.textContent).toContain("Unable to save the inactivity limit."));
  expect(onback).not.toHaveBeenCalled();
  expect(input.value).toBe("14");

  input.focus();
  input.blur();
  button(target, "Back to Review").click();
  await vi.waitFor(() => expect(onback).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledTimes(2);
});

it("copies inherited rules, reorders them, and keeps the draft when a save conflicts", async () => {
  const read = {
    global: {
      path   : globalPath,
      version: "global",
      error  : null,
      custom : true,
      rules,
    },
    project: {
      path   : projectPath,
      version: "original",
      error  : null,
      custom : false,
      rules,
    },
    categories: [],
  };
  const commands = vi.fn()
    .mockReset()
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(read)
    .mockRejectedValueOnce(`${ projectPath }: Settings changed on disk. Reload before saving.`)
    .mockResolvedValue({
      ...read,
      project: {
        ...read.project,
        version: "external",
        custom : true,
      },
    });
  vi.mocked(invoke).mockImplementation((command, parameters) => {
    if (command !== "read_review_retention") return commands(command, parameters);

    return Promise.resolve({
      days        : 7,
      overrideDays: null,
    });
  });

  const target = render();
  button(target, "Settings scope").click();
  flushSync();
  button(target, "demo /repos/main").click();
  flushSync();
  button(target, "File categories").click();
  const form = await vi.waitFor(() => {
    const projectForm = target.querySelector<HTMLFormElement>("form[aria-label='Project category rules']");
    expect(projectForm).toBeTruthy();
    return projectForm!;
  });
  expect(form.textContent).toContain(projectPath);
  expect(form.textContent).toContain("Inherited from Global");
  button(form, "Customize rules").click();
  flushSync();
  expect(form.querySelector<HTMLInputElement>("input[name='glob']")?.value).toBe("**/*.rs");
  button(form, "Match order").click();
  flushSync();
  button(form, "Reorder **/tests/**").dispatchEvent(new KeyboardEvent("keydown", {
    key       : "ArrowUp",
    altKey    : true,
    bubbles   : true,
    cancelable: true,
  }));
  flushSync();
  button(form, "Save rules").click();
  await vi.waitFor(() => {
    expect(form.querySelector("[role='alert']")?.textContent).toContain("Settings changed on disk");
  });
  expect(invoke).toHaveBeenCalledWith("save_category_settings", {
    mainCheckout: "/repos/main",
    version     : "original",
    rules       : rules.toReversed(),
    groups      : [],
  });
  expect(form.querySelector<HTMLInputElement>("input[name='glob']")?.value).toBe("**/tests/**");

  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => {
    expect(form.textContent).toContain("Discard edits to load the file");
  });
  expect(button(form, "Save rules").disabled).toBe(true);
  button(form, "Discard edits").click();
  flushSync();
  expect(form.textContent).toContain("Custom rules");
});

it("saves new global category and subcategory labels and resets to the built-in rules", async () => {
  const inherited = {
    global: {
      path   : globalPath,
      version: "missing",
      error  : null,
      custom : false,
      rules,
    },
    project   : null,
    categories: [],
  };
  const customRule = {
    glob       : "**/fixtures/**",
    category   : "Fixtures",
    subcategory: "Golden",
  };
  const commands = vi.fn()
    .mockReset()
    .mockResolvedValueOnce(inherited)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      ...inherited,
      global: {
        ...inherited.global,
        version: "custom",
        custom : true,
        rules  : [rules[1], customRule],
      },
    })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(inherited)
    .mockResolvedValueOnce({
      ...inherited,
      global: {
        ...inherited.global,
        error: `${ globalPath }: Rule 1: invalid glob`,
      },
    })
    .mockResolvedValue(inherited);
  vi.mocked(invoke).mockImplementation((command, parameters) => {
    if (command !== "read_review_retention") return commands(command, parameters);

    return Promise.resolve({
      days        : 7,
      overrideDays: null,
    });
  });

  const target = render();
  button(target, "File categories").click();
  await vi.waitFor(() => {
    expect(target.textContent).toContain("Built-in rules");
  });
  button(target, "Customize rules").click();
  flushSync();
  button(target, "Actions for Rust").click();
  await vi.waitFor(() => expect(button(target, "Actions for Rust").getAttribute("aria-expanded")).toBe("true"));
  button(target, "Delete category…").click();
  flushSync();
  expect(target.textContent).toContain("This also deletes 1 pattern.");
  expect(target.querySelectorAll("[aria-labelledby='delete-group-title']")).toHaveLength(1);
  button(target, "Delete category").click();
  button(target, "General").click();
  flushSync();
  button(target, "File categories").click();
  flushSync();
  expect(target.querySelector("button[aria-label='Rust']")).toBeNull();
  expect(target.textContent).toContain("Built in");
  expect(target.querySelector("button[aria-label='Actions for Tests']")).toBeNull();
  button(target, "+ Category").click();
  flushSync();
  fill(target, "Category name", customRule.category);
  button(target, "Add").click();
  flushSync();
  const customCategory = button(target, customRule.category).closest("section");
  if (!customCategory) throw new Error("Missing custom category");

  button(customCategory, "+ Subcategory").click();
  flushSync();
  fill(customCategory, "Subcategory name", customRule.subcategory);
  button(customCategory, "Add").click();
  flushSync();
  const subcategory = [...customCategory.querySelectorAll("section")]
    .find(section => section.textContent.includes("Golden"));
  if (!subcategory) throw new Error("Missing custom subcategory");

  button(subcategory, "+ Pattern").click();
  flushSync();
  fill(subcategory, "Pattern 2 for Golden", customRule.glob);
  button(customCategory, "+ Subcategory").click();
  flushSync();
  fill(customCategory, "Subcategory name", "Empty");
  button(customCategory, "Add").click();
  flushSync();
  button(target, "Save rules").click();
  await vi.waitFor(() => {
    expect(target.textContent).toContain("Custom rules");
  });
  expect(invoke).toHaveBeenCalledWith("save_category_settings", {
    mainCheckout: null,
    version     : "missing",
    rules       : [rules[1], customRule],
    groups      : [
      {
        category   : customRule.category,
        subcategory: "Empty",
      },
    ],
  });
  button(target, "Reset to built-in rules").click();
  await vi.waitFor(() => {
    expect(target.textContent).toContain("Built-in rules");
  });
  expect(invoke).toHaveBeenCalledWith("save_category_settings", {
    mainCheckout: null,
    version     : "custom",
    rules       : null,
    groups      : null,
  });

  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => {
    expect(target.querySelector("[role='alert']")?.textContent).toContain(globalPath);
    expect(target.querySelector("[role='alert']")?.textContent).toContain("invalid glob");
  });
  globalThis.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => {
    expect(target.querySelector("[role='alert']")).toBeNull();
  });
});

it("defines a category once and preserves first-match order across groups", async () => {
  const ordered = [
    rules[0],
    rules[1],
    {
      ...rules[0],
      glob: "**/*.toml",
    },
  ];
  const snapshot = {
    global: {
      path   : globalPath,
      version: "global",
      error  : null,
      custom : true,
      rules  : ordered,
    },
    project   : null,
    categories: [],
  };
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "read_review_retention") {
      return {
        days        : 7,
        overrideDays: null,
      };
    }
    return snapshot;
  });

  const target = render();
  button(target, "File categories").click();
  await vi.waitFor(() => expect(button(target, "Edit rules")).toBeTruthy());
  expect(target.querySelectorAll("button[aria-label='Rust']")).toHaveLength(1);
  button(target, "Match order").click();
  flushSync();
  const displayed = [...target.querySelectorAll("ol code")].map(pattern => pattern.textContent);
  expect(displayed).toEqual(ordered.map(rule => rule.glob));

  button(target, "Edit rules").click();
  flushSync();
  const source = button(target, "Reorder **/*.toml");
  const destination = button(target, "Reorder **/*.rs").closest("li");
  if (!destination) throw new Error("Missing drop destination");

  const dataTransfer = new DataTransfer();
  const dragOptions = {
    dataTransfer,
    bubbles   : true,
    cancelable: true,
    clientY   : -1,
  };
  source.dispatchEvent(new DragEvent("dragstart", dragOptions));
  destination.dispatchEvent(new DragEvent("dragover", dragOptions));
  flushSync();
  destination.dispatchEvent(new DragEvent("drop", dragOptions));
  flushSync();
  const moved = [...target.querySelectorAll<HTMLInputElement>("ol input")];
  expect(moved.map(input => input.value)).toEqual(["**/*.toml", "**/*.rs", "**/tests/**"]);
});
