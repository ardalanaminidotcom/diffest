import { footnote } from "@mdit/plugin-footnote";
import { tasklist } from "@mdit/plugin-tasklist";
import DOMPurify from "dompurify";
import MarkdownIt, { type StateCore, type Token } from "markdown-it";

interface MarkdownReference {
  index: number;

  text: string;

  href: string;
}

type FindMarkdownReferences = (text: string) => Iterable<MarkdownReference>;

const parser = new MarkdownIt({
  html   : true,
  linkify: true,
}).use(tasklist)
  .use(footnote);
const idPrefix = "user-content-";
const imageDimensions = ["width", "height"];
const referenceAttribute = "data-markdown-reference";
const markdownClasses = new Set([
  "footnotes",
  "footnotes-sep",
  "footnotes-list",
  "footnote-item",
  "footnote-ref",
  "footnote-anchor",
  "footnote-backref",
  "markdown-align-left",
  "markdown-align-center",
  "markdown-align-right",
  "task-list-container",
  "task-list-item",
  "task-list-item-label",
  "task-list-item-checkbox",
]);

// Preserve Markdown table alignment without passing inline styles through the sanitizer.
parser.core.ruler.after("block", "table-alignment", ({ tokens }) => {
  for (const token of tokens) {
    if (token.type !== "th_open" && token.type !== "td_open") continue;
    const style = token.attrGet("style");
    if (typeof style !== "string" || !style.startsWith("text-align:")) continue;
    token.attrSet("class", `markdown-align-${ style.slice("text-align:".length) }`);
  }
});

function isReferenceFinder(value: unknown): value is FindMarkdownReferences {
  return typeof value === "function";
}

function referenceTokens(
  state: StateCore,
  run: Token[],
  findReferences: FindMarkdownReferences,
): Token[] {
  if (run.length === 0) return run;

  let content = "";
  const escapes: number[] = [];
  for (const token of run) {
    if (token.type === "text_special" && token.info === "escape") escapes.push(content.length);
    content += token.content;
  }

  const level = run[0]?.level ?? 0;
  const replacements: Token[] = [];
  const appendText = (text: string, depth: number): void => {
    if (!text) return;
    const token = new state.Token("text", "", 0);
    token.content = text;
    token.level = depth;
    replacements.push(token);
  };

  const escapedPositions = escapes.values();
  let escaped = escapedPositions.next();
  let offset = 0;
  for (const { index, text, href } of findReferences(content)) {
    const end = index + text.length;
    while (!escaped.done && escaped.value < index) escaped = escapedPositions.next();
    if (!escaped.done && escaped.value < end) continue;

    appendText(content.slice(offset, index), level);
    const open = new state.Token("reference_open", "span", 1);
    open.attrSet(referenceAttribute, href);
    open.level = level;
    replacements.push(open);
    appendText(text, level + 1);
    const close = new state.Token("reference_close", "span", -1);
    close.level = level;
    replacements.push(close);
    offset = end;
  }
  if (offset === 0) return run;
  appendText(content.slice(offset), level);
  return replacements;
}

function linkReferences(state: StateCore): void {
  const { findReferences } = state.env;
  if (!isReferenceFinder(findReferences)) return;

  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    const replacement: Token[] = [];
    let run: Token[] = [];
    for (const token of block.children) {
      if (token.type === "text" || token.type === "text_special") {
        run.push(token);
        continue;
      }
      replacement.push(...referenceTokens(state, run, findReferences), token);
      run = [];
    }
    replacement.push(...referenceTokens(state, run, findReferences));
    block.children = replacement;
  }
}

// Escaped Markdown characters still have distinct tokens at this stage.
parser.core.ruler.before("text_join", "reference-links", linkReferences);

