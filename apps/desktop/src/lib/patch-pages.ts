/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ChangedFile } from "./revisions.js";
import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs";
import { invoke } from "@tauri-apps/api/core";
import { fileName } from "./file-details.js";

interface PatchPage {
  text: string;
  old: number;
  new: number;
  prefix: number | null;
  continued: boolean;
}

function parseHunks(hunks: string, name: string): FileDiffMetadata {
  const diff = parsePatchFiles(`--- a/file\n+++ b/file\n${ hunks }`, { throwOnError: true }).at(0)?.files.at(0);
  if (!diff?.hunks.length) throw new Error("Cannot display this patch page");
  return {
    ...diff,
    name,
  };
}

// Reserve rows without retaining a separate array of empty lines for every page.
const placeholders = new Map<number, FileDiffMetadata>();

function pagePlaceholder(rows: number, path: string): FileDiffMetadata {
  const count = 2 ** Math.ceil(Math.log2(Math.max(1, rows)));
  let diff = placeholders.get(count);
  if (!diff) {
    diff = parseHunks(`@@ -1,${ count } +1,${ count } @@\n${ " \n".repeat(count) }`, "");
    placeholders.set(count, diff);
  }
  return {
    ...diff,
    name: fileName(path),
  };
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

function plainPage(text: string, path: string): FileDiffMetadata {
  const lines = text.trimEnd().split("\n");
  const count = lines.length;
  return parseHunks(`@@ -1,${ count } +1,${ count } @@\n ${ lines.join("\n ") }\n`, fileName(path));
}

function parsePage(page: PatchPage, file: ChangedFile): FileDiffMetadata {
  const hunks = pageHunks(page);
  if (hunks) {
    try {
      return parseHunks(hunks, fileName(file.path));
    } catch {
      // Preserve Git's exact text when Pierre cannot interpret the hunk.
    }
  }
  return plainPage(page.text, file.path);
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
    const page = cache.get(id) ?? await invoke<PatchPage>("read_patch_page", {
      key,
      page: index,
    });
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

export { createPageReader, pagePlaceholder, plainPage };
