import { mount, unmount } from "svelte";
import MarkdownImageControl from "./markdown-image-control.svelte";

function showMarkdownImages(element: HTMLElement, resolveImage: (source: string) => string | null): () => void {
  const downloads = new Map<string, Promise<string>>();
  const controls: Array<ReturnType<typeof MarkdownImageControl>> = [];
  for (const image of element.querySelectorAll<HTMLImageElement>("img[data-markdown-image]")) {
    const source = image.dataset.markdownImage ?? "";
    const target = element.ownerDocument.createElement("span");
    (image.closest("a") ?? image).before(target);
    const properties = {
      image,
      source,
      resolveImage,
      downloads,
    };
    controls.push(mount(MarkdownImageControl, {
      target,
      props: properties,
    }));
  }
  return () => {
    for (const control of controls) void unmount(control);
  };
}

export { showMarkdownImages };
