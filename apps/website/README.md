# Diffest website

Run from the repository root.

```sh
pnpm install
pnpm --filter @diffest/website dev
pnpm --filter @diffest/website build
pnpm --filter @diffest/website preview
```

The static build is in `apps/website/dist`. The page asks GitHub for the latest published release in the browser and uses its desktop installer list. A desktop release does not require a website redeploy.

The homepage and [project README](../../README.md) share the Worktree screenshot. Replace the [light](../../docs/diffest-review.png) and [dark](../../docs/diffest-review-dark.png) images together. Keep the same window size and review state in both captures.

## GitHub Pages

In the repository’s **Settings → Pages**, set **Source** to **GitHub Actions**. The **Website** workflow deploys website changes from `main`. To run the first deployment manually, choose **Run workflow** on `main`. The workflow uploads Qwik’s output for the base path reported by GitHub Pages.
