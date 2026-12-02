import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { URL, fileURLToPath } from "node:url";

test("the release manifest routes each supported install to its own signed package", () => {
  const directory = mkdtempSync(join(tmpdir(), "diffest-update-"));
  const script = fileURLToPath(new URL("./desktop-update-manifest.mjs", import.meta.url));
  const filenames = [
    "macos-arm64.app.tar.gz",
    "macos-x64.app.tar.gz",
    "macos-universal.app.tar.gz",
    "windows-arm64.exe",
    "windows-arm64.msi",
    "windows-x64.exe",
    "windows-x64.msi",
    "linux-arm64.AppImage",
    "linux-x64.AppImage",
    "linux-x64.deb",
    "linux-x64.rpm",
  ].map(suffix => `Diffest-Desktop-0.2.0-${ suffix }`);
  const downloadBase = "https://github.com/example/diffest/releases/download/%40diffest%2Fdesktop%40v0.2.0";
  try {
    for (const name of filenames) writeFileSync(join(directory, `${ name }.sig`), `signature for ${ name }\n`);
    const scriptArguments = [script, "0.2.0", directory, "https://github.com/example/diffest", "@diffest/desktop@v0.2.0"];
    const result = spawnSync(process.execPath, scriptArguments, { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(result.stdout);
    assert.equal(manifest.version, "0.2.0");
    assert.deepEqual(Object.keys(manifest.platforms).toSorted(), [
      "darwin-aarch64",
      "darwin-universal",
      "darwin-x86_64",
      "linux-aarch64-appimage",
      "linux-x86_64-appimage",
      "windows-aarch64-msi",
      "windows-aarch64-nsis",
      "windows-x86_64-msi",
      "windows-x86_64-nsis",
    ]);
    assert.deepEqual(manifest.platforms["darwin-universal"], {
      url      : `${ downloadBase }/Diffest-Desktop-0.2.0-macos-universal.app.tar.gz`,
      signature: "signature for Diffest-Desktop-0.2.0-macos-universal.app.tar.gz",
    });
    assert.equal(manifest.platforms["darwin-aarch64"].url, `${ downloadBase }/Diffest-Desktop-0.2.0-macos-arm64.app.tar.gz`);
    assert.equal(manifest.platforms["darwin-x86_64"].url, `${ downloadBase }/Diffest-Desktop-0.2.0-macos-x64.app.tar.gz`);
    assert.equal(manifest.platforms["windows-x86_64-msi"].url, `${ downloadBase }/Diffest-Desktop-0.2.0-windows-x64.msi`);
    writeFileSync(join(directory, "Diffest-Desktop-0.2.0-macos-arm64.app.tar.gz.sig"), "");
    const missing = spawnSync(process.execPath, scriptArguments, { encoding: "utf8" });
    if (missing.error) throw missing.error;
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Empty update signature/);
  } finally {
    rmSync(directory, {
      recursive: true,
      force    : true,
    });
  }
});
