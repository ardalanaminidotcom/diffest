# Diffest

Diffest is a desktop app for reviewing Git changes. Compare local or remote branches, inspect commits, or review uncommitted changes. Group related files and mark them as viewed so you can pick up where you left off.

[Downloads](https://github.com/ardalanaminidotcom/diffest/releases) · [Report an issue](https://github.com/ardalanaminidotcom/diffest/issues)

![Diffest reviewing a sample project with a highlighted diff and two of four files marked as viewed](docs/diffest-review.png)

## Install Diffest

Check [GitHub Releases](https://github.com/ardalanaminidotcom/diffest/releases) for installers. Choose the file that matches your operating system and processor.

| Platform | Installer |
| --- | --- |
| macOS | Apple Silicon `.dmg` for M-series Macs or Universal `.dmg` for Intel and M-series Macs |
| Windows | `.exe` or `.msi` for x64 or ARM64 |
| Linux | `.AppImage`, `.deb`, or `.rpm` for x64 or ARM64 |

> [!WARNING]
> Windows installers and Linux packages are unsigned. macOS builds use ad-hoc signing and lack notarization. macOS Gatekeeper or Windows SmartScreen may warn you or block installation. Download from the official release page and keep your system's security protections enabled.

Diffest uses the Git installation on your computer. Make sure `git --version` works in your terminal before opening a project.

## Review your first changes

1. Open Diffest. Choose **Open checkout** or use **+** beside the project search field to add a local Git checkout with uncommitted changes.
2. Select **Worktree** to see staged and unstaged changes.
3. Select a file in **Files** to jump to its diff. Use the checkbox beside the file to mark it as viewed and track what you have left to review.

Use **Commit** to inspect a commit from the current branch's history. If your repository has linked worktrees, switch between them with the picker next to the project name.

### Compare branches

In **Range**, choose a local or remote branch in each of the **Source** and **Target** pickers. Use **Swap source and target** to reverse the comparison. Use **Fetch** to refresh the remote branch list, then select two branches such as `origin/main` and `origin/feature`. This lets you review a remote branch before checking it out or pulling its changes. Turn on **Compare since divergence** to compare from their common ancestor.

## Make reviews easier to scan

- **Preview a document.** Choose **Preview** on a Markdown or SVG file to see the rendered document. Choose **Source** to return to the diff.
- **Find a file.** Search by path or show only unreviewed files in **Files**. Checking a group marks only the matching files. The progress bar still counts the entire review.
- **Make room for code.** Press `[` or `]` to toggle Projects or Files. Hover over a collapsed sidebar button for a temporary view. Use the pin to keep it open when space permits.
- **Navigate by keyboard.** Press `J` or `K` for the next or previous file, `V` to toggle its review mark, and `?` for all shortcuts.
- **Pick up where you left off.** Diffest saves your viewed marks locally. Set how long inactive reviews are kept in **Settings → General**.
- **Review related files together.** Use **Settings → File categories** to group files by path patterns across all projects or within a single project.
- **Choose a diff layout.** Use unified view to scan changes in one column or split view to compare the old and new code side by side.

See the [settings file reference](apps/desktop/README.md#settings-files) to configure Diffest through JSON.

## Update Diffest

Open **Settings**, select **Global**, and choose **About** to see your version. On macOS, Windows, and Linux AppImage installs, choose **Check for Updates**. When an update is available, download it from About or use the button beside the version in the Projects sidebar. Choose **Install and Restart** when you're ready.

For Debian and RPM installs, download the newer package from GitHub Releases and install it with your system package tools.

## Contribute

See the [desktop app README](apps/desktop/README.md) to build Diffest from source. Diffest is open source under the [Apache License 2.0](LICENSE).

## AI Contributions

If you are an AI agent contributing to this project, please refer to [AGENTS.md](./AGENTS.md) for guidelines that must be followed.
