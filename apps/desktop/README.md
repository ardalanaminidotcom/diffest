# Diffest desktop development

See the [Diffest README](../../README.md) for installation and usage.

## Local setup

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. Install Git and make sure the `git` executable is on your `PATH`.

On Windows ARM64, install the **C++ Clang Compiler for Windows** and **MSBuild support for LLVM (clang-cl) toolset** components in Visual Studio Build Tools. [AWS-LC Windows requirements](https://aws.github.io/aws-lc-rs/requirements/windows.html#build-requirements)

Run these commands from the repository root.

```sh
pnpm install
pnpm --filter @diffest/desktop dev
```

### GitHub pull request development

Register a GitHub **OAuth App** and enable **Device Flow**. Use the Diffest repository URL as the homepage and `http://127.0.0.1/oauth/callback` as the authorization callback URL. Device Flow completes sign-in through GitHub’s device page. Use the OAuth App’s public Client ID for local development or update `DIFFEST_GITHUB_CLIENT_ID` in the `release-signing` environment for release builds. On Linux, the signed-in desktop session needs a Secret Service provider such as GNOME Keyring or KWallet. [GitHub OAuth App setup](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)

```sh
DIFFEST_GITHUB_CLIENT_ID=YOUR_CLIENT_ID pnpm --filter @diffest/desktop dev
```

In **Settings → Global → GitHub**, choose **Connect GitHub** and enter the device code in the browser. The default `public_repo` scope supports syncing viewed marks on public pull requests, including repositories where the reviewer only has read access. Select **Include private repositories** before signing in to request the broader `repo` scope. Organization access policies may restrict OAuth writes or require approval.

Users upgrading from before the OAuth migration need to reconnect once. Saved projects, review positions, and locally queued viewed marks still use the same GitHub identities and repository IDs.

In Projects, choose **+ → Add a GitHub repository**. Search by owner or repository name, or paste a repository or pull request URL. Confirm the selection to open the review without cloning.

To check viewed-mark sync, mark a file in Diffest and confirm the change on GitHub. Unmark it on GitHub, then focus Diffest and check that progress updates. Mark a file again and push a commit to the test PR. The original diff and its viewed marks should stay visible until you choose **Refresh**. If GitHub temporarily omits viewed data, Diffest keeps confirmed marks for the same account and revision. An empty list clears them.

To check hot reload in a development build, save a small markup edit in `src/lib/github-review.svelte` while **Refresh** is visible. After Vite reloads the review, choose **Refresh**. The button should read **Refreshing…** and stay disabled while the request runs, then disappear when the new diff loads. Repeat from both **Overview** and **Diff**.

## Build and test

Run these commands from the repository root.

| Command | Purpose |
| --- | --- |
| `pnpm build` | Build and bundle the desktop app for your current platform. |
| `pnpm --filter @diffest/desktop check` | Check the Svelte frontend. |
| `pnpm test:coverage --reporter=minimal` | Run the JavaScript and TypeScript tests with coverage. |
| `cargo test -p diffest-core` | Test the Rust core against temporary Git repositories and SQLite databases. |

### Project icons

Click a project icon or choose **Change project icon…** from the project menu. **Automatic** looks for a favicon, app icon, or logo in common project directories. GitHub-only projects use the repository owner’s avatar. You can also pick a file, a colored Lucide icon, an emoji, or initials. Preview changes in the sidebar and select **Done** to keep them on this device.

**Choose image…** accepts images up to 512 KiB. Diffest remembers a file in the main checkout by its relative path and reads it again when the project list loads. For an image outside the checkout, Diffest saves a local copy. The grip at the left of a pinned row reorders projects. The GitHub mark opens the repository in your browser.

### Review scrolling

Open a review with a long diff and enough files to scroll through several categories.

1. In **Files**, keep the first category pinned and scroll the next category up and down a few rows below the pointer. Its background should stay steady. Move the pointer onto the category to check the hover highlight.
   - In both hierarchy and flat layouts, scroll over filenames and viewed checkboxes, then reverse direction. Check that each checkbox stays centered on its row throughout the scroll.
   - On macOS and Linux, keep scrolling while moving the pointer between filenames and viewed checkboxes. The scrollbar thumb should stay visible at a constant width. Drag it to check that it still scrolls the list.
2. In the diff, scroll in short bursts with the pointer over the code. **Copy file path** should stay visible in the pinned header. Use it after scrolling and check that it copies the displayed file’s project-relative path.
3. Near the end of a long file, scroll up slowly and then quickly. The pinned filename, change counts, and copy icon should stay level until the previous file takes over. Check that the first small scroll up from the end of the review moves the diff.
4. In both unified and split views, scroll quickly across several long files and reverse direction while they load. Check a screen recording frame by frame. The outgoing header should remain visible until the incoming header pushes it out. Code should never flash through a pinned header.

### App icon

Edit [app-icon.svg](app-icon.svg) and run `pnpm icons:generate` from the repository root. This refreshes the native desktop icons and the shared 128px PNG used on the welcome screen, in the Projects footer and About, on the website, and for both favicons.

The generator orders the macOS icon images from 1024px down to 16px so prompts that display the first image, including 1Password SSH prompts, get the highest resolution. Run `node --test scripts/icons.test.mjs` to check the committed icon and a fresh export.

## Cargo workspace

The desktop app in `apps/desktop/src-tauri` shares the root `Cargo.lock`, release profile, and `target/` directory with other workspace members. Run `cargo new --lib crates/my-crate` from the repository root to create and register a library crate. A default `pnpm build` writes Tauri bundles to `target/release/bundle/`.

## Desktop CI and releases

Create a GitHub Actions environment named `build` with the maintainers as required reviewers and leave its secrets empty. If the environment restricts refs, allow `refs/pull/*/merge`. Enable approval for all external fork workflows and keep code-owner review required on `main`. Review changes to workflows and build scripts before approving them. The existing required **Build** check passes only after all six platform-specific **Build (…)** checks pass. Keep **Build** and up-to-date branches required in the `main` ruleset, and verify the approval flow on a fork PR. Lint and tests must pass before the native jobs request approval.

### Updater signing setup

Create a GitHub Actions environment named `release-signing` with the maintainers as required reviewers. Restrict deployments to desktop release tags matching `@diffest/desktop@v*`. The release build jobs request approval after the tag and its commit pass verification.

Generate the updater keypair once on a trusted machine. Choose a password when prompted.

```sh
mkdir -p "$HOME/.tauri"
pnpm --filter @diffest/desktop tauri signer generate -w "$HOME/.tauri/diffest.key"
```

In `release-signing`, set the environment configuration variable `TAURI_SIGNING_PUBLIC_KEY` to the contents of `diffest.key.pub`. Set the environment secrets `TAURI_SIGNING_PRIVATE_KEY` to the contents of `diffest.key` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to its password. Keep a recoverable backup of the private key and password outside GitHub. Release builds embed the public key. Reuse the same pair on subsequent releases so installed copies can verify their updates.

### Publishing a desktop release

To prepare a release, configure Git commit and tag signing with a signing key registered on GitHub. A release maintainer needs permission to push directly to `main` through the ruleset that requires PRs and checks.

```sh
git switch main
git pull --ff-only origin main
pnpm release:desktop 0.1.0
git show --stat HEAD
git show --stat @diffest/desktop@v0.1.0
```

The script updates the Desktop manifests and Cargo lockfile, then creates a signed release commit with DCO sign-off and a signed annotated tag. If a commit hook fails, fix the issue and review the staged changes before making the signed release commit. If tag signing fails after the commit succeeds, sign the tag on that commit after correcting the signing setup. Review both refs before pushing them in the same operation.

```sh
git push --atomic origin main refs/tags/@diffest/desktop@v0.1.0
```

**CD** builds two ad-hoc-signed macOS DMGs (Apple Silicon and Universal, which also runs on Intel), unsigned Windows NSIS and MSI installers for x64 and ARM64, and Linux AppImage, Debian, and RPM packages for x64 and ARM64. The workflow also attaches the two matching macOS update archives, signatures for all eight supported update payloads, and `latest.json`. Review and publish the completed GitHub draft as **Latest** after the workflow verifies its 23 assets. The stable update feed follows GitHub’s **Latest** release. The first updater-enabled release is installed manually. Subsequent releases can update macOS, Windows NSIS/MSI, and Linux AppImage installs in place. Debian and RPM packages are updated through system package tools. Re-run failed jobs in the tag-triggered **CD** run to retry infrastructure failures. Use a new version for source fixes. Keep the repository’s **Immutable releases** setting enabled so publication locks the tag and assets. To verify a downloaded installer against the published release, run `gh release verify-asset @diffest/desktop@v0.1.0 PATH_TO_INSTALLER --repo ardalanaminidotcom/diffest`.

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

## Recommended IDE setup

[VS Code](https://code.visualstudio.com/) + [Svelte](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer).
