import type { ChangedFile, PatchPage } from "./revisions.js";
import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs";
import { invoke } from "@tauri-apps/api/core";
import { fileName } from "./file-details.js";

async function readPage(file: ChangedFile, page: number): Promise<PatchPage> {
  const { key, saved, resource } = file.pages ?? {};
  if (saved?.[page]) return saved[page];
  return invoke<PatchPage>("read_patch_page", {
    key,
    page,
    ...resource != null && { resource },
  });
}

function parseHunks(hunks: string): FileDiffMetadata {
  const diff = parsePatchFiles(`--- file\n+++ file\n${ hunks }`, { throwOnError: true }).at(0)?.files.at(0);
  if (!diff?.hunks.length) throw new Error("Cannot display this patch page");
  return diff;
}

function identify(diff: FileDiffMetadata, file: ChangedFile): FileDiffMetadata {
  const type = file.status === "A" ? "new" : file.status === "D" ? "deleted" : "change";
  const result: FileDiffMetadata = {
    ...diff,
    name: fileName(file.path),
    type: file.previousPath ? "rename-changed" : type,
  };
  if (file.previousPath) result.prevName = file.previousPath;
  else delete result.prevName;
  return result;
}

// Reserve rows without retaining a separate array of empty lines for every page.
const placeholders = new Map<number, FileDiffMetadata>();

function pagePlaceholder(rows: number, file: ChangedFile): FileDiffMetadata {
  const count = 2 ** Math.ceil(Math.log2(Math.max(1, rows)));
  let diff = placeholders.get(count);
  if (!diff) {
    diff = parseHunks(`@@ -1,${ count } +1,${ count } @@\n${ " \n".repeat(count) }`);
    placeholders.set(count, diff);
  }
  return identify(diff, file);
}

// A page may start or end inside a hunk. Recount only the displayed rows
// while keeping Git's original line numbers, including zero-length ranges.
function pageHunks(page: PatchPage): string {
  let before = page.old;
  let after = page.new;
  let context = "";
  let body = "";
  let oldCount = 0;
  let newCount = 0;
  let output = "";
  const flush = (): void => {
    if (oldCount || newCount) output += `@@ -${ before },${ oldCount } +${ after },${ newCount } @@${ context }\n${ body }`;

    body = "";
    oldCount = 0;
    newCount = 0;
  };
  const prefix = page.continued && page.prefix ? String.fromCodePoint(page.prefix) : "";
  const lines = (prefix + page.text).split("\n");
  if (lines.at(-1) === "") lines.pop();
  let inside = page.prefix != null || page.old > 0 || page.new > 0;
  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/u.exec(line);
    if (header) {
      flush();
      before = Number(header[1]);
      after = Number(header[2]);
      context = header.at(3) ?? "";
      inside = true;
    } else if (line.startsWith("diff --git ")) {
      flush();
      inside = false;
    } else if (inside) {
      if (line.startsWith("\\")) {
        body += `${ line }\n`;
        continue;
      }
      if (!line.startsWith("+")) oldCount++;
      if (!line.startsWith("-")) newCount++;
      body += `${ line || " " }\n`;
    }
  }
  flush();
  return output;
}

function plainPage(text: string, file: ChangedFile): FileDiffMetadata {
  const lines = text.replace(/\n$/u, "").split("\n");
  const count = lines.length;
  return identify(parseHunks(`@@ -1,${ count } +1,${ count } @@\n ${ lines.join("\n ") }\n`), file);
}

function parsePage(page: PatchPage, file: ChangedFile): FileDiffMetadata {
  const hunks = pageHunks(page);
  if (hunks) {
    try {
      const diff = identify(parseHunks(hunks), file);
      if (!page.new && !page.old && page.prefix == null) return diff;

      // The parser counts everything before this page as unchanged context.
      // Keep only the actual gap between hunks and retain absolute line numbers.
      const first = diff.hunks.at(0);
      if (!first) return diff;
      const prior = page.text.startsWith("@@ ") ? Math.max(0, page.new - 1) : first.collapsedBefore;
      const offset = Math.min(first.collapsedBefore, prior);
      first.collapsedBefore -= offset;
      diff.splitLineCount -= offset;
      diff.unifiedLineCount -= offset;
      for (const hunk of diff.hunks) {
        hunk.splitLineStart -= offset;
        hunk.unifiedLineStart -= offset;
      }
      return diff;
    } catch {
      // Preserve Git's exact text when Pierre cannot interpret the hunk.
    }
  }
  return plainPage(page.text, file);
}

// Keep recent raw pages for backscroll. Parsed diffs belong to mounted items only.
function createPageReader(): (
  file: ChangedFile, index: number, current: () => boolean,
) => Promise<FileDiffMetadata | null> {
  const cache = new Map<string, PatchPage>();
  const bytesPerCharacter = 2;
  const budget = 4_194_304;
  const capacity = 128;
  let bytes = 0;
  return async (file, index, current) => {
    const key = file.pages?.key;
    const id = `${ key }/${ index }`;
    const page = cache.get(id) ?? await readPage(file, index);
    if (!current()) return null;
    if (!cache.delete(id)) bytes += page.text.length * bytesPerCharacter;
    cache.set(id, page);
    for (const [oldest, value] of cache) {
      if (bytes <= budget && cache.size <= capacity) break;
      cache.delete(oldest);
      bytes -= value.text.length * bytesPerCharacter;
    }
    return parsePage(page, file);
  };
}

export { createPageReader, pagePlaceholder, plainPage, readPage };
