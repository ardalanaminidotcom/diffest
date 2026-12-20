/* eslint-disable no-undefined -- The mounted image has no worktree patch, category, or document format. */
import type { FileDetails } from "../src/lib/file-details.js";
import type { ImageLayout } from "../src/lib/image-viewer.js";
import type { DiffLayout } from "../src/lib/revisions.js";
import { invoke } from "@tauri-apps/api/core";
import { flushSync, mount, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { expect, it, onTestFinished, vi } from "vitest";
import ReviewFile from "../src/lib/review-file.svelte";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const file = {
  status      : "M",
  path        : "assets/harbor.png",
  previousPath: null,
  patch       : "",
};
const images: FileDetails = {
  before: {
    path    : file.path,
    preview : "data:image/png;base64,before",
    byteSize: 180,
    format  : "PNG",
  },
  after: {
    path    : file.path,
    preview : "data:image/png;base64,after",
    byteSize: 200,
    format  : "PNG",
  },
};

function render(diffLayout: DiffLayout, details = images, inlineImageTools = true): HTMLDivElement {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(null);
  const host = document.createElement("div");
  const slots = {
    prefix  : document.createElement("div"),
    metadata: document.createElement("div"),
    body    : document.createElement("div"),
  };
  host.append(slots.prefix, slots.metadata, slots.body);
  document.body.append(host);
  const imageLayouts = new SvelteMap<number, ImageLayout>();
  const panel = mount(ReviewFile, {
    target: host,
    props : {
      entry: {
        id        : "0",
        index     : 0,
        file,
        patch     : undefined,
        category  : undefined,
        document  : undefined,
        previewing: false,
        reviewed  : false,
        collapsed : false,
      },
      position    : "first",
      headerLayout: "standard",
      inlineImageTools,
      host,
      slots,
      readPreview : () => details,
      checkout    : "/checkout",
      comparison  : {
        baseLabel  : "main",
        targetLabel: "head",
        mode       : "between",
        base       : "from",
        start      : "from",
        end        : "to",
        files      : [file],
      },
      diffLayout,
      get imageLayoutOverride() {
        return imageLayouts.get(0);
      },
      onimagelayout(next: ImageLayout) {
        imageLayouts.set(0, next);
      },
      theme     : "dark",
      binary    : true,
      sizeChange: null,
      modes     : "",
      busy      : false,
      onpreview : vi.fn(),
      ontoggle  : vi.fn(),
      onreview  : vi.fn(),
      onstage   : vi.fn(),
    },
  });
  onTestFinished(async () => {
    await unmount(panel);
    host.remove();
  });
  flushSync();
  return host;
}

it.each([
  ["unified", "Swipe"],
  ["split", "Side by side"],
] as const)("uses the %s setting as the initial image layout", async (layout, label) => {
  const review = render(layout);
  await expect.poll(() => review.querySelector("button[aria-label='Image layout']")?.textContent ?? "")
    .toContain(label);
  expect(review.querySelector("button[aria-label='Expand image viewer']")).toBeTruthy();
});

function clickButton(review: HTMLElement, label: string): void {
  const button = review.querySelector<HTMLButtonElement>(`button[aria-label='${ label }']`);
  expect(button).not.toBeNull();
  button?.click();
  flushSync();
}

it.each([true, false])("opens the selected layout and divider position with inline tools %s", async (inline) => {
  const review = render("split", images, inline);
  await expect.poll(() => review.querySelector("button[aria-label='Image layout']")).not.toBeNull();
  clickButton(review, "Image layout");
  const swipe = document.querySelector<HTMLButtonElement>("#image-layout-0-options button[value='swipe']");
  expect(swipe).not.toBeNull();
  swipe?.click();
  flushSync();
  const reveal = review.querySelector<HTMLInputElement>("input[type='range']");
  expect(reveal).not.toBeNull();
  if (!reveal) return;
  reveal.value = "27";
  reveal.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  clickButton(review, "Expand image viewer");
  expect(invoke).toHaveBeenLastCalledWith("open_image_viewer", {
    checkout: "/checkout",
    source  : expect.objectContaining({
      path : file.path,
      start: "from",
      end  : "to",
    }),
    options: {
      layout: "swipe",
      side  : "after",
      reveal: 27,
      theme : "dark",
    },
  });
});

it.each([
  ["unified", "before", "Swipe"],
  ["split", "after", "Side by side"],
] as const)("opens the %s layout’s %s image directly in Focus", async (layout, side, labelText) => {
  const review = render(layout);
  const label = side === "before" ? "Before" : "After";
  const openLabel = `Open ${ label } image in a separate window`;
  await expect.poll(() => review.querySelector(`button[aria-label='${ openLabel }']`)).not.toBeNull();
  clickButton(review, openLabel);
  expect(invoke).toHaveBeenLastCalledWith(
    "open_image_viewer",
    expect.objectContaining({
      options: expect.objectContaining({
        layout: "focus",
        side,
      }),
    }),
  );
  expect(review.querySelector("button[aria-label='Image layout']")?.textContent).toContain(labelText);
});

it("expands an added image directly and reports a window error without disabling retry", async () => {
  const review = render("unified", {
    before: null,
    after : images.after,
  });
  await expect.poll(() => review.querySelector("button[aria-label='Expand image viewer']")).not.toBeNull();
  expect(review.querySelector("button[aria-label='Image layout']")).toBeNull();
  expect(review.textContent).toContain("File absent");
  vi.mocked(invoke).mockRejectedValueOnce("Unable to open the native window");
  clickButton(review, "Expand image viewer");
  expect(invoke).toHaveBeenLastCalledWith(
    "open_image_viewer",
    expect.objectContaining({
      options: expect.objectContaining({
        layout: "focus",
        side  : "after",
      }),
    }),
  );
  await expect.poll(() => review.querySelector("[role='alert']")?.textContent ?? "")
    .toContain("Unable to open the native window");
  expect(review.querySelector<HTMLButtonElement>("button[aria-label='Expand image viewer']")?.disabled).toBe(false);
});
