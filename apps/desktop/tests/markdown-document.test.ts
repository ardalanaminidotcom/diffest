// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { flushSync, mount, unmount } from "svelte";
import { createSubscriber } from "svelte/reactivity";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { githubMarkdownImages } from "../src/lib/github-markdown-images.js";
import { githubMarkdownReferences } from "../src/lib/github-markdown-references.js";
import MarkdownDocument from "../src/lib/markdown-document.svelte";
import { renderMarkdown } from "../src/lib/markdown.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

beforeEach(() => {
  vi.clearAllMocks();
});

const baseUrl = "https://gitlab.example/widgets/review/-/merge_requests/42";
const pixel = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";

function render(source: string, reviewUrl = baseUrl, resolveImage?: (source: string) => string | null): HTMLElement {
  const target = document.createElement("div");
  document.body.append(target);
  const properties = {
    source,
    baseUrl: reviewUrl,
    resolveImage,
  };
  const instance = mount(MarkdownDocument, {
    target,
    props: properties,
  });
  flushSync();
  onTestFinished(async () => {
    await unmount(instance);
    target.remove();
  });
  return target;
}

it("renders one continuous Markdown document and preserves safe embedded HTML", () => {
  const source = [
    "## Review steps",
    "",
    "| Change | Result |",
    "| --- | ---: |",
    "| Review files | **Ready** |",
    "",
    "- [x] Checked the explanation",
    "- [ ] Verify the edge cases",
    "",
    "<details onclick=\"void 0\">",
    "<summary>How to reproduce</summary>",
    "",
    "See the example.[^1]",
    "",
    "</details>",
    "",
    "```ts",
    "const remaining = files.length - viewed.size;",
    "```",
    "",
    "[^1]: The review tracks the displayed revision.",
  ].join("\n");
  const target = render(source);
  expect(target.querySelector("table strong")?.textContent).toBe("Ready");
  expect(target.querySelector("table td:nth-child(2)")?.classList.contains("markdown-align-right")).toBe(true);
  expect(target.querySelector("pre code")?.textContent).toContain("const remaining");
  expect(target.querySelector(".footnotes")?.textContent).toContain("The review tracks the displayed revision.");
  const checkboxes = [...target.querySelectorAll<HTMLInputElement>("input")];
  expect(checkboxes.map(input => input.checked)).toEqual([true, false]);
  expect(checkboxes.every(input => input.disabled)).toBe(true);
  expect(target.querySelector("details summary")?.textContent).toBe("How to reproduce");
  expect(target.querySelector("[onclick]")).toBeNull();
  const footnote = target.querySelector<HTMLAnchorElement>(".footnote-ref a");
  const note = footnote ? target.querySelector(footnote.hash) : null;
  expect(note?.textContent).toContain("The review tracks the displayed revision.");

  const sourceToggle = target.querySelector("button");
  sourceToggle?.click();
  flushSync();
  const markdownSource = target.querySelector<HTMLPreElement>("pre[aria-label='Markdown source']");
  expect(markdownSource?.textContent).toContain("<details onclick");
  sourceToggle?.click();
  flushSync();
  expect(target.querySelector("pre[aria-label='Markdown source']")).toBeNull();
  expect(target.querySelector("table strong")?.textContent).toBe("Ready");
});

it("links complete references and preserves HTML anchors across Markdown paragraphs", () => {
  const source = String.raw`#5&#50;, ticket\_#53, and \acme/widgets#54.

<a href="https://example.com">

Existing label with #55.

</a>

See #56.`;
  const findReferences = githubMarkdownReferences("acme/widgets");
  const result = renderMarkdown(source, "https://github.com/acme/widgets/pull/42", findReferences);
  const links = [...result?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []]
    .filter(link => link.textContent.trim());
  expect(links.map(link => [link.textContent.trim(), link.href])).toEqual([
    ["#52", "https://github.com/acme/widgets/issues/52"],
    ["Existing label with #55.", "https://example.com/"],
    ["#56", "https://github.com/acme/widgets/issues/56"],
  ]);
});

it("renders proxied images and signed GitHub attachments inline", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(pixel)
    .mockResolvedValueOnce(pixel);
  const proxy = "https://camo.githubusercontent.com/hash/preview";
  const id = "09fddee8-cd50-43ce-ac4a-70e041d0c749";
  const signed = `https://private-user-images.githubusercontent.com/123/456-${ id }.gif?jwt=signature`;
  const images = githubMarkdownImages([
    `<img src="${ proxy }" data-canonical-src="https://images.example/preview.gif">`,
    `<img src="${ signed }">`,
  ].join(""));
  const target = render([
    '<img src="https://images.example/preview.gif" alt="Preview" width="120" height="24" style="width: 600px">',
    `[![Attachment](/user-attachments/assets/${ id })](https://github.com/example/project)`,
    `![Legacy attachment](/example/project/assets/123/${ id })`,
  ].join("\n\n"), "https://github.com/example/project/pull/42", images);
  const preview = target.querySelector("img[alt='Preview']");
  await vi.waitFor(() => expect(preview?.getAttribute("src")).toBe(pixel));
  expect(preview?.getAttribute("width")).toBe("120");
  expect(preview?.getAttribute("height")).toBe("24");
  expect(preview?.hasAttribute("style")).toBe(false);
  expect(target.querySelector("a img[alt='Attachment']")?.getAttribute("src")).toBe(pixel);
  expect(target.querySelector("img[alt='Legacy attachment']")?.getAttribute("src")).toBe(pixel);
  expect(invoke).toHaveBeenCalledWith("load_markdown_image", {
    url      : proxy,
    automatic: true,
  });
  expect(invoke).toHaveBeenCalledWith("load_markdown_image", {
    url      : signed,
    automatic: true,
  });
});

