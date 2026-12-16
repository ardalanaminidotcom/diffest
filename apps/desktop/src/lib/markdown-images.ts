import { invoke } from "@tauri-apps/api/core";

function showMarkdownImages(element: HTMLElement, resolveImage?: (source: string) => string | null): void {
  const document = element.ownerDocument;
  const downloads = new Map<string, Promise<string>>();
  for (const image of element.querySelectorAll<HTMLImageElement>("img[data-markdown-image]")) {
    const source = image.dataset.markdownImage ?? "";
    const trustedSource = resolveImage?.(source);
    const alt = image.alt;
    const controls = document.createElement("span");
    const button = document.createElement("button");
    const error = document.createElement("span");
    const fallback = document.createElement("a");
    button.type = "button";
    button.className = "ui-button ui-button-text";
    button.textContent = alt ? `Load image · ${ alt }` : "Load image";
    error.setAttribute("role", "status");
    fallback.textContent = "Open in browser";
    fallback.href = source;
    fallback.hidden = true;
    controls.append(button, error, fallback);
    (image.closest("a") ?? image).before(controls);

    function showError(reason: unknown): void {
      image.hidden = true;
      image.removeAttribute("src");
      controls.hidden = false;
      button.disabled = false;
      const message = typeof reason === "string" ? reason : "The image could not be displayed.";
      error.textContent = ` ${ message } `;
      fallback.hidden = false;
    }

    async function load(url: string, automatic: boolean): Promise<void> {
      button.disabled = true;
      fallback.hidden = true;
      error.textContent = " Loading image…";
      const request = {
        url,
        automatic,
      };
      const download = downloads.get(url) ?? invoke<string>("load_markdown_image", request);
      downloads.set(url, download);
      try {
        const preview = await download;
        if (!element.isConnected || !element.contains(image)) return;
        image.src = preview;
        image.hidden = false;
        controls.hidden = true;
      } catch (error_) {
        downloads.delete(url);
        showError(error_);
      }
    }

    image.addEventListener("error", () => {
      downloads.delete(source);
      if (trustedSource) downloads.delete(trustedSource);
      showError(null);
    });
    button.addEventListener("click", () => {
      void load(source, false);
    });
    if (trustedSource) void load(trustedSource, true);
  }
}

export { showMarkdownImages };
