const gitHubImageHosts = new Set([
  "camo.githubusercontent.com",
  "media.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "raw.githubusercontent.com",
  "user-images.githubusercontent.com",
]);

function imageUrl(source: string | null): URL | null {
  if (!source) return null;
  try {
    const url = new URL(source, "https://github.com");
    return /^https?:$/u.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function isGitHubImage(url: URL): boolean {
  return url.protocol === "https:" && !url.port && gitHubImageHosts.has(url.hostname);
}

function githubMarkdownImages(html?: string | null): (source: string) => string | null {
  const imageUrls = new Map<string, string>();
  const signedAttachments = new Map<string, string>();
  if (html) {
    // Read URL metadata from the inert template without inserting GitHub's markup into the app.
    const template = globalThis.document.createElement("template");
    template.innerHTML = html;
    for (const image of template.content.querySelectorAll("img[src]")) {
      const source = imageUrl(image.getAttribute("src"));
      if (!source || !isGitHubImage(source)) continue;
      const canonical = imageUrl(image.getAttribute("data-canonical-src"));
      if (canonical) imageUrls.set(canonical.href, source.href);
      if (source.hostname === "private-user-images.githubusercontent.com") {
        const asset = /-(?<id>[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.[^/]+$/iu.exec(source.pathname)?.groups?.id;
        if (asset) signedAttachments.set(asset.toLowerCase(), source.href);
      }
    }
  }

  return (source) => {
    const url = imageUrl(source);
    if (!url) return null;
    const resolved = imageUrls.get(url.href);
    if (resolved) return resolved;
    if (isGitHubImage(url)) return url.href;
    if (url.origin !== "https://github.com") return null;
    const asset = /^\/(?:user-attachments\/assets|[^/]+\/[^/]+\/assets\/\d+)\/([^/]+)$/iu.exec(url.pathname)?.[1];
    return asset ? signedAttachments.get(asset.toLowerCase()) ?? null : null;
  };
}

export { githubMarkdownImages };
