/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */

import type { DiffLayout } from "./revisions.js";
import type { Theme } from "./theme.js";

interface FileCategory {
  category: string;
  subcategory: string | null;
}

interface CategoryRule extends FileCategory {
  glob: string;
}

interface CategoryRuleDraft {
  rules: CategoryRule[];
  groups: FileCategory[];
  version: string | null;
}

interface RuleSettings {
  path: string;
  version: string | null;
  error: string | null;
  custom: boolean;
  rules: CategoryRule[];
  groups: FileCategory[];
  reviewInactivityDays: number | null;
  gitFetchIntervalSeconds: number | null;
}

type FileSidebarLayout = "hierarchy" | "flat";

interface Categorization {
  defaultDiffLayout: DiffLayout;
  fileSidebarLayout?: FileSidebarLayout;
  theme: Theme;
  global: RuleSettings;
  project: RuleSettings | null;
  categories: FileCategory[];
}

type FileGroups = Map<string, Map<string | null, number[]>>;

const generatedCategory = "Generated";
const builtInCategories: ReadonlySet<string> = new Set([generatedCategory, "Tests", "Docs", "Source"]);

function groupFiles(paths: string[], categories: FileCategory[]): FileGroups {
  const groups: FileGroups = new Map();
  for (const [index] of paths.entries()) {
    const category = categories[index]?.category ?? "Source";
    const subcategory = categories[index]?.subcategory ?? null;
    const subgroups = groups.get(category) ?? new Map<string | null, number[]>();
    const files = subgroups.get(subcategory) ?? [];
    files.push(index);
    subgroups.set(subcategory, files);
    groups.set(category, subgroups);
  }
  return groups;
}

export { builtInCategories, generatedCategory, groupFiles };
export type {
  Categorization, CategoryRule, CategoryRuleDraft, FileCategory, FileGroups, FileSidebarLayout, RuleSettings,
};
