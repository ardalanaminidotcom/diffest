type LocalViewed = [accountId: number | null, path: string, viewed: boolean];

interface ViewedChange {
  paths: string[];

  viewed: boolean;
}

const viewedWrites = new Map<string, Promise<void>>();

async function serializeViewedWrites(reviewKey: string, accountId: number, send: () => Promise<void>): Promise<void> {
  const key = `${ accountId }/${ reviewKey }`;

  // A review can be reopened before the previous view's last write returns.
  const previous = viewedWrites.get(key) ?? Promise.resolve();
  const pending = previous.then(send, send);
  viewedWrites.set(key, pending);
  try {
    await pending;
  } finally {
    if (viewedWrites.get(key) === pending) viewedWrites.delete(key);
  }
}

function storageKey(reviewKey: string): string {
  return `diffest.githubViewed.${ reviewKey }`;
}

function read(reviewKey: string): LocalViewed[] {
  const stored = globalThis.localStorage.getItem(storageKey(reviewKey));
  if (stored === null) return [];

  let records: unknown;
  try {
    records = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(records)) return [];
  return records.filter((entry): entry is LocalViewed => Array.isArray(entry)
    && (entry[0] === null || typeof entry[0] === "number")
    && typeof entry[1] === "string" && typeof entry[2] === "boolean");
}

function write(reviewKey: string, records: LocalViewed[]): void {
  const key = storageKey(reviewKey);
  if (records.length > 0) globalThis.localStorage.setItem(key, JSON.stringify(records));
  else globalThis.localStorage.removeItem(key);
}

function changesFor(records: LocalViewed[], accountId: number | null): Map<string, boolean> {
  const pending = new Map<string, boolean>();
  for (const [owner, path, viewed] of records) {
    if (owner !== null && owner !== accountId) continue;
    pending.set(path, viewed);
  }
  return pending;
}

function pendingViewed(reviewKey: string, accountId: number | null): Map<string, boolean> {
  return changesFor(read(reviewKey), accountId);
}

function saveLocalViewed(reviewKey: string, accountId: number | null, change: ViewedChange): void {
  const changed = new Set(change.paths);
  const records = read(reviewKey).filter(([owner, path]) => owner !== accountId || !changed.has(path));
  records.push(...change.paths.map((path): LocalViewed => [accountId, path, change.viewed]));
  write(reviewKey, records);
}

function claimLocalViewed(reviewKey: string, accountId: number): void {
  const records = read(reviewKey);
  const claimed = records.filter(([owner]) => owner !== null && owner !== accountId);
  for (const [path, viewed] of changesFor(records, accountId)) claimed.push([accountId, path, viewed]);
  write(reviewKey, claimed);
}

function clearLocalViewed(reviewKey: string, accountId: number, change: ViewedChange): void {
  const synced = new Set(change.paths);
  const records = read(reviewKey).filter(([owner, path, value]) => owner !== accountId
    || value !== change.viewed || !synced.has(path));
  write(reviewKey, records);
}

export { type ViewedChange, claimLocalViewed, clearLocalViewed, pendingViewed, saveLocalViewed, serializeViewedWrites };
