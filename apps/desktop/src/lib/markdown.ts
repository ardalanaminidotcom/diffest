import { footnote } from "@mdit/plugin-footnote";
import { tasklist } from "@mdit/plugin-tasklist";
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";

const parser = new MarkdownIt({
  html   : true,
  linkify: true,
}).use(tasklist)
  .use(footnote);
const idPrefix = "user-content-";
const markdownClasses = new Set([
  "footnotes",
  "footnotes-sep",
  "footnotes-list",
  "footnote-item",
  "footnote-ref",
  "footnote-anchor",
  "footnote-backref",
  "task-list-container",
  "task-list-item",
  "task-list-item-label",
  "task-list-item-checkbox",
]);

function resolveLink(href: string, baseUrl: string): string | null {
  try {
    const url = new URL(href, baseUrl);
    const allowed = url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
    return allowed && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function renderMarkdown(source: string, baseUrl: string): DocumentFragment | null {
  if (!DOMPurify.isSupported) return null;

  const fragment = DOMPurify.sanitize(parser.render(source), {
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

  // The desktop CSP permits local images. Remote attachments remain accessible as links.
  for (const image of fragment.querySelectorAll("img")) {
    const label = image.alt || "Open image";
    const imageSource = image.getAttribute("src");
    if (!imageSource || image.closest("a")) {
      image.replaceWith(label);
      continue;
    }
    const link = fragment.ownerDocument.createElement("a");
    link.setAttribute("href", imageSource);
    link.textContent = label;
    image.replaceWith(link);
  }

  for (const link of fragment.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = link.getAttribute("href") ?? "";

    // DOMPurify prefixes author-provided IDs. Keep footnote navigation inside the document.
    const anchor = href.startsWith("#")
      ? fragment.querySelector(`#${ globalThis.CSS.escape(idPrefix + href.slice(1)) }`)
      : null;
    const url = anchor ? `#${ anchor.id }` : resolveLink(href, baseUrl);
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

export { renderMarkdown };