function resolveLink(href: string, baseUrl?: string): string | null {
  try {
    const url = baseUrl ? new URL(href, baseUrl) : new URL(href);
    const allowed = url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
    return allowed && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function addHeadingIds(fragment: DocumentFragment): Set<string> {
  const ids = new Set([...fragment.querySelectorAll("[id]")].map(element => element.id));
  const suffixes = new Map<string, number>();
  for (const heading of fragment.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (heading.id) continue;
    const slug = heading.textContent.trim().toLowerCase()
      .replaceAll(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
      .replaceAll(/\s+/gu, "-");
    if (!slug) continue;
    const prefix = idPrefix + slug;
    let suffix = suffixes.get(prefix) ?? 0;
    let id = suffix ? `${ prefix }-${ suffix }` : prefix;
    while (ids.has(id)) id = `${ prefix }-${ ++suffix }`;
    suffixes.set(prefix, suffix + 1);
    heading.id = id;
    ids.add(id);
  }
  return ids;
}

function localAnchor(href: string, ids: Set<string>): string | null {
  if (!href.startsWith("#")) return null;
  try {
    const id = idPrefix + decodeURIComponent(href.slice(1));
    return ids.has(id) ? `#${ id }` : null;
  } catch {
    return null;
  }
}

function activateReferences(fragment: DocumentFragment): void {
  // The HTML parser has recovered the actual nesting, including anchors across blocks.
  for (const marker of fragment.querySelectorAll(`span[${ referenceAttribute }]`)) {
    const href = marker.getAttribute(referenceAttribute);
    marker.removeAttribute(referenceAttribute);
    if (!href || marker.childElementCount || marker.closest("a, code, kbd, pre, samp")) continue;

    const link = fragment.ownerDocument.createElement("a");
    link.setAttribute("href", href);
    link.textContent = marker.textContent;
    marker.replaceWith(link);
  }
}

function renderMarkdown(
  source: string,
  baseUrl?: string,
  findReferences?: FindMarkdownReferences,
): DocumentFragment | null {
  if (!DOMPurify.isSupported) return null;

  const fragment = DOMPurify.sanitize(parser.render(source, { findReferences }), {
    ALLOWED_TAGS: [
      "a",
      "abbr",
      "b",
      "blockquote",
      "br",
      "caption",
      "code",
      "dd",
      "del",
      "details",
      "div",
      "dl",
      "dt",
      "em",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "i",
      "img",
      "input",
      "kbd",
      "label",
      "li",
      "mark",
      "ol",
      "p",
      "pre",
      "s",
      "section",
      "small",
      "span",
      "strong",
      "sub",
      "summary",
      "sup",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
      "ul",
    ],
    ALLOWED_ATTR: [
      "alt",
      "checked",
      "class",
      "colspan",
      "disabled",
      "href",
      "id",
      "open",
      "rowspan",
      "src",
      "start",
      "title",
      "type",
    ],
    ADD_ATTR: (name, tag) => {
      if (tag === "img") return imageDimensions.includes(name);
      return Boolean(findReferences) && tag === "span" && name === referenceAttribute;
    },
    ALLOW_ARIA_ATTR     : false,
    ALLOW_DATA_ATTR     : false,
    SANITIZE_NAMED_PROPS: true,
    RETURN_DOM_FRAGMENT : true,
  });
  if (!fragment) return null;

  // Keep provider HTML from applying classes belonging to the surrounding app.
  for (const element of fragment.querySelectorAll("[class]")) {
    const classes = [...element.classList].filter(name => markdownClasses.has(name));
    element.setAttribute("class", classes.join(" "));
  }

  for (const input of fragment.querySelectorAll("input")) {
    if (input.type === "checkbox") input.disabled = true;
    else input.remove();
  }

  // Resource URLs are resolved separately from the sanitized document.
  for (const image of fragment.querySelectorAll("img")) {
    for (const dimension of imageDimensions) {
      const value = image.getAttribute(dimension);
      if (value !== null && !/^\d+$/u.test(value.trim())) image.removeAttribute(dimension);
    }
    const imageSource = image.getAttribute("src");
    if (imageSource && /^data:image\/(?:avif|gif|jpeg|png|webp);base64,/iu.test(imageSource)) continue;
    const url = imageSource && resolveLink(imageSource, baseUrl);
    if (!url || !/^https?:/u.test(url)) {
      image.replaceWith(image.alt);
      continue;
    }
    image.removeAttribute("src");
    image.dataset.markdownImage = url;
    image.hidden = true;
  }

  if (findReferences) activateReferences(fragment);
  const ids = addHeadingIds(fragment);
  for (const link of fragment.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = link.getAttribute("href") ?? "";

    // DOMPurify prefixes author-provided IDs. Keep footnote navigation inside the document.
    const url = localAnchor(href, ids) ?? resolveLink(href, baseUrl);
    if (url) link.setAttribute("href", url);
    else link.removeAttribute("href");
  }

  for (const table of fragment.querySelectorAll("table")) {
    const scroll = fragment.ownerDocument.createElement("div");
    scroll.className = "markdown-table";
    table.replaceWith(scroll);
    scroll.append(table);
  }

  return fragment;
}

export { type FindMarkdownReferences, renderMarkdown };
