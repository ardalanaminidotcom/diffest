import type { FindMarkdownReferences } from "./markdown.js";

const reference = /(?<![\p{L}\p{N}_/@#.\\-])(?:(?<repository>[a-z\d._-]+\/[a-z\d._-]+)#|#|GH-)(?<number>[1-9]\d*)(?![\p{L}\p{N}_/#-])/giu;
const destination = /^https:\/\/github\.com\/(?<repository>[a-z\d._-]+\/[a-z\d._-]+)\/(?<kind>issues|pull)\/(?<number>[1-9]\d*)\/?$/iu;

function githubMarkdownReferences(repository: string, html?: string | null): FindMarkdownReferences {
  const destinations = new Map<string, string>();
  if (html) {
    // Use only GitHub issue and pull request destinations from the inert HTML.
    const template = globalThis.document.createElement("template");
    template.innerHTML = html;
    for (const link of template.content.querySelectorAll("a[href]")) {
      const href = link.getAttribute("href") ?? "";
      const { repository: targetRepository, kind, number } = destination.exec(href)?.groups ?? {};
      if (!targetRepository || !kind || !number) continue;
      const key = `${ targetRepository.toLowerCase() }#${ number }`;
      if (kind.toLowerCase() === "pull" || !destinations.has(key)) destinations.set(key, href);
    }
  }

  return function *findReferences(text) {
    for (const match of text.matchAll(reference)) {
      const { repository: qualifiedRepository = repository, number } = match.groups ?? {};
      if (!number || qualifiedRepository.split("/").some(part => part === "." || part === "..")) continue;
      const key = `${ qualifiedRepository.toLowerCase() }#${ number }`;
      yield {
        index: match.index,
        text : match[0],

        // GitHub redirects its issues URL to the pull request when the number is a PR.
        href: destinations.get(key) ?? `https://github.com/${ qualifiedRepository }/issues/${ number }`,
      };
    }
  };
}

export { githubMarkdownReferences };
