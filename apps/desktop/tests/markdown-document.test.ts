// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import MarkdownDocument from "../src/lib/markdown-document.svelte";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

const baseUrl = "https://gitlab.example/widgets/review/-/merge_requests/42";

function render(source: string, reviewUrl = baseUrl): HTMLElement {
  const target = document.createElement("div");
  document.body.append(target);
  const properties = {
    source,
    baseUrl: reviewUrl,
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

it("resolves links with the review host and opens external resources in the default browser", async () => {
  const target = render([
    "[Work item](/widgets/review/-/issues/4)",
    "",
    "![Screenshot](/uploads/demo.png)",
    "",
    "<a href=\"javascript:void(0)\">Unsafe link</a>",
  ].join("\n"));
  const links = [...target.querySelectorAll<HTMLAnchorElement>("a[href]")];
  expect(links.map(link => link.getAttribute("href"))).toEqual([
    "https://gitlab.example/widgets/review/-/issues/4",
    "https://gitlab.example/uploads/demo.png",
  ]);
  expect(target.querySelector("img")).toBeNull();
  links[0]?.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("open_external_url", {
    url: "https://gitlab.example/widgets/review/-/issues/4",
  }));
});
