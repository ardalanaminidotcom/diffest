import type { ImageViewerData } from "../src/lib/image-viewer.js";
import { invoke } from "@tauri-apps/api/core";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import ViewerPage from "../src/routes/image-viewer/+page.svelte";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const { close } = vi.hoisted(() => ({ close: vi.fn<() => Promise<void>>() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ close }) }));

const data: ImageViewerData = {
  details: {
    before: {
      path    : "maps/old.png",
      preview : "data:image/png;base64,before",
      byteSize: 200,
      format  : "PNG",
    },
    after: {
      path    : "maps/new.png",
      preview : "data:image/png;base64,after",
      byteSize: 180,
      format  : "PNG",
    },
  },
  options: {
    layout: "side-by-side",
    side  : "after",
    reveal: 28,
    theme : "system",
  },
};

function render(): HTMLDivElement {
  const target = document.createElement("div");
  document.body.append(target);
  const page = mount(ViewerPage, { target });
  onTestFinished(async () => {
    await unmount(page);
    target.remove();
    vi.restoreAllMocks();
  });
  return target;
}

it("fits the entire image and applies the same zoom and pan to both sides", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(data);
  const viewportWidth = 600;
  const viewportHeight = 400;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(viewportWidth);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(viewportHeight);
  const page = render();
  await expect.poll(() => page.querySelectorAll("img").length).toBe(2);
  const images = [...page.querySelectorAll("img")];

  for (const image of images) {
    Object.defineProperties(image, {
      naturalWidth : { value: 1200 },
      naturalHeight: { value: 800 },
    });
    image.dispatchEvent(new Event("load"));
  }
  flushSync();
  expect(images.map(image => image.style.width)).toEqual(["300px", "300px"]);
  page.querySelector<HTMLButtonElement>("button[aria-label='Actual size, 100 percent']")?.click();
  flushSync();
  expect(images.map(image => image.style.width)).toEqual(["1200px", "1200px"]);

  const canvas = page.querySelector<HTMLElement>("[aria-label^='Image canvas']");
  expect(canvas).not.toBeNull();
  canvas?.dispatchEvent(new KeyboardEvent("keydown", {
    key       : "ArrowRight",
    bubbles   : true,
    cancelable: true,
  }));
  flushSync();
  expect(images.map(image => image.style.transform)).toEqual([
    "translate(calc(-50% + -64px), calc(-50% + 0px))",
    "translate(calc(-50% + -64px), calc(-50% + 0px))",
  ]);

  canvas?.dispatchEvent(new WheelEvent("wheel", {
    deltaY    : -100,
    clientX   : 150,
    clientY   : 200,
    bubbles   : true,
    cancelable: true,
  }));
  flushSync();
  const actualSizePercent = 100;
  expect(Number.parseInt(page.querySelector("output")?.textContent ?? "", 10)).toBeGreaterThan(actualSizePercent);
  [...page.querySelectorAll("button")].find(button => button.textContent === "Fit")?.click();
  flushSync();
  expect(images.map(image => image.style.width)).toEqual(["300px", "300px"]);

  page.querySelector<HTMLButtonElement>("button[aria-label='Actual size, 100 percent']")?.click();
  flushSync();
  page.querySelector<HTMLButtonElement>("button[aria-label='Image layout']")?.click();
  flushSync();
  page.querySelector<HTMLButtonElement>("button[value='focus']")?.click();
  flushSync();
  expect(page.querySelector("output")?.textContent).toBe("100%");
  expect(page.querySelector("img")?.style.width).toBe("1200px");
});

it("opens in the requested comparison and can switch versions before closing", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    ...data,
    options: {
      ...data.options,
      layout: "swipe",
      side  : "before",
    },
  });
  close.mockResolvedValue();
  const page = render();
  const getDivider = (): HTMLInputElement | null => page.querySelector<HTMLInputElement>("input[type='range']");
  await expect.poll(() => getDivider()?.value).toBe("28");
  const divider = getDivider();
  if (!divider) throw new Error("Swipe divider is missing");
  const before = page.querySelector("img[alt^='Before']")?.parentElement;
  divider.value = "0";
  divider.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  expect(before?.style.clipPath).toBe("inset(0 calc(100% - 0%) 0 0)");
  divider.value = "100";
  divider.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  expect(before?.style.clipPath).toBe("inset(0 calc(100% - 100%) 0 0)");
  page.querySelector<HTMLButtonElement>("button[aria-label='Image layout']")?.click();
  flushSync();
  page.querySelector<HTMLButtonElement>("button[value='focus']")?.click();
  flushSync();
  expect(page.querySelector("img")?.alt).toContain("Before");
  [...page.querySelectorAll("button")].find(button => button.textContent === "After")?.click();
  flushSync();
  expect(page.querySelector("img")?.alt).toContain("After");
  globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(close).toHaveBeenCalledOnce();
});
