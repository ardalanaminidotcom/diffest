import { footnote } from "@mdit/plugin-footnote";
import { tasklist } from "@mdit/plugin-tasklist";
import DOMPurify from "dompurify";
import MarkdownIt, { type StateCore, type Token } from "markdown-it";

interface MarkdownReference {
  index: number;
  text : string;
  href : string;
}

type FindMarkdownReferences = (text: string) => Iterable<MarkdownReference>;

const parser = new MarkdownIt({
  html   : true,
  linkify: true,
}).use(tasklist)
  .use(footnote);
const idPrefix = "user-content-";
const imageDimensions = ["width", "height"];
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

function linkReferences(state: StateCore): void {
  const { findReferences } = state.env;
  if (!isReferenceFinder(findReferences)) return;

  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    let protectedDepth = 0;
    block.children = block.children.flatMap((token) => {
      const htmlTag = token.type === "html_inline" && /^<(\/?)(?:a|code|kbd|pre|samp)(?=[\s>])/iu.exec(token.content);
      if (htmlTag) protectedDepth = Math.max(0, protectedDepth + (htmlTag[1] ? -1 : 1));
      if (token.type === "link_open") protectedDepth++;
      if (token.type === "link_close") protectedDepth--;
      if (token.type !== "text" || protectedDepth > 0) return [token];

      const replacements: Token[] = [];
      const appendText = (text: string, level: number): void => {
        if (text.length === 0) return;
        const content = new state.Token("text", "", 0);
        content.content = text;
        content.level = level;
        replacements.push(content);
      };

      let offset = 0;
      for (const { index, text, href } of findReferences(token.content)) {
        appendText(token.content.slice(offset, index), token.level);
        const open = new state.Token("link_open", "a", 1);
        open.attrSet("href", href);
        open.level = token.level;
        replacements.push(open);
        appendText(text, token.level + 1);
        const close = new state.Token("link_close", "a", -1);
        close.level = token.level;
        replacements.push(close);
        offset = index + text.length;
      }
      if (offset === 0) return [token];
      appendText(token.content.slice(offset), token.level);
      return replacements;
    });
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
    ADD_ATTR            : (name, tag) => tag === "img" && imageDimensions.includes(name),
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
