/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { FileGroups, FileSidebarLayout } from "./category-settings.js";
import { type Directory, directoryTree } from "./file-hierarchy.js";

interface ReviewTreeRow {
  kind: "category" | "subcategory" | "folder" | "file";
  name: string;
  title: string;
  viewedLabel: string;
  indices: number[];
  index?: number;
  directory?: string;
}

interface ReviewTreeData {
  paths: string[];
  rows: Map<string, ReviewTreeRow>;
  fileKeys: string[];
}

interface TreeBranch {
  key: string;
  group: string;
  path: string;
  siblings: Set<string>;
}
/* eslint-enable @stylistic/key-spacing */

function uniqueSegment(name: string, siblings: Set<string>): string {
  const encoded = name.replaceAll("%", "%25")
    .replaceAll("/", "%2F")
    .replaceAll("\\", "%5C");
  const base = encoded === "." || encoded === ".." ? encoded.replaceAll(".", "%2E") : encoded || "%00";
  let segment = base;
  let suffix = 1;
  while (siblings.has(segment)) segment = `${ base } (${ ++suffix })`;
  siblings.add(segment);
  return segment;
}

function reviewTreeData(groups: FileGroups, paths: string[], layout: FileSidebarLayout): ReviewTreeData {
  const treePaths: string[] = [];
  const rows = new Map<string, ReviewTreeRow>();
  const fileKeys: string[] = [];
  const categories = new Set<string>();

  function add(key: string, row: ReviewTreeRow): void {
    rows.set(key, row);

    // Explicit directory paths keep review group boundaries out of compact filesystem chains.
    if (row.kind !== "folder") treePaths.push(key);
  }

  function addFile(index: number, parent: string, siblings: Set<string>): void {
    const title = paths[index] ?? "";
    const slash = title.lastIndexOf("/");
    const name = title.slice(slash + 1);
    const key = `${ parent }${ uniqueSegment(name, siblings) }`;
    fileKeys[index] = key;
    add(key, {
      kind       : "file",
      name,
      title,
      viewedLabel: title,
      indices    : [index],
      index,
      directory  : layout === "flat" && slash > 0 ? title.slice(0, slash) : "",
    });
  }

  function addDirectory(directory: Directory, { key: parent, group, path, siblings }: TreeBranch): void {
    for (const [name, child] of directory.folders) {
      const fullPath = path ? `${ path }/${ name }` : name;
      const key = `${ parent }${ uniqueSegment(name, siblings) }/`;
      add(key, {
        kind       : "folder",
        name,
        title      : fullPath,
        viewedLabel: `folder ${ fullPath } in ${ group }`,
        indices    : child.descendants,
      });
      addDirectory(child, {
        key,
        group,
        path    : fullPath,
        siblings: new Set(),
      });
    }
    for (const index of directory.files) addFile(index, parent, siblings);
  }

  function addGroupFiles(indices: number[], branch: TreeBranch): void {
    if (layout === "hierarchy") {
      addDirectory(directoryTree(paths, indices), branch);
      return;
    }
    for (const index of indices) addFile(index, branch.key, branch.siblings);
  }

  for (const [category, subgroups] of groups) {
    const categoryKey = `${ uniqueSegment(category, categories) }/`;
    const siblings = new Set<string>();
    add(categoryKey, {
      kind       : "category",
      name       : category,
      title      : category,
      viewedLabel: category,
      indices    : [...subgroups.values()].flat(),
    });
    for (const [subcategory, indices] of subgroups) {
      if (!subcategory) {
        addGroupFiles(indices, {
          key  : categoryKey,
          group: category,
          path : "",
          siblings,
        });
        continue;
      }
      const subcategoryKey = `${ categoryKey }${ uniqueSegment(subcategory, siblings) }/`;
      const label = `${ category } / ${ subcategory }`;
      add(subcategoryKey, {
        kind       : "subcategory",
        name       : subcategory,
        title      : label,
        viewedLabel: label,
        indices,
      });
      addGroupFiles(indices, {
        key     : subcategoryKey,
        group   : label,
        path    : "",
        siblings: new Set(),
      });
    }
  }

  return {
    paths: treePaths,
    rows,
    fileKeys,
  };
}

export { reviewTreeData };
export type { ReviewTreeData, ReviewTreeRow };
