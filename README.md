# Diffest

Diffest is a desktop app for reviewing Git changes and GitHub pull requests. Compare branches, inspect a commit, or review your worktree before staging files. Mark files as viewed and pick up where you left off.

[Downloads](https://github.com/ardalanaminidotcom/diffest/releases) · [Screenshots](#screenshots) · [Getting started](#review-your-first-changes) · [Report an issue](https://github.com/ardalanaminidotcom/diffest/issues)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diffest-review-dark.png">
  <img src="docs/diffest-review.png" alt="Worktree review in Trail Notes with a unified TypeScript diff, two staged files and three of eight files reviewed.">
</picture>

**Worktree** · [Light](docs/diffest-review.png) · [Dark](docs/diffest-review-dark.png)

## Install Diffest

Check [GitHub Releases](https://github.com/ardalanaminidotcom/diffest/releases) for installers. Choose the file that matches your operating system and processor.

| Platform | Installer |
| --- | --- |
| macOS | Apple Silicon `.dmg` for M-series Macs or Universal `.dmg` for Intel and M-series Macs |
| Windows | `.exe` or `.msi` for x64 or ARM64 |
| Linux | `.AppImage`, `.deb`, or `.rpm` for x64 or ARM64 |

> [!WARNING]
> Windows installers and Linux packages are unsigned. macOS builds use ad-hoc signing and lack notarization. macOS Gatekeeper or Windows SmartScreen may warn you or block installation. Download from the official release page and keep your system's security protections enabled.

Diffest uses your Git installation for local projects. Check that `git --version` works in your terminal before opening a checkout.

## Screenshots

Follow a change to trail search in the sample project Trail Notes. The screenshots follow your theme. Choose **Light** or **Dark** to open either version at full size.

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/diffest-pull-request-dark.png">
        <img src="docs/diffest-pull-request.png" alt="Overview of pull request 142 with its author, branches, test cases and file totals.">
      </picture>
      <strong>GitHub pull request</strong><br>
      <a href="docs/diffest-pull-request.png">Light</a> · <a href="docs/diffest-pull-request-dark.png">Dark</a>
    </td>
    <td width="50%" align="center" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/diffest-range-dark.png">
        <img src="docs/diffest-range.png" alt="Split diff comparing main with feat/trail-search. The Files sidebar shows only unreviewed files.">
      </picture>
      <strong>Branch comparison</strong><br>
      <a href="docs/diffest-range.png">Light</a> · <a href="docs/diffest-range-dark.png">Dark</a>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/diffest-preview-dark.png">
        <img src="docs/diffest-preview.png" alt="A commit with an SVG mountain landscape and a rendered Markdown table of trail searches.">
      </picture>
      <strong>Commit previews</strong><br>
      <a href="docs/diffest-preview.png">Light</a> · <a href="docs/diffest-preview-dark.png">Dark</a>
    </td>
    <td width="50%" align="center" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/diffest-settings-dark.png">
        <img src="docs/diffest-settings.png" alt="Global file categories with the Source rules expanded to show patterns for src and lib.">
      </picture>
      <strong>File categories</strong><br>
      <a href="docs/diffest-settings.png">Light</a> · <a href="docs/diffest-settings-dark.png">Dark</a>
    </td>
  </tr>
</table>

## Review your first changes

1. Choose **Open checkout** on the welcome screen or **+ → Add a local project** in Projects. Select a Git checkout with uncommitted changes.
2. Select **Worktree** to see staged and unstaged changes. Choose a file in **Files** to jump to its diff.
3. Check off the file or press `V` to mark it as reviewed. For an unstaged file, choose **Stage file** in its header when you're ready.

Use **Commit** to inspect an earlier change on the current branch. If you have linked worktrees, switch between them with the picker next to the project name.

### Review a GitHub pull request

Choose **+ → Add a GitHub repository** and paste a pull request URL to review it without cloning. For a checkout linked to GitHub, choose **PRs** and select a pull request.

Read the description in **Overview**, then choose **Review changes** to jump to the first unviewed file in **Diff**. When new commits arrive, the current diff stays in place until you choose **Refresh**.

Without a checkout, Diffest uses Git to cache the comparison trees and changed files in a temporary bare repository for the open review. You can select a file while changes are being indexed. Automatic recovery is limited to 8 MiB per file and 16 MiB per review. If changes are missing, **Load missing changes** retries the same revision without those limits and may use substantial temporary disk space. **Full file context unavailable** means the patch is still readable, but unchanged lines can’t be expanded.

Public pull requests work without signing in. To sync viewed marks with GitHub, open **Settings → Global → GitHub** and choose **Connect GitHub**. For private repositories, select **Include private repositories** before connecting or **Enable private repository access** if you're already signed in.

### Compare branches

Choose **Range**. Set **Source** to the starting branch, such as `main`, and **Target** to the branch you're reviewing. Turn on **Compare since divergence** to see what changed since their common ancestor. Use the arrow between the pickers to swap branches.

Choose **Fetch** to update the remote branch list. You can compare `origin/main` and `origin/feature` without checking out either branch.

## Make reviews easier to scan

- **Find what's left.** Search by path or choose **Unreviewed only** in Files. Each group shows the file count and line totals for matching files. Checking the group marks only those files. Progress still covers the full review.
- **Group related files.** In Settings, choose **Global** or a project, then **File categories**. Add path patterns and use **Match order** to decide which rule wins.
- **Preview documents.** Choose **Preview** in a Markdown or SVG header to see the rendered file. Choose **Source** to return to the diff.
- **Make room for code.** Switch between **Unified** and **Split**. Press `[` or `]` to toggle Projects or Files. Hover over a collapsed sidebar button to peek, then pin the panel to keep it open.
- **Navigate by keyboard.** Press `J` or `K` for the next or previous file, `V` to toggle its review mark, and `?` for all shortcuts.
- **Personalize Projects.** Click a project icon to choose an image, symbol, emoji or initials, or return to automatic detection. Drag the grip to reorder pinned projects. The GitHub mark opens the repository in your browser.

Press the comma key or click the gear in Projects to open Settings. Under **Global → General**, choose **System**, **Light** or **Dark**, set the default diff and Files layouts, and adjust how long Diffest keeps inactive reviews. See the [settings file reference](apps/desktop/README.md#settings-files) for JSON configuration.

## Update Diffest

Open **Settings**, select **Global**, and choose **About** to see your version. On macOS, Windows, and Linux AppImage installs, choose **Check for Updates**. When an update is available, download it from About or use the button beside the version in the Projects sidebar. Choose **Install and Restart** when you're ready.

For Debian and RPM installs, download the newer package from GitHub Releases and install it with your system package tools.

## Contribute

See the [desktop app README](apps/desktop/README.md) to build Diffest from source. Diffest is open source under the [Apache License 2.0](LICENSE).

## AI Contributions

If you are an AI agent contributing to this project, please refer to [AGENTS.md](./AGENTS.md) for guidelines that must be followed.