it("uses fresh attachment metadata without resetting previews already loaded in the document", async () => {
  const refresh = new globalThis.EventTarget();
  const observe = createSubscriber((update) => {
    refresh.addEventListener("change", update);
    return () => refresh.removeEventListener("change", update);
  });
  let url = "https://private-user-images.githubusercontent.com/attachment?jwt=old";
  vi.mocked(invoke).mockRejectedValueOnce("The image could not be downloaded.")
    .mockResolvedValueOnce(pixel);
  const target = render("![Attachment](https://github.com/user-attachments/assets/image)", baseUrl, () => {
    observe();
    return url;
  });
  await vi.waitFor(() => expect(target.querySelector("[role='status']")?.textContent)
    .toContain("The image could not be downloaded."));
  url = "https://private-user-images.githubusercontent.com/attachment?jwt=fresh";
  refresh.dispatchEvent(new globalThis.Event("change"));
  await vi.waitFor(() => expect(target.querySelector("img[src]")?.getAttribute("src")).toBe(pixel));
  url = "https://private-user-images.githubusercontent.com/attachment?jwt=next";
  refresh.dispatchEvent(new globalThis.Event("change"));
  flushSync();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(target.querySelector("img[src]")?.getAttribute("src")).toBe(pixel);
});

it("supports heading links, absolute links, and embedded raster images in local Markdown", () => {
  const target = render([
    "## Résumé",
    "",
    "[Jump to the résumé](#résumé)",
    "[Reference](https://commonmark.org/)",
    "",
    "![Pixel](data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=)",
  ].join("\n"), "");
  const headingLink = target.querySelector<HTMLAnchorElement>("a[href^='#']");
  const heading = target.querySelector("h2");
  expect(headingLink?.getAttribute("href")).toBe(`#${ heading?.id }`);
  expect(heading?.id).toBe("user-content-résumé");
  if (heading) heading.scrollIntoView = vi.fn();
  headingLink?.click();
  expect(document.activeElement).toBe(heading);
  expect(target.querySelector<HTMLAnchorElement>("a[href^='https:']")?.href).toBe("https://commonmark.org/");
  expect(target.querySelector("img")?.alt).toBe("Pixel");
});

it("loads images from other hosts only when requested and keeps ordinary links external", async () => {
  const target = render([
    "[Work item](/widgets/review/-/issues/4)",
    "",
    "![Screenshot](/uploads/demo.png)",
    "",
    "<a href=\"javascript:void(0)\">Unsafe link</a>",
  ].join("\n"));
  const links = [...target.querySelectorAll<HTMLAnchorElement>("a[href]")];
  expect(links.filter(link => !link.hidden).map(link => link.href)).toEqual(["https://gitlab.example/widgets/review/-/issues/4"]);
  expect(target.querySelector("img[src]")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce(pixel);
  const load = [...target.querySelectorAll("button")].find(button => button.textContent.includes("Load image"));
  load?.click();
  await vi.waitFor(() => expect(target.querySelector("img[alt='Screenshot']")?.getAttribute("src")).toBe(pixel));
  expect(invoke).toHaveBeenCalledWith("load_markdown_image", {
    url      : "https://gitlab.example/uploads/demo.png",
    automatic: false,
  });
  links[0]?.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("open_external_url", {
    url: "https://gitlab.example/widgets/review/-/issues/4",
  }));
});

it("keeps an image retry and a browser link available if loading fails", async () => {
  vi.mocked(invoke).mockRejectedValueOnce("This image format cannot be previewed.")
    .mockResolvedValueOnce(pixel);
  const target = render("![Attachment](/uploads/preview)");
  const load = [...target.querySelectorAll("button")].find(button => button.textContent.includes("Load image"));
  load?.click();
  await vi.waitFor(() => {
    expect(target.querySelector("[role='status']")?.textContent).toContain("This image format cannot be previewed.");
    expect(target.querySelector<HTMLAnchorElement>("a:not([hidden])")?.href)
      .toBe("https://gitlab.example/uploads/preview");
  });
  load?.click();
  await vi.waitFor(() => expect(target.querySelector("img[src]")?.getAttribute("src")).toBe(pixel));
});
