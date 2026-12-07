# Diffest website

Run from the repository root.

```sh
pnpm install
pnpm --filter @diffest/website dev
pnpm --filter @diffest/website build
pnpm --filter @diffest/website preview
```

The static build is in `apps/website/dist`. The page asks GitHub for the latest published release in the browser and uses its desktop installer list. A desktop release does not require a website redeploy.

## GitHub Pages

In the repository’s **Settings → Pages**, set **Source** to **GitHub Actions**. The **Website** workflow deploys website changes from `main`. To run the first deployment manually, choose **Run workflow** on `main`. The workflow uploads Qwik’s output for the base path reported by GitHub Pages.
