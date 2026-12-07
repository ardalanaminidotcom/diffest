# Diffest Desktop

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. From the repository root, run `pnpm install`, then `pnpm --filter @diffest/desktop dev` to start the desktop app.

Diffest uses the `git` executable on your `PATH`. Select **+** beside **Projects** and choose a local Git checkout folder. The Projects sidebar lists each project and its main checkout directory. Select a project, then use the worktree dropdown next to its name in the header to review a different checkout.

## Settings files

Diffest reads global preferences from `~/.diffest/settings.json` and project preferences from `.diffest/settings.json` in the project's main checkout. Either edit these JSON files before launching Diffest or use the Settings screen.

| Key | Scope | Values |
| --- | --- | --- |
| `theme` | Global | `"system"`, `"light"`, or `"dark"` |
| `defaultDiffLayout` | Global | `"unified"` or `"split"` |
| `fileSidebarLayout` | Global | `"hierarchy"` or `"flat"` |
| `reviewInactivityDays` | Global and project | A positive whole number |
| `gitFetchIntervalSeconds` | Global and project | `0` to disable, or a whole number of at least `30` |
| `categoryRules` and `categoryGroups` | Global and project | Category rules in first-match order, and optional groups |

Omit a project key to inherit its global value. Diffest imports the legacy review inactivity limit and Git fetch interval from SQLite once per scope. Existing keys in `settings.json` take precedence.

Automatic fetching pauses for a project when its main checkout is unavailable.

Run `pnpm build` to build and bundle the app for your current platform. Run `pnpm --filter @diffest/desktop check` and `pnpm test:coverage --reporter=minimal` to check the Svelte frontend and its tests.

Run `cargo test -p diffest-core` to test project registration and comparisons against temporary Git repositories and SQLite databases.

## Recommended IDE Setup

[VS Code](https://code.visualstudio.com/) + [Svelte](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer).
