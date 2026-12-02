# Diffest

Diffest desktop application.

> [!WARNING]
> **Before you download Diffest:** The desktop installers do not have trusted publisher signatures. Windows installers and Linux packages are unsigned. macOS builds are ad-hoc signed and are not notarized. There is currently no active plan to add publisher signing.
>
> Download Diffest only from the official Diffest website or this repository’s [GitHub Releases](https://github.com/ardalanaminidotcom/diffest/releases). Avoid mirrors and third-party download sites. macOS Gatekeeper and Windows SmartScreen may warn you, and your system may block installation. If you can’t verify where the file came from or your system blocks it, skip installation. Keep your security protections enabled.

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

### macOS updater smoke test

Before publishing the first updater-enabled release, test a two-version update on Apple Silicon using a local feed and disposable signing keys. The test builds should use the same bundle format and ad-hoc signing as production.

1. Generate a disposable keypair and export `TAURI_SIGNING_PRIVATE_KEY` as the absolute path to the test private key and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as its password. Set `APPLE_SIGNING_IDENTITY=-`.
2. Create a temporary Tauri config with the test public key, a local endpoint, and a separate app identifier. For example, use this configuration with the first build.

   ```json
   {
     "productName": "Diffest Update Test",
     "identifier": "app.diffest.updatertest",
     "version": "0.1.0",
     "bundle": { "createUpdaterArtifacts": true },
     "plugins": {
       "updater": {
         "pubkey": "<contents of the test public key>",
         "endpoints": ["http://127.0.0.1:8765/latest.json"],
         "dangerousInsecureTransportProtocol": true
       }
     }
   }
   ```

3. Run `pnpm --filter @diffest/desktop build --target aarch64-apple-darwin --bundles app,dmg --config /absolute/path/to/test-config.json -- --locked`. Save the first DMG. Set the config version to `0.2.0` and rebuild. Copy the new `.app.tar.gz` and its `.sig` from `target/aarch64-apple-darwin/release/bundle/macos` into a temporary feed directory.
4. Add a `latest.json` with `"version": "0.2.0"` and a `platforms.darwin-aarch64` entry. Set its `url` to the archive's URL on `http://127.0.0.1:8765` and its `signature` to the contents of the `.sig` file. Run `python3 -m http.server 8765 --bind 127.0.0.1 --directory /absolute/path/to/feed` on the Mac.
5. Install the first DMG into `/Applications`, mark a file reviewed, and use **Check for Updates** in Settings. Use the review sidebar to download, then install and restart. Confirm the installed app's `CFBundleShortVersionString` is `0.2.0`, it relaunches to the project list and opens again from Finder, and the saved mark is present when you reopen the review. Record any Gatekeeper confirmation. If the in-app update cannot relaunch successfully, use the DMG path while investigating.

## 3rd Party Agent Skills Reference

- Included:
  - [karpathy-guidelines](.agents/skills/karpathy-guidelines/SKILL.md) is copied from [andrej-karpathy-skills GitHub repository](https://github.com/multica-ai/andrej-karpathy-skills)
- Recommended:
  - [ponytail](https://ponytail.dev)
  - [caveman](https://www.getcaveman.dev)

## AI Contributions

If you are an AI agent contributing to this project, please refer to [AGENTS.md](./AGENTS.md) for guidelines that must be followed.
