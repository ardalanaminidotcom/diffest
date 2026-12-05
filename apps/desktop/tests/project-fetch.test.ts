import { expect, it, onTestFinished, vi } from "vitest";
import { ProjectFetches, scheduleProjectFetch } from "../src/lib/project-fetch.js";

it("skips an occupied tick and uses the next scheduled tick", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const first = Promise.withResolvers<null>();
  const fetch = vi.fn<() => Promise<null>>().mockReturnValueOnce(first.promise)
    .mockResolvedValue(null);
  const fetches = new ProjectFetches(fetch);
  const project = 1;
  const interval = 60;
  const opening = fetches.start(project, "/project", true);
  const stop = scheduleProjectFetch(interval, () => {
    if (!fetches.pending(project)) void fetches.start(project, "/project", true);
  });
  onTestFinished(stop);

  const firstFetchDuration = 61_000;
  await vi.advanceTimersByTimeAsync(firstFetchDuration);
  expect(fetch).toHaveBeenCalledTimes(1);
  first.resolve(null);
  await opening;
  const beforeNextTick = 58_999;
  await vi.advanceTimersByTimeAsync(beforeNextTick);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("reuses a fetch across worktrees and preserves a concurrent fetch for another project", async () => {
  const first = Promise.withResolvers<null>();
  const fetch = vi.fn<() => Promise<null>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(null);
  const fetches = new ProjectFetches(fetch);
  const project = 1;
  const otherProject = 2;
  const interval = 60;

  expect(fetches.onOpen(project, "/project", 0)).toBeNull();
  const opening = fetches.onOpen(project, "/project", interval);
  const linked = fetches.onOpen(project, "/linked-worktree", interval);
  await fetches.onOpen(otherProject, "/other-project", interval);
  expect(fetch.mock.calls).toHaveLength(2);
  first.resolve(null);
  await expect(opening).resolves.toBeNull();
  await expect(linked).resolves.toBeNull();
  expect(fetches.onOpen(project, "/linked-worktree", interval)).toBeNull();
  expect(fetch.mock.calls).toHaveLength(2);
});

it("waits for the actual tick when a selected interval exceeds the timer limit", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const maximumTimerMs = 2_147_483_647;
  const intervalSeconds = 2_147_484;
  const onTick = vi.fn();
  const stop = scheduleProjectFetch(intervalSeconds, onTick);
  onTestFinished(stop);

  await vi.advanceTimersByTimeAsync(maximumTimerMs);
  expect(onTick).not.toHaveBeenCalled();
  const remainderMs = 353;
  await vi.advanceTimersByTimeAsync(remainderMs);
  expect(onTick).toHaveBeenCalledOnce();
});
