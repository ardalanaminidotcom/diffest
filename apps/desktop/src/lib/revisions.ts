/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */

interface Worktree {
  path: string;
  branch: string | null;
}

interface SavedGitHubRepository {
  id: number;
  accountId?: number;
  fullName: string;
}

interface CheckoutGitHubRepository {
  fullName: string;
  id?: never;
}

interface GitHubRemote {
  name: string;
  fullName: string;
}

interface Project {
  id: number;
  name: string;
  mainCheckout: string | null;
  githubRemotes?: GitHubRemote[];
  lastKnownCheckout?: string;
  worktrees: Worktree[];
  worktreeError: string | null;
  pinPosition: number | null;
  githubRepository?: SavedGitHubRepository | CheckoutGitHubRepository;
}

interface Registration {
  project: Project;
  checkout: string;
}

interface Commit {
  id: string;
  subject: string;
  author: string;
  timestamp: number | null;
}

interface CommitHistoryPage {
  tip: string | null;
  total: number;
  offset: number;
  pageSize: number;
  selectedIndex: number | null;
  commits: Commit[];
}

type CommitHistoryWindow = Omit<CommitHistoryPage, "offset" | "commits"> & { pages: CommitHistoryPage[]; };

interface Revisions {
  branches: string[];
  remoteBranches: string[];
  syncedRemoteBranches?: string[];
  tags?: string[];
  defaultBranch: string | null;
  currentBranch: string | null;
  hasHead: boolean;
  headCommit?: string | null;
  upstreamBehind?: number;
}

interface LongLine {
  start: number;
  count: number;
  number: number;
  prefix: string;
}

interface PatchPage {
  text: string;
  old: number;
  new: number;
  prefix: number | null;
  continued: boolean;
}

interface ChangedFile {
  status: string;
  path: string;
  previousPath: string | null;
  pathBytes?: number[];
  previousPathBytes?: number[];
  patch: string;
  pages?: {
    resource?: number;
    saved?: PatchPage[];
    key: string;
    rows: number[];
    longLines?: LongLine[];
    added: number;
    removed: number;
  };
}

interface WorktreePatch extends ChangedFile {
  side: "staged" | "unstaged";
  fingerprint: string;
  reviewed: boolean;
}

interface StageWorktreePatchResult {
  patches: WorktreePatch[];
  error: string | null;
}

interface Comparison {
  baseLabel: string;
  targetLabel: string;
  mode: ComparisonMode;
  base: string;
  start: string;
  end: string;
  files: ChangedFile[];
}

interface CommitReviewSummary {
  id: number;
  baseLabel: string;
  targetLabel: string;
  start: string;
  end: string;
  fileCount: number;
  reviewedCount: number;
}

interface CommitReviewProgress {
  summary: CommitReviewSummary;
  reviewedFiles: number[];
}

interface ReviewSelection {
  base: string;
  target: string;
  mode: ComparisonMode;
}

type ComparisonUpdate = "current" | "available" | "branch_deleted";

interface ComparisonSession extends Comparison {
  progress: CommitReviewProgress | null;
  selection: ReviewSelection;
  update: ComparisonUpdate;
  layout: DiffLayout | null;
}

interface ReviewRetention {
  days: number;
  overrideDays: number | null;
}

type ReviewTab = "worktree" | "range" | "commit";

type DiffLayout = "unified" | "split";

type ComparisonMode = "between" | "divergence";

interface RangeBranchGroup {
  label?: string;
  choices: Array<{
    label: string;
    value: string;
  }>;
}

function isGitHubOnlyProject(project: Project): project is Project & { githubRepository: SavedGitHubRepository; } {
  return typeof project.githubRepository?.id === "number";
}

function canOpenProject(project: Project): boolean {
  return project.worktrees.length > 0 || isGitHubOnlyProject(project);
}

export function rangeBranchChoices(revisions: Revisions): RangeBranchGroup[] {
  const remotes = [...revisions.remoteBranches, ...revisions.syncedRemoteBranches ?? []];
  return [
    {
      choices: revisions.hasHead
        ? [
            {
              value: "HEAD",
              label: "HEAD",
            },
          ]
        : [],
    },
    {
      label  : "Local branches",
      choices: revisions.branches.map(label => ({
        value: `refs/heads/${ label }`,
        label,
      })),
    },
    {
      label  : "Remote branches",
      choices: remotes.map(label => ({
        value: `refs/remotes/${ label }`,
        label,
      })),
    },
  ].filter(group => group.choices.length);
}

export { canOpenProject, isGitHubOnlyProject };

export type {
  ChangedFile,
  CommitHistoryPage,
  CommitHistoryWindow,
  CommitReviewProgress,
  Comparison,
  ComparisonSession,
  ComparisonUpdate,
  DiffLayout,
  GitHubRemote,
  LongLine,
  PatchPage,
  Project,
  Registration,
  ReviewRetention,
  ReviewSelection,
  ReviewTab,
  Revisions,
  StageWorktreePatchResult,
  WorktreePatch,
};
