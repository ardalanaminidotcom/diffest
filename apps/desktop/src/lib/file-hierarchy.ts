/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Directory {
  folders: Map<string, Directory>;
  files: number[];
  descendants: number[];
}

function directoryTree(paths: string[], indices: number[]): Directory {
  const root: Directory = {
    folders    : new Map(),
    files      : [],
    descendants: indices,
  };
  for (const index of indices) {
    let directory = root;
    for (const name of (paths[index] ?? "").split("/").slice(0, -1)) {
      const child = directory.folders.get(name) ?? {
        folders    : new Map<string, Directory>(),
        files      : [],
        descendants: [],
      };
      directory.folders.set(name, child);
      child.descendants.push(index);
      directory = child;
    }
    directory.files.push(index);
  }
  return root;
}

function hierarchyOrder(directory: Directory): number[] {
  return [...[...directory.folders.values()].flatMap(hierarchyOrder), ...directory.files];
}

export { directoryTree, hierarchyOrder };
export type { Directory };
